// Stage 1 bench: wires the solver, models, controls and readouts together.
import { Solver } from './solver.js';
import { Model, MODELS } from './shapes.js';

const $ = (id) => document.getElementById(id);
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

const params = new URLSearchParams(location.search);
const small = Math.min(innerWidth, innerHeight) < 600;
const NX = +params.get('nx') || (small ? 360 : 560);
const NY = +params.get('ny') || Math.round(NX * 0.4);

const canvas = $('tunnel');
let solver;
try {
  solver = new Solver(canvas, NX, NY);
} catch (e) {
  $('error').hidden = false;
  $('error').textContent = `Slipstream needs WebGL2 with float textures. ${e.message.split('\n')[0]}`;
  throw e;
}
solver.colors = {
  uBg: hex('#0e1013'), uInk: hex('#ece6d8'), uBody: hex('#5b6069'),
  uWarm: hex('#f0a845'), uCool: hex('#5f8fbf'),
};

const model = new Model(NX, NY);
let geom;
const RE_MIN = 50, RE_MAX = 20000;
const reFromSlider = (s) => Math.round(RE_MIN * (RE_MAX / RE_MIN) ** s);
const sliderFromRe = (re) => Math.log(re / RE_MIN) / Math.log(RE_MAX / RE_MIN);
let re = +params.get('re') || 1000;

function applyGeometry() {
  geom = model.rasterize();
  solver.setBoundary(geom);
  solver.setReynolds(re, geom.L);
}

function resetStats() { hist.length = 0; ema.cl = ema.cd = null; }

// ---- Controls -------------------------------------------------------------
const modelBox = $('models');
for (const [k, m] of Object.entries(MODELS)) {
  const b = document.createElement('button');
  b.textContent = m.label;
  b.title = m.sub;
  b.dataset.model = k;
  b.addEventListener('click', () => selectModel(k));
  modelBox.append(b);
}

function selectModel(k) {
  model.set(k);
  if (k === 'sketch') model.clearSketch();
  for (const b of modelBox.children) b.setAttribute('aria-pressed', b.dataset.model === k);
  $('angle').value = model.angle;
  $('angleOut').textContent = `${model.angle}°`;
  $('angle').disabled = k === 'cylinder' || k === 'sketch';
  $('erase').hidden = $('clear').hidden = k !== 'sketch';
  applyGeometry();
  resetStats();
}

$('angle').addEventListener('input', (e) => {
  model.angle = +e.target.value;
  $('angleOut').textContent = `${model.angle}°`;
  applyGeometry();
  resetStats();
});

function setRe(v) {
  re = v;
  $('reOut').textContent = re.toLocaleString();
  solver.setReynolds(re, geom.L);
  resetStats();
}
$('re').value = sliderFromRe(re);
$('re').addEventListener('input', (e) => setRe(reFromSlider(+e.target.value)));

for (const b of $('views').children) {
  b.addEventListener('click', () => {
    solver.mode = +b.dataset.mode;
    for (const o of $('views').children) o.setAttribute('aria-pressed', o === b);
  });
}

let paused = false;
$('pause').addEventListener('click', () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Play' : 'Pause';
});
$('resetFlow').addEventListener('click', () => { solver.reset(); resetStats(); });
let erasing = false;
$('erase').addEventListener('click', () => {
  erasing = !erasing;
  $('erase').setAttribute('aria-pressed', erasing);
});
$('clear').addEventListener('click', () => { model.clearSketch(); applyGeometry(); resetStats(); });
$('csv').addEventListener('click', exportCsv);

// ---- Pointer: drag the model, or paint in sketch mode --------------------
let drag = null;
function gridPos(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * NX, (e.clientY - r.top) / r.height * NY];
}
canvas.addEventListener('pointerdown', (e) => {
  const [x, y] = gridPos(e);
  canvas.setPointerCapture(e.pointerId);
  if (model.kind === 'sketch' && !model.hit(x, y) || model.kind === 'sketch' && erasing) {
    drag = { paint: true, x, y };
    model.paint(x, y, 3, erasing);
  } else if (model.hit(x, y)) {
    drag = { paint: false, x, y };
    canvas.style.cursor = 'grabbing';
  }
  if (drag) applyGeometry();
});
canvas.addEventListener('pointermove', (e) => {
  const [x, y] = gridPos(e);
  probeAt = [x, NY - y];
  if (!drag) { canvas.style.cursor = model.hit(x, y) ? 'grab' : 'crosshair'; return; }
  if (drag.paint) model.stroke(drag.x, drag.y, x, y, 3, erasing);
  else model.move(x - drag.x, y - drag.y);
  drag.x = x; drag.y = y;
  applyGeometry();
});
const endDrag = () => { if (drag) resetStats(); drag = null; canvas.style.cursor = 'crosshair'; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', () => { probeAt = null; $('probe').hidden = true; });

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === ' ') { e.preventDefault(); $('pause').click(); }
  if (e.key >= '1' && e.key <= '4') $('views').children[+e.key - 1].click();
  if (e.key === 'r') $('resetFlow').click();
});

