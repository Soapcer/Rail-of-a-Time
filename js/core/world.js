/**
 * Procedural world generation.
 *
 * `World` owns everything that is EXTERNAL to the railway networks:
 *   - terrain (rivers and mountains),
 *   - the station spawn schedule (time, position, name, colour),
 *   - the passenger arrival schedule (origin, destination, deadline),
 *   - milestone reward card offers.
 *
 * Events are generated progressively (`advanceTo`) and depend only on the seed,
 * the difficulty and previously generated world events - never on any player's
 * network. The human and computer simulations both read the same event lists,
 * so they experience exactly the same city.
 *
 * `Environment` is the immutable context a Simulation needs (config,
 * difficulty, terrain, cached edge geometry). It can be rebuilt inside a Web
 * Worker from plain data, without access to future world events.
 */

import { CONFIG, GAME_VERSION } from '../config.js';
import { createStream } from './random.js';
import {
  dist, polygonBounds, polygonArea, pointInPolygon, distanceToPolygonBoundary, catmullRom,
  octilinearVariants, polylineMetrics, crossingRuns,
} from './geometry.js';
import { generateStationColor, hexToOklab } from './color.js';

/* ------------------------------------------------------------------------ */
/* Environment: immutable context shared by simulations                      */
/* ------------------------------------------------------------------------ */

export class Environment {
  constructor({ seed, difficultyKey, config = CONFIG, terrain }) {
    this.seed = seed;
    this.difficultyKey = difficultyKey;
    this.config = config;
    this.difficulty = config.difficulties[difficultyKey] || config.difficulties.normal;
    this.terrain = terrain; // { obstacles: [...] }
    this.edgeCache = new Map();
  }

  /** Plain-data description used to rebuild the environment in a worker. */
  toData() {
    return { seed: this.seed, difficultyKey: this.difficultyKey, terrain: this.terrain };
  }

  static fromData(data, config = CONFIG) {
    return new Environment({ ...data, config });
  }

  graceSeconds() {
    return this.difficulty.graceSeconds;
  }

  /**
   * Physical track geometry between two stations. The route is canonical for
   * the unordered pair (computed from the lower id towards the higher id), so
   * several coloured lines using the same pair share ONE physical connection.
   * Among the two octilinear variants the one with the lower crossing cost is
   * chosen (ties prefer the straight-first variant).
   */
  edgeGeometry(stationA, stationB) {
    const [a, b] = stationA.id < stationB.id ? [stationA, stationB] : [stationB, stationA];
    const key = edgeKey(a.id, b.id);
    let geo = this.edgeCache.get(key);
    if (geo) return geo;
    const infra = this.config.infrastructure;
    let best = null;
    for (const points of octilinearVariants(a, b)) {
      const { cumulative, length } = polylineMetrics(points);
      const crossings = [];
      let cost = 0;
      for (const obstacle of this.terrain.obstacles) {
        const result = crossingRuns(points, cumulative, obstacle, infra.mergeGap);
        if (result.count > 0) {
          const unit = obstacle.type === 'river' ? infra.riverCost : infra.mountainCost;
          crossings.push({ obstacleId: obstacle.id, type: obstacle.type, runs: result.runs, count: result.count });
          cost += unit * result.count;
        }
      }
      if (!best || cost < best.cost) best = { key, a: a.id, b: b.id, points, cumulative, length, crossings, cost };
    }
    this.edgeCache.set(key, best);
    return best;
  }
}

export function edgeKey(idA, idB) {
  return idA < idB ? `${idA}-${idB}` : `${idB}-${idA}`;
}

/* ------------------------------------------------------------------------ */
/* Terrain                                                                   */
/* ------------------------------------------------------------------------ */

