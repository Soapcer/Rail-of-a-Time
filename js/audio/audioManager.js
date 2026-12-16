/**
 * Audio Manager: background music tracks (LobbyTheme.mp3 & SpaceCruise.mp3)
 * plus procedural Web Audio API sound effects for UI and railway interactions.
 *
 * Purely cosmetic presentation layer: never touches simulation state or RNG.
 */

const TRACKS = {
  lobby: './audio/LobbyTheme.mp3',
  match: './audio/SpaceCruise.mp3',
};

// Pentatonic frequencies (C major / A minor pentatonic) mapped by line slot 0..6
const LINE_NOTES = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33];

export class AudioManager {
  constructor() {
    this.prefs = this.loadPrefs();
    this.desiredTrack = null; // 'lobby' | 'match'
    this.activeTrack = null;
    this.unlocked = false;

    this.audios = {
      lobby: this.createAudio(TRACKS.lobby),
      match: this.createAudio(TRACKS.match),
    };

    this.ctx = null;
    this.sfxGain = null;
    this.fadeTimers = new Map();
    this.lastDeliverSfxMs = 0;
    this.lastWarnSfxMs = 0;

    this.installUnlockListener();
  }

  createAudio(src) {
    const audio = new Audio(src);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0;
    return audio;
  }

  loadPrefs() {
    const DEFAULT_MUSIC = 0.15;
    const DEFAULT_SFX = 0.45;
    try {
      const muted = localStorage.getItem('roat_muted') === '1';
      const rawMusic = localStorage.getItem('roat_music_vol_v2');
      const rawSfx = localStorage.getItem('roat_sfx_vol_v2');
      const musicVol = rawMusic !== null && rawMusic !== '' ? Number(rawMusic) : NaN;
      const sfxVol = rawSfx !== null && rawSfx !== '' ? Number(rawSfx) : NaN;
      return {
        muted,
        musicVol: Number.isFinite(musicVol) ? Math.max(0, Math.min(1, musicVol)) : DEFAULT_MUSIC,
        sfxVol: Number.isFinite(sfxVol) ? Math.max(0, Math.min(1, sfxVol)) : DEFAULT_SFX,
      };
    } catch {
      return { muted: false, musicVol: DEFAULT_MUSIC, sfxVol: DEFAULT_SFX };
    }
  }

  savePrefs() {
    try {
      localStorage.setItem('roat_muted', this.prefs.muted ? '1' : '0');
      localStorage.setItem('roat_music_vol_v2', String(this.prefs.musicVol));
      localStorage.setItem('roat_sfx_vol_v2', String(this.prefs.sfxVol));
    } catch {
      // ignore storage errors
    }
  }

