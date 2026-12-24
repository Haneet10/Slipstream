// Light and dark themes: CSS variables for the page, matching colours for the GPU display.
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// Colours the display shader blends between. Field = tunnel background.
export const PALETTES = {
  dark: { field: '#0a0b0d', ink: '#ece6d8', body: '#2a2d33', rim: '#9a9ea6', warm: '#f2a541', cool: '#6f9cc9', meta: '#0c0d0f' },
  light: { field: '#f7f5f0', ink: '#17191d', body: '#1e2126', rim: '#4a4e56', warm: '#c8741a', cool: '#3a74a6', meta: '#f1eee7' },
};

export const currentTheme = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';

export function shaderColors(theme) {
  const p = PALETTES[theme];
  return { uBg: hex(p.field), uInk: hex(p.ink), uBody: hex(p.body), uRim: hex(p.rim), uWarm: hex(p.warm), uCool: hex(p.cool) };
}

export function applyTheme(theme, { persist = true } = {}) {
  document.documentElement.dataset.theme = theme;
  if (persist) { try { localStorage.setItem('slipstream-theme', theme); } catch {} }
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = PALETTES[theme].meta;
}

// Legend gradients for the field views, in the same colours as the shader.
export function legendFor(mode, theme) {
  const p = PALETTES[theme];
  if (mode === 1) return { lo: 'still', hi: 'fast', bar: `linear-gradient(90deg, ${p.field}, ${p.cool} 55%, ${p.ink})` };
  if (mode === 2) return { lo: 'clockwise', hi: 'anticlockwise', bar: `linear-gradient(90deg, ${p.cool}, ${p.field}, ${p.warm})` };
  if (mode === 3) return { lo: 'suction', hi: 'push', bar: `linear-gradient(90deg, ${p.cool}, ${p.field}, ${p.warm})` };
  return null;
}
