export const THEMES = [
  { id: 'orange', label: 'Orange', accent: '#ff7a1a', accent2: '#ff9a3d', glow: 'rgba(255,122,26,.16)', glow2: 'rgba(255,122,26,.28)' },
  { id: 'red', label: 'Red', accent: '#e50914', accent2: '#ff2a2a', glow: 'rgba(229,9,20,.16)', glow2: 'rgba(229,9,20,.28)' },
  { id: 'blue', label: 'Blue', accent: '#3b82f6', accent2: '#60a5fa', glow: 'rgba(59,130,246,.16)', glow2: 'rgba(59,130,246,.28)' },
  { id: 'green', label: 'Green', accent: '#22c55e', accent2: '#4ade80', glow: 'rgba(34,197,94,.16)', glow2: 'rgba(34,197,94,.28)' },
  { id: 'purple', label: 'Purple', accent: '#a855f7', accent2: '#c084fc', glow: 'rgba(168,85,247,.16)', glow2: 'rgba(168,85,247,.28)' },
];

export const DEFAULT_THEME = 'orange';
export const THEME_KEY = 'clipflix-theme';

export function getStoredTheme() {
  if (typeof window === 'undefined') return DEFAULT_THEME;
  const v = window.localStorage.getItem(THEME_KEY);
  return THEMES.some((t) => t.id === v) ? v : DEFAULT_THEME;
}

export function applyTheme(id) {
  if (typeof document === 'undefined') return DEFAULT_THEME;
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.style.setProperty('--accent', theme.accent);
  root.style.setProperty('--accent2', theme.accent2);
  root.style.setProperty('--accent-glow', theme.glow);
  root.style.setProperty('--accent-glow2', theme.glow2);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', '#060606');
  return theme.id;
}