  installUnlockListener() {
    const unlock = () => {
      this.unlocked = true;
      this.ensureContext();
      if (this.desiredTrack) {
        this.applyTrackSwitch(this.desiredTrack);
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  ensureContext() {
    if (!this.ctx && typeof (window.AudioContext || window.webkitAudioContext) === 'function') {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.connect(this.ctx.destination);
      this.syncVolumes();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  get effectiveMusicVol() {
    return this.prefs.muted ? 0 : this.prefs.musicVol;
  }

  get effectiveSfxVol() {
    return this.prefs.muted ? 0 : this.prefs.sfxVol;
  }

  setMuted(muted) {
    this.prefs.muted = !!muted;
    this.savePrefs();
    this.syncVolumes();
  }

  toggleMute() {
    this.setMuted(!this.prefs.muted);
    return this.prefs.muted;
  }

  setMusicVolume(v) {
    this.prefs.musicVol = Math.max(0, Math.min(1, v));
    this.savePrefs();
    this.syncVolumes();
  }

  setSfxVolume(v) {
    this.prefs.sfxVol = Math.max(0, Math.min(1, v));
    this.savePrefs();
    this.syncVolumes();
  }

  syncVolumes() {
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.effectiveSfxVol, this.ctx.currentTime, 0.02);
    }
    if (this.activeTrack && this.audios[this.activeTrack]) {
      this.fadeAudio(this.audios[this.activeTrack], this.effectiveMusicVol, 180);
    }
  }

  /** Switch background music for the active view ('menu'|'lab'|'results' -> lobby, 'game' -> match). */
  setMusicForView(viewName) {
    const next = viewName === 'game' ? 'match' : 'lobby';
    if (this.desiredTrack === next && this.activeTrack === next) return;
    this.desiredTrack = next;
    this.applyTrackSwitch(next);
  }

  applyTrackSwitch(nextKey) {
    const prevKey = nextKey === 'match' ? 'lobby' : 'match';
    const prevAudio = this.audios[prevKey];
    const nextAudio = this.audios[nextKey];
    if (!nextAudio) return;

    if (prevAudio && !prevAudio.paused) {
      this.fadeAudio(prevAudio, 0, 350, () => {
        if (this.desiredTrack !== prevKey) prevAudio.pause();
      });
    }

    // Restart match music from the beginning when entering a new game view
    if (this.activeTrack !== nextKey && nextKey === 'match') {
      try { nextAudio.currentTime = 0; } catch { /* ignore */ }
    }

    this.activeTrack = nextKey;
    const playPromise = nextAudio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(() => {
        this.unlocked = true;
        if (this.desiredTrack === nextKey) {
          this.fadeAudio(nextAudio, this.effectiveMusicVol, 450);
        }
      }).catch(() => {
        // Browser autoplay blocked until first user interaction; unlock listener will retry
      });
    } else {
      this.fadeAudio(nextAudio, this.effectiveMusicVol, 450);
    }
  }

  fadeAudio(audio, targetVol, durationMs, onDone) {
    if (this.fadeTimers.has(audio)) {
      clearInterval(this.fadeTimers.get(audio));
      this.fadeTimers.delete(audio);
    }
    const startVol = audio.volume;
    const steps = Math.max(1, Math.round(durationMs / 25));
    let step = 0;
    const id = setInterval(() => {
      step++;
      const t = step / steps;
      audio.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * t));
      if (step >= steps) {
        clearInterval(id);
        this.fadeTimers.delete(audio);
        audio.volume = Math.max(0, Math.min(1, targetVol));
        if (onDone) onDone();
      }
    }, 25);
    this.fadeTimers.set(audio, id);
  }

  /* ---------------------------------------------------------------------- */
  /* Procedural Sound Effects                                               */
  /* ---------------------------------------------------------------------- */

