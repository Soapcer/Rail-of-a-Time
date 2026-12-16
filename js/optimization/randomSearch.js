/**
 * Random Search baseline optimizer.
 *
 * Independently generates valid candidate railway network configurations at
 * random, evaluates each with the exact same evaluator as Simulated Annealing,
 * and keeps the best configuration seen within the evaluation budget.
 */

import { CONFIG } from '../config.js';
import { createStream } from '../core/random.js';
import { clonePlan } from './encoding.js';
import { randomValidPlan } from './neighborhood.js';

export function runRandomSearch({
  context,
  initialPlan = null,
  evaluate,
  seed = 'rs',
  budget = CONFIG.optimizer.sa.evaluationBudget,
}) {
  const tStart = performance.now();
  const rng = createStream(seed, 'random-search');

  let bestPlan = null;
  let bestCost = Infinity;
  let bestMetrics = null;
  let initialCost = null;
  let initialMetrics = null;
  let finalCost = Infinity;
  let evaluations = 0;
  const trace = [];

  if (initialPlan) {
    const initEval = evaluate(initialPlan);
    evaluations++;
    initialCost = initEval.cost;
    initialMetrics = initEval.metrics;
    bestPlan = clonePlan(initialPlan);
    bestCost = initEval.cost;
    bestMetrics = initEval.metrics;
    finalCost = initEval.cost;
    trace.push({ eval: evaluations, currentCost: initEval.cost, bestCost, temperature: 0 });
  }

  while (evaluations < budget) {
    const candidate = randomValidPlan(context, rng);
    const res = evaluate(candidate);
    evaluations++;
    finalCost = res.cost;
    if (initialCost === null) {
      initialCost = res.cost;
      initialMetrics = res.metrics;
    }
    if (res.cost < bestCost) {
      bestPlan = clonePlan(candidate);
      bestCost = res.cost;
      bestMetrics = res.metrics;
    }
    trace.push({
      eval: evaluations,
      currentCost: res.cost,
      bestCost,
      temperature: 0,
    });
  }

  return {
    algorithm: 'Random Search',
    initialCost,
    initialMetrics,
    bestPlan,
    bestCost,
    bestMetrics,
    finalCost,
    evaluations,
    executionTimeMs: performance.now() - tStart,
    trace,
  };
}
