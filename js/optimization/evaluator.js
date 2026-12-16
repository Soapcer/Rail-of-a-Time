/**
 * Candidate network evaluator.
 *
 * Evaluates a candidate plan on an isolated copy of the simulation using:
 *   1. Structural checks (validity, unconnected stations, active Infrastructure Cost).
 *   2. A short predictive simulation over `horizon` seconds using common random
 *      demand scenarios generated strictly from currently known stations and
 *      the difficulty arrival rate (zero future-event leakage).
 *
 * The objective is MINIMIZATION of normalized cost (lower is better).
 * Separate from the player's visible gameplay score so the optimizer can
 * proactively penalize waiting time, unreachable passengers and crowding risk.
 */

import { CONFIG } from '../config.js';
import { createStream } from '../core/random.js';
import { Simulation } from '../core/simulation.js';
import { applyPlanToSimulation, planModificationCount, validatePlan } from './encoding.js';

/**
 * Generates synthetic common-random-number demand over [tStart, tStart + horizon]
 * using only stations currently present in `baseSnapshot`.
 */
export function generatePredictionDemand(env, baseSnapshot, horizon, scenarioSeed) {
  const rngT = createStream(scenarioSeed, 'predict-timing');
  const rngR = createStream(scenarioSeed, 'predict-route');
  const stations = baseSnapshot.stations;
  const n = stations.length;
  const passengers = [];
  if (n < 2) return passengers;

  const cfgP = env.config.passengers;
  const cfgD = env.config.deadlines;
  const diff = env.difficulty;

  const rateAt = (t) => {
    const timeFactor = Math.min(cfgP.maxTimeFactor, 1 + cfgP.demandGrowthPerMinute * diff.demandGrowthFactor * (t / 60));
    return diff.rateMultiplier * (cfgP.baseRate + cfgP.perStationRate * n) * timeFactor;
  };

  let t = baseSnapshot.time + rngT.exponential(rateAt(baseSnapshot.time));
  let pid = baseSnapshot.passengerCursor + 100000;
  const tEnd = baseSnapshot.time + horizon;

  while (t <= tEnd) {
    const originIdx = rngR.int(n);
    const origin = stations[originIdx];
    const weights = stations.map((s) => {
      if (s.id === origin.id) return 0;
      const d = Math.hypot(s.x - origin.x, s.y - origin.y);
      return cfgP.distanceBias + (1 - cfgP.distanceBias) * Math.min(1, d / cfgP.distanceBiasRange);
    });
    const dest = stations[rngR.weightedIndex(weights)];
    const distance = Math.hypot(dest.x - origin.x, dest.y - origin.y);
    const allowed = (cfgD.baseAllowance + (distance / cfgD.referenceSpeed) * cfgD.multiplier) * diff.deadlineFactor;
    passengers.push({
      id: pid++,
      time: t,
      origin: origin.id,
      destination: dest.id,
      distance: Math.round(distance * 10) / 10,
      deadline: t + allowed,
    });
    t += rngT.exponential(rateAt(t));
  }
  return passengers;
}

/**
 * Builds an evaluator function for one optimization cycle (or Lab experiment).
 * All candidates in the same cycle share identical common-random-number demand
 * scenarios so candidate cost differences reflect network quality, not luck.
 */