  playTone({ freq = 440, endFreq = null, type = 'sine', duration = 0.12, gain = 0.14, delay = 0 } = {}) {
    if (this.prefs.muted || this.prefs.sfxVol <= 0) return;
    this.ensureContext();
    if (!this.ctx || !this.sfxGain || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gain, now + Math.min(0.015, duration * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  uiClick() {
    this.playTone({ freq: 520, endFreq: 640, type: 'triangle', duration: 0.06, gain: 0.09 });
  }

  stationSelect() {
    this.playTone({ freq: 440, endFreq: 520, type: 'sine', duration: 0.07, gain: 0.09 });
  }

  dragHoverStation(lineId = 0) {
    const base = LINE_NOTES[(lineId % LINE_NOTES.length + LINE_NOTES.length) % LINE_NOTES.length];
    this.playTone({ freq: base * 1.5, type: 'sine', duration: 0.045, gain: 0.06 });
  }

  lineConnect(lineId = 0, isLoop = false) {
    const base = LINE_NOTES[(lineId % LINE_NOTES.length + LINE_NOTES.length) % LINE_NOTES.length];
    this.playTone({ freq: base, type: 'triangle', duration: 0.13, gain: 0.14 });
    this.playTone({ freq: base * (isLoop ? 1.5 : 1.25), type: 'sine', duration: 0.16, gain: 0.12, delay: 0.055 });
    if (isLoop) {
      this.playTone({ freq: base * 2, type: 'sine', duration: 0.22, gain: 0.11, delay: 0.11 });
    }
  }

  lineShorten() {
    this.playTone({ freq: 392, endFreq: 262, type: 'triangle', duration: 0.11, gain: 0.11 });
  }

  lineDelete() {
    this.playTone({ freq: 330, endFreq: 196, type: 'sine', duration: 0.18, gain: 0.13 });
  }

  trainPlace(type = 'standard') {
    if (type === 'shinkansen') {
      this.playTone({ freq: 340, endFreq: 780, type: 'triangle', duration: 0.14, gain: 0.12 });
      this.playTone({ freq: 784, type: 'sine', duration: 0.14, gain: 0.10, delay: 0.06 });
    } else if (type === 'carriage') {
      this.playTone({ freq: 196, endFreq: 247, type: 'triangle', duration: 0.15, gain: 0.15 });
      this.playTone({ freq: 294, type: 'triangle', duration: 0.15, gain: 0.11, delay: 0.06 });
    } else {
      this.playTone({ freq: 294, endFreq: 440, type: 'triangle', duration: 0.12, gain: 0.13 });
      this.playTone({ freq: 587, type: 'sine', duration: 0.12, gain: 0.10, delay: 0.05 });
    }
  }

  trainReturn() {
    this.playTone({ freq: 440, endFreq: 262, type: 'triangle', duration: 0.14, gain: 0.11 });
  }

  carriageAttach() {
    this.playTone({ freq: 330, type: 'triangle', duration: 0.08, gain: 0.12 });
    this.playTone({ freq: 440, type: 'triangle', duration: 0.12, gain: 0.12, delay: 0.055 });
  }

  hubUpgrade() {
    this.playTone({ freq: 261.63, type: 'sine', duration: 0.22, gain: 0.13 });
    this.playTone({ freq: 329.63, type: 'sine', duration: 0.24, gain: 0.12, delay: 0.05 });
    this.playTone({ freq: 523.25, type: 'sine', duration: 0.28, gain: 0.12, delay: 0.10 });
  }

  deliver(late = false) {
    const now = performance.now();
    if (now - this.lastDeliverSfxMs < 180) return;
    this.lastDeliverSfxMs = now;
    if (late) {
      this.playTone({ freq: 311, type: 'sine', duration: 0.07, gain: 0.045 });
    } else {
      this.playTone({ freq: 659.25, type: 'sine', duration: 0.08, gain: 0.055 });
    }
  }

  stationSpawn() {
    this.playTone({ freq: 392, type: 'sine', duration: 0.16, gain: 0.08 });
    this.playTone({ freq: 523.25, type: 'sine', duration: 0.22, gain: 0.07, delay: 0.08 });
  }

  milestone() {
    [392, 493.88, 587.33, 783.99].forEach((freq, i) => {
      this.playTone({ freq, type: 'triangle', duration: 0.22, gain: 0.12, delay: i * 0.065 });
    });
  }

  overcrowdWarning() {
    const now = performance.now();
    if (now - this.lastWarnSfxMs < 3200) return;
    this.lastWarnSfxMs = now;
    this.playTone({ freq: 220, type: 'sawtooth', duration: 0.09, gain: 0.055 });
    this.playTone({ freq: 220, type: 'sawtooth', duration: 0.11, gain: 0.055, delay: 0.14 });
  }

  gameOver() {
    [392, 349.23, 311.13, 261.63].forEach((freq, i) => {
      this.playTone({ freq, type: 'triangle', duration: 0.28, gain: 0.12, delay: i * 0.11 });
    });
  }

  error() {
    this.playTone({ freq: 185, endFreq: 140, type: 'triangle', duration: 0.12, gain: 0.11 });
  }
}
