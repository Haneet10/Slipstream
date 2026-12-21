// Sub-cell wall geometry for interpolated bounce-back.
//
// The lattice only stores values at cell centres, so a curved wall almost
// never sits exactly halfway between two cells. Stage 1 assumed it did
// (plain halfway bounce-back), which turns every curve into a staircase.
// Here we find, for every link that crosses the wall, the fraction q of the
// link that lies in fluid: 0 < q <= 1. The solver uses q to interpolate the
// bounced-back population (Bouzidi, Firdaouss & Lallemand 2001), which puts
// the no-slip wall where the real surface is.
//
// Pure functions, no DOM: the Node unit tests import this file directly.
//
// Coordinates: grid cells, y up, cell (x, y) has its centre at (x+0.5, y+0.5).
// Arrays are row-major with row 0 at the bottom, matching the GPU textures.

// D2Q9 directions 1..8 (index 0 is rest), same order as the shaders.
export const DIRS = [
  [1, 0], [0, 1], [-1, 0], [0, -1],
  [1, 1], [-1, 1], [-1, -1], [1, -1],
];

// Even-odd point-in-polygon test.
function inPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Smallest t in [0, 1] where P + t*d crosses a polygon edge, or null.
function rayPoly(px, py, dx, dy, poly) {
  let best = null;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    const ex = bx - ax, ey = by - ay;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((ax - px) * ey - (ay - py) * ex) / den;
    const s = ((ax - px) * dy - (ay - py) * dx) / den;
    if (t >= -1e-9 && t <= 1 + 1e-9 && s >= -1e-9 && s <= 1 + 1e-9 && (best === null || t < best)) best = t;
  }
  return best;
}

// Smallest t in [0, 1] where P + t*d enters the circle, or null.
function rayCircle(px, py, dx, dy, c) {
  const fx = px - c.cx, fy = py - c.cy;
  const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), k = fx * fx + fy * fy - c.r * c.r;
  const disc = b * b - 4 * a * k;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= -1e-9 && t <= 1 + 1e-9 ? t : null;
}

/**
 * Build the solid mask and wall-link fractions for an exact shape.
 * shape: { kind: 'circle', cx, cy, r } or { kind: 'polygons', polys: [[[x, y], ...], ...] }
 * Returns { mask: Uint8Array(nx*ny), q: Float32Array(nx*ny*8), box, count }.
 * q[cell*8 + (i-1)] is the fluid fraction of the link from that fluid cell
 * along direction i, or 0 when that link does not hit the wall.
 */
export function buildBoundary(nx, ny, shape, margin = { x0: 2, x1: 2, y0: 1, y1: 1 }) {
  const mask = new Uint8Array(nx * ny);
  const q = new Float32Array(nx * ny * 8);
  let bx0, by0, bx1, by1;
  if (shape.kind === 'circle') {
    bx0 = shape.cx - shape.r; bx1 = shape.cx + shape.r; by0 = shape.cy - shape.r; by1 = shape.cy + shape.r;
  } else {
    const pts = shape.polys.flat();
    bx0 = Math.min(...pts.map((p) => p[0])); bx1 = Math.max(...pts.map((p) => p[0]));
    by0 = Math.min(...pts.map((p) => p[1])); by1 = Math.max(...pts.map((p) => p[1]));
  }
  const xa = Math.max(margin.x0, Math.floor(bx0) - 1), xb = Math.min(nx - 1 - margin.x1, Math.ceil(bx1) + 1);
  const ya = Math.max(margin.y0, Math.floor(by0) - 1), yb = Math.min(ny - 1 - margin.y1, Math.ceil(by1) + 1);

  const inside = shape.kind === 'circle'
    ? (x, y) => (x - shape.cx) ** 2 + (y - shape.cy) ** 2 <= shape.r * shape.r
    : (x, y) => shape.polys.some((p) => inPoly(x, y, p));
  const ray = shape.kind === 'circle'
    ? (x, y, dx, dy) => rayCircle(x, y, dx, dy, shape)
    : (x, y, dx, dy) => {
      let best = null;
      for (const p of shape.polys) { const t = rayPoly(x, y, dx, dy, p); if (t !== null && (best === null || t < best)) best = t; }
      return best;
    };

  let count = 0, x0 = nx, y0 = ny, x1 = -1, y1 = -1;
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      if (inside(x + 0.5, y + 0.5)) {
        mask[y * nx + x] = 1; count++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (count) {
    for (let y = Math.max(0, y0 - 1); y <= Math.min(ny - 1, y1 + 1); y++) {
      for (let x = Math.max(0, x0 - 1); x <= Math.min(nx - 1, x1 + 1); x++) {
        if (mask[y * nx + x]) continue;
        for (let i = 0; i < 8; i++) {
          const [dx, dy] = DIRS[i];
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= nx || Y >= ny || !mask[Y * nx + X]) continue;
          const t = ray(x + 0.5, y + 0.5, dx, dy);
          q[(y * nx + x) * 8 + i] = t === null ? 0.5 : Math.min(1, Math.max(1e-3, t));
        }
      }
    }
  }
  return { mask, q, box: { x0, y0, x1, y1, empty: count === 0 }, count };
}

/**
 * Boundary from a soft coverage image (freehand sketches have no exact
 * outline). cover[i] in 0..1 is the fraction of each cell inside the body,
 * row 0 at the bottom. Solid where cover > 0.5. For an edge crossing the
 * link, the inside fractions of the two cells add up to how far the body
 * reaches past the solid cell's far half: q = 1.5 - cover_solid - cover_fluid.
 * Exact for edges square to the link, a close estimate otherwise.
 */
export function buildBoundaryFromCoverage(nx, ny, cover, margin = { x0: 2, x1: 2, y0: 1, y1: 1 }) {
  const mask = new Uint8Array(nx * ny);
  const q = new Float32Array(nx * ny * 8);
  let count = 0, x0 = nx, y0 = ny, x1 = -1, y1 = -1;
  for (let y = margin.y0; y < ny - margin.y1; y++) {
    for (let x = margin.x0; x < nx - margin.x1; x++) {
      if (cover[y * nx + x] > 0.5) {
        mask[y * nx + x] = 1; count++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (count) {
    for (let y = Math.max(0, y0 - 1); y <= Math.min(ny - 1, y1 + 1); y++) {
      for (let x = Math.max(0, x0 - 1); x <= Math.min(nx - 1, x1 + 1); x++) {
        if (mask[y * nx + x]) continue;
        const cf = cover[y * nx + x];
        for (let i = 0; i < 8; i++) {
          const [dx, dy] = DIRS[i];
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= nx || Y >= ny || !mask[Y * nx + X]) continue;
          q[(y * nx + x) * 8 + i] = Math.min(1, Math.max(0.05, 1.5 - cover[Y * nx + X] - cf));
        }
      }
    }
  }
  return { mask, q, box: { x0, y0, x1, y1, empty: count === 0 }, count };
}

// Rotate + scale a unit-shape outline into grid coordinates (y up).
// Mirrors the Canvas 2D transform used to draw the same shape on screen:
// screen point = centre + R(rot) * ((x - ox) * sx, -(y - oy) * sy), then y flips.
export function placeOutline(pts, { cx, cy, sx, sy, ox, oy, rot, ny }) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return pts.map(([x, y]) => {
    const X = (x - ox) * sx, Y = -(y - oy) * sy;
    return [cx + X * c - Y * s, ny - (cy + X * s + Y * c)];
  });
}
