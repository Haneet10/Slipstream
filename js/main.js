// Slipstream page: wires the solver, models, wind, controls, readouts and tour together.
import { Solver } from './solver.js';
import { Model, MODELS } from './shapes.js';
import { specimenIcon } from './ui/icons.js';
import { applyTheme, currentTheme, legendFor, shaderColors, PALETTES } from './ui/theme.js';
import { startTour } from './ui/coach.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const touch = matchMedia('(hover: none)').matches;

const params = new URLSearchParams(location.search);
const small = Math.min(innerWidth, innerHeight) < 600;
const NX = +params.get('nx') || (small ? 400 : 640);
const NY = +params.get('ny') || Math.round(NX * (small ? 0.5 : 0.4));

const canvas = $('tunnel');
const overlay = $('overlay');
canvas.style.aspectRatio = `${NX} / ${NY}`;
let solver;
try {
  solver = new Solver(canvas, NX, NY);
  if (small) solver.resize(NX, NY, { dyeScale: 2, particles: [64, 40] });
} catch (e) {
  $('error').hidden = false;
  $('error').textContent = 'Slipstream needs a browser with WebGL2 and float textures, which most laptops and recent phones have. Try Chrome, Edge, Firefox or Safari 15+.';
  $('cta').hidden = true;
  throw e;
}

const model = new Model(NX, NY);
let geom;
const RE_MIN = 50, RE_MAX = 20000;
const reFromSlider = (s) => Math.round(RE_MIN * (RE_MAX / RE_MIN) ** s);
const sliderFromRe = (r) => Math.log(r / RE_MIN) / Math.log(RE_MAX / RE_MIN);
let re = +params.get('re') || 1000;
const nf = new Intl.NumberFormat('en-US');

function applyGeometry() {
  geom = model.rasterize();
  solver.setBoundary(geom);
  solver.setReynolds(re, geom.L);
  drawScale();
  overlayDirty = true;
}

function resetStats() { hist.length = 0; ema.cl = ema.cd = null; shown.cl = shown.cd = null; }

// ---- Wind: the fan spins up and down smoothly ----------------------------------
// ramp runs 0..1 linearly in time; the inlet speed follows an eased curve, so
// the air accelerates gently (no pressure slam at the start, no flicker).
const RAMP_S = 2.6;
let windOn = false, ramp = 0;
const ease = (t) => t * t * (3 - 2 * t);
function setWind(on) {
  windOn = on;
  $('windBtn').setAttribute('aria-pressed', String(on));
  $('windLabel').textContent = on ? 'Stop wind' : 'Start wind';
  $('cta').classList.toggle('gone', on);
  $('cta').inert = on;
  if (on) resetStats();
  syncWindUi(true);
}
$('windBtn').addEventListener('click', () => setWind(!windOn));
$('ctaBtn').addEventListener('click', () => { setWind(true); $('windBtn').focus({ preventScroll: true }); });
if (params.get('wind') === 'on') { ramp = 1; windOn = true; }
solver.inflow = ease(ramp);
solver.reset();

let lastWindUi = '';
function syncWindUi(force) {
  const lvl = ease(ramp);
  const state = lvl >= 0.999 && windOn ? 'on' : lvl <= 0.001 && !windOn ? 'off' : 'ramp';
  $('section').dataset.wind = state;
  $('status').dataset.wind = state;
  $('windFill').style.transform = `scaleX(${state === 'ramp' ? lvl : 0})`;
  const text = state === 'on' ? `Wind on · Re ${nf.format(re)}`
    : state === 'off' ? 'Wind off'
    : `${windOn ? 'Spinning up' : 'Winding down'} · ${Math.round(lvl * 100)}%`;
  if (text !== lastWindUi || force) { $('statusText').textContent = text; lastWindUi = text; }
}

// ---- Theme ---------------------------------------------------------------
let traceColors = {}, pal = {};
function syncTheme() {
  const t = currentTheme();
  solver.colors = shaderColors(t);
  solver.trailGain = t === 'dark' ? 1.4 : 0.75;
  pal = PALETTES[t];
  const cs = getComputedStyle(document.documentElement);
  traceColors = { lift: cs.getPropertyValue('--amber').trim(), drag: cs.getPropertyValue('--steel').trim(),
    line: cs.getPropertyValue('--line').trim(), faint: cs.getPropertyValue('--faint').trim(), text: cs.getPropertyValue('--text').trim() };
  $('themeBtn').setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  solver.clearTrails();
  updateLegend();
  drawTrace();
  overlayDirty = true;
}
$('themeBtn').addEventListener('click', () => {
  applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  syncTheme();
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  let saved = null;
  try { saved = localStorage.getItem('slipstream-theme'); } catch {}
  if (!saved) { applyTheme(e.matches ? 'light' : 'dark', { persist: false }); syncTheme(); }
});

