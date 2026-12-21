// Builds docs/validation.md from the cylinder study results in docs/validation/*.json.
import { readdir, readFile, writeFile } from 'node:fs/promises';

const dir = new URL('../docs/validation/', import.meta.url);
const runs = [];
for (const f of (await readdir(dir)).filter((f) => f.endsWith('.json') && !f.startsWith('physics') && !f.startsWith('stage1-original'))) {
  runs.push(JSON.parse(await readFile(new URL(f, dir), 'utf8')).summary);
}
runs.sort((a, b) => b.blockage - a.blockage || a.D - b.D || (a.collision > b.collision ? 1 : -1) || (a.walls > b.walls ? -1 : 1));
const REF = { cd: 1.34, st: 0.165 };
const pct = (v, r) => `${v > r ? '+' : ''}${(((v - r) / r) * 100).toFixed(1)}%`;
const rows = runs.map((r) => `| ${r.collision === 'bgk' ? 'BGK (Stage 1)' : 'Recursive regularized'} | ${r.walls} | ${r.D} | ${(r.blockage * 100).toFixed(1)}% | ${r.u ?? 0.1} | ${r.nx} × ${r.ny} | ${r.cd.toFixed(3)} (${pct(r.cd, REF.cd)}) | ${r.st.toFixed(4)} (${pct(r.st, REF.st)}) | ${r.clAmp.toFixed(3)} | ${r.steps.toLocaleString('en-US')} |`);
const notes = `
## What the runs show

- **Smooth walls are grid-converged.** At 12.5% blockage, interpolated walls give Cd 1.526 at D = 20 and 1.520 at D = 30 (0.4% apart).
  Halfway bounce-back moves 0.9% in Cd and 12% in lift amplitude between the same two grids.
- **Mach number does not change the answer** at 12.5% blockage: inflow 0.05 at D = 16 gives Cd 1.531, St 0.178, lift 0.333, matching inflow 0.1 at D = 20.
- **Blockage explains most of Stage 1's gap.** At 5% blockage St drops from 0.179 to 0.167 (+1.5% vs reference) and Cd from 1.53 to 1.42.
- **Tunnel acoustic resonance.** With inflow 0.1 the first transverse acoustic mode of a 5% tunnel (c_s / 2H = 7.2e-4 per step) sits 13% below the shedding frequency (8.3e-4).
  That run's lift amplitude came out 0.65, about twice the reference, and was still settling. At inflow 0.05 the mode moves well above the shedding frequency and the amplitude is 0.347.
  Rule of thumb for this solver: the first mode crosses shedding at blockage ≈ 2 St u / c_s, i.e. 5.7% for u = 0.1.
`;

const md = `# Validation: cylinder at Re 100

Flow past a circular cylinder at Reynolds number 100, the standard check for an unsteady flow solver.
Reference values for an unconfined cylinder: drag coefficient about ${REF.cd} and Strouhal number about ${REF.st}
(Williamson 1996; Park, Kwon & Choi 1998; Henderson 1995). Differences in the table are against those.

Each run averages the second half of its steps. Blockage = cylinder diameter / tunnel height (free-slip top and bottom walls).
Reproduce with \`node tests/cylinder-study.mjs --name <name> --D <cells> --nx <w> --ny <h> --cx <x> --steps <n> [--collision bgk] [--walls halfway]\`;
the traces are in \`docs/validation/<name>.json\`. Rebuild this page with \`node tests/validation-report.mjs\`.

| Collision | Walls | D (cells) | Blockage | Inflow (lattice) | Grid | Cd | St | Lift amplitude | Steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
${notes}`;
await writeFile(new URL('../docs/validation.md', import.meta.url), md);
console.log(md);