// ---- Readouts ------------------------------------------------------------
const hist = [];            // { t, cl, cd } in solver steps
const ema = { cl: null, cd: null };
let probeAt = null;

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

const fmt = (v, d = 2) => (v == null || !isFinite(v) ? '–' : v.toFixed(d));

function updateReadouts() {
  const c = coefficients();
  if (c) {
    hist.push({ t: solver.time, ...c });
    if (hist.length > 2000) hist.shift();
    const k = 0.08;           // calm display smoothing
    ema.cl = ema.cl == null ? c.cl : ema.cl + k * (c.cl - ema.cl);
    ema.cd = ema.cd == null ? c.cd : ema.cd + k * (c.cd - ema.cd);
  }
  $('cl').textContent = fmt(ema.cl);
  $('cd').textContent = fmt(ema.cd);
  $('ld').textContent = ema.cd > 0.01 ? fmt(ema.cl / ema.cd, 1) : '–';
  $('reNum').textContent = re.toLocaleString();
  const st = strouhal();
  $('st').textContent = st ? st.toFixed(3) : 'steady';
  drawTrace();
}

function drawTrace() {
  const t = $('trace');
  const dpr = devicePixelRatio || 1;
  const w = t.clientWidth * dpr, h = t.clientHeight * dpr;
  if (t.width !== w || t.height !== h) { t.width = w; t.height = h; }
  const g = t.getContext('2d');
  g.clearRect(0, 0, w, h);
  if (hist.length < 2) return;
  const vals = hist.flatMap((p) => [p.cl, p.cd]);
  let lo = Math.min(0, ...vals), hi = Math.max(0.5, ...vals);
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const y = (v) => h - ((v - lo) / (hi - lo)) * h;
  g.strokeStyle = '#262a30'; g.lineWidth = dpr;
  g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
  for (const [key, col] of [['cd', '#7fa7c9'], ['cl', '#f0a845']]) {
    g.strokeStyle = col; g.lineWidth = 1.5 * dpr; g.beginPath();
    hist.forEach((p, i) => {
      const X = (i / (hist.length - 1)) * w;
      i ? g.lineTo(X, y(p[key])) : g.moveTo(X, y(p[key]));
    });
    g.stroke();
  }
}

let fieldCache = null, fieldAt = 0;
function updateProbe() {
  if (!probeAt) return;
  if (!fieldCache || performance.now() - fieldAt > 250) { fieldCache = solver.readField(); fieldAt = performance.now(); }
  const x = Math.floor(probeAt[0]), y = Math.floor(probeAt[1]);
  if (x < 0 || y < 0 || x >= NX || y >= NY) return;
  const i = (y * NX + x) * 4;
  const sp = Math.hypot(fieldCache[i + 2], fieldCache[i + 3]) / solver.u;
  const cp = ((fieldCache[i + 1] - 1) / 3) / (0.5 * solver.u ** 2);
  $('probe').hidden = false;
  $('probe').textContent = `speed ${sp.toFixed(2)}× wind · pressure Cp ${cp.toFixed(2)}`;
}

function exportCsv() {
  const rows = ['step,flow_time_s_per_chord,cl,cd'];
  for (const h of hist) rows.push([h.t, (h.t * solver.u / geom.L).toFixed(4), h.cl.toFixed(5), h.cd.toFixed(5)].join(','));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  a.download = `slipstream-${model.kind}-re${re}.csv`;
  a.click();
}

// ---- Main loop -----------------------------------------------------------
let steps = small ? 6 : 10;
let frames = 0, lastPerf = performance.now(), stepCount = 0;

function sizeCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

function frame() {
  sizeCanvas();
  if (!paused) { solver.step(steps); stepCount += steps; }
  solver.render();
  if (++frames % 6 === 0 && !paused) updateReadouts();
  updateProbe();
  const now = performance.now();
  if (now - lastPerf > 1000) {
    const mlups = (stepCount * NX * NY) / ((now - lastPerf) / 1000) / 1e6;
    $('perf').textContent = `${mlups.toFixed(0)} M cells/s`;
    stepCount = 0; lastPerf = now;
  }
  requestAnimationFrame(frame);
}

selectModel(params.get('model') || 'airfoil');
setRe(re);
requestAnimationFrame(frame);

// Hooks for the automated physics checks (tests/physics-check.mjs).
window.slipstream = { solver, model, selectModel, setRe, coefficients, strouhal, hist, applyGeometry,
  get geom() { return geom; }, pause: (v) => { paused = v; } };
