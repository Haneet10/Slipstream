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
  car: { label: 'Car', sub: 'Fastback body', ref: 'height', angle: 0, size: 0.34 },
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

// Fastback car side profile, unit length, ground at y=0, y up.
export const CAR = [
  [0.00, 0.10], [0.01, 0.16], [0.04, 0.21], [0.12, 0.25], [0.26, 0.27],
  [0.36, 0.36], [0.46, 0.41], [0.58, 0.41], [0.70, 0.36], [0.86, 0.30],
  [0.98, 0.27], [1.00, 0.20], [0.99, 0.09], [0.90, 0.07], [0.86, 0.035],
  [0.80, 0.035], [0.76, 0.07], [0.27, 0.07], [0.23, 0.035], [0.17, 0.035],
  [0.13, 0.07], [0.03, 0.07],
];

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
      case 'car': return { kind: 'polygons', polys: [placeOutline(CAR, { cx, cy, sx: L, sy: L, ox: 0.5, oy: 0.2, rot: -a, ny })] };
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
      case 'car': this.polygon(CAR, this.L, this.L, 0.5, 0.2, -a); break;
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
