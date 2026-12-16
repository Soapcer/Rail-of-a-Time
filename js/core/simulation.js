/**
 * Railway simulation (one competitor).
 *
 * A Simulation owns the complete mutable state of ONE competitor's railway:
 * stations' queues, passengers, lines, trains, inventory, statistics and the
 * overcrowding timers. External events (station spawns, passenger arrivals)
 * are read from an event source shared with the other competitor.
 *
 * The simulation is pure logic: no DOM, no rendering, no wall-clock time. It
 * advances with `step(dt)`; the live game always uses a fixed dt so rendering
 * frame rate can never influence outcomes. Train motion within a step is
 * handled with a time-budget loop, so arrivals and boarding are resolved
 * exactly within the step.
 *
 * All network modifications (by the human UI or by the AI) go through the same
 * editing API: createLine, setLineStations, deleteLine, placeTrain,
 * removeTrain, addCarriage, placeHub. These apply the safe-editing rules:
 * trains never teleport, onboard passengers are preserved, routes and queues
 * are recalculated, and passengers keep their identity and deadlines.
 */

import { Router } from './routing.js';
import { pointAlong, polylineMetrics, closestOnPolyline } from './geometry.js';
import { REWARD_TRAIN_TYPE } from '../config.js';

const UNASSIGNED = 'U';

export class Simulation {
  /**
   * @param {Environment} env immutable context (config, difficulty, terrain, edge cache)
   * @param {{stations:Array, passengers:Array}} eventSource shared external events (time ordered)
   * @param {object} options
   */
  constructor(env, eventSource, options = {}) {
    this.env = env;
    this.config = env.config;
    this.events = eventSource;
    this.options = {
      label: 'sim',
      failureEnabled: true,
      rewardsEnabled: true,
      recordHistory: true,
      visualEvents: true,
      ...options,
    };
    const res = this.config.resources;
    this.time = 0;
    this.stationCursor = 0;
    this.passengerCursor = 0;
    this.stations = [];
    this.passengers = new Map();
    this.lines = new Array(res.maxLineSlots).fill(null);
    this.trains = [];
    this.nextTrainId = 1;
    this.nextLineUid = 1;
    this.inventory = {
      lineSlots: res.initialLineSlots,
      trains: { ...res.initialTrains },
      carriages: res.initialCarriages,
      hubs: res.initialHubs,
    };
    this.stats = {
      generated: 0,
      delivered: 0,
      onTime: 0,
      lateDelivered: 0,
      missed: 0,
      deliveryPoints: 0,
      latePenaltyPoints: 0,
      transfers: 0,
      waitingSeconds: 0,
      constructionSegments: 0,
      lineEdits: 0,
    };
    this.infrastructure = { cost: 0, river: 0, mountain: 0, edges: [] };
    this.milestoneIndex = 0;
    this.pendingRewards = [];
    this.rewardsTaken = [];
    this.networkVersion = 0;
    this.routesDirty = true;
    this.router = null;
    this.routerVersion = -1;
    this.failed = false;
    this.failure = null;
    this.visualEvents = [];
    this.history = [];
    this.nextHistoryTime = 0;
  }

  /* ---------------------------------------------------------------------- */
  /* Derived values                                                          */
  /* ---------------------------------------------------------------------- */

  get score() {
    return Math.round(this.stats.deliveryPoints - this.stats.latePenaltyPoints
      - this.config.scoring.infrastructureWeight * this.infrastructure.cost);
  }

  scoreBreakdown() {
    const w = this.config.scoring.infrastructureWeight;
    return {
      deliveryPoints: this.stats.deliveryPoints,
      latePenalty: this.stats.latePenaltyPoints,
      infrastructurePenalty: w * this.infrastructure.cost,
      total: this.score,
    };
  }

  stationCapacity(station) {
    return station.hub ? this.config.stations.hubCapacity : this.config.stations.capacity;
  }

  trainCapacity(train) {
    const t = this.config.trains;
    return t.types[train.type].capacity + train.carriages * t.carriageCapacity;
  }

  trainSpeed(train) {
    const t = this.config.trains;
    const raw = t.baseSpeed * t.types[train.type].relativeSpeed * Math.pow(t.carriageSpeedMultiplier, train.carriages);
    return Math.max(raw, t.baseSpeed * t.minSpeedFraction);
  }

  activeLines() {
    return this.lines.filter((l) => l !== null);
  }

  freeLineSlot() {
    const used = this.activeLines().length;
    if (used >= this.inventory.lineSlots) return -1;
    for (let i = 0; i < this.lines.length; i++) if (!this.lines[i]) return i;
    return -1;
  }

  trainsOnLine(lineId) {
    const line = this.lines[lineId];
    if (!line) return [];
    return this.trains.filter((t) => t.lineUid === line.uid && t.lineId === lineId);
  }

  /** Trains that currently provide service (assigned, not being removed). */
  servingTrains(line) {
    return this.trains.filter((t) => t.lineUid === line.uid && t.lineId === line.id && !t.removing && !t.detached);
  }

  waitingCount() {
    let n = 0;
    for (const s of this.stations) n += s.waiting.length;
    return n;
  }

  onboardCount() {
    let n = 0;
    for (const t of this.trains) n += t.passengers.length;
    return n;
  }

  connectedStationCount() {
    const set = new Set();
    for (const l of this.activeLines()) for (const s of l.stations) set.add(s);
    return set.size;
  }

  ownedTrainCount() {
    const inv = this.inventory.trains;
    return this.trains.length + inv.standard + inv.carriage + inv.shinkansen;
  }

  /* ---------------------------------------------------------------------- */
  /* Simulation step                                                         */
  /* ---------------------------------------------------------------------- */

