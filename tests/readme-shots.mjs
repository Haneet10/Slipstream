// Screenshots used in the README (docs/images/readme-*.jpg).
//   node tests/readme-shots.mjs [out-dir] [only]
// Runs the real shaders on a software GPU, steps the flow until the wake is
// developed, then freezes the frame (live rAF + SwiftShader would time out).
import { chromium } from 'playwright';
import { serve } from './harness.mjs';

const out = process.argv[2] || 'docs/images';
const only = process.argv[3];
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
// name, viewport, scale, theme, query, steps, views ([viewIndex, suffix]), target ('page' | css selector)
const shots = [
  ['hero-dark', desktop, 2, 'dark', 'model=airfoil&re=3000&nx=480', 6000, [[0, '']], 'page'],
  ['hero-light', desktop, 2, 'light', 'model=airfoil&re=3000&nx=480', 6000, [[1, '']], 'page'],
  ['views', { width: 1200, height: 900 }, 1.5, 'dark', 'model=cylinder&re=200&nx=480', 7000,
    [[0, '-flow'], [1, '-smoke'], [2, '-pressure'], [3, '-swirl']], '#section'],
  ['phone-light', phone, 3, 'light', 'model=airfoil&re=1000', 5000, [[1, '']], 'page'],
  ['phone-dark', phone, 3, 'dark', 'model=cylinder&re=200', 5000, [[0, '']], 'page'],
];

for (const [name, viewport, scale, theme, query, steps, views, target] of shots) {
  if (only && !name.startsWith(only)) continue;
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(name, 'pageerror', e.message));
  await page.addInitScript((t) => localStorage.setItem('slipstream-theme', t), theme);
  await page.goto(`${base}?${query}&notour=1&wind=on`);
  await page.waitForFunction(() => window.slipstream);
  await page.evaluate(async (steps) => {
    const s = window.slipstream; s.stop();
    // Develop the flow, then sample lift and drag finely over the last 4000 steps
    // so the readouts show time averages and the vortex rhythm can be measured.
    // Spin the fan up gently, as the page does, so no pressure wave rattles the tunnel.
    s.solver.reset();
    for (let k = 0; k < steps; k += 250) {
      const r = Math.min(1, (k + 250) / 2000);
      s.solver.inflow = r * r * (3 - 2 * r);
      s.solver.step(250);
      await new Promise((r) => setTimeout(r, 0));
    }
    for (let k = 0; k < 4000; k += 25) {
      s.solver.step(25);
      const c = s.coefficients(); if (c) s.hist.push({ t: s.solver.time, ...c });
      if (k % 500 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }, steps);
  for (const [view, suffix] of views) {
    await page.evaluate((v) => { document.querySelectorAll('#views button')[v].click();
      if (v === 0) window.slipstream.trails(48, 10);
      window.slipstream.still();
      const perf = document.getElementById('perf'); if (perf) perf.style.visibility = 'hidden'; }, view);
    await page.waitForTimeout(700);
    const path = `${out}/readme-${name}${suffix}.jpg`;
    const opts = { path, type: 'jpeg', quality: 86 };
    if (target === 'page') await page.screenshot(opts);
    else await page.locator(target).screenshot(opts);
    console.log('wrote', path);
  }
  await ctx.close();
}
await browser.close(); server.close();
