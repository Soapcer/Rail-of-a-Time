/**
 * Candidate network encoding and conversion to/from a Simulation state.
 *
 * A candidate plan is a pure JSON-serializable object:
 * {
 *   lines: [{ id, stations: number[], circular: boolean, trainKeys: string[] }],
 *   carriageAssignments: { [trainKey]: number },
 *   hubStations: number[],
 * }
 *
 * `context` captures the immutable problem context at a given simulation state:
 *   - stationCoords: [{ id, x, y, hub }]
 *   - fleet: [{ key, type, liveTrainId, minCarriages }]
 *   - maxLineSlots, totalCarriages, totalHubs, fixedHubs
 *   - envData, baseSnapshot
 */

import { dist } from '../core/geometry.js';

/** Extracts the planning context and current active plan from a Simulation. */
export function extractContextAndPlan(sim) {
  const fleet = [];
  const carriageAssignments = {};
  const trainKeyByLiveId = new Map();

  for (const t of sim.trains) {
    if (t.removing || t.returned) continue;
    const key = `live_${t.id}`;
    fleet.push({ key, type: t.type, liveTrainId: t.id, minCarriages: t.carriages });
    carriageAssignments[key] = t.carriages;
    trainKeyByLiveId.set(t.id, key);
  }
  let poolIdx = 0;
  for (const type of ['standard', 'carriage', 'shinkansen']) {
    const count = sim.inventory.trains[type] || 0;
    for (let i = 0; i < count; i++) {
      const key = `pool_${type}_${poolIdx++}`;
      fleet.push({ key, type, liveTrainId: -1, minCarriages: 0 });
      carriageAssignments[key] = 0;
    }
  }

  const fixedHubs = sim.stations.filter((s) => s.hub).map((s) => s.id);
  const totalCarriages = sim.inventory.carriages + sim.trains.reduce((acc, t) => acc + (t.removing || t.returned ? 0 : t.carriages), 0);
  const totalHubs = fixedHubs.length + sim.inventory.hubs;

  const lines = [];
  for (const line of sim.activeLines()) {
    const trainKeys = sim.servingTrains(line)
      .map((t) => trainKeyByLiveId.get(t.id))
      .filter(Boolean);
    lines.push({
      id: line.id,
      stations: line.stations.slice(),
      circular: line.circular,
      trainKeys,
    });
  }

  const context = {
    stationCount: sim.stations.length,
    stationCoords: sim.stations.map((s) => ({ id: s.id, x: s.x, y: s.y, hub: s.hub, waitingCount: s.waiting.length })),
    fleet,
    maxLineSlots: sim.inventory.lineSlots,
    maxSlotsPool: sim.config.resources.maxLineSlots,
    totalCarriages,
    totalHubs,
    fixedHubs,
    maxCarriagesPerTrain: sim.config.trains.maxCarriagesPerTrain,
    trainTypes: sim.config.trains.types,
    // Precompute pairwise Euclidean distances for fast geometric heuristics
    distances: buildDistanceMatrix(sim.stations),
  };

  const plan = {
    lines,
    carriageAssignments,
    hubStations: fixedHubs.slice(),
  };

  return { context, plan };
}

function buildDistanceMatrix(stations) {
  const n = stations.length;
  const mat = new Array(n);
  for (let i = 0; i < n; i++) {
    mat[i] = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      mat[i][j] = i === j ? 0 : dist(stations[i], stations[j]);
    }
  }
  return mat;
}

export function clonePlan(plan) {
  return {
    lines: plan.lines.map((l) => ({
      id: l.id,
      stations: l.stations.slice(),
      circular: l.circular,
      trainKeys: l.trainKeys.slice(),
    })),
    carriageAssignments: { ...plan.carriageAssignments },
    hubStations: plan.hubStations.slice(),
  };
}