function generateRiver(rng, id, world, cfg, centre, sizeFactor) {
  const { width, height } = world;
  // Pick entry/exit edges: 0 top, 1 right, 2 bottom, 3 left. Mostly opposite edges.
  const entry = rng.int(4);
  const exit = rng.chance(0.7) ? (entry + 2) % 4 : (entry + 1 + 2 * rng.int(2)) % 4;
  const edgePoint = (edge) => {
    const t = rng.range(0.15, 0.85);
    const pad = 260;
    switch (edge) {
      case 0: return { x: t * width, y: -pad };
      case 1: return { x: width + pad, y: t * height };
      case 2: return { x: t * width, y: height + pad };
      default: return { x: -pad, y: t * height };
    }
  };
  const start = edgePoint(entry);
  const end = edgePoint(exit);
  const controls = [start];
  const spans = 6;
  const dx = end.x - start.x, dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len, ny = dx / len;
  const amplitude = rng.range(90, 220);
  const phase = rng.range(0, Math.PI * 2);
  for (let i = 1; i < spans; i++) {
    const t = i / spans;
    const wobble = Math.sin(phase + t * Math.PI * rng.range(1.6, 2.6)) * amplitude + rng.range(-60, 60);
    controls.push({ x: start.x + dx * t + nx * wobble, y: start.y + dy * t + ny * wobble });
  }
  controls.push(end);
  const centreline = catmullRom(controls, Math.ceil(cfg.riverSamples / spans));
  const baseHalf = rng.range(cfg.riverHalfWidth[0], cfg.riverHalfWidth[1]) * sizeFactor;
  const widthPhase = rng.range(0, Math.PI * 2);
  const left = [], right = [];
  for (let i = 0; i < centreline.length; i++) {
    const p = centreline[i];
    const q = centreline[Math.min(centreline.length - 1, i + 1)];
    const o = centreline[Math.max(0, i - 1)];
    const tx = q.x - o.x, ty = q.y - o.y;
    const tl = Math.hypot(tx, ty) || 1;
    const half = baseHalf * (1 + 0.22 * Math.sin(widthPhase + i * 0.11));
    left.push({ x: p.x - (ty / tl) * half, y: p.y + (tx / tl) * half });
    right.push({ x: p.x + (ty / tl) * half, y: p.y - (tx / tl) * half });
  }
  const polygon = left.concat(right.reverse()).map((p) => ({ x: round2(p.x), y: round2(p.y) }));
  return { id, type: 'river', polygon, bounds: polygonBounds(polygon), centreline, halfWidth: baseHalf };
}

function generateMountain(rng, id, world, cfg, centre, sizeFactor, existing) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const angle = rng.range(0, Math.PI * 2);
    const radiusFromCentre = rng.range(cfg.centreClearRadius + 170, 980);
    const cx = centre.x + Math.cos(angle) * radiusFromCentre * 1.35;
    const cy = centre.y + Math.sin(angle) * radiusFromCentre * 0.85;
    const R = rng.range(cfg.mountainRadius[0], cfg.mountainRadius[1]) * sizeFactor;
    if (cx - R < 40 || cy - R < 40 || cx + R > world.width - 40 || cy + R > world.height - 40) continue;
    const phases = [rng.range(0, 6.3), rng.range(0, 6.3), rng.range(0, 6.3), rng.range(0, 6.3)];
    const amps = [rng.range(0.12, 0.26), rng.range(0.06, 0.16), rng.range(0.03, 0.08), rng.range(0.02, 0.05)];
    const stretch = rng.range(0.7, 1.3);
    const rotation = rng.range(0, Math.PI);
    const polygon = [];
    const radii = [];
    for (let i = 0; i < cfg.mountainVertices; i++) {
      const th = (i / cfg.mountainVertices) * Math.PI * 2;
      const r = R * (1 + amps[0] * Math.sin(2 * th + phases[0]) + amps[1] * Math.sin(3 * th + phases[1])
        + amps[2] * Math.sin(5 * th + phases[2]) + amps[3] * Math.sin(8 * th + phases[3]));
      radii.push(r);
      const lx = Math.cos(th) * r * stretch, ly = Math.sin(th) * r / stretch;
      polygon.push({
        x: round2(cx + lx * Math.cos(rotation) - ly * Math.sin(rotation)),
        y: round2(cy + lx * Math.sin(rotation) + ly * Math.cos(rotation)),
      });
    }
    const candidate = { id, type: 'mountain', polygon, bounds: polygonBounds(polygon), centre: { x: cx, y: cy } };
    // Keep the city centre and other obstacles clear.
    if (dist(candidate.centre, centre) - R * 1.4 < cfg.centreClearRadius) continue;
    if (existing.some((o) => obstaclesTooClose(o, candidate))) continue;
    // Decorative contour rings: the outline scaled towards the summit (always inside the polygon).
    const peak = { x: cx + rng.range(-0.15, 0.15) * R, y: cy + rng.range(-0.15, 0.15) * R };
    candidate.contours = [0.7, 0.45, 0.22].map((s) => polygon.map((p) => ({
      x: round2(peak.x + (p.x - peak.x) * s), y: round2(peak.y + (p.y - peak.y) * s),
    })));
    candidate.peak = peak;
    return candidate;
  }
  return null;
}

