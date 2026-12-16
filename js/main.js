/**
 * Rail of a Time - Application Entry & Screen Orchestration.
 */

import { CONFIG } from './config.js';
import { normalizeSeed, randomSeedSuggestion } from './core/random.js';
import { Competition } from './core/competition.js';
import { Camera } from './rendering/camera.js';
import { Renderer, MenuBackdrop } from './rendering/renderer.js';
import { loadThemePreference, saveThemePreference } from './rendering/theme.js';
import { InputHandler } from './ui/inputHandler.js';
import { renderRewardModal, cardIconSvg } from './ui/rewardCards.js';
import { renderResultsScreen, formatDuration } from './ui/results.js';
import { OptimizationLabUI } from './ui/optimizationLab.js';
import { showHowToPlayModal, showSettingsModal, showAboutSdgModal, showHumanFailedModal } from './ui/modals.js';
import { AudioManager } from './audio/audioManager.js';

class App {
  constructor() {
    this.theme = loadThemePreference();
    this.showHints = this.loadHintPref();
    document.body.dataset.theme = this.theme;

    this.views = {
      menu: document.getElementById('view-menu'),
      game: document.getElementById('view-game'),
      lab: document.getElementById('view-lab'),
      results: document.getElementById('view-results'),
    };
    this.modalLayer = document.getElementById('modal-layer');

    // Menu elements
    this.audio = new AudioManager();
    this.menuBackdrop = new MenuBackdrop(document.getElementById('menu-bg-canvas'));
    this.menuBackdrop.setTheme(this.theme);
    this.seedInput = document.getElementById('menu-seed');
    this.selectedDifficulty = 'normal';

    // Game runtime state
    this.competition = null;
    this.camera = new Camera();
    this.renderer = new Renderer(document.getElementById('game-canvas'));
    this.renderer.setTheme(this.theme);
    this.selectedLineId = 0;
    this.inspectingAI = false;
    this.spectating = false;
    this.rewardModalOpen = false;
    this.humanModalShown = false;
    this.rafId = 0;
    this.lastFrameMs = 0;
    this.accumulator = 0;
    this.toastTimer = 0;

    this.input = new InputHandler(
      document.getElementById('game-canvas'),
      this.camera,
      () => ({
        sim: this.activeDisplaySim(),
        readOnly: this.inspectingAI || this.spectating,
        selectedLineId: this.selectedLineId,
        hotbarElement: document.getElementById('game-hotbar'),
      }),
      {
        onSelectLine: (id) => { this.selectedLineId = id; this.updateHotbar(); },
        onSelectStation: (id) => this.renderInspector({ type: 'station', id }),
        onSelectTrain: (id) => this.renderInspector({ type: 'train', id }),
        onToast: (msg, err) => this.showToast(msg, err),
        onNetworkEdited: () => {
          this.updateHotbar();
          this.updateHud();
        },
        onDragGhost: (item, x, y, visible) => this.updateDragGhost(item, x, y, visible),
        onArmedChange: (tool) => this.updateArmedBanner(tool),
        onSound: (name, ...args) => this.playSound(name, ...args),
      },
    );

    this.labUI = new OptimizationLabUI(
      this.views.lab,
      () => this.theme,
      () => this.showView('menu'),
    );

    this.bindMenuEvents();
    this.bindGameEvents();
    this.bindGlobalUiClickSfx();
    this.updateMuteButton();
    this.showView('menu');
  }

  playSound(name, ...args) {
    if (this.audio && typeof this.audio[name] === 'function') {
      this.audio[name](...args);
    }
  }

