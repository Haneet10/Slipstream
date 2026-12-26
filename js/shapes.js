// Test-section models. Stage 2: built-in shapes are exact outlines (circle or
// polygons), so the solver gets the true wall position along every lattice
// link (see geometry.js). Canvas 2D still draws each shape for hit-testing and
// for the anti-aliased body shown on screen; freehand sketches use that
// coverage image to estimate their wall position.
// Model coordinates: grid cells, origin top-left (canvas convention). Exported
// arrays flip rows so row 0 is the bottom of the tunnel, as the GPU expects.
import { buildBoundary, buildBoundaryFromCoverage, placeOutline } from './geometry.js';

export const MODELS = {
  airfoil: { label: 'Wing', sub: 'NACA 4412 airfoil', ref: 'chord', angle: 6, size: 0.32 },
  cylinder: { label: 'Cylinder', sub: 'Round bar', ref: 'diameter', angle: 0, size: 0.075 },
  car: { label: 'Car', sub: 'Supercar profile', ref: 'height', angle: 0, size: 0.36 },
  plate: { label: 'Plate', sub: 'Flat plate', ref: 'chord', angle: 30, size: 0.3 },
  sketch: { label: 'Sketch', sub: 'Draw your own', ref: 'height', angle: 0, size: 0 },
};

// NACA 4-digit section, unit chord, leading edge at x=0, y up.
export function naca4(m, p, t, n = 120) {
  const up = [], lo = [];
  for (let i = 0; i <= n; i++) {
    const beta = (Math.PI * i) / n;
    const x = (1 - Math.cos(beta)) / 2;               // cosine spacing
    const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x
      + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    let yc = 0, dyc = 0;
    if (m > 0) {
      if (x < p) { yc = (m / (p * p)) * (2 * p * x - x * x); dyc = (2 * m / (p * p)) * (p - x); }
      else { yc = (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x); dyc = (2 * m / ((1 - p) ** 2)) * (p - x); }
    }
    const th = Math.atan(dyc);
    up.push([x - yt * Math.sin(th), yc + yt * Math.cos(th)]);
    lo.push([x + yt * Math.sin(th), yc - yt * Math.cos(th)]);
  }
  return up.concat(lo.reverse());
}

export const AIRFOIL = naca4(0.04, 0.4, 0.12);