  step(dt) {
    if (this.failed) return;
    const tNew = this.time + dt;
    this.consumeEvents(tNew);
    if (this.routesDirty) this.refreshRoutes();

    // Deadlines: each passenger becomes late exactly once.
    for (const p of this.passengers.values()) {
      if (!p.late && tNew >= p.deadline) {
        p.late = true;
        this.stats.missed++;
        this.stats.latePenaltyPoints += this.config.scoring.latePenalty;
      }
    }

    this.updateSpacing();
    for (let i = 0; i < this.trains.length; i++) {
      const train = this.trains[i];
      this.advanceTrain(train, dt, tNew);
    }
    // Trains that returned to the depot during the step.
    if (this.trains.some((t) => t.returned)) this.trains = this.trains.filter((t) => !t.returned);
    if (this.routesDirty) this.refreshRoutes();

    this.time = tNew;
    this.updateOvercrowding(dt);
    this.stats.waitingSeconds += this.waitingCount() * dt;
    this.checkMilestones();
    if (this.options.recordHistory && this.time >= this.nextHistoryTime) {
      this.history.push({ t: Math.round(this.time), score: this.score, delivered: this.stats.delivered, waiting: this.waitingCount() });
      this.nextHistoryTime += this.config.simulation.historyInterval;
    }
  }

  consumeEvents(tNew) {
    const ev = this.events;
    while (this.stationCursor < ev.stations.length && ev.stations[this.stationCursor].spawnTime <= tNew) {
      this.addStation(ev.stations[this.stationCursor++]);
    }
    while (this.passengerCursor < ev.passengers.length && ev.passengers[this.passengerCursor].time <= tNew) {
      this.addPassenger(ev.passengers[this.passengerCursor++]);
    }
  }

  addStation(data) {
    const station = {
      id: data.id, name: data.name, x: data.x, y: data.y, color: data.color, spawnTime: data.spawnTime,
      prefix: data.prefix, suffix: data.suffix,
      hub: false, waiting: [], crowdTimer: 0, lines: [],
      spawned: 0, delivered: 0, destinationCount: 0, peakWaiting: 0,
    };
    this.stations[data.id] = station;
    if (this.options.visualEvents) this.visualEvents.push({ type: 'station', station: data.id, time: data.spawnTime });
  }

  addPassenger(ev) {
    const origin = this.stations[ev.origin];
    const p = {
      id: ev.id, origin: ev.origin, dest: ev.destination, spawnTime: ev.time, distance: ev.distance,
      deadline: ev.deadline, late: false, stationId: ev.origin, trainId: -1,
      queue: UNASSIGNED, legLine: -1, legDir: 0, alightAt: -1, routeHops: -1,
      animStart: -1, animFromX: 0, animFromY: 0, arrivedAt: ev.time,
    };
    this.passengers.set(p.id, p);
    origin.waiting.push(p);
    origin.spawned++;
    if (this.stations[ev.destination]) this.stations[ev.destination].destinationCount++;
    this.stats.generated++;
    this.assignRoute(p);
  }

  /* ---------------------------------------------------------------------- */
  /* Routing                                                                 */
  /* ---------------------------------------------------------------------- */

  getRouter() {
    if (this.router && this.routerVersion === this.networkVersion && this.router.stationCount === this.stations.length) {
      return this.router;
    }
    const services = [];
    for (const line of this.activeLines()) {
      const trains = this.servingTrains(line);
      if (trains.length === 0) continue;
      let dirs;
      if (line.circular) {
        dirs = [];
        if (trains.some((t) => t.dir === 1)) dirs.push(1);
        if (trains.some((t) => t.dir === -1)) dirs.push(-1);
      } else dirs = [1, -1];
      services.push({ id: line.id, stations: line.stations, circular: line.circular, dirs });
    }
    this.router = new Router(services, this.stations.length);
    this.routerVersion = this.networkVersion;
    return this.router;
  }

  markNetworkChanged() {
    this.networkVersion++;
    this.routesDirty = true;
  }

  assignRoute(p) {
    const route = this.getRouter().routeFromStation(p.stationId, p.dest);
    if (route) {
      p.queue = `${route.line}:${route.dir}`;
      p.legLine = route.line;
      p.legDir = route.dir;
      p.alightAt = route.alightAt;
      p.routeHops = route.hops;
    } else {
      p.queue = UNASSIGNED;
      p.legLine = -1;
      p.legDir = 0;
      p.alightAt = -1;
      p.routeHops = -1;
    }
  }

  /** Recalculates queue assignments of all waiting passengers (same station: no teleporting). */
  refreshRoutes() {
    this.routesDirty = false;
    for (const s of this.stations) for (const p of s.waiting) this.assignRoute(p);
  }

  /** Full planned route of a passenger (used by the inspector UI). */
  describeRoute(p) {
    const router = this.getRouter();
    if (p.trainId >= 0) {
      const train = this.trains.find((t) => t.id === p.trainId);
      if (!train || train.detached || train.state !== 'move' || train.transit) return null;
      const line = this.lines[train.lineId];
      const m = line.stations.length;
      const nextIdx = train.dir === 1 ? (train.seg + 1) % m : train.seg;
      return router.routeFromRide(line.id, nextIdx, train.dir, p.dest);
    }
    return router.routeFromStation(p.stationId, p.dest);
  }

  /* ---------------------------------------------------------------------- */
  /* Trains                                                                  */
  /* ---------------------------------------------------------------------- */

  segmentGeometry(line, seg) {
    const m = line.stations.length;
    const a = this.stations[line.stations[seg]];
    const b = this.stations[line.stations[(seg + 1) % m]];
    const edge = this.env.edgeGeometry(a, b);
    return { edge, flip: edge.a !== a.id, length: edge.length };
  }

  /** Position on a line segment (pos measured from line.stations[seg]). */
  pointOnSegment(line, seg, pos) {
    const g = this.segmentGeometry(line, seg);
    const d = g.flip ? g.length - pos : pos;
    const pt = pointAlong(g.edge.points, g.edge.cumulative, d);
    if (g.flip) pt.angle += Math.PI;
    return pt;
  }

