// Shared harness for the physics checks: serves the app, opens it in headless
// Chromium with a software GPU (SwiftShader), and runs cases against the real
// WebGL2 shaders. No GPU needed, so it runs on any CI machine.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function serve() {
  const server = http.createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
    if (path.startsWith('..')) { res.writeHead(403); res.end(); return; }
    try {
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

export async function open({ nx = 300, ny, model = 'cylinder', re = 100 } = {}) {
  const server = await serve();
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const q = new URLSearchParams({ nx, model, re, notour: 1, wind: 'on', ...(ny ? { ny } : {}) });
  await page.goto(`http://127.0.0.1:${server.address().port}/?${q}`);
  await page.waitForFunction(() => window.slipstream);
  await page.evaluate(() => window.slipstream.pause(true));
  if (errors.length) throw new Error(errors.join('\n'));
  return {
    page, errors,
    async close() { await browser.close(); server.close(); },
  };
}

/**
 * Flow past a circular cylinder. Returns mean drag coefficient, lift
 * amplitude and Strouhal number over the second half of the run.
 * opts: { re, D, cx, cy, steps, sample, u, collision: 'regularized'|'bgk', walls: 'interpolated'|'halfway' }
 */
export async function cylinder(page, opts) {
  const o = { sample: 20, collision: 'regularized', walls: 'interpolated', ...opts };
  return page.evaluate(async (o) => {
    const s = window.slipstream;
    s.selectModel('cylinder');
    s.model.cx = o.cx; s.model.cy = o.cy; s.model.L = o.D;
    s.solver.model = o.collision === 'bgk' ? 0 : 1;
    if (o.u) s.solver.u = o.u;     // inflow speed in lattice units (sets the Mach number)
    s.applyGeometry();
    if (o.walls === 'halfway') { s.geom.q.fill(0); s.solver.setBoundary(s.geom); }
    s.setRe(o.re);
    s.solver.reset();
    const rows = [];
    for (let t = 0; t < o.steps; t += o.sample) {
      s.solver.step(o.sample);
      const c = s.coefficients();
      rows.push([s.solver.time, c.cl, c.cd]);
      if (!isFinite(c.cd)) break;
      if (rows.length % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    const tail = rows.slice(Math.floor(rows.length / 2));
    const cd = tail.reduce((a, r) => a + r[2], 0) / tail.length;
    const cls = tail.map((r) => r[1]);
    const mean = cls.reduce((a, b) => a + b, 0) / cls.length;
    const ups = [];
    for (let i = 1; i < tail.length; i++) {
      const a = tail[i - 1][1] - mean, b = tail[i][1] - mean;
      if (a < 0 && b >= 0) ups.push(tail[i - 1][0] + o.sample * (-a / (b - a)));
    }
    const period = ups.length > 2 ? (ups.at(-1) - ups[0]) / (ups.length - 1) : null;
    return {
      cd, clAmp: (Math.max(...cls) - Math.min(...cls)) / 2,
      st: period ? o.D / (period * s.solver.u) : null,
      periods: Math.max(0, ups.length - 1), tau: s.solver.tau, rows,
      blockage: o.D / s.solver.ny,
    };
  }, o);
}
