/**
 * Web Worker for background Simulated Annealing and Optimization Lab runs.
 * Runs pure optimization logic off the main rendering thread.
 */

import { CONFIG, REWARD_TRAIN_TYPE } from '../config.js';
import { Environment } from '../core/world.js';
import { Simulation } from '../core/simulation.js';
import { extractContextAndPlan, validatePlan } from './encoding.js';
import { createEvaluator } from './evaluator.js';
import { buildInitialNetworkPlan, randomValidPlan } from './neighborhood.js';
import { runSimulatedAnnealing } from './simulatedAnnealing.js';
import { runRandomSearch } from './randomSearch.js';

export function runOptimizeJob(payload) {
  const { envData, snapshot, cycleId, budget, horizon, scenarios } = payload;
  const env = Environment.fromData(envData, CONFIG);
  const sim = Simulation.fromSnapshot(env, snapshot, { stations: [], passengers: [] }, {
    label: 'ai-snap',
    rewardsEnabled: false,
    recordHistory: false,
    visualEvents: false,
  });

  const { context, plan: currentPlan } = extractContextAndPlan(sim);
  if (context.stationCount < 2) return { skipped: true };

  const initialPlan = currentPlan.lines.length > 0 ? currentPlan : buildInitialNetworkPlan(context);
  if (!validatePlan(initialPlan, context).ok) return { skipped: true };

  const evaluate = createEvaluator({
    env,
    baseSnapshot: snapshot,
    basePlan: currentPlan,
    context,
    horizon: horizon ?? CONFIG.optimizer.horizon,
    scenarios: scenarios ?? CONFIG.optimizer.scenarios,
    scenarioSeed: `${env.seed}::ai::${cycleId}`,
    includeModificationPenalty: true,
  });

  const currentEval = currentPlan.lines.length > 0 ? evaluate(currentPlan) : { cost: Infinity };
  const result = runSimulatedAnnealing({
    context,
    initialPlan,
    evaluate,
    seed: `${env.seed}::sa::${cycleId}`,
    budget: budget ?? CONFIG.optimizer.sa.evaluationBudget,
  });

  return {
    skipped: false,
    snapshotTime: snapshot.time,
    currentCost: currentEval.cost,
    bestPlan: result.bestPlan,
    bestCost: result.bestCost,
    context,
    stats: {
      evaluations: result.evaluations,
      acceptedImproving: result.acceptedImproving,
      acceptedWorsening: result.acceptedWorsening,
      rejected: result.rejected,
      temperature: result.initialTemperature,
      executionTimeMs: result.executionTimeMs,
    },
  };
}

export function runRewardJob(payload) {
  const { envData, snapshot, milestoneIndex, offer, budgetPerCard } = payload;
  const env = Environment.fromData(envData, CONFIG);
  const budget = budgetPerCard ?? CONFIG.optimizer.rewardBudgetPerCard;
  const evaluations = [];

  for (const card of offer) {
    const sim = Simulation.fromSnapshot(env, snapshot, { stations: [], passengers: [] }, {
      label: 'ai-reward',
      rewardsEnabled: true,
      recordHistory: false,
      visualEvents: false,
    });
    if (!sim.rewardUsable(card)) continue;
    // Apply the candidate reward onto the isolated copy
    if (!sim.pendingRewards.includes(milestoneIndex)) sim.pendingRewards.push(milestoneIndex);
    sim.applyReward(milestoneIndex, card, offer);

    const modSnap = sim.toSnapshot();
    const { context, plan: currentPlan } = extractContextAndPlan(sim);
    const initialPlan = currentPlan.lines.length > 0 ? currentPlan : buildInitialNetworkPlan(context);

    const evaluate = createEvaluator({
      env,
      baseSnapshot: modSnap,
      basePlan: currentPlan,
      context,
      horizon: CONFIG.optimizer.horizon,
      scenarios: 1,
      scenarioSeed: `${env.seed}::reward-eval::${milestoneIndex}`,
      includeModificationPenalty: true,
    });

    const sa = runSimulatedAnnealing({
      context,
      initialPlan,
      evaluate,
      seed: `${env.seed}::reward-sa::${milestoneIndex}::${card}`,
      budget,
    });
    evaluations.push({ card, bestCost: sa.bestCost, bestPlan: sa.bestPlan, context });
  }

  evaluations.sort((a, b) => a.bestCost - b.bestCost);
  const winner = evaluations[0] || { card: offer[0], bestCost: Infinity, bestPlan: null };
  return { milestoneIndex, chosenCard: winner.card, evaluations };
}

export function runLabExperiment(payload) {
  const {
    seed,
    difficultyKey,
    stationCount,
    budget,
    horizon,
    runs,
    coolingRate,
    initialAcceptance,
    envData,
    baseSnapshot,
  } = payload;

  const env = Environment.fromData(envData, CONFIG);
  const sim = Simulation.fromSnapshot(env, baseSnapshot, { stations: [], passengers: [] }, {
    label: 'lab',
    rewardsEnabled: false,
    recordHistory: false,
    visualEvents: false,
  });
  const { context } = extractContextAndPlan(sim);

  // Build one shared initial candidate (simple 1-line network) so SA starts from an unoptimized baseline
  const initPlan = buildInitialNetworkPlan(context);

  const saRuns = [];
  const rsRuns = [];

  for (let r = 0; r < runs; r++) {
    // Both algorithms share the exact same evaluator & prediction scenario for run r
    const evaluate = createEvaluator({
      env,
      baseSnapshot,
      basePlan: initPlan,
      context,
      horizon,
      scenarios: 1,
      scenarioSeed: `${seed}::lab::${difficultyKey}::${stationCount}::run${r}`,
      includeModificationPenalty: false,
    });

    const sa = runSimulatedAnnealing({
      context,
      initialPlan: initPlan,
      evaluate,
      seed: `${seed}::lab-sa::run${r}`,
      budget,
      coolingRate: coolingRate ?? CONFIG.lab.defaultCoolingRate,
      initialAcceptance: initialAcceptance ?? CONFIG.lab.defaultInitialAcceptance,
    });
    saRuns.push(sa);

    const rs = runRandomSearch({
      context,
      initialPlan: initPlan,
      evaluate,
      seed: `${seed}::lab-rs::run${r}`,
      budget,
    });
    rsRuns.push(rs);
  }

  return {
    seed,
    difficultyKey,
    stationCount,
    budget,
    horizon,
    runs,
    context,
    initialPlan: initPlan,
    saRuns,
    rsRuns,
  };
}

// Worker message listener (active only when running inside a Web Worker)
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = (event) => {
    const { jobId, type, payload } = event.data;
    try {
      let result;
      if (type === 'optimize_network') result = runOptimizeJob(payload);
      else if (type === 'evaluate_rewards') result = runRewardJob(payload);
      else if (type === 'lab_experiment') result = runLabExperiment(payload);
      else throw new Error(`Unknown worker job type: ${type}`);
      self.postMessage({ jobId, ok: true, result });
    } catch (err) {
      self.postMessage({ jobId, ok: false, error: err?.message || String(err) });
    }
  };
}

void REWARD_TRAIN_TYPE;
void randomValidPlan;
