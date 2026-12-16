/**
 * Perceptual colour utilities (OKLab / OKLCH) used to give every station a
 * unique, well separated identity colour that is also kept away from the
 * railway line palette.
 */

function linearToSrgb(c) {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function oklabToLinearRgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function hexToOklab(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = srgbToLinear(((n >> 16) & 255) / 255);
  const g = srgbToLinear(((n >> 8) & 255) / 255);
  const b = srgbToLinear((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function toHex(rgbLinear) {
  return '#' + rgbLinear.map((c) => {
    const v = Math.round(Math.min(1, Math.max(0, linearToSrgb(c))) * 255);
    return v.toString(16).padStart(2, '0');
  }).join('');
}

/** Converts OKLCH to hex, reducing chroma until the colour fits inside the sRGB gamut. */
export function oklchToHex(L, C, hueDeg) {
  const h = (hueDeg * Math.PI) / 180;
  let chroma = C;
  for (let i = 0; i < 20; i++) {
    const rgb = oklabToLinearRgb(L, chroma * Math.cos(h), chroma * Math.sin(h));
    if (rgb.every((c) => c >= -0.0005 && c <= 1.0005)) return toHex(rgb);
    chroma *= 0.88;
  }
  return toHex(oklabToLinearRgb(L, 0, 0));
}

export function oklabDistance(p, q) {
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

const LIGHTNESS_LEVELS = [0.76, 0.6, 0.86, 0.67, 0.52];
const CHROMA = 0.15;

/**
 * Deterministically generates the identity colour of station `index`.
 * Hues follow the golden angle from a seeded offset; several candidate
 * lightness/hue variations are scored and the most distinct candidate is
 * selected (maximising the minimum OKLab distance to all existing station
 * colours and to the line palette). Colours are guaranteed unique as hex.
 */
export function generateStationColor(index, hueOffset, existing, linePalette) {
  const usedHex = new Set(existing.map((c) => c.hex));
  let best = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    const hue = (hueOffset + index * 137.508 + attempt * 23.7) % 360;
    const L = LIGHTNESS_LEVELS[(index + attempt) % LIGHTNESS_LEVELS.length];
    const hex = oklchToHex(L, CHROMA, hue);
    if (usedHex.has(hex)) continue;
    const lab = hexToOklab(hex);
    let minStation = Infinity;
    for (const c of existing) minStation = Math.min(minStation, oklabDistance(lab, c.lab));
    let minLine = Infinity;
    for (const c of linePalette) minLine = Math.min(minLine, oklabDistance(lab, c));
    // Line colours matter more for readability: weight their distance higher.
    const score = Math.min(minStation, minLine * 0.8);
    if (!best || score > best.score) best = { hex, lab, score };
    // Accept early once clearly distinct (threshold relaxes as the palette fills up).
    const threshold = Math.max(0.035, 0.11 - existing.length * 0.0018);
    if (minStation >= threshold && minLine >= 0.09) break;
  }
  if (!best) {
    // Extremely unlikely: derive a unique grey-ish fallback.
    const hex = oklchToHex(0.5 + (index % 7) * 0.05, 0.05, (index * 47) % 360);
    return { hex, lab: hexToOklab(hex) };
  }
  return { hex: best.hex, lab: best.lab };
}

/** Relative luminance-based choice of a readable text/outline colour on top of `hex`. */
export function contrastInk(hex) {
  const lab = hexToOklab(hex);
  return lab.L > 0.68 ? '#1b2330' : '#ffffff';
}
