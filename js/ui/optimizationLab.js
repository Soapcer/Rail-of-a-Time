/**
 * Dedicated Optimization Lab UI.
 *
 * Compares Simulated Annealing against an independent Random Search baseline
 * on identical controlled scenarios using the exact same Simulation evaluator.
 * Runs asynchronously in a Web Worker when available.
 */

import { CONFIG } from '../config.js';
import { World } from '../core/world.js';
import { Simulation } from '../core/simulation.js';
import { extractContextAndPlan, applyPlanToSimulation } from '../optimization/encoding.js';
import { runLabExperiment } from '../optimization/optimizationWorker.js';
import { Renderer } from '../rendering/renderer.js';
import { Camera } from '../rendering/camera.js';
import { downloadText } from './results.js';

export class OptimizationLabUI {
  constructor(container, getTheme, onBack) {
    this.container = container;
    this.getTheme = getTheme;
    this.onBack = onBack;
    this.lastResult = null;
    this.worker = null;
    this.running = false;
  }

  render() {
    const lab = CONFIG.lab;
    this.container.innerHTML = `
      <div class="lab-shell">
        <header class="lab-header">
          <div>
            <span class="pill-badge">Optimization Lab</span>
            <h2>Simulated Annealing vs Random Search</h2>
            <p class="muted">Controlled, reproducible experiments sharing identical scenarios, demand rollouts, and evaluation budgets.</p>
          </div>
          <div class="lab-top-actions">
            <button class="btn secondary" id="lab-export-csv" disabled>Export CSV</button>
            <button class="btn secondary" id="lab-export-json" disabled>Export JSON</button>
            <button class="btn ghost" id="lab-back">Back to Menu</button>
          </div>
        </header>

        <div class="lab-layout">
          <aside class="lab-controls panel-sub">
            <h4>Experiment Configuration</h4>
            <label class="field">
              <span>World Seed</span>
              <input type="text" id="lab-seed" value="KL-LAB-2026" maxlength="64">
            </label>
            <label class="field">
              <span>Difficulty</span>
              <select id="lab-diff">
                <option value="easy">Easy</option>
                <option value="normal" selected>Normal</option>
                <option value="hard">Hard</option>
              </select>
            </label>
            <label class="field">
              <span>Algorithm Comparison</span>
              <select id="lab-algo">
                <option value="both" selected>SA vs Random Search</option>
                <option value="sa">Simulated Annealing Only</option>
                <option value="rs">Random Search Only</option>
              </select>
            </label>
            <div class="field-row">
              <label class="field">
                <span>Stations</span>
                <input type="number" id="lab-stations" min="4" max="30" value="${lab.defaultStations}">
              </label>
              <label class="field">
                <span>Repeated Runs</span>
                <input type="number" id="lab-runs" min="1" max="10" value="${lab.defaultRuns}">
              </label>
            </div>
            <div class="field-row">
              <label class="field">
                <span>Eval Budget</span>
                <input type="number" id="lab-budget" min="30" max="600" step="10" value="${lab.defaultBudget}">
              </label>
              <label class="field">
                <span>Horizon (s)</span>
                <input type="number" id="lab-horizon" min="20" max="120" step="5" value="${lab.defaultHorizon}">
              </label>
            </div>
            <div class="field-row">
              <label class="field">
                <span>SA Cooling Rate α</span>
                <input type="number" id="lab-cooling" min="0.80" max="0.999" step="0.005" value="${lab.defaultCoolingRate}">
              </label>
              <label class="field">
                <span>SA Init Accept p₀</span>
                <input type="number" id="lab-accept" min="0.10" max="0.90" step="0.05" value="${lab.defaultInitialAcceptance}">
              </label>
            </div>
            <button class="btn primary full" id="lab-run">Run Experiment</button>
            <p class="muted small" id="lab-status">Ready. Press Run Experiment to execute real optimization rollouts.</p>
          </aside>

          <section class="lab-results" id="lab-output">
            <div class="lab-empty">
              <p>Configure parameters on the left and click <strong>Run Experiment</strong>.</p>
              <p class="muted small">All metrics, convergence curves, and network maps are computed live without fabricated data.</p>
            </div>
          </section>
        </div>
      </div>
    `;

    this.container.querySelector('#lab-back').addEventListener('click', () => this.onBack());
    this.container.querySelector('#lab-run').addEventListener('click', () => this.execute());
    this.container.querySelector('#lab-export-csv').addEventListener('click', () => this.exportCsv());
    this.container.querySelector('#lab-export-json').addEventListener('click', () => this.exportJson());
  }

