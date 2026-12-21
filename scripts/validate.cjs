const { chromium } = require('playwright');
(async () => {
  const [re, D, total] = [+process.argv[2], +process.argv[3], +process.argv[4]];
  const b = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 800, height: 600 } });
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0,500)));
  await p.goto(`http://localhost:8123/?nx=400&model=cylinder`);
  await p.waitForTimeout(1500);
  await p.evaluate(([re, D]) => {
    const s = window.slipstream; s.pause(true);
    s.model.cx = 100; s.model.cy = 80.5; s.model.L = D; s.applyGeometry(); s.setRe(re);
    s.solver.reset(); s.hist.length = 0;
  }, [re, D]);
  const rows = [];
  for (let done = 0; done < total; done += 2000) {
    const r = await p.evaluate(() => { const s = window.slipstream; const out = [];
      for (let k = 0; k < 100; k++) { s.solver.step(20); const c = s.coefficients(); out.push([s.solver.time, c.cl, c.cd]); }
      return out; });
    rows.push(...r);
  }
  const g = await p.evaluate(() => ({ L: window.slipstream.geom.L, tau: window.slipstream.solver.tau, box: window.slipstream.geom.box }));
  require('fs').writeFileSync(`/tmp/val-re${re}.json`, JSON.stringify({ g, rows }));
  const tail = rows.slice(Math.floor(rows.length * 0.5));
  const cd = tail.reduce((a, r) => a + r[2], 0) / tail.length;
  const cls = tail.map(r => r[1]); const mean = cls.reduce((a,b)=>a+b)/cls.length;
  const ups = []; for (let i = 1; i < tail.length; i++) { const a = tail[i-1][1]-mean, c = tail[i][1]-mean; if (a < 0 && c >= 0) ups.push(tail[i-1][0] + 20 * (-a/(c-a))); }
  const st = ups.length > 2 ? g.L / (((ups.at(-1) - ups[0]) / (ups.length - 1)) * 0.1) : null;
  console.log(JSON.stringify({ re, g, cd: cd.toFixed(3), clAmp: (Math.max(...cls)-Math.min(...cls)).toFixed(3)/2, st: st && st.toFixed(4), crossings: ups.length }));
  await b.close();
})();
