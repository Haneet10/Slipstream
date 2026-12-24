// Long-form cylinder study (not run in CI). Example:
//   node tests/cylinder-study.mjs --name s2-block05 --D 20 --nx 640 --ny 400 --cx 160 --steps 60000
// Writes docs/validation/<name>.json with the summary and the lift/drag trace.
import { mkdir, writeFile } from 'node:fs/promises';
import { open, cylinder } from './harness.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const o = {
  name: arg('name', 'cylinder'), re: +arg('re', 100), D: +arg('D', 20),
  nx: +arg('nx', 400), ny: +arg('ny', 160), cx: +arg('cx', 100), steps: +arg('steps', 40000),
  collision: arg('collision', 'regularized'), walls: arg('walls', 'interpolated'), u: +arg('u', 0.1),
};
o.cy = +arg('cy', o.ny / 2 + 0.5);   // canvas y (top-down); half-cell nudge breaks symmetry

const t0 = Date.now();
const app = await open({ nx: o.nx, ny: o.ny });
const r = await cylinder(app.page, o);
await app.close();
const summary = { ...o, cd: +r.cd.toFixed(4), clAmp: +r.clAmp.toFixed(4), st: r.st && +r.st.toFixed(4),
  periods: r.periods, tau: r.tau, blockage: +r.blockage.toFixed(4), minutes: +((Date.now() - t0) / 60000).toFixed(1) };
console.log(JSON.stringify(summary));
await mkdir(new URL('../docs/validation/', import.meta.url), { recursive: true });
await writeFile(new URL(`../docs/validation/${o.name}.json`, import.meta.url),
  JSON.stringify({ summary, trace: r.rows.map((x) => [x[0], +x[1].toFixed(5), +x[2].toFixed(5)]) }));
