import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { World } from '../js/core/world.js';
import { Simulation } from '../js/core/simulation.js';
import { extractContextAndPlan, validatePlan } from '../js/optimization/encoding.js';
import { createEvaluator } from '../js/optimization/evaluator.js';
import { buildInitialNetworkPlan, randomValidPlan } from '../js/optimization/neighborhood.js';
import { runSimulatedAnnealing } from '../js/optimization/simulatedAnnealing.js';
import { runRandomSearch } from '../js/optimization/randomSearch.js';
import { AIController } from '../js/optimization/aiController.js';
import { createStream } from '../js/core/random.js';

test('Simulated Annealing: cools, keeps non-increasing bestCost, obeys budget, does not mutate live sim', () => {
  const w = new World('sa-test-1', 'normal');
  w.advanceTo(180);
  const sim = new Simulation(w.env, w, { failureEnabled: false, rewardsEnabled: false });
  sim.inventory.lineSlots = 3;
  sim.inventory.trains.standard = 3;
  sim.step(180);

  const beforeSnap = JSON.stringify(sim.toSnapshot());
  const { context } = extractContextAndPlan(sim);
  const initPlan = buildInitialNetworkPlan(context);
  assert.ok(validatePlan(initPlan, context).ok);

  const evaluate = createEvaluator({
    env: w.env,
    baseSnapshot: sim.toSnapshot(),
    basePlan: initPlan,
    context,
    horizon: 40,
    scenarios: 1,
    scenarioSeed: 'sa-eval',
    includeModificationPenalty: false,
  });

  const budget = 80;
  const sa = runSimulatedAnnealing({
    context,
    initialPlan: initPlan,
    evaluate,
    seed: 'sa-run-1',
    budget,
  });

  // Live simulation was never mutated
  assert.equal(JSON.stringify(sim.toSnapshot()), beforeSnap);

  // Budget and trace checks
  assert.equal(sa.evaluations, budget);
  assert.equal(sa.trace.length, budget);
  assert.ok(sa.finalTemperature <= sa.initialTemperature);
  assert.ok(sa.bestCost <= sa.initialCost);
  assert.ok(validatePlan(sa.bestPlan, context).ok);

  // Best-so-far cost must be monotonically non-increasing
  for (let i = 1; i < sa.trace.length; i++) {
    assert.ok(sa.trace[i].bestCost <= sa.trace[i - 1].bestCost + 1e-9);
  }
  // At least some moves evaluated/accepted
  assert.ok(sa.acceptedImproving + sa.acceptedWorsening + sa.rejected >= budget - 1);
});

test('Random Search: generates independent valid candidates and obeys budget', () => {
  const w = new World('rs-test-1', 'normal');
  w.advanceTo(120);
  const sim = new Simulation(w.env, w, { failureEnabled: false, rewardsEnabled: false });
  sim.inventory.lineSlots = 3;
  sim.inventory.trains.standard = 2;
  sim.inventory.trains.shinkansen = 1;
  sim.inventory.carriages = 1;
  sim.inventory.hubs = 1;
  sim.step(120);

  const { context } = extractContextAndPlan(sim);
  const rng = createStream('rs-valid', 'test');
  for (let i = 0; i < 20; i++) {
    const p = randomValidPlan(context, rng);
    assert.equal(validatePlan(p, context).ok, true);
  }

  const evaluate = createEvaluator({
    env: w.env,
    baseSnapshot: sim.toSnapshot(),
    basePlan: buildInitialNetworkPlan(context),
    context,
    horizon: 35,
    scenarios: 1,
    scenarioSeed: 'rs-eval',
    includeModificationPenalty: false,
  });

  const rs = runRandomSearch({ context, evaluate, seed: 'rs-1', budget: 40 });
  assert.equal(rs.evaluations, 40);
  assert.equal(validatePlan(rs.bestPlan, context).ok, true);
  for (let i = 1; i < rs.trace.length; i++) {
    assert.ok(rs.trace[i].bestCost <= rs.trace[i - 1].bestCost + 1e-9);
  }
});

test('AIController runs headless simulation cleanly and maintains invariants', () => {
  const w = new World('ai-headless-9', 'normal');
  const sim = new Simulation(w.env, w, { failureEnabled: true, rewardsEnabled: true });
  const ai = new AIController(sim, w, { headless: true, useWorker: false });
  const dt = 0.2;
  for (let i = 0; i < 600 && !sim.failed; i++) {
    w.advanceTo(sim.time + dt);
    sim.step(dt);
    ai.update();
    assert.deepEqual(sim.checkInvariants(), []);
  }
  assert.ok(sim.stats.delivered > 0, 'AI should deliver passengers');
  assert.ok(sim.activeLines().length >= 1, 'AI should construct lines');
  assert.ok(ai.lastStats.cycles >= 1, 'AI should execute SA cycles');
});
