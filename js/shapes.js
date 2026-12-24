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
  car: { label: 'Car', sub: 'GT coupe', ref: 'height', angle: 0, size: 0.36 },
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

// Grand-tourer coupe side profile, unit length, ground at y=0, y up: long
// bonnet, low roof (height 0.28 of length), fastback, short ducktail, and
// wheel arches cut around the two wheels (separate outlines, so air can flow
// through the arch gaps the way it does on a real car).
const arch = (cx, cy, r, x0, x1, n = 14) => {
  const a0 = Math.acos(Math.max(-1, Math.min(1, (x0 - cx) / r))), a1 = Math.acos(Math.max(-1, Math.min(1, (x1 - cx) / r)));
  const pts = [];
  for (let i = 0; i <= n; i++) { const t = a0 + (a1 - a0) * i / n; pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return pts;
};
export const WHEELS = [[0.19, 0.072, 0.072], [0.775, 0.072, 0.072]];
export const CAR = [
  [0.006, 0.05], [0.0, 0.076], [0.006, 0.106], [0.03, 0.128], [0.09, 0.145],
  [0.2, 0.163], [0.3, 0.178], [0.36, 0.19], [0.405, 0.214], [0.47, 0.256],
  [0.525, 0.272], [0.585, 0.272], [0.645, 0.262], [0.72, 0.238], [0.8, 0.212],
  [0.885, 0.194], [0.935, 0.19], [0.952, 0.197], [0.972, 0.18], [0.993, 0.145],
  [1.0, 0.104], [0.988, 0.062], [0.955, 0.046], [0.862, 0.042],
  ...arch(0.775, 0.072, 0.093, 0.862, 0.688),
  [0.688, 0.03], [0.277, 0.03],
  ...arch(0.19, 0.072, 0.093, 0.277, 0.103),
  [0.103, 0.04], [0.035, 0.036],
];
// Side glass, drawn on the body only (not part of the solid outline).
export const CAR_GLASS = [[0.418, 0.211], [0.475, 0.248], [0.528, 0.263], [0.585, 0.264], [0.64, 0.255], [0.69, 0.238], [0.712, 0.224], [0.694, 0.214], [0.6, 0.207], [0.47, 0.205]];
const circlePts = (cx, cy, r, n = 36) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos(2 * Math.PI * i / n), cy + r * Math.sin(2 * Math.PI * i / n)]);
export const CAR_PARTS = [CAR, ...WHEELS.map(([x, y, r]) => circlePts(x, y, r))];
const CAR_O = { ox: 0.5, oy: 0.14 };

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
      case 'car': return { kind: 'polygons', polys: CAR_PARTS.map((p) => placeOutline(p, { cx, cy, sx: L, sy: L, ...CAR_O, rot: -a, ny })),
        glass: placeOutline(CAR_GLASS, { cx, cy, sx: L, sy: L, ...CAR_O, rot: -a, ny }), car: true };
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
