/**
 * Neighbourhood operators and independent random valid configuration generator.
 *
 * Implements all 18 neighbourhood moves for Simulated Annealing plus
 * `randomValidPlan` for the Random Search baseline. Every operator starts from
 * a valid `plan`, mutates a fresh clone, and validates before returning.
 */

import { CONFIG } from '../config.js';
import { clonePlan, validatePlan } from './encoding.js';

function usedStationSet(plan) {
  const used = new Set();
  for (const l of plan.lines) for (const s of l.stations) used.add(s);
  return used;
}

function unconnectedStations(plan, context) {
  const used = usedStationSet(plan);
  const out = [];
  for (let i = 0; i < context.stationCount; i++) if (!used.has(i)) out.push(i);
  return out;
}

function unusedTrainKeys(plan, context) {
  const assigned = new Set();
  for (const l of plan.lines) for (const tk of l.trainKeys) assigned.add(tk);
  return context.fleet.map((f) => f.key).filter((k) => !assigned.has(k));
}

function freeLineSlotId(plan, context) {
  if (plan.lines.length >= context.maxLineSlots) return -1;
  const used = new Set(plan.lines.map((l) => l.id));
  for (let id = 0; id < context.maxSlotsPool; id++) if (!used.has(id)) return id;
  return -1;
}

function bestInsertIndex(line, stationId, context) {
  const d = context.distances;
  const st = line.stations;
  const m = st.length;
  let bestPos = m;
  let bestDelta = Infinity;
  // Endpoints (only for open lines)
  if (!line.circular) {
    const dStart = d[stationId][st[0]];
    if (dStart < bestDelta) { bestDelta = dStart; bestPos = 0; }
    const dEnd = d[st[m - 1]][stationId];
    if (dEnd < bestDelta) { bestDelta = dEnd; bestPos = m; }
  }
  const segs = line.circular ? m : m - 1;
  for (let i = 0; i < segs; i++) {
    const a = st[i], b = st[(i + 1) % m];
    const delta = d[a][stationId] + d[stationId][b] - d[a][b];
    if (delta < bestDelta) { bestDelta = delta; bestPos = i + 1; }
  }
  return bestPos;
}

function ensureTrainOnLine(plan, line, context, rng) {
  if (line.trainKeys.length > 0) return;
  const idle = unusedTrainKeys(plan, context);
  if (idle.length > 0) {
    line.trainKeys.push(rng.pick(idle));
  }
}

/* ------------------------------------------------------------------------ */
/* The 18 Neighbourhood Operators                                           */
/* ------------------------------------------------------------------------ */