// ---- Shape picker ----------------------------------------------------------
const modelBox = $('models');
for (const [k, m] of Object.entries(MODELS)) {
  const b = document.createElement('button');
  b.className = 'specimen';
  b.dataset.model = k;
  b.title = m.sub;
  b.setAttribute('aria-pressed', 'false');
  b.append(specimenIcon(k));
  const label = document.createElement('span');
  label.textContent = m.label;
  b.append(label);
  b.addEventListener('click', () => selectModel(k));
  modelBox.append(b);
}

const ANGLE_NOTES = {
  airfoil: 'Tilt the nose up for more lift. Past about 15° the wing stalls.',
  plate: 'A tilted plate makes lift at small angles, mostly drag at big ones.',
  car: 'Tilts the whole car, like going over a crest.',
  cylinder: 'A round bar looks the same at every angle.',
  sketch: 'Your drawing keeps the angle you drew it at.',
};
const REF_UNIT = { chord: 'chord', diameter: 'diameter', height: 'height' };

function defaultHint() {
  return model.kind === 'sketch' ? 'Draw with your mouse or finger. Drag a finished shape to move it.'
    : touch ? 'Drag the shape to move it. Touch the air to probe it.' : 'Drag the shape to move it. Hover the air to probe it.';
}

let sketchDrawn = false;
function selectModel(k) {
  model.set(k);
  if (k === 'sketch') { model.clearSketch(); sketchDrawn = false; }
  for (const b of modelBox.children) b.setAttribute('aria-pressed', String(b.dataset.model === k));
  const fixed = k === 'cylinder' || k === 'sketch';
  $('angle').value = model.angle;
  $('angle').disabled = fixed;
  $('sketchTools').hidden = k !== 'sketch';
  $('sketchHint').hidden = k !== 'sketch';
  $('hint').textContent = defaultHint();
  updateAngleText();
  applyGeometry();
  resetStats();
}

function updateAngleText() {
  const k = model.kind, m = MODELS[k];
  const fixed = k === 'cylinder' || k === 'sketch';
  $('angleOut').textContent = fixed ? '–' : `${model.angle}°`;
  $('angleNote').textContent = ANGLE_NOTES[k];
  $('specimenName').textContent = m.label;
  $('specimenSub').textContent = fixed ? m.sub : `${m.sub} · ${model.angle}°`;
  // Needle: positive angle = nose up = counter-clockwise on screen.
  $('angleNeedle').style.transform = `rotate(${fixed ? 0 : -model.angle}deg)`;
}

$('angle').addEventListener('input', (e) => {
  model.angle = +e.target.value;
  updateAngleText();
  applyGeometry();
  resetStats();
});

const REGIMES = [
  [45, 'Slow, syrupy flow. The wake stays steady.'],
  [300, 'Vortices peel off in a regular street.'],
  [3000, 'Unsteady wake, vortices tumble behind.'],
  [Infinity, 'Fast flow with a churning, turbulent wake.'],
];
function setRe(v) {
  re = v;
  $('reOut').textContent = `Re ${nf.format(re)}`;
  $('reNum').textContent = nf.format(re);
  $('reCap').textContent = REGIMES.find(([lim]) => re < lim)[1];
  solver.setReynolds(re, geom.L);
  resetStats();
  syncWindUi(true);
}
$('re').value = sliderFromRe(re);
$('re').addEventListener('input', (e) => setRe(reFromSlider(+e.target.value)));

// ---- Views and legend ------------------------------------------------------
function setView(mode) {
  if (mode === 0 && solver.mode !== 0) solver.clearTrails();
  solver.mode = mode;
  for (const o of $('views').children) o.setAttribute('aria-pressed', String(+o.dataset.mode === mode));
  updateLegend();
}
for (const b of $('views').children) b.addEventListener('click', () => setView(+b.dataset.mode));

function updateLegend() {
  const l = legendFor(solver.mode, currentTheme());
  $('legend').hidden = !l;
  if (!l) return;
  $('legendLo').textContent = l.lo;
  $('legendHi').textContent = l.hi;
  $('legendBar').style.background = l.bar;
}

