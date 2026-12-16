/**
 * Simulated Annealing optimizer.
 *
 * Minimizes the candidate network cost using the Metropolis acceptance rule:
 *   Delta = candidateCost - currentCost
 *   Accept if Delta <= 0, else accept with probability exp(-Delta / T).
 *
 * Initial temperature T0 is estimated automatically from `temperatureSamples`
 * random valid neighbour moves so it scales naturally with city size and
 * cost magnitude. Always returns the best-so-far solution found during the run.
 */

import { CONFIG } from '../config.js';
import { createStream } from '../core/random.js';
import { clonePlan } from './encoding.js';
import { sampleNeighbour } from './neighborhood.js';

export function runSimulatedAnnealing({
  context,
  initialPlan,
  evaluate,
  seed = 'sa',
  budget = CONFIG.optimizer.sa.evaluationBudget,
  initialAcceptance = CONFIG.optimizer.sa.initialAcceptance,
  temperatureSamples = CONFIG.optimizer.sa.temperatureSamples,
  minTemperatureRatio = CONFIG.optimizer.sa.minTemperatureRatio,
  coolingRate = CONFIG.optimizer.sa.coolingRate,
  initialTemperature = null,
  moveWeights = CONFIG.optimizer.moveWeights,
}) {
  const tStart = performance.now();
  const rng = createStream(seed, 'sa');

  let currentPlan = clonePlan(initialPlan);
  const initialEval = evaluate(currentPlan);
  let currentCost = initialEval.cost;
  let currentMetrics = initialEval.metrics;

  let bestPlan = clonePlan(currentPlan);
  let bestCost = currentCost;
  let bestMetrics = currentMetrics;

  let evaluations = 1;
  let acceptedImproving = 0;
  let acceptedWorsening = 0;
  let rejected = 0;

  const trace = [{
    eval: 1,
    currentCost,
    bestCost,
    temperature: initialTemperature ?? 0,
  }];

  // Phase 1: temperature calibration from sampled valid neighbour deltas (or explicit T0)
  const warmupDeltas = [];
  const sampleCount = initialTemperature != null ? 0 : Math.min(temperatureSamples, Math.max(0, budget - evaluations));
  for (let s = 0; s < sampleCount; s++) {
    const move = sampleNeighbour(currentPlan, context, rng, moveWeights);
    if (!move) break;
    const res = evaluate(move.plan);
    evaluations++;
    const delta = res.cost - currentCost;
    if (delta > 0) warmupDeltas.push(delta);
    // Keep any improving move found during warm-up!
    if (res.cost <= currentCost) {
      currentPlan = move.plan;
      currentCost = res.cost;
      currentMetrics = res.metrics;
      acceptedImproving++;
      if (currentCost < bestCost) {
        bestPlan = clonePlan(currentPlan);
        bestCost = currentCost;
        bestMetrics = currentMetrics;
      }
    } else {
      rejected++;
    }
    trace.push({ eval: evaluations, currentCost, bestCost, temperature: 0 });
  }

  let T0 = initialTemperature;
  if (T0 == null) {
    if (warmupDeltas.length > 0) {
      warmupDeltas.sort((a, b) => a - b);
      const medianDelta = warmupDeltas[Math.floor(warmupDeltas.length / 2)];
      T0 = Math.max(1.0, -medianDelta / Math.log(Math.max(0.05, Math.min(0.95, initialAcceptance))));
    } else {
      T0 = Math.max(5.0, Math.abs(currentCost) * 0.15 + 10);
    }
  }
  for (const pt of trace) if (pt.temperature === 0) pt.temperature = T0;

  const remaining = Math.max(0, budget - evaluations);
  const Tmin = Math.max(0.05, T0 * minTemperatureRatio);
  const alpha = coolingRate != null
    ? coolingRate
    : remaining > 1
      ? Math.pow(Tmin / T0, 1 / remaining)
      : 0.95;

  let T = T0;

  // Phase 2: main Metropolis annealing loop
  while (evaluations < budget) {
    const move = sampleNeighbour(currentPlan, context, rng, moveWeights);
    if (!move) {
      // No valid move could be sampled; cool and break if stuck
      T = Math.max(Tmin, T * alpha);
      break;
    }

    const res = evaluate(move.plan);
    evaluations++;
    const delta = res.cost - currentCost;

    if (delta <= 0) {
      currentPlan = move.plan;
      currentCost = res.cost;
      currentMetrics = res.metrics;
      acceptedImproving++;
      if (currentCost < bestCost) {
        bestPlan = clonePlan(currentPlan);
        bestCost = currentCost;
        bestMetrics = currentMetrics;
      }
    } else {
      const pAccept = Math.exp(-delta / Math.max(1e-9, T));
      if (rng.next() < pAccept) {
        currentPlan = move.plan;
        currentCost = res.cost;
        currentMetrics = res.metrics;
        acceptedWorsening++;
      } else {
        rejected++;
      }
    }

    trace.push({
      eval: evaluations,
      currentCost,
      bestCost,
      temperature: T,
    });

    T = Math.max(Tmin, T * alpha);
  }

  return {
    algorithm: 'Simulated Annealing',
    initialCost: initialEval.cost,
    initialMetrics: initialEval.metrics,
    bestPlan,
    bestCost,
    bestMetrics,
    finalPlan: currentPlan,
    finalCost: currentCost,
    finalMetrics: currentMetrics,
    initialTemperature: T0,
    finalTemperature: T,
    coolingRate: alpha,
    evaluations,
    acceptedImproving,
    acceptedWorsening,
    rejected,
    executionTimeMs: performance.now() - tStart,
    trace,
  };
}