  buildScenario(seed, difficultyKey, targetStations) {
    const world = new World(seed, difficultyKey, CONFIG);
    // Advance until targetStations exist (capped at 1200s)
    let t = 0;
    while (world.stations.length < targetStations && t < 1200) {
      t += 10;
      world.advanceTo(t);
    }
    const sim = new Simulation(world.env, world, {
      label: 'lab-scenario',
      failureEnabled: false,
      rewardsEnabled: false,
      recordHistory: false,
      visualEvents: false,
    });
    const res = CONFIG.lab.resources;
    sim.inventory.lineSlots = res.lineSlots;
    sim.inventory.trains = { ...res.trains };
    sim.inventory.carriages = res.carriages;
    sim.inventory.hubs = res.hubs;

    // Step simulation up to current station spawn time + 25s so realistic passengers are waiting
    const simTarget = (world.stations[Math.min(world.stations.length - 1, targetStations - 1)]?.spawnTime || 60) + 25;
    world.advanceTo(simTarget);
    for (let x = 0; x < simTarget; x += 0.5) sim.step(0.5);

    return { world, sim, envData: world.env.toData(), baseSnapshot: sim.toSnapshot() };
  }

  execute() {
    if (this.running) return;
    const seed = this.container.querySelector('#lab-seed').value.trim() || 'KL-LAB-2026';
    const difficultyKey = this.container.querySelector('#lab-diff').value;
    const algoMode = this.container.querySelector('#lab-algo').value;
    const stationCount = Math.max(4, Math.min(30, Number(this.container.querySelector('#lab-stations').value) || 14));
    const runs = Math.max(1, Math.min(10, Number(this.container.querySelector('#lab-runs').value) || 3));
    const budget = Math.max(30, Math.min(600, Number(this.container.querySelector('#lab-budget').value) || 200));
    const horizon = Math.max(20, Math.min(120, Number(this.container.querySelector('#lab-horizon').value) || 50));
    const coolingRate = Math.max(0.8, Math.min(0.999, Number(this.container.querySelector('#lab-cooling').value) || 0.985));
    const initialAcceptance = Math.max(0.1, Math.min(0.9, Number(this.container.querySelector('#lab-accept').value) || 0.45));

    const status = this.container.querySelector('#lab-status');
    const runBtn = this.container.querySelector('#lab-run');
    this.running = true;
    runBtn.disabled = true;
    status.textContent = 'Building deterministic scenario & running optimizations...';

    const scenario = this.buildScenario(seed, difficultyKey, stationCount);
    const payload = {
      seed,
      difficultyKey,
      stationCount: scenario.sim.stations.length,
      budget,
      horizon,
      runs,
      coolingRate,
      initialAcceptance,
      envData: scenario.envData,
      baseSnapshot: scenario.baseSnapshot,
    };

    const finish = (res) => {
      this.running = false;
      runBtn.disabled = false;
      status.textContent = `Completed ${runs} run(s) × ${budget} evaluations on ${payload.stationCount} stations.`;
      this.lastResult = { ...res, algoMode, scenario };
      this.container.querySelector('#lab-export-csv').disabled = false;
      this.container.querySelector('#lab-export-json').disabled = false;
      this.renderOutput();
    };

    if (typeof Worker !== 'undefined') {
      try {
        if (this.worker) this.worker.terminate();
        this.worker = new Worker(new URL('../optimization/optimizationWorker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e) => {
          if (e.data.ok) finish(e.data.result);
          else {
            this.running = false;
            runBtn.disabled = false;
            status.textContent = `Error: ${e.data.error}`;
          }
        };
        this.worker.onerror = () => {
          finish(runLabExperiment(payload));
        };
        this.worker.postMessage({ jobId: 1, type: 'lab_experiment', payload });
        return;
      } catch {
        // fallback below
      }
    }
    setTimeout(() => finish(runLabExperiment(payload)), 10);
  }

  renderOutput() {
    const out = this.container.querySelector('#lab-output');
    const r = this.lastResult;
    if (!r) return;

    const showSA = r.algoMode !== 'rs';
    const showRS = r.algoMode !== 'sa';

    const saAgg = aggregateRuns(r.saRuns);
    const rsAgg = aggregateRuns(r.rsRuns);

    const bestSaRun = r.saRuns.slice().sort((a, b) => a.bestCost - b.bestCost)[0];
    const bestRsRun = r.rsRuns.slice().sort((a, b) => a.bestCost - b.bestCost)[0];
    const showBestRun = showSA ? bestSaRun : bestRsRun;

    out.innerHTML = `
      <div class="lab-summary-cards">
        ${showSA ? `
          <div class="metric-card accent-blue">
            <span class="metric-label">Simulated Annealing (mean best)</span>
            <strong class="metric-val">${saAgg.bestCost.toFixed(1)}</strong>
            <span class="metric-sub">Improvement: ${saAgg.improvementPct.toFixed(1)}% · ${saAgg.timeMs.toFixed(0)} ms/run</span>
          </div>
        ` : ''}
        ${showRS ? `
          <div class="metric-card accent-orange">
            <span class="metric-label">Random Search Baseline (mean best)</span>
            <strong class="metric-val">${rsAgg.bestCost.toFixed(1)}</strong>
            <span class="metric-sub">Improvement: ${rsAgg.improvementPct.toFixed(1)}% · ${rsAgg.timeMs.toFixed(0)} ms/run</span>
          </div>
        ` : ''}
        <div class="metric-card">
          <span class="metric-label">Scenario Snapshot</span>
          <strong class="metric-val">${r.stationCount} stations</strong>
          <span class="metric-sub">${r.scenario.sim.waitingCount()} waiting · ${r.budget} evals × ${r.runs} runs</span>
        </div>
      </div>

      <div class="lab-charts-grid">
        <div class="panel-sub">
          <h4>Best-so-far Cost vs Evaluations (Mean across ${r.runs} run${r.runs > 1 ? 's' : ''})</h4>
          <div class="chart-box">${buildComparisonChart(showSA ? r.saRuns : [], showRS ? r.rsRuns : [])}</div>
        </div>
        ${showSA ? `
          <div class="panel-sub">
            <h4>SA Current Cost & Temperature (Run #1)</h4>
            <div class="chart-box">${buildSaTraceChart(r.saRuns[0])}</div>
          </div>
        ` : ''}
      </div>

      <div class="panel-sub">
        <h4>Initial Network vs Best Optimized Network</h4>
        <div class="network-snapshots">
          <div class="snap-box">
            <span class="snap-label">Initial Baseline (Cost ${r.saRuns[0].initialCost.toFixed(1)})</span>
            <canvas id="lab-canvas-init" class="snap-canvas"></canvas>
          </div>
          <div class="snap-box">
            <span class="snap-label">Best ${showBestRun.algorithm} (Cost ${showBestRun.bestCost.toFixed(1)})</span>
            <canvas id="lab-canvas-best" class="snap-canvas"></canvas>
          </div>
        </div>
      </div>

      <div class="panel-sub">
        <h4>Per-Run Experimental Measurements</h4>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Algorithm</th><th>Run</th><th>Initial Cost</th><th>Best Cost</th><th>Final Cost</th>
                <th>Improv %</th><th>Evals</th><th>Time (ms)</th><th>Deliv</th><th>On-Time</th><th>Late</th>
                <th>Infra</th><th>Max Cong</th><th>Viol</th>
              </tr>
            </thead>
            <tbody>
              ${[...(showSA ? r.saRuns.map((x, i) => [x, i + 1]) : []), ...(showRS ? r.rsRuns.map((x, i) => [x, i + 1]) : [])]
                .map(([run, num]) => {
                  const m = run.bestMetrics;
                  const imp = improvementPct(run.initialCost, run.bestCost);
                  return `<tr>
                    <td>${run.algorithm}</td><td>#${num}</td>
                    <td class="num">${run.initialCost.toFixed(1)}</td>
                    <td class="num"><b>${run.bestCost.toFixed(1)}</b></td>
                    <td class="num">${run.finalCost.toFixed(1)}</td>
                    <td class="num">${imp.toFixed(1)}%</td>
                    <td class="num">${run.evaluations}</td>
                    <td class="num">${run.executionTimeMs.toFixed(0)}</td>
                    <td class="num">${m.delivered.toFixed(0)}</td>
                    <td class="num">${m.onTime.toFixed(0)}</td>
                    <td class="num">${m.late.toFixed(0)}</td>
                    <td class="num">${m.infrastructureCost.toFixed(0)}</td>
                    <td class="num">${(m.maxCongestion * 100).toFixed(0)}%</td>
                    <td class="num">${m.hardViolations}</td>
                  </tr>`;
                }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Render Initial vs Optimized networks
    requestAnimationFrame(() => {
      this.renderNetworkCanvas('lab-canvas-init', r.scenario.sim, r.initialPlan);
      this.renderNetworkCanvas('lab-canvas-best', r.scenario.sim, showBestRun.bestPlan);
    });
  }

  renderNetworkCanvas(canvasId, baseSim, plan) {
    const canvas = this.container.querySelector(`#${canvasId}`);
    if (!canvas) return;
    const sim = baseSim.clone(baseSim.events, { visualEvents: false });
    const { context } = extractContextAndPlan(sim);
    applyPlanToSimulation(sim, plan, context);
    sim.refreshRoutes();

    const renderer = new Renderer(canvas);
    renderer.setTheme(this.getTheme());
    const cam = new Camera();
    const rect = canvas.getBoundingClientRect();
    cam.setViewport(rect.width || 420, rect.height || 240);
    cam.fitStations(sim.stations, true);
    renderer.render(sim, cam, {});
  }

  exportJson() {
    if (!this.lastResult) return;
    const clean = {
      seed: this.lastResult.seed,
      difficulty: this.lastResult.difficultyKey,
      stationCount: this.lastResult.stationCount,
      budget: this.lastResult.budget,
      horizon: this.lastResult.horizon,
      runs: this.lastResult.runs,
      saRuns: this.lastResult.saRuns,
      rsRuns: this.lastResult.rsRuns,
    };
    downloadText(`roat-lab-${clean.seed}.json`, JSON.stringify(clean, null, 2), 'application/json');
  }

  exportCsv() {
    if (!this.lastResult) return;
    const header = 'algorithm,run,initialCost,bestCost,finalCost,improvementPct,evaluations,timeMs,delivered,onTime,late,infraCost,maxCongestion,hardViolations';
    const rows = [];
    const pushRuns = (list) => list.forEach((run, i) => {
      const m = run.bestMetrics;
      const imp = improvementPct(run.initialCost, run.bestCost);
      rows.push([
        run.algorithm, i + 1, run.initialCost.toFixed(3), run.bestCost.toFixed(3), run.finalCost.toFixed(3),
        imp.toFixed(2), run.evaluations, run.executionTimeMs.toFixed(1), m.delivered, m.onTime, m.late,
        m.infrastructureCost, m.maxCongestion.toFixed(3), m.hardViolations,
      ].join(','));
    });
    if (this.lastResult.algoMode !== 'rs') pushRuns(this.lastResult.saRuns);
    if (this.lastResult.algoMode !== 'sa') pushRuns(this.lastResult.rsRuns);
    downloadText(`roat-lab-${this.lastResult.seed}.csv`, [header, ...rows].join('\n'), 'text/csv');
  }
}

function improvementPct(initCost, bestCost) {
  const denom = Math.max(1, Math.abs(initCost));
  return ((initCost - bestCost) / denom) * 100;
}

function aggregateRuns(runs) {
  if (!runs || runs.length === 0) return { bestCost: 0, improvementPct: 0, timeMs: 0 };
  const n = runs.length;
  return {
    bestCost: runs.reduce((s, r) => s + r.bestCost, 0) / n,
    improvementPct: runs.reduce((s, r) => s + improvementPct(r.initialCost, r.bestCost), 0) / n,
    timeMs: runs.reduce((s, r) => s + r.executionTimeMs, 0) / n,
  };
}

function averageTrace(runs, field) {
  if (runs.length === 0) return [];
  const len = Math.min(...runs.map((r) => r.trace.length));
  const out = [];
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (const r of runs) sum += r.trace[i][field];
    out.push({ eval: runs[0].trace[i].eval, val: sum / runs.length });
  }
  return out;
}

function buildComparisonChart(saRuns, rsRuns) {
  const saAvg = averageTrace(saRuns, 'bestCost');
  const rsAvg = averageTrace(rsRuns, 'bestCost');
  const all = [...saAvg, ...rsAvg];
  if (all.length === 0) return '';
  const W = 460, H = 190, pad = 34;
  const maxE = Math.max(2, ...all.map((p) => p.eval));
  const minY = Math.min(...all.map((p) => p.val));
  const maxY = Math.max(minY + 1, ...all.map((p) => p.val));
  const sx = (e) => pad + ((W - pad * 1.4) * e) / maxE;
  const sy = (v) => (H - pad) - ((H - pad * 1.7) * (v - minY)) / (maxY - minY);
  const path = (pts) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.eval).toFixed(1)},${sy(p.val).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="lab-svg">
      <line x1="${pad}" y1="${H - pad}" x2="${W - 10}" y2="${H - pad}" stroke="currentColor" opacity="0.25"/>
      <line x1="${pad}" y1="22" x2="${pad}" y2="${H - pad}" stroke="currentColor" opacity="0.25"/>
      ${saAvg.length ? `<path d="${path(saAvg)}" fill="none" stroke="#2563d9" stroke-width="2.5"/>` : ''}
      ${rsAvg.length ? `<path d="${path(rsAvg)}" fill="none" stroke="#f0a202" stroke-width="2.5"/>` : ''}
      <text x="${pad}" y="14" font-size="11" fill="#2563d9" font-weight="600">— SA Best-so-far</text>
      <text x="${pad + 115}" y="14" font-size="11" fill="#d98200" font-weight="600">— Random Search Best-so-far</text>
      <text x="${pad - 4}" y="${H - pad}" font-size="10" text-anchor="end" fill="currentColor" opacity="0.7">${minY.toFixed(0)}</text>
      <text x="${pad - 4}" y="28" font-size="10" text-anchor="end" fill="currentColor" opacity="0.7">${maxY.toFixed(0)}</text>
      <text x="${W / 2}" y="${H - 8}" font-size="10" text-anchor="middle" fill="currentColor" opacity="0.7">Fitness Evaluations (${maxE})</text>
    </svg>
  `;
}

function buildSaTraceChart(saRun) {
  if (!saRun || !saRun.trace.length) return '';
  const tr = saRun.trace;
  const W = 460, H = 190, pad = 34;
  const maxE = tr[tr.length - 1].eval;
  const vals = tr.flatMap((p) => [p.currentCost, p.bestCost]);
  const minY = Math.min(...vals);
  const maxY = Math.max(minY + 1, ...vals);
  const maxT = Math.max(1, ...tr.map((p) => p.temperature));
  const sx = (e) => pad + ((W - pad * 1.4) * e) / maxE;
  const sy = (v) => (H - pad) - ((H - pad * 1.7) * (v - minY)) / (maxY - minY);
  const syT = (t) => (H - pad) - ((H - pad * 1.7) * t) / maxT;

  const curPath = tr.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.eval).toFixed(1)},${sy(p.currentCost).toFixed(1)}`).join(' ');
  const bestPath = tr.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.eval).toFixed(1)},${sy(p.bestCost).toFixed(1)}`).join(' ');
  const tempPath = tr.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.eval).toFixed(1)},${syT(p.temperature).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="lab-svg">
      <line x1="${pad}" y1="${H - pad}" x2="${W - 10}" y2="${H - pad}" stroke="currentColor" opacity="0.25"/>
      <path d="${tempPath}" fill="none" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="4,3"/>
      <path d="${curPath}" fill="none" stroke="#e8492f" stroke-width="1.5" opacity="0.78"/>
      <path d="${bestPath}" fill="none" stroke="#2563d9" stroke-width="2.4"/>
      <text x="${pad}" y="14" font-size="11" fill="#e8492f" font-weight="600">— Current Cost</text>
      <text x="${pad + 95}" y="14" font-size="11" fill="#2563d9" font-weight="600">— Best Cost</text>
      <text x="${pad + 175}" y="14" font-size="11" fill="#64748b" font-weight="600">┄ Temperature</text>
      <text x="${W / 2}" y="${H - 8}" font-size="10" text-anchor="middle" fill="currentColor" opacity="0.7">Accepted Worsening Moves: ${saRun.acceptedWorsening}</text>
    </svg>
  `;
}
