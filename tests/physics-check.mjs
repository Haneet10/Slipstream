// Automated physics check. Runs the real WebGL2 solver in headless Chromium
// (software GPU) and compares it against known answers. Used by CI on every
// push; exits non-zero if any check falls outside its band.
//
//   node tests/physics-check.mjs            all checks (about 5 minutes locally, 10-15 on GitHub)
//   node tests/physics-check.mjs freestream only the named checks
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { open, cylinder } from './harness.mjs';

// Each check: run(page) -> { metrics }, plus bands to pass. Reference values
// are for an unconfined cylinder; our tunnel has free-slip walls, and the
// bands allow for its 10% blockage and the coarse CI grid (D = 16 cells).
const CHECKS = {
  freestream: {
    what: 'Empty tunnel keeps a perfectly uniform wind (mass and momentum conserved)',
    app: { nx: 200, ny: 80 },
    async run(page) {
      return page.evaluate(() => {
        const s = window.slipstream;
        s.selectModel('sketch');
        s.solver.reset();
        s.solver.step(1500);
        const f = s.solver.readField();
        let maxDev = 0, rhoSum = 0, finite = true;
        for (let i = 0; i < f.length; i += 4) {
          if (!isFinite(f[i + 1]) || !isFinite(f[i + 2])) finite = false;
          rhoSum += f[i + 1];
          maxDev = Math.max(maxDev, Math.hypot(f[i + 2] - s.solver.u, f[i + 3]) / s.solver.u);
        }
        return { finite, maxVelocityError: maxDev, densityDrift: Math.abs(rhoSum / (f.length / 4) - 1) };
      });
    },
    bands: { finite: [true], maxVelocityError: [0, 1e-3], densityDrift: [0, 1e-4] },
  },

  steadyWake: {
    what: 'Cylinder at Re 20: steady twin vortices of the right length and drag',
    app: { nx: 320, ny: 160 },
    async run(page) {
      const r = await cylinder(page, { re: 20, D: 16, cx: 80, cy: 80.5, steps: 8000, sample: 50 });
      const bubble = await page.evaluate(() => {
        const s = window.slipstream, f = s.solver.readField(), nx = s.solver.nx;
        const yc = Math.floor(s.solver.ny - s.model.cy), back = s.model.cx + s.model.L / 2;
        let prev = null;
        for (let x = Math.ceil(back); x < nx; x++) {
          const ux = f[(yc * nx + x) * 4 + 2];
          if (prev !== null && prev < 0 && ux >= 0) return (x - 1 + 0.5 + (-prev / (ux - prev)) - back) / s.model.L;
          prev = ux;
        }
        return null;
      });
      return { cd: r.cd, clAmp: r.clAmp, bubbleLength: bubble };
    },
    // Dennis & Chang (1970), Tritton (1959): Cd 2.0-2.1, L/D 0.93-0.94 unconfined.
    bands: { cd: [1.95, 2.45], clAmp: [0, 0.01], bubbleLength: [0.75, 1.2] },
  },

  vortexStreet: {
    what: 'Cylinder at Re 100: vortex shedding at the right rhythm and drag',
    app: { nx: 320, ny: 160 },
    async run(page) {
      const r = await cylinder(page, { re: 100, D: 16, cx: 80, cy: 80.5, steps: 22000 });
      return { cd: r.cd, st: r.st, clAmp: r.clAmp, periods: r.periods };
    },
    // Williamson (1996), Park et al. (1998): Cd 1.33-1.35, St 0.164-0.166, Cl' 0.33 unconfined.
    bands: { cd: [1.25, 1.6], st: [0.15, 0.19], clAmp: [0.2, 0.6], periods: [4, Infinity] },
  },

  highSpeed: {
    what: 'Wing at Re 20,000 with no turbulence model: stays clean and makes lift',
    app: { nx: 300, ny: 120, model: 'airfoil', re: 20000 },
    async run(page) {
      return page.evaluate(() => {
        const s = window.slipstream;
        s.selectModel('airfoil');
        s.setRe(20000);
        s.solver.smag = 0;          // collision model alone has to keep this stable (plain BGK does not)
        s.solver.reset();
        const cls = [];
        for (let k = 0; k < 120; k++) { s.solver.step(50); const c = s.coefficients(); if (k >= 60) cls.push(c.cl); }
        const f = s.solver.readField(), nx = s.solver.nx, ny = s.solver.ny;
        let finite = true, clamped = 0, noise = 0, n = 0;
        for (let y = 1; y < ny - 1; y++) {
          for (let x = 1; x < nx - 1; x++) {
            const i = (y * nx + x) * 4;
            const sp = Math.hypot(f[i + 2], f[i + 3]);
            if (!isFinite(sp)) finite = false;
            if (sp > 0.299) clamped++;     // cells pinned by the solver's last-resort speed guard
            // Grid-scale (checkerboard) density ripple: the signature of a solver going unstable.
            const r = f[i + 1] - 0.25 * (f[i - 3] + f[i + 5] + f[i + 1 - nx * 4] + f[i + 1 + nx * 4]);
            noise += r * r; n++;
          }
        }
        return { finite, clampedCells: clamped, gridNoise: Math.sqrt(noise / n), meanCl: cls.reduce((a, b) => a + b, 0) / cls.length };
      });
    },
    // Measured Dec 2026: regularized 5e-4 noise, 0 clamped; plain BGK 0.23 noise, 7,248 clamped.
    bands: { finite: [true], clampedCells: [0, 0], gridNoise: [0, 0.005], meanCl: [0.2, 2.5] },
  },
};