  /** World pose of a train for rendering / UI hit tests. */
  trainPose(train) {
    if (train.transit) {
      const tr = train.transit;
      return pointAlong(tr.points, tr.cumulative, tr.pos);
    }
    if (train.state === 'dwell' || train.detached) {
      const s = this.stations[train.atStation];
      return { x: s.x, y: s.y, angle: train.angle ?? 0 };
    }
    const line = this.lines[train.lineId];
    const pt = this.pointOnSegment(line, train.seg, train.pos);
    if (train.dir === -1) pt.angle += Math.PI;
    return pt;
  }

  advanceTrain(train, dt, now) {
    let remaining = dt;
    for (let guard = 0; remaining > 1e-9 && guard < 24 && !train.returned; guard++) {
      if (train.state === 'dwell') remaining = this.processDwell(train, remaining, now);
      else if (train.transit) remaining = this.moveTransit(train, remaining, now);
      else remaining = this.moveOnLine(train, remaining, now);
    }
  }

  rampFactor(fromStart, toEnd) {
    const t = this.config.trains;
    const d = Math.min(fromStart, toEnd);
    return t.rampMinFactor + (1 - t.rampMinFactor) * Math.min(1, d / t.rampDistance);
  }

  moveOnLine(train, remaining, now) {
    const line = this.lines[train.lineId];
    const g = this.segmentGeometry(line, train.seg);
    const end = train.dir === 1 ? g.length : 0;
    const toEnd = Math.abs(end - train.pos);
    const fromStart = g.length - toEnd;
    const v = this.trainSpeed(train) * train.spacingFactor * this.rampFactor(fromStart, toEnd);
    const stepDist = v * remaining;
    if (stepDist >= toEnd) {
      const used = toEnd / v;
      train.pos = end;
      const m = line.stations.length;
      const arriveIdx = train.dir === 1 ? (train.seg + 1) % m : train.seg;
      this.arriveAtLineStation(train, line, arriveIdx, now);
      return Math.max(0, remaining - used);
    }
    train.pos += train.dir * stepDist;
    return 0;
  }

  moveTransit(train, remaining, now) {
    const tr = train.transit;
    const toEnd = tr.length - tr.pos;
    const v = this.trainSpeed(train) * this.rampFactor(tr.pos, toEnd);
    const stepDist = v * remaining;
    if (stepDist >= toEnd) {
      const used = toEnd / v;
      tr.pos = tr.length;
      this.finishTransit(train, now);
      return Math.max(0, remaining - used);
    }
    tr.pos += stepDist;
    return 0;
  }

  /** Common dwell set-up. `unloadAll` forces every onboard passenger off. */
  beginDwell(train, stationId, unloadAll, now) {
    const station = this.stations[stationId];
    train.state = 'dwell';
    train.atStation = stationId;
    train.dwell = { elapsed: 0, busy: 0, unloadQueue: [], unloadAll };
    const router = this.getRouter();
    for (const p of train.passengers) {
      let off = unloadAll || p.dest === stationId;
      if (!off) {
        if (train.detached || train.removing) off = true;
        else {
          const r = router.routeFromRide(train.lineId, train.atIndex, train.arrivalDir, p.dest);
          off = !r || r.alightAt === stationId;
          if (r) p.alightAt = r.alightAt;
        }
      }
      if (off) train.dwell.unloadQueue.push(p);
    }
    void station;
    void now;
  }

  arriveAtLineStation(train, line, index, now) {
    train.atIndex = index;
    train.arrivalDir = train.dir;
    // Open lines: reverse at the terminals.
    if (!line.circular) {
      if (index === line.stations.length - 1) train.dir = -1;
      else if (index === 0) train.dir = 1;
    }
    this.beginDwell(train, line.stations[index], false, now);
  }

  finishTransit(train, now) {
    const tr = train.transit;
    train.transit = null;
    const line = this.lines[train.lineId];
    const lineValid = line && line.uid === train.lineUid;
    const index = lineValid ? line.stations.indexOf(tr.toStation) : -1;
    if (lineValid && !train.removing && index >= 0) {
      // Rejoin the line at this station.
      train.detached = false;
      const m = line.stations.length;
      let dir = train.dir;
      if (!line.circular) {
        if (index === m - 1) dir = -1;
        else if (index === 0) dir = 1;
      }
      train.atIndex = index;
      train.arrivalDir = dir;
      train.dir = dir;
      this.markNetworkChanged();
      this.beginDwell(train, tr.toStation, false, now);
      return;
    }
    // Station is not (or no longer) on the train's line: unload everyone here.
    train.detached = true;
    train.atIndex = -1;
    train.followUp = { fromStation: tr.fromStation, points: tr.points };
    this.beginDwell(train, tr.toStation, true, now);
  }

  processDwell(train, remaining, now) {
    const d = train.dwell;
    const cfgT = this.config.trains;
    const station = this.stations[train.atStation];
    while (remaining > 1e-9) {
      if (d.busy > 0) {
        const use = Math.min(remaining, d.busy);
        d.busy -= use; d.elapsed += use; remaining -= use;
        continue;
      }
      if (d.unloadQueue.length > 0) {
        const p = d.unloadQueue.shift();
        this.unloadPassenger(train, p, station, now);
        d.busy = cfgT.boardSeconds;
        continue;
      }
      if (train.removing || train.detached) {
        this.afterForcedUnload(train, now);
        return remaining;
      }
      if (d.elapsed < cfgT.maxDwell && train.passengers.length < this.trainCapacity(train)) {
        const key = `${train.lineId}:${train.dir}`;
        const idx = station.waiting.findIndex((p) => p.queue === key);
        if (idx >= 0) {
          const p = station.waiting[idx];
          station.waiting.splice(idx, 1);
          this.boardPassenger(train, p, station, now);
          d.busy = cfgT.boardSeconds;
          continue;
        }
      }
      if (d.elapsed < cfgT.minDwell) {
        const use = Math.min(remaining, cfgT.minDwell - d.elapsed);
        d.elapsed += use; remaining -= use;
        continue;
      }
      this.depart(train);
      return remaining;
    }
    return 0;
  }

