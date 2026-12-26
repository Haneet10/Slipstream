// Page screenshots for design review: desktop and phone, both themes.
//   node tests/ui-shots.mjs <out-dir> [steps]
import { chromium } from 'playwright';
import { serve } from './harness.mjs';

const out = process.argv[2] || 'shots';
const steps = +(process.argv[3] || 2500);
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const sizes = [['desktop', { width: 1440, height: 1000 }, 1], ['phone', { width: 375, height: 812 }, 2]];
const cases = (process.argv[4] || 'airfoil:0,cylinder:2').split(',').map((c) => c.split(':'));
for (const [name, viewport, scale] of sizes) {
  for (const theme of ['dark', 'light']) {
    for (const [model, mode] of cases) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.log('pageerror', e.message));
      await page.goto(`${base}?model=${model}&notour=1&wind=on${model === 'cylinder' ? '&re=200' : ''}`);
      await page.waitForFunction(() => window.slipstream);
      await page.evaluate(async ([steps, mode]) => {
        const s = window.slipstream; s.pause(true); s.stop();
        for (let k = 0; k < steps; k += 250) {
          s.solver.step(250);
          const c = s.coefficients(); if (c) s.hist.push({ t: s.solver.time, ...c });
          await new Promise((r) => setTimeout(r, 0));
        }
        document.querySelectorAll('#views button')[+mode].click();
        s.still();
      }, [steps, mode]);
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${out}/${name}-${theme}-${model}-${mode}.png`, fullPage: true });
      await ctx.close();
    }
  }
}
await browser.close(); server.close();
console.log('done');