// ---- Transport ---------------------------------------------------------------
let paused = false;
function setPaused(v) {
  paused = v;
  $('pause').setAttribute('aria-pressed', String(paused));
  $('pause').setAttribute('aria-label', paused ? 'Resume time' : 'Freeze time');
  $('pause').title = paused ? 'Resume (Space)' : 'Freeze time (Space)';
}
$('pause').addEventListener('click', () => setPaused(!paused));
$('resetFlow').addEventListener('click', () => { solver.reset(); resetStats(); });
$('csv').addEventListener('click', exportCsv);

let erasing = false;
function setEraser(v) {
  erasing = v;
  $('erase').setAttribute('aria-pressed', String(v));
  $('drawTool').setAttribute('aria-pressed', String(!v));
}
$('erase').addEventListener('click', () => setEraser(true));
$('drawTool').addEventListener('click', () => setEraser(false));
$('clear').addEventListener('click', () => {
  model.clearSketch(); sketchDrawn = false; $('sketchHint').hidden = false;
  applyGeometry(); resetStats();
});

// ---- Pointer: drag the model, paint in sketch mode, probe the air ------------
let drag = null, probeAt = null, probePx = null;
function gridPos(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * NX, (e.clientY - r.top) / r.height * NY];
}
canvas.addEventListener('pointerdown', (e) => {
  const [x, y] = gridPos(e);
  canvas.setPointerCapture(e.pointerId);
  if (model.kind === 'sketch' && (erasing || !model.hit(x, y))) {
    drag = { paint: true, x, y };
    model.paint(x, y, 3, erasing);
    if (!erasing) { sketchDrawn = true; $('sketchHint').hidden = true; }
  } else if (model.hit(x, y)) {
    drag = { paint: false, x, y };
    canvas.style.cursor = 'grabbing';
  }
  if (drag) applyGeometry();
});
canvas.addEventListener('pointermove', (e) => {
  const [x, y] = gridPos(e);
  probeAt = [x, NY - y];
  const fr = canvas.getBoundingClientRect();
  probePx = [e.clientX - fr.left, e.clientY - fr.top, fr.width];
  if (!drag) { canvas.style.cursor = model.hit(x, y) ? 'grab' : 'crosshair'; return; }
  if (drag.paint) model.stroke(drag.x, drag.y, x, y, 3, erasing);
  else model.move(x - drag.x, y - drag.y);
  drag.x = x; drag.y = y;
  applyGeometry();
});
const endDrag = () => { if (drag) resetStats(); drag = null; canvas.style.cursor = 'crosshair'; };
// Keyboard: with the tunnel focused, arrow keys move the shape (Shift for bigger steps).
canvas.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d || geom.box.empty) return;
  e.preventDefault();
  const n = e.shiftKey ? 8 : 2;
  model.move(d[0] * n, d[1] * n);
  applyGeometry(); resetStats();
});
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', () => { probeAt = null; $('probe').hidden = true; overlayDirty = true; });

addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, [role="dialog"]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); setPaused(!paused); }
  if (e.key >= '1' && e.key <= '4') setView(+e.key - 1);
  if (e.key === 'r' || e.key === 'R') $('resetFlow').click();
  if (e.key === 'w' || e.key === 'W') setWind(!windOn);
});

// ---- Scale ruler under the tunnel, in reference lengths ----------------------
function drawScale() {
  const svg = $('scale');
  const w = canvas.clientWidth;
  if (!w || !geom) return;
  const px = w / NX, L = geom.L;
  const unit = REF_UNIT[MODELS[model.kind].ref];
  const Lpx = L * px;
  const every = Lpx < 34 ? Math.ceil(34 / Lpx) : 1;      // label spacing that never crowds
  let out = '';
  for (let n = 0; n * Lpx <= w + 0.5; n++) {
    const x = (n * Lpx).toFixed(1);
    out += `<line x1="${x}" x2="${x}" y1="0" y2="${n % every === 0 ? 7 : 4}"/>`;
    if (n % every === 0 && n * Lpx < w - 150) out += `<text x="${(n * Lpx + 3).toFixed(1)}" y="17">${n}</text>`;
    if (Lpx > 60) { const xm = ((n + 0.5) * Lpx).toFixed(1); out += `<line x1="${xm}" x2="${xm}" y1="0" y2="3"/>`; }
  }
  out += `<text x="${w - 4}" y="17" text-anchor="end">${unit}s from inlet</text>`;
  svg.innerHTML = out;
}
new ResizeObserver(() => { drawScale(); drawTrace(); overlayDirty = true; }).observe($('section'));