// Long-tail hypercar side profile (glass canopy, teardrop body, stretched
// tail), traced from a reference photo Haneet chose. Points are in that
// photo's pixels (car facing right, nose at x=673, ground at y=271, 627 px
// long) and are mirrored so the nose meets the wind: unit length, ground at
// y=0, y up. The upper outline is a Catmull-Rom curve through the traced
// points and the wheels are round bulges below the sill. The solid is the
// plain silhouette; the shading and body lines are drawn on top of it.
function smooth(pts, per = 8) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
// Lower half of a wheel, from the sill on one side round to the other.
function wheel(cx, cy, r, sill, n = 24) {
  const a = Math.asin(Math.max(-1, Math.min(1, (sill - cy) / r)));   // angle where the circle meets the sill
  const from = a, to = -Math.PI - a;                                    // right side, under, to left side
  const pts = [];
  for (let i = 0; i <= n; i++) { const t = from + (to - from) * i / n; pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return pts;
}
const PX = ([x, y]) => [(673 - x) / 627, (271 - y) / 627];
const path = (pts, per = 6) => smooth(pts.map(PX), per);
const TOP = path([
  [672, 238], [672, 230], [669, 221], [662, 213], [652, 206], [640, 200], [620, 191], [600, 183],
  [580, 178], [565, 175], [550, 173], [535, 173], [518, 174], [505, 171], [490, 163], [475, 157],
  [460, 150], [445, 143], [432, 138], [418, 135.5], [400, 135], [380, 135.5], [360, 137], [340, 139],
  [320, 142], [300, 145], [280, 149], [260, 153], [240, 158], [228, 160.5], [210, 161], [190, 161],
  [170, 163], [150, 166], [130, 170], [110, 175], [90, 181], [70, 186], [56, 189.5], [47, 192],
]);
const TAIL = path([[47, 192], [50, 198], [52, 207], [60, 217], [78, 229], [100, 240], [122, 249], [140, 255]]);
const SILL = (271 - 258) / 627, WR = 45 / 627;
const REAR = [189, 226], FRONT = [551, 226];
export const CAR = [
  ...TOP, ...TAIL.slice(1),
  ...wheel(...PX(REAR), WR, SILL),
  ...wheel(...PX(FRONT), WR, SILL),
  ...[[612, 258], [655, 258], [667, 257], [671, 255], [673, 250], [669, 244]].map(PX),
];
export const CAR_PARTS = [CAR];
export const CAR_HEIGHT = (271 - 135) / 627;
// Shaded panels drawn on the silhouette (not part of the solid): the glass
// canopy, the sculpted recess along the flank, the dark diffuser and front
// intake, the teardrop headlight.
export const CAR_FILLS = [
  { tone: 'glass', pts: path([[513, 176], [505, 169], [490, 161], [475, 154], [460, 147], [445, 140], [432, 135], [418, 132],
    [400, 131], [360, 133], [320, 138], [280, 145], [250, 152], [224, 159], [250, 164], [300, 167], [360, 169], [420, 171], [470, 172], [513, 176]]) },
  { tone: 'recess', pts: path([[236, 199], [300, 201], [350, 205], [400, 211], [425, 219], [445, 230], [458, 239], [468, 247],
    [420, 239], [370, 234], [320, 233], [280, 237], [250, 246], [236, 252], [236, 199]]) },
  { tone: 'recess', pts: path([[50, 197], [128, 199], [140, 214], [140, 255], [100, 240], [60, 217], [50, 197]], 4) },
  { tone: 'recess', pts: path([[646, 240], [668, 244], [674, 252], [660, 255], [638, 252], [646, 240]], 4) },
  { tone: 'lamp', pts: path([[628, 203], [637, 199], [648, 203], [659, 212], [666, 224], [669, 237], [666, 246], [658, 240], [647, 227], [636, 214], [628, 203]], 4) },
];
// Body lines: shoulder crease over the recess, door shut line, sill, tail blade.
export const CAR_LINES = [
  path([[236, 199], [300, 201], [350, 205], [400, 211], [425, 219], [445, 230], [458, 239], [468, 247]]),
  path([[327, 170], [334, 195], [343, 222], [352, 247]]),
  [[238, 251], [503, 251]].map(PX),
  path([[48, 194], [75, 195], [110, 197], [130, 199]]),
];
export const CAR_WHEELS = [REAR, FRONT].map((c) => [...PX(c), WR]);
const CAR_O = { ox: 0.5, oy: 0.1 };

export class Model {
  constructor(nx, ny) {
    this.nx = nx; this.ny = ny;
    this.canvas = document.createElement('canvas');
    this.canvas.width = nx; this.canvas.height = ny;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.sketch = document.createElement('canvas');
    this.sketch.width = nx; this.sketch.height = ny;
    this.sctx = this.sketch.getContext('2d');
    this.offset = [0, 0];
    this.set('airfoil');
  }

  set(kind) {
    this.kind = kind;
    const d = MODELS[kind];
    this.angle = d.angle;
    this.cx = this.nx * (kind === 'car' ? 0.36 : kind === 'cylinder' ? 0.25 : 0.32);
    this.cy = this.ny * 0.5 + (kind === 'cylinder' ? 0.5 : 0);   // half-cell nudge lets the wake pick a side
    this.L = Math.round(this.nx * d.size);
    this.offset = [0, 0];
  }

  clearSketch() { this.sctx.clearRect(0, 0, this.nx, this.ny); this.offset = [0, 0]; }

  paint(x, y, r, erase) {
    const c = this.sctx;
    c.save();
    c.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    c.fillStyle = '#000';
    c.beginPath();
    c.arc(x - this.offset[0], y - this.offset[1], r, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  stroke(x0, y0, x1, y1, r, erase) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (r * 0.5)));
    for (let i = 0; i <= n; i++) this.paint(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, r, erase);
  }

  move(dx, dy) {
    if (this.kind === 'sketch') { this.offset[0] += dx; this.offset[1] += dy; }
    else { this.cx += dx; this.cy += dy; }
    this.cx = Math.min(Math.max(this.cx, this.nx * 0.1), this.nx * 0.8);
    this.cy = Math.min(Math.max(this.cy, this.ny * 0.15), this.ny * 0.85);
  }

  polygon(pts, sx, sy, ox, oy, rot) {
    const c = this.ctx;
    c.save();
    c.translate(this.cx, this.cy);
    c.rotate(rot);
    c.beginPath();
    pts.forEach(([x, y], i) => {
      const X = (x - ox) * sx, Y = -(y - oy) * sy;
      i ? c.lineTo(X, Y) : c.moveTo(X, Y);
    });
    c.closePath();
    c.fill();
    c.restore();
  }

  // Exact outline of the current shape in bottom-up grid coordinates, or null for sketches.
  outline() {
    const a = (this.angle * Math.PI) / 180;
    const { cx, cy, L, ny } = this;
    switch (this.kind) {
      case 'cylinder': return { kind: 'circle', cx, cy: ny - cy, r: L / 2 };
      case 'airfoil': return { kind: 'polygons', polys: [placeOutline(AIRFOIL, { cx, cy, sx: L, sy: L, ox: 0.25, oy: 0, rot: a, ny })] };
      case 'car': {
        const at = { cx, cy, sx: L, sy: L, ...CAR_O, rot: -a, ny };
        return { kind: 'polygons', polys: CAR_PARTS.map((p) => placeOutline(p, at)),
          fills: CAR_FILLS.map((f) => ({ tone: f.tone, pts: placeOutline(f.pts, at) })),
          lines: CAR_LINES.map((l) => placeOutline(l, at)),
          axis: placeOutline([[0.5, CAR_HEIGHT], [0.5, 0]], at),
          wheels: CAR_WHEELS.map(([x, y, r]) => [...placeOutline([[x, y]], at)[0], r * L]) };
      }
      case 'plate': {
        const t = Math.max(3, L * 0.04) / L;
        const rect = [[-0.5, -t / 2], [0.5, -t / 2], [0.5, t / 2], [-0.5, t / 2]];
        // fillRect draws in screen space (y down); flip y so placeOutline's mirror cancels out.
        return { kind: 'polygons', polys: [placeOutline(rect.map(([x, y]) => [x, -y]), { cx, cy, sx: L, sy: L, ox: 0, oy: 0, rot: a, ny })] };
      }
      default: return null;
    }
  }

  draw() {
    const { ctx: c, nx, ny } = this;
    c.clearRect(0, 0, nx, ny);
    c.fillStyle = '#000';
    const a = (this.angle * Math.PI) / 180;
    switch (this.kind) {
      case 'airfoil': this.polygon(AIRFOIL, this.L, this.L, 0.25, 0, a); break;
      case 'cylinder':
        c.beginPath(); c.arc(this.cx, this.cy, this.L / 2, 0, Math.PI * 2); c.fill(); break;
      case 'car': for (const p of CAR_PARTS) this.polygon(p, this.L, this.L, CAR_O.ox, CAR_O.oy, -a); break;
      case 'plate': {
        c.save(); c.translate(this.cx, this.cy); c.rotate(a);
        const t = Math.max(3, this.L * 0.04);
        c.fillRect(-this.L / 2, -t / 2, this.L, t);
        c.restore(); break;
      }
      case 'sketch': c.drawImage(this.sketch, this.offset[0], this.offset[1]); break;
    }
  }

  // Solid mask, wall-link fractions, display coverage, bounding box and reference length.
  rasterize() {
    const { nx, ny } = this;
    this.draw();
    const img = this.ctx.getImageData(0, 0, nx, ny).data;
    const cover = new Float32Array(nx * ny);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) cover[(ny - 1 - y) * nx + x] = img[(y * nx + x) * 4 + 3] / 255;
    }
    const shape = this.outline();
    const b = shape ? buildBoundary(nx, ny, shape) : buildBoundaryFromCoverage(nx, ny, cover);
    const ref = MODELS[this.kind].ref;
    let L = this.L;
    if (ref === 'height') L = b.count ? b.box.y1 - b.box.y0 + 1 : 1;
    return { ...b, cover, L: Math.max(L, 1) };
  }

  hit(x, y) {   // x,y in canvas (top-down) grid coords
    const xi = Math.round(x), yi = Math.round(y);
    const img = this.ctx.getImageData(Math.max(0, xi - 3), Math.max(0, yi - 3), 7, 7).data;
    for (let i = 3; i < img.length; i += 4) if (img[i] > 127) return true;
    return false;
  }
}