function obstaclesTooClose(a, b) {
  const pad = 90;
  const ab = a.bounds, bb = b.bounds;
  if (ab.maxX + pad < bb.minX || bb.maxX + pad < ab.minX || ab.maxY + pad < bb.minY || bb.maxY + pad < ab.minY) return false;
  // Sample b's vertices against a's polygon (and vice versa) with padding.
  for (const p of b.polygon) {
    if (pointInPolygon(p.x, p.y, a.polygon, a.bounds) || distanceToPolygonBoundary(p.x, p.y, a.polygon) < pad) return true;
  }
  return false;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

export function generateTerrain(seed, difficultyKey, config = CONFIG) {
  const rng = createStream(seed, 'terrain', difficultyKey);
  const difficulty = config.difficulties[difficultyKey] || config.difficulties.normal;
  const tcfg = config.terrain;
  const dcfg = difficulty.terrain;
  const world = config.world;
  const centre = { x: world.width / 2, y: world.height / 2 };
  const obstacles = [];
  const worldArea = world.width * world.height;
  let coverage = 0;
  let nextId = 0;

  const countFor = (chance, max) => {
    let n = 0;
    for (let i = 0; i < max; i++) {
      if (rng.chance(chance * Math.pow(tcfg.additionalDecay, i))) n++;
      else break;
    }
    return n;
  };
  const riverCount = countFor(dcfg.riverChance, dcfg.maxRivers);
  const mountainCount = countFor(dcfg.mountainChance, dcfg.maxMountains);

  for (let i = 0; i < riverCount; i++) {
    for (let attempt = 0; attempt < 25; attempt++) {
      const river = generateRiver(rng, nextId, world, tcfg, centre, dcfg.sizeFactor);
      // Rivers may pass near the centre but must leave room for the opening stations.
      const centreGap = distanceToPolygonBoundary(centre.x, centre.y, river.polygon);
      if (pointInPolygon(centre.x, centre.y, river.polygon, river.bounds) || centreGap < 120) continue;
      if (obstacles.some((o) => o.type === 'river' && obstaclesTooClose(o, river))) continue;
      const area = clippedArea(river.polygon, world);
      if ((coverage + area) / worldArea > tcfg.maxCoverage) break;
      coverage += area;
      obstacles.push(river);
      nextId++;
      break;
    }
  }
  for (let i = 0; i < mountainCount; i++) {
    const mountain = generateMountain(rng, nextId, world, tcfg, centre, dcfg.sizeFactor, obstacles);
    if (!mountain) continue;
    const area = polygonArea(mountain.polygon);
    if ((coverage + area) / worldArea > tcfg.maxCoverage) continue;
    coverage += area;
    obstacles.push(mountain);
    nextId++;
  }
  return { obstacles, coverage: coverage / worldArea };
}

/** Approximate polygon area inside the world rectangle (grid sampling, used only for coverage limits). */
function clippedArea(polygon, world) {
  const b = polygonBounds(polygon);
  const step = 25;
  let inside = 0;
  for (let x = Math.max(0, b.minX); x < Math.min(world.width, b.maxX); x += step) {
    for (let y = Math.max(0, b.minY); y < Math.min(world.height, b.maxY); y += step) {
      if (pointInPolygon(x, y, polygon, b)) inside++;
    }
  }
  return inside * step * step;
}

/* ------------------------------------------------------------------------ */
/* World: progressive external event schedule                               */
/* ------------------------------------------------------------------------ */

export class World {
  constructor(seed, difficultyKey = 'normal', config = CONFIG) {
    this.seed = String(seed);
    this.difficultyKey = config.difficulties[difficultyKey] ? difficultyKey : 'normal';
    this.config = config;
    this.difficulty = config.difficulties[this.difficultyKey];
    this.version = GAME_VERSION;
    this.terrain = generateTerrain(this.seed, this.difficultyKey, config);
    this.env = new Environment({ seed: this.seed, difficultyKey: this.difficultyKey, config, terrain: this.terrain });
    this.centre = { x: config.world.width / 2, y: config.world.height / 2 };

    // Independent deterministic streams.
    const s = this.seed, d = this.difficultyKey;
    this.rngStationTiming = createStream(s, 'station-timing', d);
    this.rngStationPlacement = createStream(s, 'station-placement', d);
    this.rngStationNaming = createStream(s, 'station-naming', d);
    this.rngStationColour = createStream(s, 'station-colour', d);
    this.rngPassengerTiming = createStream(s, 'passenger-timing', d);
    this.rngPassengerRoute = createStream(s, 'passenger-destination', d);

    this.stations = [];       // static station records, in spawn order (id == index)
    this.passengers = [];     // passenger arrival events, in time order (id == index)
    this.generatedUntil = 0;

    this.hueOffset = this.rngStationColour.range(0, 360);
    this.lineLabs = config.lineColors.map((c) => hexToOklab(c.hex));
    this.colourRecords = [];
    this.usedNames = new Set();
    this.suffixAnchors = []; // { suffix, x, y, usedPrefixes:Set, bareUsed }
    this.usedSuffixes = new Set();

    // Opening station times.
    const [o0, o1] = config.stations.openingInterval;
    this.openingTimes = [];
    for (let i = 0; i < config.stations.initialCount; i++) {
      const lo = o0 + ((o1 - o0) * i) / config.stations.initialCount;
      const hi = o0 + ((o1 - o0) * (i + 1)) / config.stations.initialCount;
      this.openingTimes.push(this.rngStationTiming.range(lo, hi));
    }
    this.nextStationTime = this.openingTimes[0];
    this.nextPassengerTime = Infinity; // set once two stations exist
  }

  /** Generates all external events with time <= t. Never generates events beyond t. */
  advanceTo(t) {
    if (t <= this.generatedUntil) return;
    // Interleave station and passenger generation strictly in time order.
    for (;;) {
      const canSpawnStation = this.stations.length < this.config.stations.maxStations;
      const ts = canSpawnStation ? this.nextStationTime : Infinity;
      const tp = this.nextPassengerTime;
      const next = Math.min(ts, tp);
      if (next > t) break;
      if (ts <= tp) this.spawnStation(ts);
      else this.spawnPassenger(tp);
    }
    this.generatedUntil = t;
  }

  stationCountAt(t) {
    let n = 0;
    while (n < this.stations.length && this.stations[n].spawnTime <= t) n++;
    return n;
  }

  /** Arrival rate (passengers / s) at time t with n stations. */
  passengerRate(t, n) {
    const p = this.config.passengers;
    const d = this.difficulty;
    const timeFactor = Math.min(p.maxTimeFactor, 1 + p.demandGrowthPerMinute * d.demandGrowthFactor * (t / 60));
    return d.rateMultiplier * (p.baseRate + p.perStationRate * n) * timeFactor;
  }

  spawnInterval(index) {
    const c = this.config.stations;
    const factor = c.spawnIntervalFloor + (1 - c.spawnIntervalFloor) * Math.exp(-index / c.spawnIntervalDecay);
    return c.baseSpawnInterval * this.difficulty.spawnIntervalFactor * factor
      * this.rngStationTiming.range(c.spawnJitter[0], c.spawnJitter[1]);
  }

  spawnStation(time) {
    const id = this.stations.length;
    const pos = this.placeStation(id);
    if (!pos) {
      // No valid land left: stop spawning stations (deterministic).
      this.nextStationTime = Infinity;
      return;
    }
    const naming = this.nameStation(pos);
    const colour = generateStationColor(id, this.hueOffset, this.colourRecords, this.lineLabs);
    this.colourRecords.push(colour);
    const c = this.config.stations;
    const station = {
      id,
      name: naming.name,
      prefix: naming.prefix,
      suffix: naming.suffix,
      x: pos.x,
      y: pos.y,
      color: colour.hex,
      spawnTime: time,
      popularity: this.rngStationPlacement.range(c.popularityRange[0], c.popularityRange[1]),
    };
    this.stations.push(station);
    // Schedule next station.
    if (id + 1 < this.openingTimes.length) this.nextStationTime = this.openingTimes[id + 1];
    else this.nextStationTime = time + this.spawnInterval(id + 1);
    // Passengers start once two stations exist.
    if (this.stations.length === 2) {
      this.nextPassengerTime = time + this.rngPassengerTiming.exponential(this.passengerRate(time, 2));
    }
  }

  isValidLand(x, y, clearance) {
    const w = this.config.world;
    if (x < w.edgeMargin || y < w.edgeMargin || x > w.width - w.edgeMargin || y > w.height - w.edgeMargin) return false;
    for (const o of this.terrain.obstacles) {
      if (pointInPolygon(x, y, o.polygon, o.bounds)) return false;
      if (distanceToPolygonBoundary(x, y, o.polygon) < clearance) return false;
    }
    return true;
  }

  placeStation(id) {
    const c = this.config.stations;
    const rng = this.rngStationPlacement;
    const n = id + 1;
    let radius = c.growthBase + c.growthPerSqrtStation * Math.sqrt(n);
    for (let expand = 0; expand < 8; expand++) {
      let best = null;
      for (let k = 0; k < c.candidateSamples; k++) {
        // Uniform sample inside the growth ellipse.
        const ang = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * radius;
        const x = this.centre.x + Math.cos(ang) * r * c.growthAspect[0];
        const y = this.centre.y + Math.sin(ang) * r * c.growthAspect[1];
        const jitter = rng.next();
        if (!this.isValidLand(x, y, c.obstacleClearance)) continue;
        let nearest = Infinity;
        for (const s of this.stations) nearest = Math.min(nearest, Math.hypot(s.x - x, s.y - y));
        if (nearest < c.minSeparation) continue;
        let score;
        if (this.stations.length === 0) {
          score = -Math.hypot(x - this.centre.x, y - this.centre.y) / 400 + jitter * 0.3;
        } else {
          const z = (nearest - c.preferredNeighbourDistance) / c.preferredNeighbourSpread;
          score = Math.exp(-0.5 * z * z) + 0.35 * jitter;
        }
        if (!best || score > best.score) best = { x, y, score };
      }
      if (best) return { x: Math.round(best.x * 10) / 10, y: Math.round(best.y * 10) / 10 };
      radius *= 1.18;
    }
    return null;
  }

  /**
   * Malaysian-style naming with geographical suffix clusters. Every suffix has
   * an anchor (its first station). A new station may only reuse a suffix whose
   * anchor is within 85% of the cluster radius, guaranteeing that stations
   * sharing a suffix are geographically close.
   */
  nameStation(pos) {
    const cfg = this.config.naming;
    const rng = this.rngStationNaming;
    const joinRadius = cfg.clusterRadius * 0.85;
    const nearby = this.suffixAnchors
      .filter((a) => Math.hypot(a.x - pos.x, a.y - pos.y) <= joinRadius && this.availablePrefixes(a).length + (a.bareUsed ? 0 : 1) > 0)
      .sort((p, q) => Math.hypot(p.x - pos.x, p.y - pos.y) - Math.hypot(q.x - pos.x, q.y - pos.y));
    const joinRoll = rng.next();
    if (nearby.length > 0 && joinRoll < cfg.joinClusterProbability) {
      const anchor = nearby[rng.int(Math.min(2, nearby.length))];
      const prefixes = this.availablePrefixes(anchor);
      if (prefixes.length > 0) {
        const prefix = prefixes[rng.int(prefixes.length)];
        return this.commitName(anchor, prefix);
      }
      return this.commitName(anchor, null);
    }
    // Start a new suffix cluster.
    const suffix = this.nextUnusedSuffix(rng);
    const anchor = { suffix, x: pos.x, y: pos.y, usedPrefixes: new Set(), bareUsed: false };
    this.suffixAnchors.push(anchor);
    this.usedSuffixes.add(suffix);
    if (rng.chance(cfg.bareSuffixProbability) && !this.usedNames.has(suffix)) return this.commitName(anchor, null);
    const prefixes = this.availablePrefixes(anchor);
    return this.commitName(anchor, prefixes[rng.int(prefixes.length)]);
  }

  availablePrefixes(anchor) {
    return this.config.naming.prefixes.filter((p) => !anchor.usedPrefixes.has(p) && !this.usedNames.has(`${p} ${anchor.suffix}`));
  }

  nextUnusedSuffix(rng) {
    const cfg = this.config.naming;
    const unused = cfg.suffixes.filter((s) => !this.usedSuffixes.has(s));
    if (unused.length > 0) return unused[rng.int(unused.length)];
    // Deterministic fallback: qualified suffixes ("Jaya Baru", "Damai Utara", ...).
    for (const q of cfg.fallbackQualifiers) {
      const options = cfg.suffixes.map((s) => `${s} ${q}`).filter((s) => !this.usedSuffixes.has(s));
      if (options.length > 0) return options[rng.int(options.length)];
    }
    // Final fallback: numbered suffix (practically unreachable).
    let k = 2;
    while (this.usedSuffixes.has(`${cfg.suffixes[0]} ${k}`)) k++;
    return `${cfg.suffixes[0]} ${k}`;
  }

  commitName(anchor, prefix) {
    let name = prefix ? `${prefix} ${anchor.suffix}` : anchor.suffix;
    if (prefix) anchor.usedPrefixes.add(prefix);
    else anchor.bareUsed = true;
    if (this.usedNames.has(name)) {
      // Should not happen (availability is checked), but never return a duplicate.
      let k = 2;
      while (this.usedNames.has(`${name} ${k}`)) k++;
      name = `${name} ${k}`;
    }
    this.usedNames.add(name);
    return { name, prefix, suffix: anchor.suffix };
  }

  spawnPassenger(time) {
    const n = this.stationCountAt(time);
    const rngR = this.rngPassengerRoute;
    const p = this.config.passengers;
    const alive = this.stations.slice(0, n);
    const originIdx = rngR.weightedIndex(alive.map((s) => s.popularity));
    const origin = alive[originIdx];
    const weights = alive.map((s) => {
      if (s.id === origin.id) return 0;
      const d = Math.hypot(s.x - origin.x, s.y - origin.y);
      return s.popularity * (p.distanceBias + (1 - p.distanceBias) * Math.min(1, d / p.distanceBiasRange));
    });
    const dest = alive[rngR.weightedIndex(weights)];
    const distance = Math.hypot(dest.x - origin.x, dest.y - origin.y);
    const dl = this.config.deadlines;
    const allowed = (dl.baseAllowance + (distance / dl.referenceSpeed) * dl.multiplier) * this.difficulty.deadlineFactor;
    this.passengers.push({
      id: this.passengers.length,
      time,
      origin: origin.id,
      destination: dest.id,
      distance: Math.round(distance * 10) / 10,
      deadline: time + allowed,
    });
    this.nextPassengerTime = time + this.rngPassengerTiming.exponential(this.passengerRate(time, n));
  }

  /**
   * Reward offer for a milestone: depends only on seed, difficulty and the
   * milestone index - never on either competitor's state. Three distinct card
   * types are drawn without replacement using the configured weights.
   */
  rewardOffer(milestoneIndex) {
    const rng = createStream(this.seed, 'reward', this.difficultyKey, milestoneIndex);
    const weights = { ...this.config.rewards.weights };
    const cards = [];
    for (let i = 0; i < this.config.rewards.cardsPerMilestone; i++) {
      const types = Object.keys(weights);
      const idx = rng.weightedIndex(types.map((t) => weights[t]));
      if (idx < 0) break;
      cards.push(types[idx]);
      delete weights[types[idx]];
    }
    return cards;
  }
}