  bindGlobalUiClickSfx() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest?.('.btn, .diff-btn, .line-slot, .mini-btn, .tab-btn, .reward-card');
      if (btn && !btn.disabled) {
        this.audio.uiClick();
      }
    });
  }

  updateMuteButton() {
    const btn = document.getElementById('btn-mute');
    if (btn) btn.textContent = this.audio.prefs.muted ? '🔇' : '🔊';
  }

  loadHintPref() {
    try { return localStorage.getItem('roat_hints') !== '0'; } catch { return true; }
  }

  saveHintPref(v) {
    this.showHints = v;
    try { localStorage.setItem('roat_hints', v ? '1' : '0'); } catch { /* ignore */ }
  }

  setTheme(name) {
    this.theme = name === 'dark' ? 'dark' : 'light';
    document.body.dataset.theme = this.theme;
    saveThemePreference(this.theme);
    this.menuBackdrop.setTheme(this.theme);
    this.renderer.setTheme(this.theme);
  }

  showView(name) {
    for (const [k, el] of Object.entries(this.views)) {
      el.classList.toggle('active', k === name);
    }
    if (name === 'menu') {
      this.menuBackdrop.start();
    } else {
      this.menuBackdrop.stop();
    }
    this.audio.setMusicForView(name);
  }

  bindMenuEvents() {
    document.querySelectorAll('.diff-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.diff-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.selectedDifficulty = btn.dataset.diff;
      });
    });

    document.getElementById('menu-rand-seed').addEventListener('click', () => {
      this.seedInput.value = randomSeedSuggestion();
    });

    document.getElementById('menu-copy-seed').addEventListener('click', () => {
      const val = this.seedInput.value.trim() || randomSeedSuggestion();
      this.seedInput.value = val;
      this.copySeed(val);
    });

    document.getElementById('btn-play').addEventListener('click', () => {
      const seed = normalizeSeed(this.seedInput.value);
      this.seedInput.value = seed;
      this.startMatch(seed, this.selectedDifficulty);
    });

    document.getElementById('btn-lab').addEventListener('click', () => {
      this.showView('lab');
      this.labUI.render();
    });

    document.getElementById('btn-howto').addEventListener('click', () => showHowToPlayModal(this.modalLayer));
    document.getElementById('btn-about').addEventListener('click', () => showAboutSdgModal(this.modalLayer));
    document.getElementById('btn-settings').addEventListener('click', () => this.openSettings());
  }

  bindGameEvents() {
    document.getElementById('hud-copy-seed').addEventListener('click', () => {
      if (this.competition) this.copySeed(this.competition.seed);
    });

    document.getElementById('btn-inspect-ai').addEventListener('click', () => {
      this.toggleInspectAI(!this.inspectingAI);
    });
    document.getElementById('btn-return-human').addEventListener('click', () => {
      this.toggleInspectAI(false);
    });

    document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      this.camera.zoomAt(1.22, this.camera.viewportWidth / 2, this.camera.viewportHeight / 2);
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      this.camera.zoomAt(1 / 1.22, this.camera.viewportWidth / 2, this.camera.viewportHeight / 2);
    });
    document.getElementById('btn-fit').addEventListener('click', () => {
      const sim = this.activeDisplaySim();
      if (sim) this.camera.resetAutoFollow(sim.stations);
    });
    document.getElementById('btn-game-help').addEventListener('click', () => showHowToPlayModal(this.modalLayer));
    document.getElementById('btn-mute').addEventListener('click', () => {
      this.audio.toggleMute();
      this.updateMuteButton();
    });
    document.getElementById('btn-game-settings').addEventListener('click', () => this.openSettings());
    document.getElementById('btn-quit').addEventListener('click', () => this.finishToResults());

    window.addEventListener('keydown', (e) => {
      if (!this.views.game.classList.contains('active')) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); this.togglePause(); }
      else if (e.code === 'Tab') { e.preventDefault(); this.toggleInspectAI(!this.inspectingAI); }
      else if (e.key === 'f' || e.key === 'F') {
        const sim = this.activeDisplaySim();
        if (sim) this.camera.resetAutoFollow(sim.stations);
      } else if (e.key === 'Escape') {
        this.input.clearArmed();
        this.renderInspector(null);
      } else if (e.key >= '1' && e.key <= '7') {
        const idx = Number(e.key) - 1;
        if (this.competition && idx < this.competition.human.inventory.lineSlots) {
          this.selectedLineId = idx;
          this.updateHotbar();
        }
      }
    });
  }

  openSettings() {
    showSettingsModal(this.modalLayer, {
      theme: this.theme,
      showHints: this.showHints,
      audio: this.audio,
      onThemeChange: (t) => this.setTheme(t),
      onHintsChange: (v) => this.saveHintPref(v),
      onMuteChange: () => this.updateMuteButton(),
    });
  }

  copySeed(seed) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(seed).then(
        () => this.showToast(`Seed "${seed}" copied`),
        () => this.showToast(`Seed: ${seed}`),
      );
    } else {
      this.showToast(`Seed: ${seed}`);
    }
  }

  startMatch(seed, difficultyKey) {
    this.stopLoop();
    if (this.competition) this.competition.destroy();

    this.competition = new Competition(seed, difficultyKey, { headless: false });
    this.selectedLineId = 0;
    this.inspectingAI = false;
    this.spectating = false;
    this.rewardModalOpen = false;
    this.humanModalShown = false;
    this.accumulator = 0;

    // Advance immediately so opening station 0 exists at t ~ 0.6..2s cleanly
    this.competition.world.advanceTo(0.05);
    this.camera.autoFollow = true;
    this.camera.fitStations(this.competition.human.stations, true);

    document.getElementById('hud-diff').textContent = difficultyKey.toUpperCase();
    document.getElementById('hud-seed').textContent = `Seed: ${seed}`;
    document.getElementById('ai-inspect-banner').classList.add('hidden');
    document.getElementById('btn-inspect-ai').textContent = 'Inspect AI';
    document.getElementById('btn-pause').textContent = 'Pause';
    document.getElementById('inspector-pill').classList.add('hidden');

    this.showView('game');
    this.updateHotbar();
    this.updateHud();
    this.startLoop();
  }

  activeDisplaySim() {
    if (!this.competition) return null;
    return (this.inspectingAI || this.spectating) ? this.competition.ai : this.competition.human;
  }

  toggleInspectAI(on) {
    if (!this.competition) return;
    this.inspectingAI = on;
    document.getElementById('ai-inspect-banner').classList.toggle('hidden', !on);
    document.getElementById('btn-inspect-ai').textContent = on ? 'My Network' : 'Inspect AI';
    this.input.clearArmed();
    this.renderInspector(null);
    this.updateHotbar();
  }

  togglePause() {
    if (!this.competition) return;
    this.competition.paused = !this.competition.paused;
    document.getElementById('btn-pause').textContent = this.competition.paused ? 'Resume' : 'Pause';
    this.showToast(this.competition.paused ? 'Simulation Paused' : 'Simulation Resumed');
  }

  startLoop() {
    this.lastFrameMs = performance.now();
    const tick = (now) => {
      const rawDt = Math.min(CONFIG.simulation.maxFrameDelta, Math.max(0, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      this.frame(rawDt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    cancelAnimationFrame(this.rafId);
  }

  frame(rawDt) {
    const comp = this.competition;
    if (!comp) return;

    // Fixed simulation step for frame-rate independence
    const fixedDt = CONFIG.simulation.fixedDt;
    if (!comp.paused && !comp.isRewardModalPending) {
      this.accumulator += rawDt;
      let sub = 0;
      while (this.accumulator >= fixedDt && sub < 12) {
        comp.step(fixedDt);
        this.accumulator -= fixedDt;
        sub++;
      }
      if (sub >= 12) this.accumulator = 0;
    }

    // Check human milestone reward overlay
    if (comp.isRewardModalPending && !this.rewardModalOpen) {
      this.rewardModalOpen = true;
      this.audio.milestone();
      const mIdx = comp.human.pendingRewards[0];
      const offer = comp.world.rewardOffer(mIdx);
      renderRewardModal(this.modalLayer, mIdx, offer, comp.human, (card) => {
        comp.human.applyReward(mIdx, card, offer);
        this.rewardModalOpen = false;
        this.updateHotbar();
        this.updateHud();
        this.showToast(`Added: ${card}`);
      });
    }

    // Check failure conditions
    if (comp.human.failed && !this.humanModalShown) {
      this.humanModalShown = true;
      this.audio.gameOver();
      if (comp.ai.failed) {
        this.finishToResults();
        return;
      }
      showHumanFailedModal(this.modalLayer, comp, {
        onSpectate: () => {
          this.spectating = true;
          this.toggleInspectAI(true);
        },
        onFinishHeadless: () => {
          comp.finishAIHeadless();
          this.finishToResults();
        },
        onViewResults: () => this.finishToResults(),
      });
    } else if (this.spectating && comp.ai.failed) {
      this.finishToResults();
      return;
    }

    const displaySim = this.activeDisplaySim();
    this.camera.update(displaySim.stations);
    this.renderer.render(displaySim, this.camera, {
      selectedStationId: this.input.selectedStationId,
      hoveredStationId: this.input.hoveredStationId,
      hoveredTrainId: this.input.hoveredTrainId,
      selectedLineId: this.selectedLineId,
      preview: this.input.preview,
      onVisualEvent: displaySim === comp.human ? (ev) => {
        if (ev.type === 'deliver') this.audio.deliver(ev.late);
        else if (ev.type === 'station') this.audio.stationSpawn();
      } : null,
    });
    if (displaySim !== comp.human) comp.human.visualEvents.length = 0;

    if (!comp.human.failed && !comp.paused && !comp.isRewardModalPending) {
      const grace = comp.human.env.graceSeconds();
      if (comp.human.stations.some((s) => s.crowdTimer / grace >= 0.72)) {
        this.audio.overcrowdWarning();
      }
    }

    this.updateHud();
  }

  finishToResults() {
    if (!this.competition) return;
    this.stopLoop();
    const comp = this.competition;
    comp.aiController.destroy();
    this.showView('results');
    renderResultsScreen(this.views.results, comp, this.theme, {
      onCopySeed: (seed) => this.copySeed(seed),
      onReplaySameSeed: (seed, diff) => this.startMatch(seed, diff),
      onPlayNewSeed: (diff) => {
        const fresh = randomSeedSuggestion();
        this.seedInput.value = fresh;
        this.startMatch(fresh, diff);
      },
      onMenu: () => this.showView('menu'),
    });
  }

  updateHud() {
    const comp = this.competition;
    if (!comp) return;
    const h = comp.human;
    const a = comp.ai;

    document.getElementById('hud-time').textContent = formatDuration(comp.clock);
    const active = this.activeDisplaySim();
    const onTimePct = active.stats.delivered > 0
      ? Math.round((active.stats.onTime / active.stats.delivered) * 100)
      : 100;

    document.getElementById('hud-score').textContent = active.score;
    document.getElementById('hud-served').textContent = active.stats.delivered;
    document.getElementById('hud-ontime').textContent = `${onTimePct}%`;
    document.getElementById('hud-infra').textContent = active.infrastructure.cost;

    document.getElementById('vs-h-score').textContent = h.score;
    document.getElementById('vs-h-meta').textContent = `${h.stats.delivered} srv · ${h.stats.missed} late`;
    document.getElementById('vs-h-status').className = `status-dot ${h.failed ? 'failed' : 'active'}`;

    document.getElementById('vs-a-score').textContent = a.score;
    document.getElementById('vs-a-meta').textContent = `${a.stats.delivered} srv · ${a.stats.missed} late`;
    document.getElementById('vs-a-status').className = `status-dot ${a.failed ? 'failed' : 'active'}`;
    document.getElementById('ai-status-text').textContent = comp.aiController.lastStats.status;

    // Milestone bar (tracks human progress)
    const prev = h.milestoneIndex > 0 ? h.milestoneThreshold(h.milestoneIndex - 1) : 0;
    const next = h.milestoneThreshold(h.milestoneIndex);
    const frac = Math.min(100, Math.max(0, ((h.stats.delivered - prev) / Math.max(1, next - prev)) * 100));
    document.getElementById('milestone-fill').style.width = `${frac}%`;
    document.getElementById('milestone-text').textContent = `${h.stats.delivered} / ${next}`;

    // Gentle onboarding hint before first line + train
    if (!this.input.armedTool) {
      const hintEl = document.getElementById('game-hint-banner');
      if (this.showHints && !this.inspectingAI && !h.failed && comp.clock < 35) {
        if (h.activeLines().length === 0 && h.stations.length >= 2) {
          hintEl.textContent = 'Tip: Drag between two stations to build your first railway line.';
          hintEl.classList.remove('hidden');
        } else if (h.activeLines().length > 0 && h.trains.length === 0) {
          hintEl.textContent = 'Tip: Drag a Standard Train from the bottom hotbar onto your line.';
          hintEl.classList.remove('hidden');
        } else {
          hintEl.classList.add('hidden');
        }
      } else {
        hintEl.classList.add('hidden');
      }
    }
  }

  updateArmedBanner(tool) {
    const hintEl = document.getElementById('game-hint-banner');
    if (!tool) {
      hintEl.classList.add('hidden');
      this.updateHotbar();
      return;
    }
    const labels = {
      train: 'Tap any railway line on the map to place this train (Esc to cancel)',
      carriage: 'Tap a compatible train to attach a carriage (Esc to cancel)',
      hub: 'Tap any station to upgrade it to an Interchange Hub (Esc to cancel)',
      connect: `Tap destination station to connect from ${this.competition?.human.stations[tool.fromStation]?.name || 'station'}`,
    };
    hintEl.textContent = labels[tool.kind] || '';
    hintEl.classList.remove('hidden');
    this.updateHotbar();
  }

  updateHotbar() {
    const sim = this.competition?.human;
    if (!sim) return;

    const linesEl = document.getElementById('hotbar-lines');
    linesEl.innerHTML = '';
    for (let i = 0; i < sim.config.resources.maxLineSlots; i++) {
      const unlocked = i < sim.inventory.lineSlots;
      const inUse = sim.lines[i] !== null;
      const btn = document.createElement('button');
      btn.className = `line-slot ${i === this.selectedLineId ? 'selected' : ''} ${!unlocked ? 'locked' : ''} ${inUse ? 'in-use' : ''}`;
      btn.title = unlocked
        ? `${sim.config.lineColors[i].name} Line (${inUse ? `${sim.lines[i].stations.length} stops` : 'Available'})`
        : 'Locked (unlock via Milestone Reward)';
      btn.innerHTML = `<span class="line-slot-dot" style="background:${sim.config.lineColors[i].hex}"></span>`;
      if (unlocked) {
        btn.addEventListener('click', () => {
          this.selectedLineId = i;
          this.updateHotbar();
          if (sim.lines[i]) this.renderInspector({ type: 'line', id: i });
        });
      }
      linesEl.appendChild(btn);
    }

    const fleetEl = document.getElementById('hotbar-fleet');
    const armed = this.input.armedTool;
    const chips = [
      { kind: 'train', type: 'standard', icon: 'standard', count: sim.inventory.trains.standard, label: 'Standard' },
      { kind: 'train', type: 'carriage', icon: 'carriageTrain', count: sim.inventory.trains.carriage, label: 'Carriage' },
      { kind: 'train', type: 'shinkansen', icon: 'shinkansen', count: sim.inventory.trains.shinkansen, label: 'Shinkansen' },
      { kind: 'carriage', icon: 'carriage', count: sim.inventory.carriages, label: '+Carriage' },
      { kind: 'hub', icon: 'hub', count: sim.inventory.hubs, label: 'Hub' },
    ];

    fleetEl.innerHTML = '';
    for (const c of chips) {
      if (c.type && c.type !== 'standard' && c.count === 0) continue; // keep hotbar compact until earned
      const isArmed = armed && armed.kind === c.kind && (!c.type || armed.type === c.type);
      const el = document.createElement('button');
      el.className = `res-chip ${c.count === 0 ? 'empty' : ''} ${isArmed ? 'armed' : ''}`;
      el.title = `${c.label}: drag onto map or tap to place`;
      el.innerHTML = `${cardIconSvg(c.icon)}<span class="mono">×${c.count}</span>`;
      if (c.count > 0 && !this.inspectingAI && !this.spectating) {
        el.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this.input.startHotbarDrag(e, { kind: c.kind, type: c.type, label: c.label });
        });
      }
      fleetEl.appendChild(el);
    }
  }

  renderInspector(target) {
    const pill = document.getElementById('inspector-pill');
    const sim = this.activeDisplaySim();
    const readOnly = this.inspectingAI || this.spectating || !sim || sim.failed;
    if (!target || !sim || target.id < 0) {
      pill.classList.add('hidden');
      pill.innerHTML = '';
      return;
    }

    if (target.type === 'station') {
      const s = sim.stations[target.id];
      if (!s) { pill.classList.add('hidden'); return; }
      const cap = sim.stationCapacity(s);
      const linesHere = sim.activeLines().filter((l) => l.stations.includes(s.id));
      const canConnect = !readOnly && (sim.activeLines().some((l) => !l.circular && (l.stations[0] === s.id || l.stations[l.stations.length - 1] === s.id)) || sim.freeLineSlot() >= 0);

      pill.innerHTML = `
        <div class="inspector-head">
          <div class="inspector-title">
            <span class="swatch" style="background:${s.color}"></span>
            <span>${s.name}</span>
          </div>
          <button class="mini-btn" id="insp-close">✕</button>
        </div>
        <div class="small muted">Waiting: <strong>${s.waiting.length} / ${cap}</strong> · Served: <strong>${s.delivered}</strong>${s.hub ? ' · Hub' : ''}</div>
        <div class="inspector-lines">
          ${linesHere.map((l) => `
            <div class="inspector-line-row">
              <span class="line-badge"><span class="line-dot" style="background:${l.color}"></span>${sim.config.lineColors[l.id].name}${l.circular ? ' (Loop)' : ''}</span>
              ${readOnly ? '' : `
                <div style="display:flex;gap:4px;">
                  <button class="mini-btn" data-act="move-left" data-line="${l.id}" title="Move earlier">←</button>
                  <button class="mini-btn" data-act="move-right" data-line="${l.id}" title="Move later">→</button>
                  <button class="mini-btn" data-act="remove-st" data-line="${l.id}" title="Remove station">✕</button>
                </div>
              `}
            </div>
          `).join('')}
        </div>
        ${readOnly ? '' : `
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            ${canConnect ? '<button class="btn small primary" id="insp-connect">Connect From Here</button>' : ''}
            ${!s.hub && sim.inventory.hubs > 0 ? '<button class="btn small secondary" id="insp-hub">Upgrade to Hub</button>' : ''}
          </div>
        `}
      `;
      pill.classList.remove('hidden');
      pill.querySelector('#insp-close').addEventListener('click', () => {
        this.input.selectedStationId = -1;
        this.renderInspector(null);
      });
      pill.querySelector('#insp-connect')?.addEventListener('click', () => {
        const plan = this.input.resolveLineDragTarget(sim, s.id, this.selectedLineId);
        if (plan) {
          this.input.armTool({ kind: 'connect', ...plan });
          this.renderInspector(null);
        }
      });
      pill.querySelector('#insp-hub')?.addEventListener('click', () => {
        const res = sim.placeHub(s.id);
        this.audio[res.ok ? 'hubUpgrade' : 'error']();
        this.showToast(res.ok ? `Hub built at ${s.name}` : res.reason, !res.ok);
        this.updateHotbar();
        this.renderInspector(target);
      });
      pill.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const lid = Number(btn.dataset.line);
          const act = btn.dataset.act;
          let res;
          if (act === 'move-left') res = sim.moveStationInLine(lid, s.id, -1);
          else if (act === 'move-right') res = sim.moveStationInLine(lid, s.id, 1);
          else if (act === 'remove-st') res = sim.removeStationFromLine(lid, s.id);
          if (res && res.ok) this.audio[act === 'remove-st' ? 'lineShorten' : 'lineConnect'](lid, false);
          else if (res && !res.ok) { this.audio.error(); this.showToast(res.reason, true); }
          this.updateHotbar();
          this.renderInspector(target);
        });
      });
    } else if (target.type === 'line') {
      const l = sim.lines[target.id];
      if (!l) { pill.classList.add('hidden'); return; }
      const trains = sim.servingTrains(l);
      pill.innerHTML = `
        <div class="inspector-head">
          <div class="inspector-title">
            <span class="line-dot" style="background:${l.color}"></span>
            <span>${sim.config.lineColors[l.id].name} Line</span>
          </div>
          <button class="mini-btn" id="insp-close">✕</button>
        </div>
        <div class="small muted">${l.stations.length} stations · ${trains.length} train(s) · ${l.circular ? 'Circular' : 'Open'}</div>
        ${readOnly ? '' : `
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            ${l.stations.length >= 3 ? `<button class="btn small secondary" id="insp-loop">${l.circular ? 'Open Loop' : 'Close Loop'}</button>` : ''}
            <button class="btn small danger" id="insp-del-line">Delete Line</button>
          </div>
        `}
      `;
      pill.classList.remove('hidden');
      pill.querySelector('#insp-close').addEventListener('click', () => this.renderInspector(null));
      pill.querySelector('#insp-loop')?.addEventListener('click', () => {
        const res = sim.setCircular(l.id, !l.circular);
        if (res.ok) this.audio.lineConnect(l.id, !l.circular);
        else { this.audio.error(); this.showToast(res.reason, true); }
        this.updateHotbar();
        this.renderInspector(target);
      });
      pill.querySelector('#insp-del-line')?.addEventListener('click', () => {
        sim.deleteLine(l.id);
        this.audio.lineDelete();
        this.showToast('Line removed (trains returning safely)');
        this.updateHotbar();
        this.renderInspector(null);
      });
    } else if (target.type === 'train') {
      const t = sim.trains.find((x) => x.id === target.id);
      if (!t || t.returned) { pill.classList.add('hidden'); return; }
      const meta = sim.config.trains.types[t.type];
      const canCarriage = !readOnly && sim.inventory.carriages > 0 && meta.acceptsCarriages && t.carriages < sim.config.trains.maxCarriagesPerTrain;
      pill.innerHTML = `
        <div class="inspector-head">
          <div class="inspector-title">
            <span class="line-dot" style="background:${t.color}"></span>
            <span>${meta.name} #${t.id}</span>
          </div>
          <button class="mini-btn" id="insp-close">✕</button>
        </div>
        <div class="small muted">Onboard: <strong>${t.passengers.length} / ${sim.trainCapacity(t)}</strong> · Speed: <strong>${sim.trainSpeed(t).toFixed(0)}</strong> · Carriages: ${t.carriages}</div>
        ${readOnly ? '' : `
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            ${canCarriage ? '<button class="btn small secondary" id="insp-add-car">+ Attach Carriage</button>' : ''}
            <button class="btn small danger" id="insp-ret-train">Return to Depot</button>
          </div>
        `}
      `;
      pill.classList.remove('hidden');
      pill.querySelector('#insp-close').addEventListener('click', () => {
        this.input.selectedTrainId = -1;
        this.renderInspector(null);
      });
      pill.querySelector('#insp-add-car')?.addEventListener('click', () => {
        const res = sim.addCarriage(t.id);
        this.audio[res.ok ? 'carriageAttach' : 'error']();
        this.showToast(res.ok ? 'Carriage attached!' : res.reason, !res.ok);
        this.updateHotbar();
        this.renderInspector(target);
      });
      pill.querySelector('#insp-ret-train')?.addEventListener('click', () => {
        const res = sim.removeTrain(t.id);
        this.audio[res.ok ? 'trainReturn' : 'error']();
        this.showToast(res.ok ? 'Train returning after next stop' : res.reason, !res.ok);
        this.updateHotbar();
        this.renderInspector(null);
      });
    }
  }

  updateDragGhost(item, x, y, visible) {
    const ghost = document.getElementById('drag-ghost');
    if (!visible || !item) {
      ghost.classList.add('hidden');
      return;
    }
    ghost.textContent = item.kind === 'train_remove' ? 'Drop here to return train' : (item.label || item.kind);
    ghost.style.left = `${x}px`;
    ghost.style.top = `${y}px`;
    ghost.classList.remove('hidden');
  }

  showToast(msg, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__railApp = new App();
});
