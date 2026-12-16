/**
 * Human vs Computer Competition Coordinator.
 *
 * Owns one shared `World` (seed, difficulty, terrain, progressive station and
 * passenger schedules, milestone reward offers) and two independent `Simulation`
 * instances: `human` and `ai`.
 *
 * Both competitors advance on the exact same simulation clock while active.
 * If the human has a reward overlay open, both clocks pause.
 * If the human fails before the AI, we snapshot the same-time comparison at
 * human failure, allow spectating the AI, or fast-finishing the AI headless
 * within a documented simulation-time cap without fabricating statistics.
 */

import { CONFIG } from '../config.js';
import { World } from './world.js';
import { Simulation } from './simulation.js';
import { AIController } from '../optimization/aiController.js';

export class Competition {
  constructor(seed, difficultyKey = 'normal', options = {}) {
    this.seed = String(seed);
    this.difficultyKey = difficultyKey;
    this.config = options.config || CONFIG;
    this.world = new World(this.seed, this.difficultyKey, this.config);

    this.human = new Simulation(this.world.env, this.world, {
      label: 'human',
      failureEnabled: true,
      rewardsEnabled: true,
      recordHistory: true,
      visualEvents: true,
    });
    this.ai = new Simulation(this.world.env, this.world, {
      label: 'computer',
      failureEnabled: true,
      rewardsEnabled: true,
      recordHistory: true,
      visualEvents: !options.headless,
    });

    this.aiController = new AIController(this.ai, this.world, {
      headless: !!options.headless,
      useWorker: options.useWorker,
    });

    this.paused = false;
    this.clock = 0;
    this.humanFailureSnapshot = null; // Comparison at exact moment human failed
    this.aiStatus = 'active'; // 'active' | 'failed' | 'capped'
    this.aiCapLimit = null;
  }

  destroy() {
    this.aiController.destroy();
  }

  get isRewardModalPending() {
    return !this.human.failed && this.human.pendingRewards.length > 0;
  }

  step(dt) {
    if (this.paused || this.isRewardModalPending) return;
    if (this.human.failed && this.ai.failed) return;

    const targetTime = this.clock + dt;
    this.world.advanceTo(targetTime);
    this.clock = targetTime;

    if (!this.human.failed) {
      this.human.step(dt);
      if (this.human.failed && !this.humanFailureSnapshot) {
        this.humanFailureSnapshot = {
          time: this.human.time,
          human: this.summarize(this.human),
          ai: this.summarize(this.ai),
        };
      }
    }

    if (!this.ai.failed && this.aiStatus === 'active') {
      this.ai.step(dt);
      this.aiController.update();
      if (this.ai.failed) {
        this.aiStatus = 'failed';
      }
    }
  }

  /**
   * Finishes the remaining AI simulation without rendering (used when the human
   * fails first and clicks "Finish AI Simulation"). Runs up to `maxExtraSimSeconds`
   * (or `maxWallMs`) cleanly without inventing outcomes if the AI survives past the cap.
   */
  finishAIHeadless({ maxExtraSimSeconds = 600, maxWallMs = 5000 } = {}) {
    if (this.ai.failed) {
      this.aiStatus = 'failed';
      return this.getResultsSummary();
    }
    // Switch AI controller to synchronous evaluation for deterministic headless finish
    const wasWorker = this.aiController.useWorker;
    this.aiController.destroy();
    this.aiController.useWorker = false;
    this.aiController.headless = true;
    this.aiController.busy = false;

    const dt = 0.1; // larger fixed step for fast headless catchup while keeping accuracy
    const endClock = this.clock + maxExtraSimSeconds;
    const tStart = performance.now();

    while (!this.ai.failed && this.clock < endClock && (performance.now() - tStart) < maxWallMs) {
      const next = this.clock + dt;
      this.world.advanceTo(next);
      this.clock = next;
      this.ai.step(dt);
      this.aiController.update();
    }

    if (this.ai.failed) {
      this.aiStatus = 'failed';
    } else {
      this.aiStatus = 'capped';
      this.aiCapLimit = this.ai.time;
    }

    void wasWorker;
    return this.getResultsSummary();
  }

  summarize(sim) {
    return {
      score: sim.score,
      breakdown: sim.scoreBreakdown(),
      delivered: sim.stats.delivered,
      onTime: sim.stats.onTime,
      lateDelivered: sim.stats.lateDelivered,
      missed: sim.stats.missed,
      infrastructureCost: sim.infrastructure.cost,
      survivalDuration: sim.time,
      stationsConnected: sim.connectedStationCount(),
      totalStations: sim.stations.length,
      linesUsed: sim.activeLines().length,
      trainsAssigned: sim.trains.filter((t) => !t.removing && !t.returned).length,
      rewardsReceived: sim.rewardsTaken.length,
      failed: sim.failed,
      failure: sim.failure ? { ...sim.failure } : null,
      history: sim.history.slice(),
    };
  }

  getResultsSummary() {
    const human = this.summarize(this.human);
    const ai = this.summarize(this.ai);
    let scoreWinner = 'tie';
    if (human.score > ai.score) scoreWinner = 'human';
    else if (ai.score > human.score) scoreWinner = 'computer';

    let survivalWinner = 'tie';
    if (human.failed && !ai.failed) survivalWinner = 'computer';
    else if (ai.failed && !human.failed) survivalWinner = 'human';
    else if (human.survivalDuration > ai.survivalDuration + 0.05) survivalWinner = 'human';
    else if (ai.survivalDuration > human.survivalDuration + 0.05) survivalWinner = 'computer';

    return {
      seed: this.seed,
      difficulty: this.difficultyKey,
      human,
      ai,
      aiStatus: this.aiStatus, // 'active' (not yet failed), 'failed' (completed), 'capped' (survived past fast-finish limit)
      aiComplete: this.ai.failed,
      scoreWinner,
      survivalWinner,
      sameTimeComparison: this.humanFailureSnapshot,
    };
  }
}
