/**
 * Light and Dark map themes.
 * Persisted in localStorage under 'roat_theme'.
 */

export const THEMES = {
  light: {
    name: 'light',
    bg: '#f6f4ee',
    grid: 'rgba(30, 41, 59, 0.045)',
    riverFill: '#bee0f4',
    riverBank: '#8cc2e3',
    mountainFills: ['#dfe6df', '#cfd9cf', '#bfccbf', '#aebdae'],
    mountainStroke: '#9dad9e',
    stationRing: '#ffffff',
    stationStroke: '#1e293b',
    hubStroke: '#0f172a',
    labelBg: 'rgba(246, 244, 238, 0.84)',
    labelText: '#1e293b',
    queueText: '#475569',
    unassignedBg: 'rgba(100, 116, 139, 0.16)',
    bridgeCasing: '#ffffff',
    tunnelDash: 'rgba(255, 255, 255, 0.72)',
    warningAmber: '#f59e0b',
    dangerRed: '#dc2626',
    previewInvalid: '#ef4444',
    trainWindow: 'rgba(255, 255, 255, 0.88)',
    trainOutline: 'rgba(15, 23, 42, 0.35)',
  },
  dark: {
    name: 'dark',
    bg: '#0f1521',
    grid: 'rgba(148, 163, 184, 0.055)',
    riverFill: '#1a3656',
    riverBank: '#2a5686',
    mountainFills: ['#1a2232', '#212b3e', '#28344b', '#303e59'],
    mountainStroke: '#3b4c6b',
    stationRing: '#111827',
    stationStroke: '#e2e8f0',
    hubStroke: '#f8fafc',
    labelBg: 'rgba(15, 21, 33, 0.84)',
    labelText: '#e2e8f0',
    queueText: '#94a3b8',
    unassignedBg: 'rgba(148, 163, 184, 0.18)',
    bridgeCasing: '#0f1521',
    tunnelDash: 'rgba(15, 21, 33, 0.78)',
    warningAmber: '#fbbf24',
    dangerRed: '#f87171',
    previewInvalid: '#f87171',
    trainWindow: 'rgba(15, 23, 42, 0.75)',
    trainOutline: 'rgba(248, 250, 252, 0.3)',
  },
};

export function loadThemePreference() {
  try {
    const saved = localStorage.getItem('roat_theme');
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function saveThemePreference(themeName) {
  try {
    localStorage.setItem('roat_theme', themeName);
  } catch {
    // ignore storage restrictions
  }
}
