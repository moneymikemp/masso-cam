// Dark and light look.
//
// Colors in the app are written the way they look in the dark theme, wrapped by
// what they are for: tText('#8888aa'), tBack('#0d0d20'), tLine('#2a2a50'). Each
// becomes a CSS variable, and this file works out its value for both themes, so
// switching only changes the variables. Drawings on a canvas can't use those;
// they go through themedContext() (2D) or drawColor() (3D).

import { useSyncExternalStore } from 'react';

const KEY = 'dmdcam.theme';
let theme = 'dark';
try { if (localStorage.getItem(KEY) === 'light') theme = 'light'; } catch { /* only a convenience */ }

// ── Color math (OKLCH: lightness, colorfulness, hue) ─────────────────────────
const lin = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function parse(s) {
  if (typeof s !== 'string') return null;
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3) h = h.replace(/./g, '$&$&');
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
    const n = i => parseInt(h.slice(i, i + 2), 16) / 255;
    return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1];
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s), v = m && m[1].split(',').map(Number);
  return v && v.length >= 3 && v.every(isFinite) ? [v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1] : null;
}
const css = ([r, g, b, a = 1]) => {
  const [R, G, B] = [r, g, b].map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
  return a < 1 ? `rgba(${R},${G},${B},${a})` : `#${[R, G, B].map(v => v.toString(16).padStart(2, '0')).join('')}`;
};
function toLch([r, g, b]) {
  const [x, y, z] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z), m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z), s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), Math.atan2(B, A)];
}
function rgbOf(L, c, h) {
  const a = c * Math.cos(h), b = c * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
/** The color at lightness L, as colorful as a screen can show it. */
function fromLch(L, c, h) {
  let v = rgbOf(L, c, h);
  for (let k = 0; k < 24 && v.some(q => q < -0.0005 || q > 1.0005); k++) { c *= 0.9; v = rgbOf(L, c, h); }
  return v.map(q => gam(Math.min(1, Math.max(0, q))));
}
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const p = lum(a), q = lum(b); return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };
/** Same hue, with the lightness that stands out from `back` by `want`. */
function stand(L0, c, h, back, want, up) {
  let lo = up ? L0 : 0.1, hi = up ? 1 : L0;
  for (let k = 0; k < 18; k++) {
    const mid = (lo + hi) / 2, ok = contrast(fromLch(mid, c, h), back) >= want;
    if (up ? ok : !ok) hi = mid; else lo = mid;
  }
  return fromLch(up ? hi : lo, c, h);
}

// ── The two looks ────────────────────────────────────────────────────────────
const DARK_PANEL = parse('#1c1c3c'), LIGHT_PANEL = parse('#d9dbe3'), READABLE = 4.6;
const DARK_ON_BRIGHT = 0.36; // darker than this is lettering on a bright button

function text(c, light) {
  const [L, C, h] = toLch(c);
  if (L < DARK_ON_BRIGHT && C < 0.03) return c;
  const now = contrast(c, DARK_PANEL);
  if (!light) return now >= READABLE ? c : [...stand(L, C, h, DARK_PANEL, READABLE, true), c[3]];
  const want = C > 0.09 ? 5 : Math.min(12, Math.max(READABLE, now));
  return [...stand(L, C * (C > 0.09 ? 1 : 0.7), h, LIGHT_PANEL, want, false), c[3]];
}
function back(c, light) {
  const [L, C, h] = toLch(c);
  if (!light || L > 0.62) return c;
  return [...fromLch(Math.min(0.975, 0.975 - (L - 0.17) * 0.68), C * (C < 0.075 ? 0.22 : 0.45), h), c[3]];
}
function line(c, light) {
  if (!light) return c;
  const [L, C, h] = toLch(c);
  return [...fromLch(Math.min(0.88, Math.max(0.5, 0.8 - (L - 0.3) * 0.7)), C * (L < 0.4 ? 0.4 : 0.9), h), c[3]];
}
const shade = (c, light) => (light ? [c[0], c[1], c[2], c[3] * 0.5] : c);
const MAKE = { text, back, line, shade };

