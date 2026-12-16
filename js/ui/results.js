/**
 * End-of-game Human vs Computer Results Screen.
 *
 * Displays:
 *   - Primary winner by total score + separate survival duration comparison
 *   - Same-time comparison when the human failed first
 *   - 11-row side-by-side statistics table
 *   - Score breakdown & failure reasons
 *   - Score-over-time SVG chart
 *   - Side-by-side (or tabbed on mobile) final network canvas snapshots
 *   - Export JSON / CSV, Copy Seed, Replay Same Seed, New Seed, Main Menu
 */

import { Renderer } from '../rendering/renderer.js';
import { Camera } from '../rendering/camera.js';

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function renderResultsScreen(container, competition, themeName, actions) {
  const res = competition.getResultsSummary();
  const h = res.human;
  const a = res.ai;

  const aiStateLabel = res.aiStatus === 'failed'
    ? 'Completed (Failed)'
    : res.aiStatus === 'capped'
      ? `Survived past limit (${formatDuration(a.survivalDuration)})`
      : 'Still running (Snapshot)';

  let headline = 'Match Complete';
  let subline = '';
  if (res.scoreWinner === 'human') {
    headline = 'Victory — Higher Transportation Score!';
  } else if (res.scoreWinner === 'computer') {
    headline = 'Computer Wins on Transportation Score';
  } else {
    headline = 'Score Tied';
  }

  if (res.survivalWinner === 'human' && res.scoreWinner === 'computer') {
    subline = 'You survived longer, while the Simulated Annealing AI achieved a higher transportation score.';
  } else if (res.survivalWinner === 'computer' && res.scoreWinner === 'human') {
    subline = 'The AI survived longer, while your network achieved a higher transportation score.';
  } else if (!res.aiComplete) {
    subline = `Note: Computer status is "${aiStateLabel}" — incomplete runs are clearly marked and never fabricated.`;
  }

  const rows = [
    ['Total score', h.score, a.score],
    ['Passengers served', h.delivered, a.delivered],
    ['On-time passengers', h.onTime, a.onTime],
    ['Late passengers served', h.lateDelivered, a.lateDelivered],
    ['Missed deadlines', h.missed, a.missed],
    ['Infrastructure Cost', h.infrastructureCost, a.infrastructureCost],
    ['Survival duration', formatDuration(h.survivalDuration), formatDuration(a.survivalDuration)],
    ['Stations connected', `${h.stationsConnected}/${h.totalStations}`, `${a.stationsConnected}/${a.totalStations}`],
    ['Railway lines used', h.linesUsed, a.linesUsed],
    ['Trains assigned', h.trainsAssigned, a.trainsAssigned],
    ['Milestone rewards received', h.rewardsReceived, a.rewardsReceived],
  ];

  container.innerHTML = `
    <div class="results-scroll">
      <div class="results-card">
        <div class="results-top">
          <div>
            <span class="pill-badge">Seed: ${escapeHtml(res.seed)} · ${res.difficulty.toUpperCase()}</span>
            <h2>${headline}</h2>
            ${subline ? `<p class="muted">${subline}</p>` : ''}
          </div>
          <div class="results-actions">
            <button class="btn secondary" id="res-copy-seed">Copy Seed</button>
            <button class="btn secondary" id="res-export-json">Export JSON</button>
            <button class="btn secondary" id="res-export-csv">Export CSV</button>
          </div>
        </div>

        ${res.sameTimeComparison ? `
          <div class="callout-bar">
            <strong>Same-time comparison at ${formatDuration(res.sameTimeComparison.time)}:</strong>
            Human score <b>${res.sameTimeComparison.human.score}</b> (${res.sameTimeComparison.human.delivered} served)
            vs Computer score <b>${res.sameTimeComparison.ai.score}</b> (${res.sameTimeComparison.ai.delivered} served).
            Computer status: <b>${aiStateLabel}</b>.
          </div>
        ` : ''}

        <div class="results-grid-2">
          <div class="panel-sub">
            <h4>Comparison Summary</h4>
            <table class="data-table">
              <thead><tr><th>Statistic</th><th>Human</th><th>Computer (SA)</th></tr></thead>
              <tbody>
                ${rows.map(([label, hv, av]) => `<tr><td>${label}</td><td class="num">${hv}</td><td class="num">${av}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>

          <div class="panel-sub">
            <h4>Score Breakdown & Failure Info</h4>
            <div class="breakdown-cols">
              <div>
                <h5>Human</h5>
                <p>Delivery rewards: <b class="pos">+${h.breakdown.deliveryPoints}</b></p>
                <p>Late penalties: <b class="neg">-${h.breakdown.latePenalty}</b></p>
                <p>Infrastructure penalty: <b class="neg">-${h.breakdown.infrastructurePenalty}</b></p>
                <p class="muted small">${h.failure ? `Failed at <b>${escapeHtml(h.failure.stationName)}</b> (${h.failure.reason}) at ${formatDuration(h.failure.time)}` : 'Active'}</p>
              </div>
              <div>
                <h5>Computer (Simulated Annealing)</h5>
                <p>Delivery rewards: <b class="pos">+${a.breakdown.deliveryPoints}</b></p>
                <p>Late penalties: <b class="neg">-${a.breakdown.latePenalty}</b></p>
                <p>Infrastructure penalty: <b class="neg">-${a.breakdown.infrastructurePenalty}</b></p>
                <p class="muted small">${a.failure ? `Failed at <b>${escapeHtml(a.failure.stationName)}</b> (${a.failure.reason}) at ${formatDuration(a.failure.time)}` : aiStateLabel}</p>
              </div>
            </div>
            <h4 style="margin-top:14px;">Score Over Time</h4>
            <div class="chart-box">${buildScoreChartSvg(h.history, a.history)}</div>
          </div>
        </div>

        <div class="panel-sub" style="margin-top:16px;">
          <div class="net-tabs-header">
            <h4>Final Railway Networks</h4>
            <div class="mobile-tabs">
              <button class="tab-btn active" data-net="both">Both</button>
              <button class="tab-btn" data-net="human">Human</button>
              <button class="tab-btn" data-net="ai">Computer</button>
            </div>
          </div>
          <div class="network-snapshots" data-mode="both">
            <div class="snap-box" data-who="human">
              <span class="snap-label">Human Network (${h.linesUsed} lines · Infra ${h.infrastructureCost})</span>
              <canvas id="res-canvas-human" class="snap-canvas"></canvas>
            </div>
            <div class="snap-box" data-who="ai">
              <span class="snap-label">Computer Network (${a.linesUsed} lines · Infra ${a.infrastructureCost})</span>
              <canvas id="res-canvas-ai" class="snap-canvas"></canvas>
            </div>
          </div>
        </div>

        <div class="results-footer">
          <button class="btn primary" id="res-replay">Replay Same Seed</button>
          <button class="btn secondary" id="res-new-seed">Play New Seed</button>
          <button class="btn ghost" id="res-menu">Main Menu</button>
        </div>
      </div>
    </div>
  `;

  // Render static snapshots of both networks
  const renderSnapshot = (canvasId, sim) => {
    const canvas = container.querySelector(`#${canvasId}`);
    if (!canvas) return;
    const renderer = new Renderer(canvas);
    renderer.setTheme(themeName);
    const cam = new Camera();
    const rect = canvas.getBoundingClientRect();
    cam.setViewport(rect.width || 480, rect.height || 260);
    cam.fitStations(sim.stations, true);
    renderer.render(sim, cam, {});
  };
  requestAnimationFrame(() => {
    renderSnapshot('res-canvas-human', competition.human);
    renderSnapshot('res-canvas-ai', competition.ai);
  });

  // Mobile network tab toggle
  const snapWrap = container.querySelector('.network-snapshots');
  container.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => {
      container.querySelectorAll('.tab-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      snapWrap.dataset.mode = b.dataset.net;
    });
  });

  container.querySelector('#res-copy-seed').addEventListener('click', () => actions.onCopySeed(res.seed));
  container.querySelector('#res-replay').addEventListener('click', () => actions.onReplaySameSeed(res.seed, res.difficulty));
  container.querySelector('#res-new-seed').addEventListener('click', () => actions.onPlayNewSeed(res.difficulty));
  container.querySelector('#res-menu').addEventListener('click', () => actions.onMenu());
  container.querySelector('#res-export-json').addEventListener('click', () => downloadText(`rail-of-a-time-${res.seed}.json`, JSON.stringify(res, null, 2), 'application/json'));
  container.querySelector('#res-export-csv').addEventListener('click', () => {
    const csv = ['metric,human,computer', ...rows.map(([k, hv, av]) => `"${k}","${hv}","${av}"`)].join('\n');
    downloadText(`rail-of-a-time-${res.seed}.csv`, csv, 'text/csv');
  });
}