function judge(metrics, bands) {
  const fails = [];
  for (const [k, band] of Object.entries(bands)) {
    const v = metrics[k];
    const ok = band.length === 1 ? v === band[0] : v != null && isFinite(v) ? v >= band[0] && v <= band[1] : false;
    if (!ok) fails.push(`${k} = ${v} (want ${band.length === 1 ? band[0] : `${band[0]} to ${band[1]}`})`);
  }
  return fails;
}

const fmt = (v) => (typeof v === 'number' ? (Math.abs(v) < 0.01 && v !== 0 ? v.toExponential(2) : v.toFixed(3)) : String(v));

const wanted = process.argv.slice(2);
const names = Object.keys(CHECKS).filter((n) => !wanted.length || wanted.includes(n));
const t0 = Date.now();

// Checks run side by side in separate browsers (SwiftShader is mostly single-threaded).
const results = await Promise.all(names.map(async (name) => {
  const c = CHECKS[name];
  const start = Date.now();
  let app;
  try {
    app = await open(c.app);
    const metrics = await c.run(app.page);
    if (app.errors.length) throw new Error(app.errors.join('\n'));
    const fails = judge(metrics, c.bands);
    console.log(`  ${fails.length ? 'fail' : 'done'}  ${name} after ${((Date.now() - start) / 1000).toFixed(0)} s`);
    return { name, what: c.what, metrics, fails, seconds: (Date.now() - start) / 1000 };
  } catch (e) {
    return { name, what: c.what, metrics: {}, fails: [`crashed: ${e.message.split('\n')[0]}`], seconds: (Date.now() - start) / 1000 };
  } finally {
    await app?.close();
  }
}));

const lines = ['## Slipstream physics check', '', '| Check | Result | Measured | Time |', '|---|---|---|---|'];
for (const r of results) {
  const measured = Object.entries(r.metrics).filter(([k]) => k in CHECKS[r.name].bands).map(([k, v]) => `${k} ${fmt(v)}`).join(', ');
  lines.push(`| ${r.what} | ${r.fails.length ? '❌ ' + r.fails.join('; ') : '✅ pass'} | ${measured} | ${r.seconds.toFixed(0)} s |`);
  console.log(`${r.fails.length ? 'FAIL' : 'pass'}  ${r.name.padEnd(12)} ${measured}  (${r.seconds.toFixed(0)} s)`);
  for (const f of r.fails) console.log(`      ${f}`);
}
lines.push('', `Total ${((Date.now() - t0) / 1000).toFixed(0)} s on a software GPU.`);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
await mkdir(new URL('../docs/validation/', import.meta.url), { recursive: true });
await writeFile(new URL('../docs/validation/physics-check.json', import.meta.url),
  JSON.stringify(results.map(({ name, metrics, fails, seconds }) => ({ name, metrics, pass: !fails.length, seconds })), null, 2));
process.exit(results.some((r) => r.fails.length) ? 1 : 0);