  unloadPassenger(train, p, station, now) {
    const pose = this.trainPose(train);
    const i = train.passengers.indexOf(p);
    if (i >= 0) train.passengers.splice(i, 1);
    p.trainId = -1;
    if (p.dest === station.id) {
      this.deliver(p, station, now, pose);
      return;
    }
    p.stationId = station.id;
    p.arrivedAt = now;
    p.animStart = now;
    p.animFromX = pose.x; p.animFromY = pose.y;
    station.waiting.push(p);
    this.stats.transfers++;
    this.assignRoute(p);
  }

  boardPassenger(train, p, station, now) {
    p.stationId = -1;
    p.trainId = train.id;
    p.animStart = now;
    p.animFromX = station.x; p.animFromY = station.y;
    train.passengers.push(p);
  }

  deliver(p, station, now, pose) {
    this.passengers.delete(p.id);
    station.delivered++;
    this.stats.delivered++;
    let points = 0;
    if (!p.late && now <= p.deadline) {
      const s = this.config.scoring;
      points = Math.round(s.baseDelivery + (s.distanceMultiplier * p.distance) / s.referenceDistance);
      this.stats.onTime++;
      this.stats.deliveryPoints += points;
    } else {
      this.stats.lateDelivered++;
    }
    if (this.options.visualEvents) {
      this.visualEvents.push({ type: 'deliver', station: station.id, color: this.stations[p.dest].color, late: points === 0,
        points, x: pose ? pose.x : station.x, y: pose ? pose.y : station.y, time: now });
    }
  }

  depart(train) {
    const line = this.lines[train.lineId];
    const m = line.stations.length;
    const k = train.atIndex;
    train.state = 'move';
    train.dwell = null;
    if (train.dir === 1) {
      train.seg = line.circular ? k % m : Math.min(k, m - 2);
      train.pos = 0;
    } else {
      train.seg = line.circular ? (k - 1 + m) % m : Math.max(0, k - 1);
      train.pos = this.segmentGeometry(line, train.seg).length;
    }
  }

  /** After a forced unload (train removed, detached or its line deleted). */
  afterForcedUnload(train, now) {
    const line = this.lines[train.lineId];
    const lineValid = line && line.uid === train.lineUid;
    if (!train.removing && lineValid && train.followUp) {
      const from = train.followUp.fromStation;
      if (line.stations.includes(from)) {
        // Travel back along the physical track the train came from, then rejoin.
        const points = train.followUp.points.slice().reverse();
        const { cumulative, length } = polylineMetrics(points);
        train.followUp = null;
        train.state = 'move';
        train.dwell = null;
        train.transit = { points, cumulative, length, pos: 0, toStation: from, fromStation: train.atStation };
        return;
      }
    }
    if (!train.removing && lineValid && !train.followUp) {
      // Detached at a removed station: return along an old neighbouring track if possible.
      const target = this.nearestLineNeighbour(train, line);
      if (target) {
        train.state = 'move';
        train.dwell = null;
        train.transit = target;
        return;
      }
    }
    this.returnToDepot(train, now);
  }

  nearestLineNeighbour(train, line) {
    const options = train.oldNeighbours || [];
    for (const sid of options) {
      if (!line.stations.includes(sid)) continue;
      const edge = this.env.edgeGeometry(this.stations[train.atStation], this.stations[sid]);
      const points = edge.a === train.atStation ? edge.points.slice() : edge.points.slice().reverse();
      const { cumulative, length } = polylineMetrics(points);
      return { points, cumulative, length, pos: 0, toStation: sid, fromStation: train.atStation };
    }
    return null;
  }

  returnToDepot(train, now) {
    this.inventory.trains[train.type]++;
    this.inventory.carriages += train.carriages;
    train.returned = true;
    train.state = 'depot';
    if (this.options.visualEvents) this.visualEvents.push({ type: 'depot', train: train.id, time: now });
    this.markNetworkChanged();
  }

