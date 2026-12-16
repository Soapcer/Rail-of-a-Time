/**
 * Modal dialogs: How to Play, Settings, About & SDG 11, and Human-Failed-First choice.
 */

import { formatDuration } from './results.js';

export function showHowToPlayModal(modalLayer) {
  modalLayer.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-panel wide">
        <div class="inspector-head">
          <h2 style="margin:0;">How to Play — Rail of a Time</h2>
          <button class="btn small ghost" id="modal-close">✕</button>
        </div>
        <ol class="howto-list">
          <li><strong>Connect stations:</strong> Drag from one station to another to build or extend a railway line (on touch devices you can also tap a station and press <em>Connect</em>).</li>
          <li><strong>Edit lines anytime:</strong> Drag a line end back to the previous station to shorten it, drag to the opposite end to close a circular loop, or drag a track segment over a station to insert it.</li>
          <li><strong>Assign trains:</strong> Drag a train from the bottom hotbar onto any active line (or tap a train chip, then tap a line). Drag a train back to the hotbar to return it safely to the depot.</li>
          <li><strong>Station &amp; passenger colours:</strong> Every station has its own colour. Small circles beside a station are passengers whose colour matches their <em>destination</em> station.</li>
          <li><strong>Passenger deadlines:</strong> Each on-time passenger circle counts down like a clock. If time runs out, it becomes a hollow ring (late): you still must deliver them for milestones, though they earn no delivery points.</li>
          <li><strong>Directional platforms:</strong> Waiting passengers line up by railway line and travel direction (› or ‹), or under <code>?</code> when no valid route exists yet.</li>
          <li><strong>Interchanges &amp; shortest stops:</strong> Passengers automatically choose the path with the <em>fewest station stops</em> and transfer at shared stations.</li>
          <li><strong>Monitor overcrowding:</strong> Stations hold 20 passengers (40 with an Interchange Hub). If a station stays above capacity until its red ring fills, your network fails.</li>
          <li><strong>Milestone rewards:</strong> Every passenger served progresses towards milestone cards (Standard Train, Shinkansen, Carriage Train, Additional Carriage, New Line, or Interchange Hub).</li>
          <li><strong>Compete against the AI:</strong> An independent computer network runs on the exact same city seed and external events. Use <em>Inspect AI</em> to compare strategies!</li>
        </ol>

        <details class="sa-box">
          <summary><strong>Academic Note: How the Computer's Simulated Annealing Works</strong></summary>
          <p style="margin:8px 0 0;">
            The computer does not follow scripted rules or peek at future spawns. Periodically—and when new stations or crowding alerts appear—it runs <strong>Simulated Annealing (SA)</strong> in a background Web Worker. Starting from its current valid network, SA tests structural &amp; resource neighbourhood moves (inserting stations, reversing segments, splitting/merging lines, reassigning trains, placing hubs) using short predictive rollouts.
            At high temperatures <em>T</em>, SA occasionally accepts worse candidate networks with probability <code>exp(−Δ / T)</code> to escape local optima. Importantly, accepting a candidate internally during search only updates SA's exploration state—only the best feasible plan found that improves on the live network is applied safely to the live trains.
          </p>
        </details>

        <div style="margin-top:16px;text-align:right;">
          <button class="btn primary" id="modal-ok">Got It</button>
        </div>
      </div>
    </div>
  `;
  modalLayer.classList.remove('hidden');
  const close = () => { modalLayer.classList.add('hidden'); modalLayer.innerHTML = ''; };
  modalLayer.querySelector('#modal-close').addEventListener('click', close);
  modalLayer.querySelector('#modal-ok').addEventListener('click', close);
}

export function showSettingsModal(modalLayer, { theme, showHints, audio, onThemeChange, onHintsChange, onMuteChange }) {
  const musicPct = Math.round((audio?.prefs.musicVol ?? 0.28) * 100);
  const sfxPct = Math.round((audio?.prefs.sfxVol ?? 0.45) * 100);
  const muted = !!audio?.prefs.muted;

  modalLayer.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-panel">
        <div class="inspector-head">
          <h2 style="margin:0;">Settings</h2>
          <button class="btn small ghost" id="modal-close">✕</button>
        </div>

        <div class="menu-form" style="margin-top:14px;">
          <div class="field">
            <span>Map Theme</span>
            <div class="diff-group" style="grid-template-columns:1fr 1fr;">
              <button class="diff-btn ${theme === 'light' ? 'active' : ''}" data-th="light">Light Map</button>
              <button class="diff-btn ${theme === 'dark' ? 'active' : ''}" data-th="dark">Dark Transit</button>
            </div>
          </div>

          <div class="field">
            <span>Music Volume (<span id="set-music-val" class="mono">${musicPct}%</span>)</span>
            <input type="range" id="set-music-vol" min="0" max="100" value="${musicPct}">
          </div>

          <div class="field">
            <span>Sound Effects Volume (<span id="set-sfx-val" class="mono">${sfxPct}%</span>)</span>
            <input type="range" id="set-sfx-vol" min="0" max="100" value="${sfxPct}">
          </div>

          <label style="display:flex;align-items:center;gap:10px;font-weight:600;font-size:0.9rem;cursor:pointer;">
            <input type="checkbox" id="set-muted" ${muted ? 'checked' : ''} style="width:auto;">
            Mute all audio
          </label>

          <label style="display:flex;align-items:center;gap:10px;font-weight:600;font-size:0.9rem;cursor:pointer;">
            <input type="checkbox" id="set-hints" ${showHints ? 'checked' : ''} style="width:auto;">
            Show opening gameplay hint banner
          </label>

          <div class="sa-box">
            <strong>Desktop Shortcuts</strong>
            <p class="small muted" style="margin:6px 0 0;">
              <code>Space</code> Pause/Resume · <code>1–7</code> Select line colour · <code>Tab</code> Inspect AI · <code>F</code> Fit camera · <code>Esc</code> Cancel drag/tool
            </p>
          </div>
        </div>

        <div style="text-align:right;">
          <button class="btn primary" id="modal-ok">Done</button>
        </div>
      </div>
    </div>
  `;
  modalLayer.classList.remove('hidden');
  const close = () => { modalLayer.classList.add('hidden'); modalLayer.innerHTML = ''; };
  modalLayer.querySelector('#modal-close').addEventListener('click', close);
  modalLayer.querySelector('#modal-ok').addEventListener('click', close);
  modalLayer.querySelectorAll('[data-th]').forEach((btn) => {
    btn.addEventListener('click', () => {
      modalLayer.querySelectorAll('[data-th]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      onThemeChange(btn.dataset.th);
    });
  });
  modalLayer.querySelector('#set-hints').addEventListener('change', (e) => onHintsChange(e.target.checked));
  modalLayer.querySelector('#set-music-vol').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    modalLayer.querySelector('#set-music-val').textContent = `${v}%`;
    audio?.setMusicVolume(v / 100);
  });
  modalLayer.querySelector('#set-sfx-vol').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    modalLayer.querySelector('#set-sfx-val').textContent = `${v}%`;
    audio?.setSfxVolume(v / 100);
  });
  modalLayer.querySelector('#set-muted').addEventListener('change', (e) => {
    audio?.setMuted(e.target.checked);
    onMuteChange?.();
  });
}

