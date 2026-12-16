/**
 * Passenger routing.
 *
 * Passengers choose the route with the FEWEST station-to-station connections
 * (hops). Physical distance, train speed, waiting time and capacity are NOT
 * considered. Among routes with the same number of hops, the one with fewer
 * boardings is preferred, and remaining ties are broken deterministically by
 * line slot order and direction (+1 before -1), so routes never oscillate.
 *
 * The search runs over a small state graph:
 *   WAIT(s)          passenger standing at station s
 *   RIDE(l, i, d)    passenger on line l, at its i-th station, travelling in direction d
 * Edges:
 *   WAIT(s)      -> RIDE(l, i, d)     board   (cost: 1 boarding)
 *   RIDE(l, i, d)-> RIDE(l, i+d, d)   ride    (cost: 1 hop)
 *   RIDE(l, end, d) -> RIDE(l, end, -d)  open-line terminal reversal (free, same train)
 *   RIDE(l, i, d)-> WAIT(station)     alight  (free)
 * Cost = hops * HOP_WEIGHT + boardings, so hop count dominates (HOP_WEIGHT >> max boardings).
 * Uniform hop costs make this equivalent to a breadth-first search by hops.
 */

const HOP_WEIGHT = 1000;

export class Router {
  /**
   * @param {Array<{id:number, stations:number[], circular:boolean, dirs:number[]}>} services
   *        operational lines (lines with at least one assigned train) and the
   *        directions served by trains.
   * @param {number} stationCount
   */
  constructor(services, stationCount) {
    this.services = services;
    this.stationCount = stationCount;
    this.rideStates = []; // { service, line, i, dir, station }
    this.rideIndex = new Map(); // `${line}:${i}:${dir}` -> state index
    this.stationRides = Array.from({ length: stationCount }, () => []);
    for (let si = 0; si < services.length; si++) {
      const svc = services[si];
      for (let i = 0; i < svc.stations.length; i++) {
        for (const dir of [1, -1]) {
          if (!svc.dirs.includes(dir)) continue;
          const idx = stationCount + this.rideStates.length;
          this.rideStates.push({ service: si, line: svc.id, i, dir, station: svc.stations[i] });
          this.rideIndex.set(`${svc.id}:${i}:${dir}`, idx);
        }
      }
    }
    this.stateCount = stationCount + this.rideStates.length;
    this.trees = new Map();
  }

  /** Index of the ride state after the passenger rides from index i in direction dir. */
  nextIndex(svc, i, dir) {
    const m = svc.stations.length;
    if (svc.circular) return (i + dir + m) % m;
    const j = i + dir;
    return j >= 0 && j < m ? j : -1;
  }

  neighbours(state, out) {
    out.length = 0;
    if (state < this.stationCount) {
      // Board any served line/direction that has a next station from here.
      for (let si = 0; si < this.services.length; si++) {
        const svc = this.services[si];
        const i = svc.stations.indexOf(state);
        if (i < 0) continue;
        for (const dir of [1, -1]) {
          if (!svc.dirs.includes(dir)) continue;
          if (this.nextIndex(svc, i, dir) < 0) continue;
          out.push(this.rideIndex.get(`${svc.id}:${i}:${dir}`), 1);
        }
      }
      return out;
    }
    const rs = this.rideStates[state - this.stationCount];
    const svc = this.services[rs.service];
    const j = this.nextIndex(svc, rs.i, rs.dir);
    if (j >= 0) out.push(this.rideIndex.get(`${svc.id}:${j}:${rs.dir}`), HOP_WEIGHT);
    else if (svc.dirs.includes(-rs.dir)) out.push(this.rideIndex.get(`${svc.id}:${rs.i}:${-rs.dir}`), 0);
    out.push(rs.station, 0); // alight
    return out;
  }

  /** Dijkstra tree from a start state (cached). */
  tree(start) {
    let t = this.trees.get(start);
    if (t) return t;
    const n = this.stateCount;
    const distArr = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    distArr[start] = 0;
    const heap = new MinHeap();
    heap.push(0, start);
    const nb = [];
    while (heap.size > 0) {
      const [d, u] = heap.pop();
      if (d > distArr[u]) continue;
      this.neighbours(u, nb);
      for (let k = 0; k < nb.length; k += 2) {
        const v = nb[k], nd = d + nb[k + 1];
        if (nd < distArr[v]) {
          distArr[v] = nd;
          prev[v] = u;
          heap.push(nd, v);
        }
      }
    }
    t = { dist: distArr, prev };
    this.trees.set(start, t);
    return t;
  }

  pathStates(start, dest) {
    const t = this.tree(start);
    if (!Number.isFinite(t.dist[dest])) return null;
    const path = [];
    for (let s = dest; s !== -1; s = t.prev[s]) {
      path.push(s);
      if (s === start) break;
    }
    path.reverse();
    return path;
  }

  /**
   * Route for a passenger waiting at `station`.
   * Returns { line, dir, alightAt, hops, legs } or null when unreachable.
   */
  routeFromStation(station, dest) {
    if (station < 0 || station >= this.stationCount || dest < 0 || dest >= this.stationCount || station === dest) return null;
    const path = this.pathStates(station, dest);
    if (!path || path.length < 2) return null;
    return this.describe(path, dest);
  }

  /**
   * Decision for a passenger riding `line` who is arriving at index i travelling in `dir`.
   * Returns { alightAt, hops } or null when the destination is unreachable from the train.
   */
  routeFromRide(line, i, dir, dest) {
    const start = this.rideIndex.get(`${line}:${i}:${dir}`);
    if (start === undefined) return null;
    const path = this.pathStates(start, dest);
    if (!path) return null;
    const info = this.describe(path, dest);
    return info;
  }

  describe(path, dest) {
    const legs = [];
    let current = null;
    let hops = 0;
    for (let k = 0; k < path.length; k++) {
      const s = path[k];
      if (s < this.stationCount) {
        if (current) { current.alightAt = s; legs.push(current); current = null; }
        continue;
      }
      const rs = this.rideStates[s - this.stationCount];
      if (!current) current = { line: rs.line, dir: rs.dir, boardAt: rs.station, alightAt: -1 };
      if (k > 0 && path[k - 1] >= this.stationCount) {
        const prs = this.rideStates[path[k - 1] - this.stationCount];
        if (prs.i !== rs.i) hops++;
      }
    }
    if (current) { current.alightAt = dest; legs.push(current); }
    const first = legs[0];
    return { line: first ? first.line : -1, dir: first ? first.dir : 0, alightAt: first ? first.alightAt : dest, hops, legs };
  }
}

class MinHeap {
  constructor() { this.keys = []; this.vals = []; }
  get size() { return this.keys.length; }
  less(i, j) {
    return this.keys[i] < this.keys[j] || (this.keys[i] === this.keys[j] && this.vals[i] < this.vals[j]);
  }
  swap(i, j) {
    [this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
    [this.vals[i], this.vals[j]] = [this.vals[j], this.vals[i]];
  }
  push(key, val) {
    this.keys.push(key); this.vals.push(val);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p); i = p;
    }
  }
  pop() {
    const top = [this.keys[0], this.vals[0]];
    const lk = this.keys.pop(), lv = this.vals.pop();
    if (this.keys.length > 0) {
      this.keys[0] = lk; this.vals[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.keys.length && this.less(l, m)) m = l;
        if (r < this.keys.length && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
}