function buildScoreChartSvg(hHist, aHist) {
  const all = [...hHist, ...aHist];
  if (all.length < 2) return '<p class="muted small">Not enough history samples recorded.</p>';
  const W = 440, H = 150, pad = 28;
  const maxT = Math.max(10, ...all.map((p) => p.t));
  const minS = Math.min(0, ...all.map((p) => p.score));
  const maxS = Math.max(50, ...all.map((p) => p.score));
  const sx = (t) => pad + ((W - pad * 1.4) * t) / maxT;
  const sy = (s) => (H - pad) - ((H - pad * 1.6) * (s - minS)) / Math.max(1, maxS - minS);
  const path = (pts) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.t).toFixed(1)},${sy(p.score).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="lab-svg">
      <line x1="${pad}" y1="${sy(0).toFixed(1)}" x2="${W - 10}" y2="${sy(0).toFixed(1)}" stroke="currentColor" opacity="0.2" stroke-dasharray="3,3"/>
      <path d="${path(hHist)}" fill="none" stroke="#2563d9" stroke-width="2.4"/>
      <path d="${path(aHist)}" fill="none" stroke="#e8492f" stroke-width="2.4"/>
      <text x="${pad}" y="14" font-size="11" fill="#2563d9" font-weight="600">— Human</text>
      <text x="${pad + 72}" y="14" font-size="11" fill="#e8492f" font-weight="600">— Computer (SA)</text>
    </svg>
  `;
}

export function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