export const OPERATORS = {
  /** 1. Insert an unconnected station into an existing railway line. */
  insertStation(plan, context, rng) {
    if (plan.lines.length === 0) return null;
    const unconn = unconnectedStations(plan, context);
    if (unconn.length === 0) return null;
    const sid = rng.pick(unconn);
    const next = clonePlan(plan);
    // Prefer a line near sid (80% nearest, 20% random)
    let line;
    if (rng.chance(0.8)) {
      let bestL = next.lines[0], bestD = Infinity;
      for (const l of next.lines) {
        for (const ls of l.stations) {
          const d = context.distances[sid][ls];
          if (d < bestD) { bestD = d; bestL = l; }
        }
      }
      line = bestL;
    } else {
      line = rng.pick(next.lines);
    }
    const pos = rng.chance(0.75) ? bestInsertIndex(line, sid, context) : rng.int(line.stations.length + 1);
    line.stations.splice(pos, 0, sid);
    ensureTrainOnLine(next, line, context, rng);
    return next;
  },

  /** 2. Remove a station from a line (deleting line if <2 remain). */
  removeStation(plan, context, rng) {
    const candidates = plan.lines.filter((l) => l.stations.length >= 2);
    if (candidates.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines);
    if (line.stations.length <= 2) {
      if (next.lines.length <= 1) return null;
      next.lines = next.lines.filter((l) => l.id !== line.id);
      return next;
    }
    const idx = rng.int(line.stations.length);
    line.stations.splice(idx, 1);
    if (line.circular && line.stations.length < 3) line.circular = false;
    return next;
  },

  /** 3. Swap two stations within a line. */
  swapStations(plan, _context, rng) {
    const eligible = plan.lines.filter((l) => l.stations.length >= 2);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => l.stations.length >= 2));
    const i = rng.int(line.stations.length);
    let j = rng.int(line.stations.length - 1);
    if (j >= i) j++;
    [line.stations[i], line.stations[j]] = [line.stations[j], line.stations[i]];
    return next;
  },

  /** 4. Reverse a contiguous route segment (2-opt). */
  reverseSegment(plan, _context, rng) {
    const eligible = plan.lines.filter((l) => l.stations.length >= 3);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => l.stations.length >= 3));
    const m = line.stations.length;
    const a = rng.int(m - 1);
    const b = a + 1 + rng.int(m - 1 - a);
    const seg = line.stations.slice(a, b + 1).reverse();
    line.stations.splice(a, b - a + 1, ...seg);
    return next;
  },

  /** 5. Move a station from one railway line to another line. */
  moveStation(plan, context, rng) {
    const donors = plan.lines.filter((l) => l.stations.length >= 3);
    if (donors.length === 0 || plan.lines.length < 2) return null;
    const next = clonePlan(plan);
    const from = rng.pick(next.lines.filter((l) => l.stations.length >= 3));
    const others = next.lines.filter((l) => l.id !== from.id);
    const to = rng.pick(others);
    const pickIdx = rng.int(from.stations.length);
    const sid = from.stations[pickIdx];
    if (to.stations.includes(sid)) return null;
    from.stations.splice(pickIdx, 1);
    if (from.circular && from.stations.length < 3) from.circular = false;
    const pos = rng.chance(0.75) ? bestInsertIndex(to, sid, context) : rng.int(to.stations.length + 1);
    to.stations.splice(pos, 0, sid);
    return next;
  },

  /** 6. Create a new railway line using an available line slot. */
  createLine(plan, context, rng) {
    const slot = freeLineSlotId(plan, context);
    if (slot < 0 || context.stationCount < 2) return null;
    const next = clonePlan(plan);
    const unconn = unconnectedStations(next, context);
    let seedStation;
    if (unconn.length > 0) seedStation = rng.pick(unconn);
    else seedStation = rng.int(context.stationCount);

    // Pick nearest partner (different station) + optionally 1 more station
    const others = [];
    for (let i = 0; i < context.stationCount; i++) {
      if (i !== seedStation) others.push({ id: i, d: context.distances[seedStation][i], unconn: unconn.includes(i) });
    }
    others.sort((a, b) => (a.unconn === b.unconn ? a.d - b.d : a.unconn ? -1 : 1));
    const partner = others[rng.int(Math.min(3, others.length))].id;
    const stations = [seedStation, partner];

    // If an interchange exists near one of the endpoints, optionally connect to form transfer
    if (unconn.length >= 2 && plan.lines.length > 0 && rng.chance(0.5)) {
      const used = [...usedStationSet(next)];
      if (used.length > 0) {
        used.sort((a, b) => context.distances[partner][a] - context.distances[partner][b]);
        const hub = used[0];
        if (!stations.includes(hub)) stations.push(hub);
      }
    }

    const line = { id: slot, stations, circular: false, trainKeys: [] };
    ensureTrainOnLine(next, line, context, rng);
    next.lines.push(line);
    return next;
  },

  /** 7. Delete an existing (potentially inefficient) railway line. */
  deleteLine(plan, _context, rng) {
    if (plan.lines.length <= 1) return null;
    const next = clonePlan(plan);
    const idx = rng.int(next.lines.length);
    next.lines.splice(idx, 1);
    return next;
  },

  /** 8. Extend an open line at one of its terminals to a new station. */
  extendLine(plan, context, rng) {
    const open = plan.lines.filter((l) => !l.circular);
    if (open.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => !l.circular));
    const atStart = rng.chance(0.5);
    const endStation = atStart ? line.stations[0] : line.stations[line.stations.length - 1];
    const unconn = unconnectedStations(next, context);
    const pool = unconn.length > 0 ? unconn : [];
    for (let i = 0; i < context.stationCount; i++) {
      if (!line.stations.includes(i) && !pool.includes(i)) {
        if (unconn.length === 0) pool.push(i);
      }
    }
    if (pool.length === 0) return null;
    pool.sort((a, b) => context.distances[endStation][a] - context.distances[endStation][b]);
    const pick = pool[rng.int(Math.min(3, pool.length))];
    if (atStart) line.stations.unshift(pick);
    else line.stations.push(pick);
    ensureTrainOnLine(next, line, context, rng);
    return next;
  },

  /** 9. Convert an open route into a circular route. */
  closeLoop(plan, _context, rng) {
    const eligible = plan.lines.filter((l) => !l.circular && l.stations.length >= 3);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => !l.circular && l.stations.length >= 3));
    line.circular = true;
    return next;
  },

  /** 10. Convert a circular route into an open route. */
  openLoop(plan, _context, rng) {
    const eligible = plan.lines.filter((l) => l.circular);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => l.circular));
    line.circular = false;
    return next;
  },

  /** 11. Create an interchange by adding a station from another line to this line. */
  createInterchange(plan, context, rng) {
    if (plan.lines.length < 2) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines);
    const otherStations = new Set();
    for (const l of next.lines) if (l.id !== line.id) for (const s of l.stations) if (!line.stations.includes(s)) otherStations.add(s);
    if (otherStations.size === 0) return null;
    const choices = [...otherStations];
    // Pick one relatively close to an existing station on `line`
    choices.sort((a, b) => {
      const da = Math.min(...line.stations.map((s) => context.distances[a][s]));
      const db = Math.min(...line.stations.map((s) => context.distances[b][s]));
      return da - db;
    });
    const sid = choices[rng.int(Math.min(3, choices.length))];
    const pos = bestInsertIndex(line, sid, context);
    line.stations.splice(pos, 0, sid);
    return next;
  },

  /** 12. Reassign a train from one line to another line. */
  reassignTrain(plan, _context, rng) {
    if (plan.lines.length < 2) return null;
    const donors = plan.lines.filter((l) => l.trainKeys.length > 0);
    if (donors.length === 0) return null;
    const next = clonePlan(plan);
    const from = rng.pick(next.lines.filter((l) => l.trainKeys.length > 0));
    const to = rng.pick(next.lines.filter((l) => l.id !== from.id));
    const tIdx = rng.int(from.trainKeys.length);
    const tk = from.trainKeys.splice(tIdx, 1)[0];
    to.trainKeys.push(tk);
    return next;
  },

  /** 13. Assign an unused train from inventory to a line. */
  assignTrain(plan, context, rng) {
    if (plan.lines.length === 0) return null;
    const idle = unusedTrainKeys(plan, context);
    if (idle.length === 0) return null;
    const next = clonePlan(plan);
    const noTrainLines = next.lines.filter((l) => l.trainKeys.length === 0);
    const line = noTrainLines.length > 0 ? rng.pick(noTrainLines) : rng.pick(next.lines);
    line.trainKeys.push(rng.pick(idle));
    return next;
  },

  /** 14. Remove an underused train back to inventory. */
  removeTrain(plan, _context, rng) {
    const eligible = plan.lines.filter((l) => l.trainKeys.length > 1);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => l.trainKeys.length > 1));
    line.trainKeys.splice(rng.int(line.trainKeys.length), 1);
    return next;
  },

  /** 15. Allocate an available carriage to a compatible assigned train. */
  allocateCarriage(plan, context, rng) {
    const usedCarriages = Object.values(plan.carriageAssignments).reduce((a, b) => a + b, 0);
    if (usedCarriages >= context.totalCarriages) return null;
    const assignedKeys = new Set();
    for (const l of plan.lines) for (const tk of l.trainKeys) assignedKeys.add(tk);
    const eligible = context.fleet.filter((f) =>
      assignedKeys.has(f.key)
      && context.trainTypes[f.type].acceptsCarriages
      && (plan.carriageAssignments[f.key] || 0) < context.maxCarriagesPerTrain);
    if (eligible.length === 0) return null;
    const next = clonePlan(plan);
    const pick = rng.pick(eligible);
    next.carriageAssignments[pick.key] = (next.carriageAssignments[pick.key] || 0) + 1;
    return next;
  },

  /** 16. Allocate an available interchange hub to a station (preferring crowded/interchange stations). */
  allocateHub(plan, context, rng) {
    if (plan.hubStations.length >= context.totalHubs) return null;
    const used = new Set(plan.hubStations);
    const candidates = [];
    for (let i = 0; i < context.stationCount; i++) {
      if (!used.has(i)) candidates.push({ id: i, waiting: context.stationCoords[i].waitingCount });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.waiting - a.waiting);
    const next = clonePlan(plan);
    const pick = candidates[rng.int(Math.min(3, candidates.length))];
    next.hubStations.push(pick.id);
    return next;
  },

  /** 17. Split an excessively long line into two lines at an intermediate interchange station. */
  splitLine(plan, context, rng) {
    const slot = freeLineSlotId(plan, context);
    if (slot < 0) return null;
    const longLines = plan.lines.filter((l) => !l.circular && l.stations.length >= 5);
    if (longLines.length === 0) return null;
    const next = clonePlan(plan);
    const line = rng.pick(next.lines.filter((l) => !l.circular && l.stations.length >= 5));
    const cut = 2 + rng.int(line.stations.length - 3); // keeps >= 3 on left and >= 3 on right (sharing cut)
    const rightStations = line.stations.slice(cut);
    line.stations = line.stations.slice(0, cut + 1);
    const newLine = { id: slot, stations: rightStations, circular: false, trainKeys: [] };
    if (line.trainKeys.length > 1) newLine.trainKeys.push(line.trainKeys.pop());
    else ensureTrainOnLine(next, newLine, context, rng);
    next.lines.push(newLine);
    return next;
  },

  /** 18. Merge two compatible lines that share a station into one line. */
  mergeLines(plan, _context, rng) {
    if (plan.lines.length < 2) return null;
    const next = clonePlan(plan);
    for (let attempt = 0; attempt < 6; attempt++) {
      const i = rng.int(next.lines.length);
      let j = rng.int(next.lines.length - 1);
      if (j >= i) j++;
      const a = next.lines[i], b = next.lines[j];
      if (a.circular || b.circular) continue;
      // Check if endpoints match (with optional reversal) and no other duplicates exist
      const aSet = new Set(a.stations);
      const bSet = new Set(b.stations);
      let overlap = 0;
      for (const s of aSet) if (bSet.has(s)) overlap++;
      if (overlap !== 1) continue;
      const aEnd = a.stations[a.stations.length - 1], aStart = a.stations[0];
      const bEnd = b.stations[b.stations.length - 1], bStart = b.stations[0];
      let merged = null;
      if (aEnd === bStart) merged = [...a.stations, ...b.stations.slice(1)];
      else if (aEnd === bEnd) merged = [...a.stations, ...b.stations.slice(0, -1).reverse()];
      else if (aStart === bEnd) merged = [...b.stations, ...a.stations.slice(1)];
      else if (aStart === bStart) merged = [...b.stations.slice(1).reverse(), ...a.stations];
      if (!merged || merged.length > 12) continue;
      a.stations = merged;
      a.trainKeys.push(...b.trainKeys);
      next.lines.splice(j, 1);
      return next;
    }
    return null;
  },
};

