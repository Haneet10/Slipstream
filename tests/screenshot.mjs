// Render one test-section view to a PNG (used for README and build-log images).
//   node tests/screenshot.mjs --out shot.png --model airfoil --re 20000 --mode 2 --steps 3000 [--collision bgk] [--smag 0]
import { open } from './harness.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const o = {
  out: arg('out', 'shot.png'), model: arg('model', 'cylinder'), re: +arg('re', 200), mode: +arg('mode', 0),
  steps: +arg('steps', 4000), nx: +arg('nx', 300), collision: arg('collision', 'regularized'), smag: arg('smag'),
};
const app = await open({ nx: o.nx, model: o.model, re: o.re });
await app.page.setViewportSize({ width: 1200, height: 900 });
await app.page.evaluate(async (o) => {
  const s = window.slipstream;
  s.solver.model = o.collision === 'bgk' ? 0 : 1;
  if (o.smag != null) s.solver.smag = +o.smag;
  s.solver.reset();
  for (let k = 0; k < o.steps; k += 500) { s.solver.step(Math.min(500, o.steps - k)); await new Promise((r) => setTimeout(r, 0)); }
  document.querySelectorAll('#views button')[o.mode].click();
  s.solver.render();
}, o);
await app.page.locator('#section').screenshot({ path: o.out });
await app.close();
console.log('wrote', o.out);