  /* ---------------------------------------------------------------------- */
  /* Automatic train spacing                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Trains on the same line (and, for loops, the same direction) are compared
   * by their progress along the complete service cycle (forward + return for
   * open lines). A train whose gap to the train ahead is below the threshold is
   * temporarily slowed; trains are never stopped, teleported or prevented from
   * boarding.
   */
  updateSpacing() {
    const sp = this.config.spacing;
    for (const t of this.trains) t.spacingFactor = 1;
    for (const line of this.activeLines()) {
      const trains = this.servingTrains(line).filter((t) => !t.transit);
      if (trains.length < 2) continue;
      const cum = line.cumulative;
      const L = line.length;
      const groups = line.circular ? [trains.filter((t) => t.dir === 1), trains.filter((t) => t.dir === -1)] : [trains];
      for (const group of groups) {
        if (group.length < 2) continue;
        const cycle = line.circular ? L : 2 * L;
        const progress = group.map((t) => {
          let x;
          if (t.state === 'dwell') x = cum[t.atIndex];
          else x = cum[t.seg] + t.pos;
          let c;
          if (line.circular) c = t.dir === 1 ? x : (L - x + L) % L;
          else c = t.dir === 1 ? x : 2 * L - x;
          return { t, c };
        });
        progress.sort((a, b) => a.c - b.c || a.t.id - b.t.id);
        const ideal = cycle / group.length;
        for (let i = 0; i < progress.length; i++) {
          const ahead = progress[(i + 1) % progress.length];
          let gap = ahead.c - progress[i].c;
          if (gap < 0 || (gap === 0 && i === progress.length - 1)) gap += cycle;
          const threshold = sp.gapThreshold * ideal;
          if (gap < threshold) progress[i].t.spacingFactor = Math.max(sp.minFactor, gap / threshold);
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Overcrowding, milestones                                                */
  /* ---------------------------------------------------------------------- */

  updateOvercrowding(dt) {
    const grace = this.env.graceSeconds();
    const recovery = this.config.overcrowding.recoveryRate;
    for (const s of this.stations) {
      const n = s.waiting.length;
      if (n > s.peakWaiting) s.peakWaiting = n;
      if (n > this.stationCapacity(s)) {
        s.crowdTimer += dt;
        if (s.crowdTimer >= grace && this.options.failureEnabled && !this.failed) {
          s.crowdTimer = grace;
          this.failed = true;
          this.failure = { stationId: s.id, stationName: s.name, time: this.time, reason: 'overcrowding' };
          if (this.options.visualEvents) this.visualEvents.push({ type: 'failure', station: s.id, time: this.time });
        } else if (!this.options.failureEnabled && s.crowdTimer > grace) {
          s.crowdTimer = grace;
        }
      } else if (s.crowdTimer > 0) {
        s.crowdTimer = Math.max(0, s.crowdTimer - dt * recovery);
      }
    }
  }

  checkMilestones() {
    if (!this.options.rewardsEnabled) return;
    while (this.stats.delivered >= this.milestoneThreshold(this.milestoneIndex)) {
      this.pendingRewards.push(this.milestoneIndex);
      this.milestoneIndex++;
    }
  }

  milestoneThreshold(index) {
    const m = this.config.milestones;
    if (index < m.thresholds.length) return m.thresholds[index];
    let value = m.thresholds[m.thresholds.length - 1];
    for (let k = 0; k <= index - m.thresholds.length; k++) value += m.extraStep + m.extraStepGrowth * k;
    return value;
  }

  /** Whether a reward card can currently be applied by this competitor. */
  rewardUsable(card) {
    if (card === 'line') return this.inventory.lineSlots < this.config.resources.maxLineSlots;
    return true;
  }

  applyReward(milestoneIndex, card, offer) {
    const idx = this.pendingRewards.indexOf(milestoneIndex);
    if (idx < 0) return { ok: false, reason: 'Milestone not pending' };
    if (offer && !offer.includes(card)) return { ok: false, reason: 'Card not offered' };
    if (!this.rewardUsable(card)) return { ok: false, reason: 'Card cannot be used' };
    const inv = this.inventory;
    if (REWARD_TRAIN_TYPE[card]) inv.trains[REWARD_TRAIN_TYPE[card]]++;
    else if (card === 'carriage') inv.carriages++;
    else if (card === 'line') inv.lineSlots++;
    else if (card === 'hub') inv.hubs++;
    else return { ok: false, reason: 'Unknown card' };
    this.pendingRewards.splice(idx, 1);
    this.rewardsTaken.push({ milestone: milestoneIndex, card, time: this.time });
    return { ok: true };
  }

  /* ---------------------------------------------------------------------- */
  /* Editing API (shared by the human UI and the AI)                         */
  /* ---------------------------------------------------------------------- */

  validateLine(stationIds, circular) {
    if (!Array.isArray(stationIds)) return { ok: false, reason: 'Invalid station list' };
    if (stationIds.length < 2) return { ok: false, reason: 'A line needs at least two stations' };
    const seen = new Set();
    for (const id of stationIds) {
      if (!Number.isInteger(id) || !this.stations[id]) return { ok: false, reason: 'Unknown station' };
      if (seen.has(id)) return { ok: false, reason: 'A line cannot visit a station twice (no branching)' };
      seen.add(id);
    }
    if (circular && stationIds.length < 3) return { ok: false, reason: 'A loop needs at least three stations' };
    return { ok: true };
  }

  rebuildLineGeometry(line) {
    const m = line.stations.length;
    const segCount = line.circular ? m : m - 1;
    line.cumulative = [0];
    for (let i = 0; i < segCount; i++) {
      line.cumulative.push(line.cumulative[i] + this.segmentGeometry(line, i).length);
    }
    line.length = line.cumulative[segCount];
  }

  lineEdgeKeys(line) {
    const keys = [];
    const m = line.stations.length;
    const segCount = line.circular ? m : m - 1;
    for (let i = 0; i < segCount; i++) {
      const a = line.stations[i], b = line.stations[(i + 1) % m];
      keys.push(a < b ? `${a}-${b}` : `${b}-${a}`);
    }
    return keys;
  }

  /** Active-network Infrastructure Cost: every physical connection is charged once. */
  recomputeInfrastructure() {
    const edges = new Map();
    for (const line of this.activeLines()) {
      const m = line.stations.length;
      const segCount = line.circular ? m : m - 1;
      for (let i = 0; i < segCount; i++) {
        const g = this.segmentGeometry(line, i).edge;
        edges.set(g.key, g);
      }
    }
    let cost = 0, river = 0, mountain = 0;
    for (const e of edges.values()) {
      cost += e.cost;
      for (const c of e.crossings) {
        if (c.type === 'river') river += c.count;
        else mountain += c.count;
      }
    }
    this.infrastructure = { cost, river, mountain, edges: [...edges.keys()] };
  }

  recomputeMemberships() {
    for (const s of this.stations) s.lines = [];
    for (const line of this.activeLines()) for (const id of line.stations) this.stations[id].lines.push(line.id);
  }

  afterNetworkEdit() {
    this.recomputeInfrastructure();
    this.recomputeMemberships();
    this.markNetworkChanged();
    this.stats.lineEdits++;
  }

  createLine(stationIds, circular = false, slot = null) {
    const v = this.validateLine(stationIds, circular);
    if (!v.ok) return { ok: false, reason: v.reason };
    let id = slot;
    if (id === null || id === undefined) id = this.freeLineSlot();
    else if (this.lines[id] || this.activeLines().length >= this.inventory.lineSlots) id = -1;
    if (id < 0 || id >= this.lines.length) return { ok: false, reason: 'No railway line available' };
    const line = {
      id, uid: this.nextLineUid++, color: this.config.lineColors[id].hex,
      stations: stationIds.slice(), circular: !!circular, cumulative: [0], length: 0,
    };
    this.lines[id] = line;
    this.rebuildLineGeometry(line);
    this.stats.constructionSegments += this.lineEdgeKeys(line).length;
    this.afterNetworkEdit();
    return { ok: true, lineId: id };
  }

  /**
   * Replaces a line's station sequence while trains operate.
   * Trains on segments that still exist keep moving seamlessly; trains on
   * removed segments finish travelling along the old physical track to the
   * next station (never teleporting) and either rejoin the line or unload and
   * return to the depot.
   */
  setLineStations(lineId, stationIds, circular) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    const v = this.validateLine(stationIds, circular);
    if (!v.ok) return { ok: false, reason: v.reason };
    const oldStations = line.stations.slice();
    const oldCircular = line.circular;
    const oldKeys = new Set(this.lineEdgeKeys(line));
    // Capture train geometry on the OLD line before changing it.
    const trains = this.trainsOnLine(lineId);
    const captured = trains.map((t) => this.captureTrainPlacement(t, line));
    line.stations = stationIds.slice();
    line.circular = !!circular;
    this.rebuildLineGeometry(line);
    for (const k of this.lineEdgeKeys(line)) if (!oldKeys.has(k)) this.stats.constructionSegments++;
    for (let i = 0; i < trains.length; i++) this.remapTrain(trains[i], line, captured[i], oldStations, oldCircular);
    this.afterNetworkEdit();
    return { ok: true };
  }

  captureTrainPlacement(train, line) {
    if (train.transit || train.detached) return { kind: 'transit' };
    const m = line.stations.length;
    if (train.state === 'dwell') {
      const k = train.atIndex;
      const nextIdx = line.circular ? (k + train.dir + m) % m : k + train.dir;
      return { kind: 'dwell', station: line.stations[k], next: line.stations[nextIdx] ?? -1,
        neighbours: [line.stations[nextIdx], line.stations[line.circular ? (k - train.dir + m) % m : k - train.dir]].filter((x) => x !== undefined) };
    }
    const a = line.stations[train.seg], b = line.stations[(train.seg + 1) % m];
    const g = this.segmentGeometry(line, train.seg);
    const origin = train.dir === 1 ? a : b;
    const target = train.dir === 1 ? b : a;
    const fromOrigin = train.dir === 1 ? train.pos : g.length - train.pos;
    return { kind: 'move', origin, target, fromOrigin, length: g.length };
  }

  remapTrain(train, line, cap, oldStations, oldCircular) {
    const m = line.stations.length;
    const adjacentForward = (i, j) => (line.circular ? (i + 1) % m === j : j === i + 1);
    if (cap.kind === 'transit') return; // decided on arrival
    if (cap.kind === 'move') {
      const io = line.stations.indexOf(cap.origin), it = line.stations.indexOf(cap.target);
      if (io >= 0 && it >= 0 && adjacentForward(io, it)) {
        train.seg = io; train.dir = 1; train.pos = cap.fromOrigin;
        return;
      }
      if (io >= 0 && it >= 0 && adjacentForward(it, io)) {
        train.seg = it; train.dir = -1;
        train.pos = this.segmentGeometry(line, it).length - cap.fromOrigin;
        return;
      }
      // Segment removed: continue along the old physical track to the target station.
      const edge = this.env.edgeGeometry(this.stations[cap.origin], this.stations[cap.target]);
      const points = edge.a === cap.origin ? edge.points.slice() : edge.points.slice().reverse();
      const { cumulative, length } = polylineMetrics(points);
      train.transit = { points, cumulative, length, pos: Math.min(cap.fromOrigin, length), toStation: cap.target, fromStation: cap.origin };
      train.state = 'move';
      train.detached = true;
      return;
    }
    // Dwelling train.
    const k = line.stations.indexOf(cap.station);
    if (k >= 0) {
      train.atIndex = k;
      const nIdx = line.stations.indexOf(cap.next);
      if (nIdx >= 0 && adjacentForward(k, nIdx)) train.dir = 1;
      else if (nIdx >= 0 && adjacentForward(nIdx, k)) train.dir = -1;
      if (!line.circular) {
        if (k === m - 1) train.dir = -1;
        else if (k === 0) train.dir = 1;
      }
      // Passengers already aboard re-evaluate their alighting station at this stop.
      return;
    }
    // The station was removed while the train stood there: unload everyone here,
    // then return along an old neighbouring track (or to the depot).
    train.detached = true;
    train.oldNeighbours = cap.neighbours;
    train.followUp = null;
    for (const p of train.passengers) if (!train.dwell.unloadQueue.includes(p)) train.dwell.unloadQueue.push(p);
    train.dwell.unloadAll = true;
  }

  deleteLine(lineId) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    const m = line.stations.length;
    for (const train of this.trainsOnLine(lineId)) {
      const cap = this.captureTrainPlacement(train, line);
      train.removing = true;
      if (cap.kind === 'move') {
        const edge = this.env.edgeGeometry(this.stations[cap.origin], this.stations[cap.target]);
        const points = edge.a === cap.origin ? edge.points.slice() : edge.points.slice().reverse();
        const { cumulative, length } = polylineMetrics(points);
        train.transit = { points, cumulative, length, pos: Math.min(cap.fromOrigin, length), toStation: cap.target, fromStation: cap.origin };
      } else if (cap.kind === 'dwell') {
        for (const p of train.passengers) if (!train.dwell.unloadQueue.includes(p)) train.dwell.unloadQueue.push(p);
        train.dwell.unloadAll = true;
      }
      train.detached = true;
      train.lineId = -1;
      train.lineUid = -1;
      void m;
    }
    this.lines[lineId] = null;
    this.afterNetworkEdit();
    return { ok: true };
  }

  placeTrain(type, lineId, seg = 0, pos = null, dir = null) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    if (!this.config.trains.types[type]) return { ok: false, reason: 'Unknown train type' };
    if ((this.inventory.trains[type] || 0) <= 0) return { ok: false, reason: 'No train of this type available' };
    const m = line.stations.length;
    const segCount = line.circular ? m : m - 1;
    const s = Math.max(0, Math.min(segCount - 1, seg | 0));
    const len = this.segmentGeometry(line, s).length;
    let d = dir;
    if (d !== 1 && d !== -1) {
      if (line.circular) {
        const existing = this.servingTrains(line);
        const plus = existing.filter((t) => t.dir === 1).length;
        const minus = existing.length - plus;
        d = plus <= minus ? 1 : -1;
      } else d = 1;
    }
    this.inventory.trains[type]--;
    const train = {
      id: this.nextTrainId++, type, carriages: 0, lineId, lineUid: line.uid, color: line.color,
      seg: s, pos: Math.max(0, Math.min(len, pos === null ? len / 2 : pos)), dir: d, arrivalDir: d,
      state: 'move', dwell: null, passengers: [], removing: false, detached: false, transit: null,
      followUp: null, oldNeighbours: null, atStation: -1, atIndex: -1, spacingFactor: 1, returned: false,
    };
    this.trains.push(train);
    this.markNetworkChanged();
    return { ok: true, trainId: train.id };
  }

  /** Train returns to the depot after unloading at the next station it reaches. */
  removeTrain(trainId) {
    const train = this.trains.find((t) => t.id === trainId);
    if (!train) return { ok: false, reason: 'Train not found' };
    if (train.removing) return { ok: true };
    train.removing = true;
    if (train.state === 'dwell') {
      for (const p of train.passengers) if (!train.dwell.unloadQueue.includes(p)) train.dwell.unloadQueue.push(p);
      train.dwell.unloadAll = true;
    }
    this.markNetworkChanged();
    return { ok: true };
  }

  addCarriage(trainId) {
    const train = this.trains.find((t) => t.id === trainId);
    const t = this.config.trains;
    if (!train || train.removing) return { ok: false, reason: 'Train not found' };
    if (this.inventory.carriages <= 0) return { ok: false, reason: 'No carriage available' };
    if (!t.types[train.type].acceptsCarriages) return { ok: false, reason: `${t.types[train.type].name} cannot take carriages` };
    if (train.carriages >= t.maxCarriagesPerTrain) return { ok: false, reason: 'Maximum carriages reached' };
    this.inventory.carriages--;
    train.carriages++;
    return { ok: true };
  }

  placeHub(stationId) {
    const s = this.stations[stationId];
    if (!s) return { ok: false, reason: 'Station not found' };
    if (s.hub) return { ok: false, reason: 'Station is already a hub' };
    if (this.inventory.hubs <= 0) return { ok: false, reason: 'No Interchange Hub available' };
    this.inventory.hubs--;
    s.hub = true;
    return { ok: true };
  }

  /* Convenience edits used by the UI ------------------------------------- */

  extendLine(lineId, atStart, stationId) {
    const line = this.lines[lineId];
    if (!line || line.circular) return { ok: false, reason: 'Cannot extend this line' };
    const list = line.stations.slice();
    const endStation = atStart ? list[0] : list[list.length - 1];
    const otherEnd = atStart ? list[list.length - 1] : list[0];
    if (stationId === otherEnd && list.length >= 3) return this.setLineStations(lineId, list, true);
    if (stationId === endStation) return { ok: false, reason: 'Same station' };
    if (atStart) list.unshift(stationId); else list.push(stationId);
    return this.setLineStations(lineId, list, false);
  }

  insertStation(lineId, segIndex, stationId) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    const list = line.stations.slice();
    list.splice(segIndex + 1, 0, stationId);
    return this.setLineStations(lineId, list, line.circular);
  }

