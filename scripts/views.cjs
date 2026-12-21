const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 640 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  for (const [model, mode, re] of [['cylinder',0,200],['cylinder',2,200],['car',1,3000],['airfoil',3,1000]]) {
    await p.goto(`http://localhost:8123/?nx=300&model=${model}&re=${re}`);
    await p.waitForTimeout(800);
    await p.evaluate(() => { const s = window.slipstream; s.pause(true); });
    for (let i = 0; i < 6; i++) await p.evaluate(() => window.slipstream.solver.step(1000));
    await p.evaluate((m) => { const s = window.slipstream; document.querySelectorAll('#views button')[m].click(); s.solver.render(); }, mode);
    await p.waitForTimeout(300);
    await p.locator('#section').screenshot({ path: `/tmp/v-${model}-${mode}.png` });
  }
  await b.close();
})();