// ---- Readouts ----------------------------------------------------------------
const hist = [];            // { t, cl, cd } in solver steps
const ema = { cl: null, cd: null };
const shown = { cl: null, cd: null, alpha: 0 };   // eased again for the arrows
let overlayDirty = true;

function coefficients() {
  if (geom.box.empty) return null;
  const { fx, fy } = solver.force(geom.box);
  const U = solver.u * solver.inflow;
  if (U < 1e-4) return null;
  const q = 0.5 * U * U * geom.L;
  return { cd: fx / q, cl: fy / q };
}

// Strouhal number from upward zero crossings of lift about its mean.
function strouhal() {
  if (hist.length < 60) return null;
  const recent = hist.slice(-400);
  const mean = recent.reduce((s, h) => s + h.cl, 0) / recent.length;
  const amp = Math.max(...recent.map((h) => Math.abs(h.cl - mean)));
  if (amp < 0.02) return null;
  const ups = [];
  for (let i = 1; i < recent.length; i++) {
    const a = recent[i - 1].cl - mean, b = recent[i].cl - mean;
    if (a < 0 && b >= 0) ups.push(recent[i - 1].t + (recent[i].t - recent[i - 1].t) * (-a / (b - a)));
  }
  if (ups.length < 3) return null;
  const period = (ups[ups.length - 1] - ups[0]) / (ups.length - 1);
  return geom.L / (period * solver.u);
}

const MINUS = '\u2212';
const fmt = (v, d = 2) => (v == null || !isFinite(v) ? '–' : (v < 0 ? MINUS : '') + Math.abs(v).toFixed(d));
const isLive = () => windOn && ramp >= 1;

function sample() {
  const c = coefficients();
  if (!c) return;
  hist.push({ t: solver.time, ...c });
  if (hist.length > 900) hist.shift();
  // Calm smoothing: about a second of memory at typical frame rates.
  const k = 0.06;
  ema.cl = ema.cl == null ? c.cl : ema.cl + k * (c.cl - ema.cl);
  ema.cd = ema.cd == null ? c.cd : ema.cd + k * (c.cd - ema.cd);
}

function gauge(el, v) {
  // Track spans -1 .. 2; zero sits a third of the way along.
  const z = 100 / 3, x = Math.max(-1, Math.min(2, v ?? 0)) * z;
  el.style.left = `${x < 0 ? z + x : z}%`;
  el.style.width = `${Math.abs(x)}%`;
}

// Text changes at most four times a second so the digits stay readable.
function writeReadouts() {
  const has = ema.cl != null && !geom.box.empty;
  $('cl').textContent = has ? fmt(ema.cl) : '–';
  $('cd').textContent = has ? fmt(ema.cd) : '–';
  gauge($('clBar'), has ? ema.cl : 0);
  gauge($('cdBar'), has ? ema.cd : 0);
  $('clCap').textContent = has && ema.cl < -0.05 ? 'Pushing down: negative lift' : 'Upward push on the shape';
  const ld = has && ema.cd > 0.02 ? ema.cl / ema.cd : null;
  $('ld').textContent = ld == null ? '–' : fmt(ld, 1);
  $('ldCap').textContent = ld == null ? 'Needs wind and drag to compare' : ld > 10 ? 'A good wing, efficient' : ld > 2 ? 'Some lift for its drag' : 'Mostly drag, little lift';
  const st = strouhal();
  $('st').textContent = st ? st.toFixed(3) : '–';
  const unit = REF_UNIT[MODELS[model.kind].ref];
  $('stCap').textContent = st ? `One vortex pair every ${(1 / st).toFixed(1)} ${unit}s of wind`
    : !isLive() ? 'Needs steady wind' : hist.length < 60 ? 'Listening for a rhythm…' : 'Steady wake, no shedding';
  const state = paused ? 'Time frozen' : !windOn && ramp <= 0 ? 'Waiting for wind' : !isLive() ? 'Wind changing' : hist.length < 40 ? 'Settling…' : 'Live';
  $('railState').textContent = state;
  $('railState').dataset.live = String(state === 'Live');
}