  removeStationFromLine(lineId, stationId) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    const list = line.stations.filter((s) => s !== stationId);
    if (list.length === line.stations.length) return { ok: false, reason: 'Station is not on this line' };
    if (list.length < 2) return this.deleteLine(lineId);
    const circular = line.circular && list.length >= 3;
    return this.setLineStations(lineId, list, circular);
  }

  setCircular(lineId, circular) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    return this.setLineStations(lineId, line.stations, circular);
  }

  /** Moves a station one place earlier/later in its line (sequence rearrangement). */
  moveStationInLine(lineId, stationId, delta) {
    const line = this.lines[lineId];
    if (!line) return { ok: false, reason: 'Line does not exist' };
    const list = line.stations.slice();
    const i = list.indexOf(stationId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return { ok: false, reason: 'Cannot move further' };
    [list[i], list[j]] = [list[j], list[i]];
    return this.setLineStations(lineId, list, line.circular);
  }

  /** Locate the closest line segment to a world point (for dropping trains). */
  nearestSegment(point, maxDistance = Infinity) {
    let best = null;
    for (const line of this.activeLines()) {
      const m = line.stations.length;
      const segCount = line.circular ? m : m - 1;
      for (let i = 0; i < segCount; i++) {
        const g = this.segmentGeometry(line, i);
        const c = closestOnPolyline(g.edge.points, g.edge.cumulative, point);
        if (c.distance <= maxDistance && (!best || c.distance < best.distance)) {
          best = { lineId: line.id, seg: i, pos: g.flip ? g.length - c.along : c.along, distance: c.distance };
        }
      }
    }
    return best;
  }

  /* ---------------------------------------------------------------------- */
  /* Snapshots, cloning and invariants                                       */
  /* ---------------------------------------------------------------------- */

  toSnapshot() {
    const passengers = [];
    for (const p of this.passengers.values()) passengers.push({ ...p });
    return {
      time: this.time,
      stationCursor: this.stationCursor,
      passengerCursor: this.passengerCursor,
      stations: this.stations.map((s) => ({ ...s, waiting: s.waiting.map((p) => p.id), lines: s.lines.slice() })),
      passengers,
      lines: this.lines.map((l) => (l ? { ...l, stations: l.stations.slice(), cumulative: l.cumulative.slice() } : null)),
      trains: this.trains.map((t) => ({
        ...t,
        passengers: t.passengers.map((p) => p.id),
        dwell: t.dwell ? { ...t.dwell, unloadQueue: t.dwell.unloadQueue.map((p) => p.id) } : null,
        transit: t.transit ? { ...t.transit } : null,
        followUp: t.followUp ? { ...t.followUp } : null,
        oldNeighbours: t.oldNeighbours ? t.oldNeighbours.slice() : null,
      })),
      nextTrainId: this.nextTrainId,
      nextLineUid: this.nextLineUid,
      inventory: { ...this.inventory, trains: { ...this.inventory.trains } },
      stats: { ...this.stats },
      infrastructure: { ...this.infrastructure, edges: this.infrastructure.edges.slice() },
      milestoneIndex: this.milestoneIndex,
      pendingRewards: this.pendingRewards.slice(),
      rewardsTaken: this.rewardsTaken.map((r) => ({ ...r })),
      failed: this.failed,
      failure: this.failure ? { ...this.failure } : null,
    };
  }

  static fromSnapshot(env, snap, eventSource, options = {}) {
    const sim = new Simulation(env, eventSource, options);
    sim.time = snap.time;
    sim.stationCursor = snap.stationCursor;
    sim.passengerCursor = snap.passengerCursor;
    const pmap = new Map();
    for (const p of snap.passengers) pmap.set(p.id, { ...p });
    sim.passengers = pmap;
    sim.stations = snap.stations.map((s) => ({ ...s, waiting: s.waiting.map((id) => pmap.get(id)), lines: s.lines.slice() }));
    sim.lines = snap.lines.map((l) => (l ? { ...l, stations: l.stations.slice(), cumulative: l.cumulative.slice() } : null));
    sim.trains = snap.trains.map((t) => ({
      ...t,
      passengers: t.passengers.map((id) => pmap.get(id)),
      dwell: t.dwell ? { ...t.dwell, unloadQueue: t.dwell.unloadQueue.map((id) => pmap.get(id)) } : null,
      transit: t.transit ? { ...t.transit } : null,
      followUp: t.followUp ? { ...t.followUp } : null,
      oldNeighbours: t.oldNeighbours ? t.oldNeighbours.slice() : null,
    }));
    sim.nextTrainId = snap.nextTrainId;
    sim.nextLineUid = snap.nextLineUid;
    sim.inventory = { ...snap.inventory, trains: { ...snap.inventory.trains } };
    sim.stats = { ...snap.stats };
    sim.infrastructure = { ...snap.infrastructure, edges: snap.infrastructure.edges.slice() };
    sim.milestoneIndex = snap.milestoneIndex;
    sim.pendingRewards = snap.pendingRewards.slice();
    sim.rewardsTaken = snap.rewardsTaken.map((r) => ({ ...r }));
    sim.failed = snap.failed;
    sim.failure = snap.failure ? { ...snap.failure } : null;
    sim.routesDirty = true;
    return sim;
  }

  /** Independent deep copy (shares only the immutable environment). */
  clone(eventSource = this.events, options = {}) {
    return Simulation.fromSnapshot(this.env, this.toSnapshot(), eventSource, { ...this.options, ...options });
  }

  /**
   * Passenger conservation and location invariants. Returns a list of
   * violation messages (empty when the state is consistent).
   *   generated = waiting + onboard + delivered
   *   every active passenger is in exactly one place, consistent with its fields.
   */
  checkInvariants() {
    const problems = [];
    const seen = new Map();
    for (const s of this.stations) {
      for (const p of s.waiting) {
        if (seen.has(p.id)) problems.push(`Passenger ${p.id} duplicated`);
        seen.set(p.id, `station ${s.id}`);
        if (p.stationId !== s.id || p.trainId !== -1) problems.push(`Passenger ${p.id} location fields mismatch at station ${s.id}`);
      }
    }
    for (const t of this.trains) {
      if (t.passengers.length > this.trainCapacity(t)) problems.push(`Train ${t.id} over capacity`);
      for (const p of t.passengers) {
        if (seen.has(p.id)) problems.push(`Passenger ${p.id} duplicated (also ${seen.get(p.id)})`);
        seen.set(p.id, `train ${t.id}`);
        if (p.trainId !== t.id || p.stationId !== -1) problems.push(`Passenger ${p.id} location fields mismatch on train ${t.id}`);
      }
    }
    if (seen.size !== this.passengers.size) problems.push(`Active passenger map ${this.passengers.size} != located ${seen.size}`);
    const waiting = this.waitingCount(), onboard = this.onboardCount();
    if (this.stats.generated !== waiting + onboard + this.stats.delivered) {
      problems.push(`Conservation failed: generated ${this.stats.generated} != waiting ${waiting} + onboard ${onboard} + delivered ${this.stats.delivered}`);
    }
    if (this.stats.delivered !== this.stats.onTime + this.stats.lateDelivered) problems.push('Delivered != onTime + late');
    const inv = this.inventory;
    if (inv.carriages < 0 || inv.hubs < 0 || Object.values(inv.trains).some((n) => n < 0)) problems.push('Negative inventory');
    if (this.activeLines().length > inv.lineSlots) problems.push('Too many lines');
    for (const l of this.activeLines()) {
      const v = this.validateLine(l.stations, l.circular);
      if (!v.ok) problems.push(`Line ${l.id} invalid: ${v.reason}`);
    }
    return problems;
  }
}