const OPERATOR_NAMES = Object.keys(OPERATORS);

/**
 * Samples one valid neighbour configuration of `plan` using configured operator
 * weights. Retries up to 16 times if a chosen operator isn't applicable.
 */
export function sampleNeighbour(plan, context, rng, weights = CONFIG.optimizer.moveWeights) {
  const wList = OPERATOR_NAMES.map((name) => weights[name] ?? 1);
  for (let attempt = 0; attempt < 16; attempt++) {
    const idx = rng.weightedIndex(wList);
    if (idx < 0) break;
    const fn = OPERATORS[OPERATOR_NAMES[idx]];
    const candidate = fn(plan, context, rng);
    if (candidate && validatePlan(candidate, context).ok) {
      return { plan: candidate, operator: OPERATOR_NAMES[idx] };
    }
  }
  return null;
}

/**
 * Generates an independent random valid railway network configuration (used by
 * the Random Search baseline and for building cold-start networks).
 */
export function randomValidPlan(context, rng) {
  const n = context.stationCount;
  if (n < 2 || context.maxLineSlots < 1) {
    return { lines: [], carriageAssignments: Object.fromEntries(context.fleet.map((f) => [f.key, f.minCarriages])), hubStations: context.fixedHubs.slice() };
  }

  const lineCount = Math.min(context.maxLineSlots, 1 + rng.int(context.maxLineSlots));
  const lines = [];
  const allStations = Array.from({ length: n }, (_, i) => i);

  for (let l = 0; l < lineCount; l++) {
    const shuffled = rng.shuffle(allStations.slice());
    const maxLen = Math.min(n, Math.max(2, Math.ceil(n * 0.75)));
    const len = 2 + rng.int(Math.max(1, maxLen - 1));
    const stations = shuffled.slice(0, len);
    const circular = len >= 3 && rng.chance(0.22);
    lines.push({ id: l, stations, circular, trainKeys: [] });
  }

  // Assign trains across the created lines
  const fleetKeys = rng.shuffle(context.fleet.map((f) => f.key));
  for (let i = 0; i < fleetKeys.length; i++) {
    const targetLine = i < lines.length ? lines[i] : rng.pick(lines);
    targetLine.trainKeys.push(fleetKeys[i]);
  }

  // Carriages
  const carriageAssignments = {};
  for (const f of context.fleet) carriageAssignments[f.key] = f.minCarriages;
  let remCarriages = context.totalCarriages - Object.values(carriageAssignments).reduce((a, b) => a + b, 0);
  const carriageEligible = rng.shuffle(context.fleet.filter((f) => context.trainTypes[f.type].acceptsCarriages));
  while (remCarriages > 0 && carriageEligible.length > 0) {
    const f = rng.pick(carriageEligible);
    if (carriageAssignments[f.key] < context.maxCarriagesPerTrain) {
      carriageAssignments[f.key]++;
      remCarriages--;
    } else if (carriageEligible.every((x) => carriageAssignments[x.key] >= context.maxCarriagesPerTrain)) {
      break;
    }
  }

  // Hubs
  const hubSet = new Set(context.fixedHubs);
  const avail = rng.shuffle(allStations.filter((s) => !hubSet.has(s)));
  while (hubSet.size < context.totalHubs && avail.length > 0) {
    hubSet.add(avail.pop());
  }

  const plan = { lines, carriageAssignments, hubStations: [...hubSet] };
  return validatePlan(plan, context).ok ? plan : { lines: [{ id: 0, stations: [0, 1], circular: false, trainKeys: fleetKeys.slice(0, 1) }], carriageAssignments, hubStations: context.fixedHubs.slice() };
}

/** Deterministic constructive warm start when the AI begins with 0 lines. */
export function buildInitialNetworkPlan(context) {
  const n = context.stationCount;
  if (n < 2 || context.maxLineSlots < 1) {
    return { lines: [], carriageAssignments: Object.fromEntries(context.fleet.map((f) => [f.key, f.minCarriages])), hubStations: context.fixedHubs.slice() };
  }
  const visited = [0];
  const used = new Set([0]);
  while (visited.length < Math.min(n, 6)) {
    const last = visited[visited.length - 1];
    let best = -1, bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (!used.has(i) && context.distances[last][i] < bestD) { bestD = context.distances[last][i]; best = i; }
    }
    if (best < 0) break;
    visited.push(best);
    used.add(best);
  }
  const trainKeys = context.fleet.slice(0, 1).map((f) => f.key);
  const carriageAssignments = Object.fromEntries(context.fleet.map((f) => [f.key, f.minCarriages]));
  return {
    lines: [{ id: 0, stations: visited, circular: false, trainKeys }],
    carriageAssignments,
    hubStations: context.fixedHubs.slice(),
  };
}