function drawTrace() {
  const t = $('trace');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(t.clientWidth * dpr), h = Math.round(t.clientHeight * dpr);
  if (!w || !h) return;
  if (t.width !== w || t.height !== h) { t.width = w; t.height = h; }
  const g = t.getContext('2d');
  g.clearRect(0, 0, w, h);
  const pts = hist.slice(-600);
  const span = pts.length > 1 ? (pts[pts.length - 1].t - pts[0].t) * solver.u / geom.L : 0;
  $('traceSpan').textContent = pts.length > 1
    ? `Last ${Math.max(1, Math.round(span))} ${REF_UNIT[MODELS[model.kind].ref]}${Math.round(span) > 1 ? 's' : ''} of wind`
    : 'Waiting for the wind';
  let lo = 0, hi = 0.5;
  for (const p of pts) { lo = Math.min(lo, p.cl, p.cd); hi = Math.max(hi, p.cl, p.cd); }
  const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
  const y = (v) => h - ((v - lo) / (hi - lo)) * h;
  g.lineWidth = dpr;
  g.strokeStyle = traceColors.line;
  g.setLineDash([3 * dpr, 4 * dpr]);
  g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
  g.setLineDash([]);
  g.fillStyle = traceColors.faint;
  g.font = `${10 * dpr}px "Plex Mono", ui-monospace, monospace`;
  g.fillText('0', 2 * dpr, y(0) - 4 * dpr);
  if (pts.length < 2) return;
  g.lineJoin = 'round';
  for (const [key, col] of [['cd', traceColors.drag], ['cl', traceColors.lift]]) {
    g.strokeStyle = col; g.lineWidth = 1.6 * dpr; g.beginPath();
    pts.forEach((p, i) => {
      const X = (i / (pts.length - 1)) * w;
      i ? g.lineTo(X, y(p[key])) : g.moveTo(X, y(p[key]));
    });
    g.stroke();
  }
}

// ---- Overlay: the body as a crisp vector drawing, and the force arrows ----------
function sizeOverlay() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(overlay.clientWidth * dpr), h = Math.round(overlay.clientHeight * dpr);
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; overlayDirty = true; }
  return dpr;
}

function arrow(g, x, y, dx, dy, col, label, dpr, alpha) {
  const len = Math.hypot(dx, dy);
  if (len < 4 * dpr) return;
  const ux = dx / len, uy = dy / len, hw = 5 * dpr, hl = 9 * dpr;
  g.globalAlpha = alpha;
  g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 2 * dpr; g.lineCap = 'round';
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + dx - ux * hl, y + dy - uy * hl); g.stroke();
  g.beginPath();
  g.moveTo(x + dx, y + dy);
  g.lineTo(x + dx - ux * hl - uy * hw, y + dy - uy * hl + ux * hw);
  g.lineTo(x + dx - ux * hl + uy * hw, y + dy - uy * hl - ux * hw);
  g.closePath(); g.fill();
  g.globalAlpha = 1;
  if (overlay.clientWidth < 520) return;      // small screens: the rail carries the numbers
  g.globalAlpha = alpha;
  // Label chip just past the tip.
  g.font = `500 ${11 * dpr}px "Plex Mono", ui-monospace, monospace`;
  const tw = g.measureText(label).width, pad = 6 * dpr, bh = 18 * dpr;
  let lx = x + dx + ux * 8 * dpr + (ux < -0.5 ? -tw - 2 * pad : ux > 0.5 ? 0 : -tw / 2 - pad);
  let ly = y + dy + uy * 8 * dpr + (uy < -0.5 ? -bh : uy > 0.5 ? 0 : -bh / 2);
  lx = Math.max(4 * dpr, Math.min(lx, overlay.width - tw - 2 * pad - 4 * dpr));
  ly = Math.max(4 * dpr, Math.min(ly, overlay.height - bh - 4 * dpr));
  g.fillStyle = pal.field; g.globalAlpha = alpha * 0.85;
  g.beginPath(); g.roundRect(lx, ly, tw + 2 * pad, bh, 5 * dpr); g.fill();
  g.globalAlpha = alpha; g.fillStyle = col;
  g.fillText(label, lx + pad, ly + 13 * dpr);
  g.globalAlpha = 1;
}