export function showAboutSdgModal(modalLayer) {
  modalLayer.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-panel wide">
        <div class="inspector-head">
          <h2 style="margin:0;">About &amp; SDG 11</h2>
          <button class="btn small ghost" id="modal-close">✕</button>
        </div>

        <p style="line-height:1.55;">
          <strong>Rail of a Time</strong> is an interactive metropolitan railway strategy game and optimization showcase built entirely in client-side HTML5, CSS3, Vanilla JavaScript, and Canvas.
        </p>

        <div class="sa-box">
          <span class="pill-badge">SDG 11 — Sustainable Cities and Communities</span>
          <p style="margin:8px 0 6px;">
            Target 11.2 emphasizes access to safe, affordable, accessible, and sustainable public transport systems. Rail of a Time illustrates the real planning trade-offs behind growing urban rail networks:
          </p>
          <ul class="howto-list" style="margin:4px 0 0;">
            <li><strong>Network connectivity &amp; accessibility:</strong> Ensuring every district has a timely route while balancing direct lines versus transfers.</li>
            <li><strong>Congestion &amp; hub capacity:</strong> Identifying bottlenecks before stations overcrowd.</li>
            <li><strong>Infrastructure &amp; geography:</strong> Weighing the construction cost of river bridges and mountain tunnels against detour delays.</li>
            <li><strong>Fleet allocation:</strong> Balancing high-speed lower-capacity sets (Shinkansen) against high-capacity slower rolling stock (Carriage Trains).</li>
          </ul>
          <p class="small muted" style="margin:8px 0 0;">
            Note: Rail of a Time is an educational simulation designed to build intuition about transit optimization challenges rather than a direct tool for real-world city engineering.
          </p>
        </div>

        <div style="margin-top:16px;text-align:right;">
          <button class="btn primary" id="modal-ok">Close</button>
        </div>
      </div>
    </div>
  `;
  modalLayer.classList.remove('hidden');
  const close = () => { modalLayer.classList.add('hidden'); modalLayer.innerHTML = ''; };
  modalLayer.querySelector('#modal-close').addEventListener('click', close);
  modalLayer.querySelector('#modal-ok').addEventListener('click', close);
}

export function showHumanFailedModal(modalLayer, competition, { onSpectate, onFinishHeadless, onViewResults }) {
  const snap = competition.humanFailureSnapshot || {
    time: competition.human.time,
    human: competition.summarize(competition.human),
    ai: competition.summarize(competition.ai),
  };

  modalLayer.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-panel">
        <span class="pill-badge" style="background:rgba(220,38,38,0.12);color:var(--danger);">Network Overcrowded</span>
        <h2 style="margin:8px 0 6px;">${snap.human.failure?.stationName || 'Station'} Exceeded Capacity</h2>
        <p class="muted" style="margin:0 0 12px;">
          Your railway failed at <strong>${formatDuration(snap.time)}</strong>, while the Simulated Annealing AI is still active.
        </p>

        <div class="panel-sub" style="margin-bottom:14px;">
          <h4 style="margin-bottom:8px;">Same-Time Comparison at ${formatDuration(snap.time)}</h4>
          <table class="data-table">
            <thead><tr><th>Metric</th><th>Human</th><th>Computer (SA)</th></tr></thead>
            <tbody>
              <tr><td>Score</td><td class="num">${snap.human.score}</td><td class="num">${snap.ai.score}</td></tr>
              <tr><td>Served</td><td class="num">${snap.human.delivered}</td><td class="num">${snap.ai.delivered}</td></tr>
              <tr><td>On-time</td><td class="num">${snap.human.onTime}</td><td class="num">${snap.ai.onTime}</td></tr>
              <tr><td>Missed deadlines</td><td class="num">${snap.human.missed}</td><td class="num">${snap.ai.missed}</td></tr>
            </tbody>
          </table>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          <button class="btn primary" id="hf-spectate">Spectate Computer Network</button>
          <button class="btn secondary" id="hf-finish">Finish AI Simulation (Headless, up to +10 min)</button>
          <button class="btn ghost" id="hf-results">Go Straight to Results Screen</button>
        </div>
      </div>
    </div>
  `;
  modalLayer.classList.remove('hidden');
  const close = () => { modalLayer.classList.add('hidden'); modalLayer.innerHTML = ''; };
  modalLayer.querySelector('#hf-spectate').addEventListener('click', () => { close(); onSpectate(); });
  modalLayer.querySelector('#hf-finish').addEventListener('click', () => { close(); onFinishHeadless(); });
  modalLayer.querySelector('#hf-results').addEventListener('click', () => { close(); onViewResults(); });
}
