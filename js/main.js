// Slipstream page: wires the solver, models, controls, readouts and tour together.
import { Solver } from './solver.js';
import { Model, MODELS } from './shapes.js';
import { specimenIcon } from './ui/icons.js';
import { applyTheme, currentTheme, legendFor, shaderColors } from './ui/theme.js';
import { shouldTour, startTour } from './ui/coach.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const touch = matchMedia('(hover: none)').matches;

const params = new URLSearchParams(location.search);
const small = Math.min(innerWidth, innerHeight) < 600;
const NX = +params.get('nx') || (small ? 360 : 560);
const NY = +params.get('ny') || Math.round(NX * (small ? 0.5 : 0.4));

const canvas = $('tunnel');
canvas.style.aspectRatio = `${NX} / ${NY}`;
let solver;
try {
  solver = new Solver(canvas, NX, NY);
} catch (e) {
  $('error').hidden = false;
  $('error').textContent = 'Slipstream needs a browser with WebGL2 and float textures, which most laptops and recent phones have. Try Chrome, Edge, Firefox or Safari 15+.';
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
}

function resetStats() { hist.length = 0; ema.cl = ema.cd = null; }

// ---- Theme ---------------------------------------------------------------
let traceColors = {};
function syncTheme() {
  const t = currentTheme();
  solver.colors = shaderColors(t);
  const cs = getComputedStyle(document.documentElement);
  traceColors = { lift: cs.getPropertyValue('--amber').trim(), drag: cs.getPropertyValue('--steel').trim(),
    line: cs.getPropertyValue('--line').trim(), faint: cs.getPropertyValue('--faint').trim() };
  $('themeBtn').setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  updateLegend();
  drawTrace();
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
  $('hint').textContent = k === 'sketch'
    ? 'Draw with your mouse or finger. Drag a finished shape to move it.'
    : touch ? 'Drag the shape to move it. Touch the air to probe it.' : 'Drag the shape to move it. Hover anywhere to probe the air.';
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
}
$('re').value = sliderFromRe(re);
$('re').addEventListener('input', (e) => setRe(reFromSlider(+e.target.value)));

// ---- Views and legend ------------------------------------------------------
function setView(mode) {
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
  $('pause').setAttribute('aria-label', paused ? 'Play' : 'Pause');
  $('pause').title = paused ? 'Play (Space)' : 'Pause (Space)';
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
  const fr = $('section').getBoundingClientRect();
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
canvas.addEventListener('pointerleave', () => { probeAt = null; $('probe').hidden = true; });

addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, [role="dialog"]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); setPaused(!paused); }
  if (e.key >= '1' && e.key <= '4') setView(+e.key - 1);
  if (e.key === 'r' || e.key === 'R') $('resetFlow').click();
});

// ---- Scale ruler under the tunnel, in reference lengths ----------------------
function drawScale() {
  const svg = $('scale');
  const w = svg.clientWidth;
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
new ResizeObserver(() => { drawScale(); drawTrace(); }).observe($('section'));

// ---- Readouts ----------------------------------------------------------------
const hist = [];            // { t, cl, cd } in solver steps
const ema = { cl: null, cd: null };

function coefficients() {
  if (geom.box.empty) return null;
  const { fx, fy } = solver.force(geom.box);
  const q = 0.5 * solver.u * solver.u * geom.L;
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

// Text changes at most four times a second so the digits stay readable.
function writeReadouts() {
  const empty = geom.box.empty;
  $('cl').textContent = empty ? '–' : fmt(ema.cl);
  $('cd').textContent = empty ? '–' : fmt(ema.cd);
  $('clCap').textContent = ema.cl != null && ema.cl < -0.05 ? 'Pushing down: negative lift' : 'Upward push on the shape';
  const ld = ema.cd > 0.02 ? ema.cl / ema.cd : null;
  $('ld').textContent = ld == null ? '–' : fmt(ld, 1);
  $('ldCap').textContent = ld == null ? 'Needs some drag to compare' : ld > 10 ? 'A good wing, efficient' : ld > 2 ? 'Some lift for its drag' : 'Mostly drag, little lift';
  const st = strouhal();
  $('st').textContent = st ? st.toFixed(3) : '–';
  const unit = REF_UNIT[MODELS[model.kind].ref];
  $('stCap').textContent = st ? `One vortex pair every ${(1 / st).toFixed(1)} ${unit}s of wind`
    : hist.length < 60 ? 'Listening for a rhythm…' : 'Steady wake, no shedding';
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
    : 'Waiting for the flow to start';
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
  } else {
    const sp = Math.hypot(fieldCache[i + 2], fieldCache[i + 3]) / solver.u;
    const cp = ((fieldCache[i + 1] - 1) / 3) / (0.5 * solver.u ** 2);
    p.innerHTML = `speed <b>${sp.toFixed(2)}×</b> wind<br>pressure <b>${fmt(cp)}</b> C<sub>p</sub>`;
  }
  p.hidden = false;
  const [px, py, fw] = probePx;
  const flip = px > fw - 170;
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
const steps = small ? 6 : 10;
let frames = 0, lastPerf = performance.now(), stepCount = 0, lastText = 0;

function sizeCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

function frame(now) {
  sizeCanvas();
  if (!paused) { solver.step(steps); stepCount += steps; }
  solver.render();
  if (++frames % 6 === 0 && !paused) { sample(); drawTrace(); }
  if (now - lastText > 250) { writeReadouts(); lastText = now; }
  updateProbe(now);
  if (now - lastPerf > 1000) {
    const mcells = (stepCount * NX * NY) / ((now - lastPerf) / 1000) / 1e6;
    $('perf').textContent = paused ? `${NX} × ${NY} cells` : `${mcells.toFixed(0)} M cells/s`;
    stepCount = 0; lastPerf = now;
  }
  if (running) requestAnimationFrame(frame);
}
let running = true;

syncTheme();
selectModel(params.get('model') && MODELS[params.get('model')] ? params.get('model') : 'airfoil');
setRe(re);
setView(0);
requestAnimationFrame(frame);
if (shouldTour() && !params.has('notour')) setTimeout(startTour, reduceMotion.matches ? 300 : 1400);

// Hooks for the automated physics checks (tests/physics-check.mjs).
window.slipstream = { solver, model, selectModel, setRe, coefficients, strouhal, hist, applyGeometry,
  get geom() { return geom; }, pause: setPaused,
  // For screenshots on slow software GPUs: stop the loop, then draw one settled frame on demand.
  stop() { running = false; },
  still() {
    sizeCanvas();
    // Show the time-averaged reading (last 160 samples), as the live page would settle to.
    const recent = hist.slice(-160);
    const c = recent.length ? { cl: recent.reduce((a, h) => a + h.cl, 0) / recent.length, cd: recent.reduce((a, h) => a + h.cd, 0) / recent.length } : coefficients();
    if (c) { ema.cl = c.cl; ema.cd = c.cd; }
    solver.render(); writeReadouts(); drawTrace();
  } };