function drawOverlay() {
  const dpr = sizeOverlay();
  const g = overlay.getContext('2d');
  const W = overlay.width, H = overlay.height, sx = W / NX, sy = H / NY;
  g.clearRect(0, 0, W, H);
  const shape = model.outline();
  const dark = currentTheme() === 'dark';
  if (shape) {
    g.beginPath();
    if (shape.kind === 'circle') g.arc(shape.cx * sx, (NY - shape.cy) * sy, shape.r * sx, 0, Math.PI * 2);
    else for (const poly of shape.polys) { poly.forEach(([x, y], i) => (i ? g.lineTo(x * sx, (NY - y) * sy) : g.moveTo(x * sx, (NY - y) * sy))); g.closePath(); }
    const b = geom.box, top = (NY - b.y1 - 1) * sy, bot = (NY - b.y0) * sy;
    const pt = ([x, y]) => [x * sx, (NY - y) * sy];
    const trace = (pts) => pts.forEach((p, i) => (i ? g.lineTo(...pt(p)) : g.moveTo(...pt(p))));
    // Shade along the body's own up axis when it has one, so the shading tilts with it.
    const [g0, g1] = shape.axis ? shape.axis.map(pt) : [[0, top], [0, bot]];
    const grad = g.createLinearGradient(g0[0], g0[1], g1[0], g1[1]);
    if (shape.axis) {
      // Single-tone sculpting: lit roof, a bright shoulder, shadowed flank and sill.
      grad.addColorStop(0, dark ? '#6c727c' : '#575d66');
      grad.addColorStop(0.3, dark ? '#4a4f58' : '#3b4048');
      grad.addColorStop(0.46, dark ? '#666c76' : '#525861');
      grad.addColorStop(0.75, dark ? '#3a3e46' : '#2e3238');
      grad.addColorStop(1, dark ? '#1b1d21' : '#141619');
    } else {
      grad.addColorStop(0, dark ? '#4a4f58' : '#3a3f47');
      grad.addColorStop(0.45, dark ? '#2b2f35' : '#23272d');
      grad.addColorStop(1, dark ? '#191b1f' : '#111316');
    }
    g.fillStyle = grad; g.fill();
    const edge = dark ? 'rgba(236,230,216,0.34)' : 'rgba(255,255,255,0.24)';
    const line = dark ? 'rgba(236,230,216,0.22)' : 'rgba(255,255,255,0.18)';
    g.lineWidth = 1 * dpr; g.lineJoin = 'round'; g.lineCap = 'round';
    g.strokeStyle = edge;
    g.stroke();
    if (shape.fills) {
      // Panels and body lines, kept inside the outline.
      g.save(); g.clip();
      for (const [X, Y, R] of shape.wheels.map(([x, y, r]) => [...pt([x, y]), r * sx])) {
        g.fillStyle = 'rgba(0,0,0,0.55)';                                   // arch shadow
        g.beginPath(); g.arc(X, Y, R * 1.09, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#0b0c0e';                                           // tyre
        g.beginPath(); g.arc(X, Y, R, 0, Math.PI * 2); g.fill();
        const disc = g.createLinearGradient(X, Y - R, X, Y + R);           // aero wheel cover
        disc.addColorStop(0, dark ? '#4b5058' : '#3d424a'); disc.addColorStop(1, '#16181c');
        g.fillStyle = disc;
        g.beginPath(); g.arc(X, Y, R * 0.72, 0, Math.PI * 2); g.fill();
        g.strokeStyle = line;
        g.beginPath(); g.arc(X, Y, R * 0.72, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(X, Y, R * 0.5, 0, Math.PI * 2); g.stroke();
        g.fillStyle = edge;
        g.beginPath(); g.arc(X, Y, Math.max(1.5 * dpr, R * 0.07), 0, Math.PI * 2); g.fill();
        g.strokeStyle = edge;                                              // arch lip
        g.beginPath(); g.arc(X, Y, R * 1.09, Math.PI * 1.02, Math.PI * 1.98); g.stroke();
      }
      for (const f of shape.fills) {
        g.beginPath(); trace(f.pts); g.closePath();
        if (f.tone === 'glass') {
          const [p0, p1] = [f.pts[0], f.pts[Math.floor(f.pts.length / 2)]].map(pt);
          const gl = g.createLinearGradient(p0[0], p0[1], p1[0], p1[1]);
          gl.addColorStop(0, '#0d0f12'); gl.addColorStop(0.55, '#1b1f25'); gl.addColorStop(1, '#0a0b0d');
          g.fillStyle = gl; g.fill();
          g.strokeStyle = line; g.stroke();
        } else if (f.tone === 'recess') {
          g.fillStyle = 'rgba(0,0,0,0.4)'; g.fill();
        } else {
          g.fillStyle = '#0c0d10'; g.fill();
          g.strokeStyle = edge; g.stroke();
        }
      }
      g.strokeStyle = line;
      shape.lines.forEach((l, i) => {
        g.beginPath(); trace(l);
        g.strokeStyle = i === 0 ? edge : line;                               // the shoulder crease catches the light
        g.lineWidth = (i === 0 ? 1.3 : 1) * dpr; g.stroke();
      });
      g.lineWidth = 1 * dpr;
      g.restore();
      g.beginPath(); trace(shape.polys[0]); g.closePath();                  // crisp edge back on top
      g.strokeStyle = edge; g.stroke();
    }
  }
  // Force arrows, drawn to the same scale as each other, from the body's centre.
  if (shown.alpha > 0.01 && shown.cl != null && !geom.box.empty) {
    const b = geom.box;
    const cx = ((b.x0 + b.x1 + 1) / 2) * sx, cy = (NY - (b.y0 + b.y1 + 1) / 2) * sy;
    const k = geom.L * sx * 0.42;
    const cap = (v) => Math.max(-2.5, Math.min(2.5, v));
    arrow(g, cx, cy, 0, -cap(shown.cl) * k, pal.warm, `L ${fmt(shown.cl)}`, dpr, shown.alpha);
    arrow(g, cx, cy, cap(shown.cd) * k, 0, pal.cool, `D ${fmt(shown.cd)}`, dpr, shown.alpha);
    g.globalAlpha = shown.alpha; g.fillStyle = pal.ink;
    g.beginPath(); g.arc(cx, cy, 2.5 * dpr, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
  }
  overlayDirty = false;
}

let fieldCache = null, fieldAt = 0, probeAtTime = 0;
function updateProbe(now) {
  if (!probeAt || now - probeAtTime < 100) return;
  probeAtTime = now;
  if (!fieldCache || now - fieldAt > 250) { fieldCache = solver.readField(); fieldAt = now; }
  const x = Math.floor(probeAt[0]), yy = Math.floor(probeAt[1]);
  if (x < 0 || yy < 0 || x >= NX || yy >= NY) return;
  const i = (yy * NX + x) * 4;
  const p = $('probe');
  if (model.maskData[yy * NX + x]) {
    p.innerHTML = 'inside the shape';
  } else if (solver.inflow < 0.02) {
    p.innerHTML = 'still air<br>start the wind to measure';
  } else {
    const U = solver.u * solver.inflow;
    const sp = Math.hypot(fieldCache[i + 2], fieldCache[i + 3]) / U;
    const pinf = fieldCache[((NY >> 1) * NX + 3) * 4 + 1];
    const cp = ((fieldCache[i + 1] - pinf) / 3) / (0.5 * U ** 2);
    p.innerHTML = `speed <b>${sp.toFixed(2)}×</b> wind<br>pressure <b>${fmt(cp)}</b> C<sub>p</sub>`;
  }
  p.hidden = false;
  const [px, py, fw] = probePx;
  const flip = px > fw - 190;
  p.style.left = `${flip ? px - p.offsetWidth - 14 : px + 16}px`;
  p.style.top = `${Math.max(4, py - p.offsetHeight - 10)}px`;
}

function exportCsv() {
  const rows = ['step,wind_travel_in_ref_lengths,cl,cd'];
  for (const h of hist) rows.push([h.t, (h.t * solver.u / geom.L).toFixed(4), h.cl.toFixed(5), h.cd.toFixed(5)].join(','));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  a.download = `slipstream-${model.kind}-re${re}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---- About sheet ---------------------------------------------------------------
let lastFocus = null;
function openAbout() {
  lastFocus = document.activeElement;
  $('scrim').hidden = false; $('about').hidden = false;
  requestAnimationFrame(() => { $('scrim').classList.add('open'); $('about').classList.add('open'); });
  $('aboutClose').focus();
}
function closeAbout() {
  $('scrim').classList.remove('open'); $('about').classList.remove('open');
  setTimeout(() => { $('scrim').hidden = true; $('about').hidden = true; }, 260);
  lastFocus?.focus();
}
$('aboutBtn').addEventListener('click', openAbout);
$('aboutClose').addEventListener('click', closeAbout);
$('scrim').addEventListener('click', closeAbout);
$('about').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAbout();
  if (e.key === 'Tab') {      // keep focus inside the sheet
    const f = [...$('about').querySelectorAll('a, button')];
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  }
});
$('helpBtn').addEventListener('click', startTour);


// ---- Main loop -------------------------------------------------------------------
// Steps per frame keep the air moving at the same on-screen pace whatever the
// grid size; if the GPU falls behind, fewer steps per frame keep it smooth.
const stepsMax = Math.max(4, Math.round((small ? 7 : 10) * NX / (small ? 400 : 560)));
let steps = stepsMax;
let frames = 0, lastPerf = performance.now(), stepCount = 0, lastText = 0, lastNow = performance.now(), slowFor = 0, fastFor = 0;
let fanAngle = 0;

function sizeCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

function frame(now) {
  const dt = Math.min(0.1, (now - lastNow) / 1000);
  lastNow = now;
  sizeCanvas();
  if (!paused) {
    const was = ramp;
    ramp = Math.max(0, Math.min(1, ramp + (windOn ? 1 : -1) * dt / RAMP_S));
    if (was < 1 && ramp >= 1) resetStats();
    solver.inflow = ease(ramp);
    solver.rakeOn = solver.inflow > 0.04;
    solver.step(steps); stepCount += steps;
    // Adapt the work per frame to the GPU.
    if (dt > 0.024) { slowFor += dt; fastFor = 0; } else { fastFor += dt; slowFor = 0; }
    if (slowFor > 0.6 && steps > 4) { steps--; slowFor = 0; }
    if (fastFor > 3 && steps < stepsMax) { steps++; fastFor = 0; }
  }
  if (!reduceMotion.matches && solver.inflow > 0 && !paused) {
    fanAngle = (fanAngle + dt * solver.inflow * 540) % 360;
    $('fanBlades').setAttribute('transform', `rotate(${fanAngle.toFixed(1)})`);
  }
  solver.render();
  if (++frames % 6 === 0 && !paused && isLive()) { sample(); drawTrace(); }
  // Arrows ease toward the smoothed readings and fade in once the flow has settled.
  const want = isLive() && hist.length > 30 ? 1 : 0;
  shown.alpha += (want - shown.alpha) * Math.min(1, dt * 3);
  if (ema.cl != null) {
    shown.cl = shown.cl == null ? ema.cl : shown.cl + (ema.cl - shown.cl) * Math.min(1, dt * 2.5);
    shown.cd = shown.cd == null ? ema.cd : shown.cd + (ema.cd - shown.cd) * Math.min(1, dt * 2.5);
  }
  drawOverlay();
  syncWindUi();
  if (now - lastText > 250) { writeReadouts(); lastText = now; }
  updateProbe(now);
  if (now - lastPerf > 1000) {
    const mcells = (stepCount * NX * NY) / ((now - lastPerf) / 1000) / 1e6;
    const grid = `${NX}×${NY}`;
    $('perf').textContent = paused || !mcells ? grid : `${grid} · ${mcells.toFixed(0)} M cells/s`;
    stepCount = 0; lastPerf = now;
  }
  if (running) requestAnimationFrame(frame);
}
let running = true;

syncTheme();
selectModel(params.get('model') && MODELS[params.get('model')] ? params.get('model') : 'airfoil');
setRe(re);
setView(0);
setWind(windOn);
requestAnimationFrame(frame);

// Hooks for the automated physics checks (tests/physics-check.mjs).
window.slipstream = { solver, model, selectModel, setRe, coefficients, strouhal, hist, applyGeometry, setView, setWind,
  get geom() { return geom; }, pause: setPaused,
  // For screenshots on slow software GPUs: stop the loop, then draw one settled frame on demand.
  stop() { running = false; },
  // Advance tracers over several frames so their trails build up, as they would live.
  trails(n = 40, per = steps) {
    for (let i = 0; i < n; i++) { solver.step(per); solver.render(); }
  },
  still() {
    sizeCanvas();
    // Show the time-averaged reading (last 160 samples), as the live page would settle to.
    const recent = hist.slice(-160);
    const c = recent.length ? { cl: recent.reduce((a, h) => a + h.cl, 0) / recent.length, cd: recent.reduce((a, h) => a + h.cd, 0) / recent.length } : coefficients();
    if (c) { ema.cl = shown.cl = c.cl; ema.cd = shown.cd = c.cd; shown.alpha = isLive() ? 1 : 0; }
    solver.render(); writeReadouts(); drawTrace(); syncWindUi(true); drawOverlay();
  } };