/** Validates every hard structural and resource constraint of a candidate plan. */
export function validatePlan(plan, context) {
  if (!plan || !Array.isArray(plan.lines)) return { ok: false, reason: 'Missing lines' };
  if (plan.lines.length > context.maxLineSlots) return { ok: false, reason: 'Exceeds line slots' };

  const usedLineIds = new Set();
  const usedTrains = new Set();
  const fleetByKey = new Map(context.fleet.map((f) => [f.key, f]));

  for (const line of plan.lines) {
    if (line.id < 0 || line.id >= context.maxSlotsPool || usedLineIds.has(line.id)) {
      return { ok: false, reason: 'Duplicate or out-of-range line id' };
    }
    usedLineIds.add(line.id);
    if (!Array.isArray(line.stations) || line.stations.length < 2) return { ok: false, reason: 'Line needs >= 2 stations' };
    if (line.circular && line.stations.length < 3) return { ok: false, reason: 'Circular line needs >= 3 stations' };
    const seenSt = new Set();
    for (const sid of line.stations) {
      if (!Number.isInteger(sid) || sid < 0 || sid >= context.stationCount) return { ok: false, reason: 'Invalid station id' };
      if (seenSt.has(sid)) return { ok: false, reason: 'Duplicate station in line' };
      seenSt.add(sid);
    }
    for (const tk of line.trainKeys) {
      if (!fleetByKey.has(tk)) return { ok: false, reason: 'Unknown train key' };
      if (usedTrains.has(tk)) return { ok: false, reason: 'Train assigned to multiple lines' };
      usedTrains.add(tk);
    }
  }

  let carriageSum = 0;
  for (const f of context.fleet) {
    const c = plan.carriageAssignments[f.key] || 0;
    if (!Number.isInteger(c) || c < f.minCarriages) return { ok: false, reason: 'Cannot remove permanent carriages' };
    if (c > 0 && !context.trainTypes[f.type].acceptsCarriages) return { ok: false, reason: 'Train type rejects carriages' };
    if (c > context.maxCarriagesPerTrain) return { ok: false, reason: 'Exceeds max carriages per train' };
    carriageSum += c;
  }
  if (carriageSum > context.totalCarriages) return { ok: false, reason: 'Exceeds total carriages' };

  if (plan.hubStations.length > context.totalHubs) return { ok: false, reason: 'Exceeds total hubs' };
  const hubSet = new Set(plan.hubStations);
  if (hubSet.size !== plan.hubStations.length) return { ok: false, reason: 'Duplicate hub station' };
  for (const h of plan.hubStations) {
    if (!Number.isInteger(h) || h < 0 || h >= context.stationCount) return { ok: false, reason: 'Invalid hub station' };
  }
  for (const fh of context.fixedHubs) {
    if (!hubSet.has(fh)) return { ok: false, reason: 'Cannot remove committed hub' };
  }

  return { ok: true };
}

/**
 * Counts network modifications between `plan` and `basePlan` so the optimizer
 * prefers stable refinements over chaotic restructuring.
 */
export function planModificationCount(plan, basePlan) {
  if (!basePlan) return 0;
  const baseById = new Map(basePlan.lines.map((l) => [l.id, l]));
  const planById = new Map(plan.lines.map((l) => [l.id, l]));
  let changes = 0;

  for (const [id, bl] of baseById.entries()) {
    const pl = planById.get(id);
    if (!pl) {
      changes += 2 + bl.stations.length;
      continue;
    }
    if (pl.circular !== bl.circular) changes += 1;
    // Count station set & order differences
    if (pl.stations.length !== bl.stations.length || pl.stations.some((s, idx) => s !== bl.stations[idx])) {
      const bSet = new Set(bl.stations);
      const pSet = new Set(pl.stations);
      for (const s of pSet) if (!bSet.has(s)) changes += 1;
      for (const s of bSet) if (!pSet.has(s)) changes += 1.5;
      // Order change among common stations
      const commonB = bl.stations.filter((s) => pSet.has(s));
      const commonP = pl.stations.filter((s) => bSet.has(s));
      for (let i = 0; i < commonB.length; i++) if (commonB[i] !== commonP[i]) changes += 0.5;
    }
    // Train assignment differences
    const bTrains = new Set(bl.trainKeys);
    for (const tk of pl.trainKeys) if (!bTrains.has(tk)) changes += 0.5;
  }
  for (const id of planById.keys()) {
    if (!baseById.has(id)) changes += 2;
  }
  return changes;
}

