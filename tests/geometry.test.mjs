// Unit tests for the sub-cell wall geometry (pure JS, runs in plain Node).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBoundary, buildBoundaryFromCoverage, placeOutline, DIRS } from '../js/geometry.js';

const NX = 120, NY = 80;

function wallLinks(b) {
  const out = [];
  for (let c = 0; c < NX * NY; c++) {
    for (let i = 0; i < 8; i++) {
      const q = b.q[c * 8 + i];
      if (q > 0) out.push({ x: c % NX, y: Math.floor(c / NX), i, q });
    }
  }
  return out;
}

test('circle: every wall link lands exactly on the surface', () => {
  const circle = { kind: 'circle', cx: 40.3, cy: 40.7, r: 10.4 };
  const b = buildBoundary(NX, NY, circle);
  const links = wallLinks(b);
  assert.ok(links.length > 100);
  for (const { x, y, i, q } of links) {
    const [dx, dy] = DIRS[i];
    const px = x + 0.5 + q * dx, py = y + 0.5 + q * dy;
    assert.ok(Math.abs(Math.hypot(px - circle.cx, py - circle.cy) - circle.r) < 1e-4, `link off surface at ${x},${y}`);
    assert.ok(q > 0 && q <= 1);
    assert.equal(b.mask[y * NX + x], 0, 'wall links start in fluid');
    assert.equal(b.mask[(y + dy) * NX + x + dx], 1, 'wall links end in solid');
  }
});

test('circle: solid area matches pi r^2 within one perimeter cell', () => {
  const r = 15;
  const b = buildBoundary(NX, NY, { kind: 'circle', cx: 60, cy: 40, r });
  assert.ok(Math.abs(b.count - Math.PI * r * r) < 2 * Math.PI * r * 0.25);
});

test('every fluid-to-solid link has a fraction, and no other link does', () => {
  const b = buildBoundary(NX, NY, { kind: 'circle', cx: 50, cy: 40, r: 12 });
  for (let y = 1; y < NY - 1; y++) {
    for (let x = 1; x < NX - 1; x++) {
      for (let i = 0; i < 8; i++) {
        const [dx, dy] = DIRS[i];
        const crosses = !b.mask[y * NX + x] && b.mask[(y + dy) * NX + x + dx];
        assert.equal(b.q[(y * NX + x) * 8 + i] > 0, !!crosses);
      }
    }
  }
});

test('polygon: an axis-aligned square gives the exact wall offset', () => {
  // Left face at x = 30.2: the cell centred at 29.5 is 0.7 of a link from it.
  const sq = [[30.2, 30.2], [50.2, 30.2], [50.2, 50.2], [30.2, 50.2]];
  const b = buildBoundary(NX, NY, { kind: 'polygons', polys: [sq] });
  const q = b.q[(40 * NX + 29) * 8 + 0];              // direction +x
  assert.ok(Math.abs(q - 0.7) < 1e-6, `q = ${q}`);
  const qd = b.q[(40 * NX + 29) * 8 + 4];             // diagonal (+1, +1) hits the same face
  assert.ok(Math.abs(qd - 0.7) < 1e-6, `diagonal q = ${qd}`);
  assert.equal(b.count, 20 * 20);
});

test('polygon outline: rotation keeps the shape rigid', () => {
  const pts = [[0, 0], [1, 0], [1, 0.1], [0, 0.1]];
  const base = placeOutline(pts, { cx: 50, cy: 40, sx: 30, sy: 30, ox: 0.5, oy: 0.05, rot: 0, ny: NY });
  const turned = placeOutline(pts, { cx: 50, cy: 40, sx: 30, sy: 30, ox: 0.5, oy: 0.05, rot: 0.4, ny: NY });
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(d(base[i], base[(i + 1) % 4]) - d(turned[i], turned[(i + 1) % 4])) < 1e-9);
  // Positive canvas rotation is clockwise on screen, so the leading point (x=0) rises when y is up.
  assert.ok(turned[0][1] > base[0][1]);
});

test('coverage fallback: a soft straight edge puts the wall in the right place', () => {
  const cover = new Float32Array(NX * NY);
  const edge = 60.3;                                   // wall at x = 60.3
  for (let y = 0; y < NY; y++) {
    for (let x = 0; x < NX; x++) cover[y * NX + x] = Math.min(1, Math.max(0, x + 1 - edge));
  }
  const b = buildBoundaryFromCoverage(NX, NY, cover);
  const q = b.q[(40 * NX + 59) * 8 + 0];
  assert.ok(Math.abs(59.5 + q - edge) < 1e-5, `wall at ${59.5 + q}`);
  // Same edge shifted into the fluid cell's half: x = 59.7.
  for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) cover[y * NX + x] = Math.min(1, Math.max(0, x + 1 - 59.7));
  const b2 = buildBoundaryFromCoverage(NX, NY, cover);
  assert.ok(Math.abs(59.5 + b2.q[(40 * NX + 59) * 8 + 0] - 59.7) < 1e-5);
});
