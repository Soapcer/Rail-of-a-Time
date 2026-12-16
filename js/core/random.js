/**
 * Deterministic pseudo-random number generation.
 *
 * - `hashString` turns any text into 128 bits of seed material (cyrb128).
 * - `Rng` is the sfc32 generator: fast, small state, good statistical quality.
 * - `createStream(seed, ...parts)` derives an independent named stream from the
 *   world seed. Every gameplay subsystem owns its own stream so that drawing
 *   numbers in one subsystem (e.g. AI optimization) can never shift the values
 *   produced by another (e.g. passenger generation).
 *
 * Math.random() is only used to suggest a fresh seed when the player leaves the
 * seed box empty; it is never used for gameplay events.
 */

export function hashString(text) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  const str = String(text);
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= (h2 ^ h3 ^ h4); h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Rng {
  constructor(a, b, c, d) {
    this.a = a >>> 0; this.b = b >>> 0; this.c = c >>> 0; this.d = d >>> 0;
    // Warm up so that similar seeds diverge quickly.
    for (let i = 0; i < 12; i++) this.nextUint();
  }

  static fromText(text) {
    const [a, b, c, d] = hashString(text);
    return new Rng(a, b, c, d);
  }

  nextUint() {
    let { a, b, c, d } = this;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    this.a = a; this.b = b; this.c = c; this.d = d;
    return t >>> 0;
  }

  /** Uniform float in [0, 1). */
  next() { return this.nextUint() / 4294967296; }

  range(min, max) { return min + (max - min) * this.next(); }

  /** Uniform integer in [0, n). */
  int(n) { return Math.floor(this.next() * n); }

  chance(p) { return this.next() < p; }

  pick(list) { return list[this.int(list.length)]; }

  /** Index chosen proportionally to non-negative weights. Returns -1 when all weights are zero. */
  weightedIndex(weights) {
    let total = 0;
    for (const w of weights) total += Math.max(0, w);
    if (total <= 0) return -1;
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= Math.max(0, weights[i]);
      if (r < 0) return i;
    }
    return weights.length - 1;
  }

  /** Exponentially distributed waiting time for a Poisson process with the given rate. */
  exponential(rate) {
    return -Math.log(1 - this.next()) / rate;
  }

  /** Standard normal sample (Box-Muller). */
  normal() {
    const u = 1 - this.next();
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  getState() { return [this.a, this.b, this.c, this.d]; }
  setState(state) { [this.a, this.b, this.c, this.d] = state; }
}

/** Derive an independent, reproducible random stream from a seed and stream name parts. */
export function createStream(seed, ...parts) {
  return Rng.fromText(`${seed}::${parts.join('::')}`);
}

/** Canonical seed text: trims whitespace; empty input yields a fresh random seed suggestion. */
export function normalizeSeed(input) {
  const text = String(input ?? '').trim();
  if (text.length > 0) return text.slice(0, 64);
  return randomSeedSuggestion();
}

/** Non-gameplay helper: suggests a readable random seed (only used when the seed box is empty). */
export function randomSeedSuggestion() {
  const n = Math.floor(Math.random() * 900000) + 100000;
  return String(n);
}
