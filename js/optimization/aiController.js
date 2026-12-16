/**
 * Computer AI Controller using Simulated Annealing.
 *
 * Manages the computer competitor's Simulation:
 *   - Constructs the opening network deterministically when 2 stations exist.
 *   - Triggers Simulated Annealing periodically and on key events (new station,
 *     crowding alert, newly available resources, unreachable passengers).
 *   - Runs SA asynchronously in a Web Worker when available (or synchronously in
 *     headless Node / fallback environments).
 *   - Evaluates milestone reward offers using short SA rollouts.
 *   - Validates and applies accepted plans through the official safe-editing API.
 */

import { CONFIG } from '../config.js';
import { extractContextAndPlan, applyPlanToSimulation, validatePlan } from './encoding.js';
import { buildInitialNetworkPlan } from './neighborhood.js';
import { runOptimizeJob, runRewardJob } from './optimizationWorker.js';

export class AIController {
  constructor(sim, world, options = {}) {
    this.sim = sim;
    this.world = world;
    this.config = sim.config;
    this.headless = !!options.headless;
    this.useWorker = options.useWorker ?? (!this.headless && typeof Worker !== 'undefined');

    this.cycleId = 0;
    this.lastOptimizeTime = -Infinity;
    this.lastStationCount = 0;
    this.pendingTrainPlacements = [];
    this.worker = null;
    this.busy = false;
    this.nextJobId = 1;
    this.lastStats = {
      cycles: 0,
      lastCost: null,
      lastBestCost: null,
      lastEvaluations: 0,
      lastAcceptedWorsening: 0,
      lastExecutionMs: 0,
      status: 'Idle',
    };

    if (this.useWorker) {
      try {
        this.worker = new Worker(new URL('./optimizationWorker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e) => this.handleWorkerMessage(e.data);
        this.worker.onerror = () => {
          this.worker = null;
          this.useWorker = false;
          this.busy = false;
        };
      } catch {
        this.worker = null;
        this.useWorker = false;
      }
    }
  }

  destroy() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  /** Called after each simulation step. */
  update() {
    const sim = this.sim;
    if (sim.failed) return;

    // 1. Fulfill any pending train placements once returning trains reach depot
    if (this.pendingTrainPlacements.length > 0) {
      for (let i = this.pendingTrainPlacements.length - 1; i >= 0; i--) {
        const req = this.pendingTrainPlacements[i];
        if ((sim.inventory.trains[req.type] || 0) > 0 && sim.lines[req.lineId]) {
          sim.placeTrain(req.type, req.lineId);
          this.pendingTrainPlacements.splice(i, 1);
        }
      }
    }

    // 2. Immediate opening connection as soon as 2 stations exist
    if (sim.stations.length >= 2 && sim.activeLines().length === 0) {
      const { context } = extractContextAndPlan(sim);
      const initPlan = buildInitialNetworkPlan(context);
      applyPlanToSimulation(sim, initPlan, context);
      this.lastStationCount = sim.stations.length;
      this.lastOptimizeTime = sim.time;
      return;
    }

    if (sim.stations.length < 2) return;

    // 3. Handle pending milestone reward choices
    if (sim.pendingRewards.length > 0 && !this.busy) {
      this.decideNextReward();
      if (this.busy) return;
    }

    // 4. Check triggers for SA network optimization
    const opt = this.config.optimizer;
    if (this.busy) return;
    if (sim.time - this.lastOptimizeTime < opt.minTriggerGap) return;

    const newStation = sim.stations.length > this.lastStationCount;
    const periodicDue = sim.time - this.lastOptimizeTime >= opt.periodicInterval;
    const crowdAlert = sim.stations.some((s) => s.waiting.length >= sim.stationCapacity(s) * opt.crowdTriggerRatio);
    const hasIdleResource = this.hasUnusedAssignables();

    if (newStation || periodicDue || crowdAlert || hasIdleResource) {
      this.triggerOptimization();
    }
  }

  hasUnusedAssignables() {
    const sim = this.sim;
    if (sim.stations.length < 2) return false;
    const inv = sim.inventory;
    if (inv.trains.standard + inv.trains.carriage + inv.trains.shinkansen > 0) return true;
    if (inv.hubs > 0 && sim.stations.some((s) => !s.hub)) return true;
    if (inv.carriages > 0 && sim.trains.some((t) =>
      !t.removing && this.config.trains.types[t.type].acceptsCarriages
      && t.carriages < this.config.trains.maxCarriagesPerTrain)) {
      return true;
    }
    return false;
  }

  decideNextReward() {
    const sim = this.sim;
    const milestoneIndex = sim.pendingRewards[0];
    const offer = this.world.rewardOffer(milestoneIndex);
    const usable = offer.filter((c) => sim.rewardUsable(c));
    if (usable.length === 0) {
      sim.pendingRewards.shift();
      return;
    }
    if (usable.length === 1) {
      sim.applyReward(milestoneIndex, usable[0], offer);
      this.triggerOptimization();
      return;
    }

    const payload = {
      envData: sim.env.toData(),
      snapshot: sim.toSnapshot(),
      milestoneIndex,
      offer,
      budgetPerCard: this.config.optimizer.rewardBudgetPerCard,
    };

    if (this.worker) {
      this.busy = true;
      this.lastStats.status = 'Evaluating reward cards (SA)';
      this.worker.postMessage({ jobId: this.nextJobId++, type: 'evaluate_rewards', payload });
    } else {
      const res = runRewardJob(payload);
      this.applyRewardResult(res);
    }
  }

  triggerOptimization() {
    const sim = this.sim;
    this.cycleId++;
    this.lastOptimizeTime = sim.time;
    this.lastStationCount = sim.stations.length;

    const payload = {
      envData: sim.env.toData(),
      snapshot: sim.toSnapshot(),
      cycleId: this.cycleId,
      budget: this.config.optimizer.sa.evaluationBudget,
      horizon: this.config.optimizer.horizon,
      scenarios: this.config.optimizer.scenarios,
    };

    if (this.worker) {
      this.busy = true;
      this.lastStats.status = 'Annealing network...';
      this.worker.postMessage({ jobId: this.nextJobId++, type: 'optimize_network', payload });
    } else {
      const res = runOptimizeJob(payload);
      this.applyOptimizationResult(res);
    }
  }

  handleWorkerMessage(msg) {
    this.busy = false;
    if (!msg.ok || this.sim.failed) return;
    if (msg.result && msg.result.chosenCard !== undefined) {
      this.applyRewardResult(msg.result);
    } else if (msg.result) {
      this.applyOptimizationResult(msg.result);
    }
  }

  applyRewardResult(res) {
    const sim = this.sim;
    if (sim.failed) return;
    if (sim.pendingRewards.includes(res.milestoneIndex)) {
      const offer = this.world.rewardOffer(res.milestoneIndex);
      sim.applyReward(res.milestoneIndex, res.chosenCard, offer);
      // Immediately try applying a follow-up optimization or the winning plan
      const win = res.evaluations?.find((e) => e.card === res.chosenCard);
      let applied = false;
      if (win && win.bestPlan) {
        const { context } = extractContextAndPlan(sim);
        if (validatePlan(win.bestPlan, context).ok) {
          this.commitPlan(win.bestPlan, context);
          applied = true;
        }
      }
      if (!applied) this.triggerOptimization();
    }
    this.lastStats.status = 'Ready';
  }

  applyOptimizationResult(res) {
    const sim = this.sim;
    if (sim.failed || !res || res.skipped || !res.bestPlan) {
      this.lastStats.status = 'Ready';
      return;
    }

    this.lastStats.cycles++;
    this.lastStats.lastCost = res.currentCost;
    this.lastStats.lastBestCost = res.bestCost;
    this.lastStats.lastEvaluations = res.stats.evaluations;
    this.lastStats.lastAcceptedWorsening = res.stats.acceptedWorsening;
    this.lastStats.lastExecutionMs = res.stats.executionTimeMs;
    this.lastStats.status = 'Ready';

    const improvement = res.currentCost - res.bestCost;
    if (Number.isFinite(res.currentCost) && improvement < this.config.optimizer.minImprovement) {
      return;
    }

    // Re-validate candidate against the CURRENT live simulation state (guarding against stale worker results)
    const { context } = extractContextAndPlan(sim);
    if (!validatePlan(res.bestPlan, context).ok) {
      // Safe repair: drop any live train keys that vanished or remap carefully? Better: discard stale result cleanly.
      return;
    }
    this.commitPlan(res.bestPlan, context);
  }

  commitPlan(plan, context) {
    const pending = applyPlanToSimulation(this.sim, plan, context);
    if (pending && pending.length > 0) {
      this.pendingTrainPlacements.push(...pending);
    }
  }
}