// ── CSS variables ────────────────────────────────────────────────────────────
const vars = new Map(); // "text#8888aa" → { name, kind, color }
const root = typeof document !== 'undefined' ? document.documentElement.style : null;
const put = v => root?.setProperty(v.name, css(MAKE[v.kind](v.color, theme === 'light')));

function token(kind, value) {
  const key = kind + value, had = vars.get(key);
  if (had) return had.css;
  const color = parse(value);
  if (!color) return value; // already a variable, or a named color
  const v = { name: `--${kind}-${value.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '')}`, kind, color };
  v.css = `var(${v.name})`;
  vars.set(key, v);
  put(v);
  return v.css;
}
export const tText = c => token('text', c);
export const tBack = c => token('back', c);
export const tLine = c => token('line', c);
/** What dims the app behind a window. */
export const tShade = c => token('shade', c);

// ── Drawing areas ────────────────────────────────────────────────────────────
export const drawBack = () => (theme === 'light' ? '#f0f1f4' : '#1a1a2e');
const LIGHT_DRAW = parse('#f0f1f4');
const GRID = { dark: { fine: '#252540', major: '#303058', axis: '#404070' }, light: { fine: '#e3e5eb', major: '#d0d4df', axis: '#a9aec4' } };
export const drawGrid = () => GRID[theme];
const AS_IS = new Set(Object.values(GRID.light));
const drawn = new Map();

/** A line color for the drawing area. On the light one, pale colors are darkened until they show. */
export function drawColor(value) {
  if (theme !== 'light' || AS_IS.has(value)) return value;
  if (drawn.has(value)) return drawn.get(value);
  const c = parse(value);
  let out = value;
  if (c) {
    const [L, C, h] = toLch(c), want = C > 0.06 ? 3.4 : 5;
    if (L < 0.3 && c[3] >= 0.5 && c[3] < 1) out = `rgba(255,255,255,${c[3]})`; // the box behind a label
    else if (contrast(c, LIGHT_DRAW) < want) out = css([...stand(L, C, h, LIGHT_DRAW, want, false), c[3] < 1 ? Math.min(1, c[3] * 1.3) : 1]);
  }
  drawn.set(value, out);
  return out;
}

/** A canvas context whose fillStyle and strokeStyle go through drawColor(). */
export function themedContext(ctx) {
  if (ctx.themed) return ctx;
  const proto = Object.getPrototypeOf(ctx);
  for (const k of ['fillStyle', 'strokeStyle']) {
    const d = Object.getOwnPropertyDescriptor(proto, k);
    Object.defineProperty(ctx, k, { get() { return d.get.call(this); }, set(v) { d.set.call(this, typeof v === 'string' ? drawColor(v) : v); } });
  }
  /** Set a color exactly as given. */
  ctx.rawFill = v => Object.getOwnPropertyDescriptor(proto, 'fillStyle').set.call(ctx, v);
  ctx.themed = true;
  return ctx;
}

// ── Switching ────────────────────────────────────────────────────────────────
const watchers = new Set();
export const getTheme = () => theme;
export function setTheme(next) {
  theme = next === 'light' ? 'light' : 'dark';
  try { localStorage.setItem(KEY, theme); } catch { /* only a convenience */ }
  drawn.clear();
  apply();
  watchers.forEach(f => f());
}
export const useTheme = () => useSyncExternalStore(f => { watchers.add(f); return () => watchers.delete(f); }, getTheme);

function apply() {
  if (!root) return;
  vars.forEach(put);
  root.colorScheme = theme; // number arrows, checkboxes, dropdown lists
  root.setProperty('--app-back', css(back(parse('#0d0d1a'), theme === 'light')));
  root.setProperty('--app-input', css(back(parse('#0d0d20'), theme === 'light')));
  root.setProperty('--app-text', css(text(parse('#ccccee'), theme === 'light')));
  root.setProperty('--app-thumb', css(line(parse('#2a2a50'), theme === 'light')));
  root.setProperty('--app-thumb-over', css(line(parse('#3a3a70'), theme === 'light')));
}
apply();