export function createEvaluator({
  env,
  baseSnapshot,
  basePlan,
  context,
  horizon = CONFIG.optimizer.horizon,
  dt = CONFIG.optimizer.predictionDt,
  scenarios = CONFIG.optimizer.scenarios,
  scenarioSeed = `${env.seed}-eval-${Math.round(baseSnapshot.time)}`,
  includeModificationPenalty = true,
}) {
  const weights = env.config.optimizer.weights;
  const knownStations = baseSnapshot.stations.map((s) => ({
    id: s.id, name: s.name, prefix: s.prefix, suffix: s.suffix,
    x: s.x, y: s.y, color: s.color, spawnTime: s.spawnTime, popularity: 1,
  }));
  const knownPassengers = baseSnapshot.passengers.map((p) => ({
    id: p.id, time: p.spawnTime, origin: p.origin, destination: p.dest, distance: p.distance, deadline: p.deadline,
  }));

  const scenarioEvents = [];
  for (let s = 0; s < scenarios; s++) {
    const futureDemand = generatePredictionDemand(env, baseSnapshot, horizon, `${scenarioSeed}::s${s}`);
    scenarioEvents.push({
      stations: knownStations,
      passengers: knownPassengers.concat(futureDemand),
    });
  }

  // Baseline stats at snapshot time
  const baseDelivered = baseSnapshot.stats.delivered;
  const baseOnTime = baseSnapshot.stats.onTime;
  const baseLateDelivered = baseSnapshot.stats.lateDelivered;
  const baseMissed = baseSnapshot.stats.missed;
  const baseDeliveryPoints = baseSnapshot.stats.deliveryPoints;
  const baseWaitingSec = baseSnapshot.stats.waitingSeconds;

  return function evaluate(plan) {
    const v = validatePlan(plan, context);
    if (!v.ok) {
      return {
        cost: 1e9,
        valid: false,
        metrics: {
          delivered: 0, onTime: 0, late: 0, newlyLate: 0,
          infrastructureCost: 0, maxCongestion: 1, failed: true, hardViolations: 1,
          unconnectedStations: context.stationCount, unreachablePassengers: 0,
        },
      };
    }

    const connected = new Set();
    for (const l of plan.lines) for (const sid of l.stations) connected.add(sid);
    const unconnectedStations = Math.max(0, context.stationCount - connected.size);
    const modCount = includeModificationPenalty ? planModificationCount(plan, basePlan) : 0;

    let sumCost = 0;
    let sumDelivered = 0, sumOnTime = 0, sumLate = 0, sumMissed = 0;
    let sumInfra = 0, sumMaxCong = 0, sumUnreach = 0, failCount = 0;

    const steps = Math.max(1, Math.round(horizon / dt));
    const grace = env.graceSeconds();

    for (let s = 0; s < scenarioEvents.length; s++) {
      const sim = Simulation.fromSnapshot(env, baseSnapshot, scenarioEvents[s], {
        label: 'eval',
        failureEnabled: true,
        rewardsEnabled: false,
        recordHistory: false,
        visualEvents: false,
      });
      // Reset passengerCursor to point right after known passengers (already in snapshot)
      sim.passengerCursor = knownPassengers.length;

      const pendingReassign = applyPlanToSimulation(sim, plan, context);
      let maxCongRatio = 0;
      let maxCrowdRatio = 0;

      for (let step = 0; step < steps && !sim.failed; step++) {
        sim.step(dt);
        // Complete any pending train reassignments once the train returns to inventory
        if (pendingReassign.length > 0) {
          for (let i = pendingReassign.length - 1; i >= 0; i--) {
            const req = pendingReassign[i];
            if ((sim.inventory.trains[req.type] || 0) > 0 && sim.lines[req.lineId]) {
              sim.placeTrain(req.type, req.lineId);
              pendingReassign.splice(i, 1);
            }
          }
        }
        for (const st of sim.stations) {
          const cap = sim.stationCapacity(st);
          const ratio = st.waiting.length / cap;
          if (ratio > maxCongRatio) maxCongRatio = ratio;
          const cr = st.crowdTimer / grace;
          if (cr > maxCrowdRatio) maxCrowdRatio = cr;
        }
      }

      sim.refreshRoutes();
      let unreachable = 0;
      for (const st of sim.stations) {
        for (const p of st.waiting) if (p.legLine < 0) unreachable++;
      }

      const dOnTimePoints = sim.stats.deliveryPoints - baseDeliveryPoints;
      const dDelivered = sim.stats.delivered - baseDelivered;
      const dOnTime = sim.stats.onTime - baseOnTime;
      const dLate = sim.stats.lateDelivered - baseLateDelivered;
      const dMissed = sim.stats.missed - baseMissed;
      const dWaitSec = sim.stats.waitingSeconds - baseWaitingSec;
      const infraCost = sim.infrastructure.cost;

      // Congestion penalty emphasizes peak station pressure & imminent failure
      const congPenalty = weights.congestion * (maxCongRatio * maxCongRatio)
        + weights.overcrowdTimer * (maxCrowdRatio * maxCrowdRatio);
      const failPenalty = sim.failed
        ? weights.failure + 40 * Math.max(0, (baseSnapshot.time + horizon) - sim.failure.time)
        : 0;

      const cost = failPenalty
        + weights.newlyLate * dMissed
        + weights.infrastructure * infraCost
        + weights.waitingPerPassengerSecond * dWaitSec
        + weights.unreachablePassenger * unreachable
        + weights.unconnectedStation * unconnectedStations
        + congPenalty
        + weights.modification * modCount
        - weights.onTimeReward * dOnTimePoints
        - weights.lateDeliveryCredit * dLate;

      sumCost += cost;
      sumDelivered += dDelivered;
      sumOnTime += dOnTime;
      sumLate += dLate;
      sumMissed += dMissed;
      sumInfra += infraCost;
      sumMaxCong += maxCongRatio;
      sumUnreach += unreachable;
      if (sim.failed) failCount++;
    }

    const k = scenarioEvents.length;
    return {
      cost: sumCost / k,
      valid: true,
      metrics: {
        delivered: sumDelivered / k,
        onTime: sumOnTime / k,
        late: sumLate / k,
        newlyLate: sumMissed / k,
        infrastructureCost: sumInfra / k,
        maxCongestion: sumMaxCong / k,
        failed: failCount > 0,
        hardViolations: failCount,
        unconnectedStations,
        unreachablePassengers: sumUnreach / k,
      },
    };
  };
}