/**
 * Applies a candidate plan to a Simulation via the official safe-editing API.
 * Never teleports trains or deletes passengers.
 */
export function applyPlanToSimulation(sim, plan, context) {
  const planLineIds = new Set(plan.lines.map((l) => l.id));

  // 1. Delete lines no longer in the plan
  for (const line of sim.activeLines()) {
    if (!planLineIds.has(line.id)) sim.deleteLine(line.id);
  }

  // 2. Create or update lines
  for (const pl of plan.lines) {
    const existing = sim.lines[pl.id];
    if (!existing) {
      sim.createLine(pl.stations, pl.circular, pl.id);
    } else {
      const same = existing.circular === pl.circular
        && existing.stations.length === pl.stations.length
        && existing.stations.every((s, idx) => s === pl.stations[idx]);
      if (!same) sim.setLineStations(pl.id, pl.stations, pl.circular);
    }
  }

  // 3. Build desired train -> line mapping
  const desiredLineByKey = new Map();
  for (const pl of plan.lines) {
    for (const tk of pl.trainKeys) desiredLineByKey.set(tk, pl.id);
  }

  // Map fleet keys to live trains
  const fleetByKey = new Map(context.fleet.map((f) => [f.key, f]));
  const liveById = new Map(sim.trains.map((t) => [t.id, t]));

  // Remove live trains that changed line or were unassigned
  const reassignedPool = [];
  for (const f of context.fleet) {
    const desiredLine = desiredLineByKey.get(f.key);
    if (f.liveTrainId >= 0) {
      const live = liveById.get(f.liveTrainId);
      if (live && !live.removing && !live.returned) {
        if (desiredLine === undefined) {
          sim.removeTrain(live.id);
        } else if (live.lineId !== desiredLine) {
          sim.removeTrain(live.id);
          // In predictive rollout or safe editing, the train finishes unloading before returning;
          // if the inventory still has a free train of that type right now, we could place it,
          // otherwise in predictive sim we check inventory after removal.
          reassignedPool.push({ key: f.key, type: f.type, lineId: desiredLine });
        }
      }
    }
  }

  // Place newly assigned trains from inventory (spread evenly across line segments)
  const placedIds = new Map();
  for (const pl of plan.lines) {
    const line = sim.lines[pl.id];
    if (!line) continue;
    const segCount = line.circular ? line.stations.length : line.stations.length - 1;
    let idx = 0;
    for (const tk of pl.trainKeys) {
      const f = fleetByKey.get(tk);
      if (!f) continue;
      if (f.liveTrainId >= 0) {
        const live = liveById.get(f.liveTrainId);
        if (live && live.lineId === pl.id && !live.removing) {
          idx++;
          continue;
        }
      }
      if ((sim.inventory.trains[f.type] || 0) > 0) {
        const seg = idx % Math.max(1, segCount);
        const dir = idx % 2 === 0 ? 1 : -1;
        const res = sim.placeTrain(f.type, pl.id, seg, null, dir);
        if (res.ok) {
          placedIds.set(tk, res.trainId);
          idx++;
        }
      }
    }
  }

  // 4. Allocate carriages
  for (const f of context.fleet) {
    const desiredC = plan.carriageAssignments[f.key] || 0;
    const trainId = f.liveTrainId >= 0 ? f.liveTrainId : placedIds.get(f.key);
    if (!trainId) continue;
    const train = sim.trains.find((t) => t.id === trainId && !t.removing && !t.returned);
    if (!train) continue;
    while (train.carriages < desiredC && sim.inventory.carriages > 0) {
      if (!sim.addCarriage(train.id).ok) break;
    }
  }

  // 5. Allocate hubs
  for (const sid of plan.hubStations) {
    if (sim.stations[sid] && !sim.stations[sid].hub && sim.inventory.hubs > 0) {
      sim.placeHub(sid);
    }
  }

  return reassignedPool;
}
