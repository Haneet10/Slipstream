# Validation: cylinder at Re 100

Flow past a circular cylinder at Reynolds number 100, the standard check for an unsteady flow solver.
Reference values for an unconfined cylinder: drag coefficient about 1.34 and Strouhal number about 0.165
(Williamson 1996; Park, Kwon & Choi 1998; Henderson 1995). Differences in the table are against those.

Each run averages the second half of its steps. Blockage = cylinder diameter / tunnel height (free-slip top and bottom walls).
Reproduce with `node tests/cylinder-study.mjs --name <name> --D <cells> --nx <w> --ny <h> --cx <x> --steps <n> [--collision bgk] [--walls halfway]`;
the traces are in `docs/validation/<name>.json`. Rebuild this page with `node tests/validation-report.mjs`.

| Collision | Walls | D (cells) | Blockage | Inflow (lattice) | Grid | Cd | St | Lift amplitude | Steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Recursive regularized | interpolated | 16 | 12.5% | 0.05 | 320 × 128 | 1.531 (+14.3%) | 0.1780 (+7.9%) | 0.333 | 100,000 |
| BGK (Stage 1) | halfway | 20 | 12.5% | 0.1 | 400 × 160 | 1.476 (+10.1%) | 0.1792 (+8.6%) | 0.275 | 40,000 |
| Recursive regularized | halfway | 20 | 12.5% | 0.1 | 400 × 160 | 1.476 (+10.1%) | 0.1794 (+8.7%) | 0.273 | 40,000 |
| Recursive regularized | interpolated | 20 | 12.5% | 0.1 | 400 × 160 | 1.526 (+13.9%) | 0.1786 (+8.2%) | 0.320 | 40,000 |
| Recursive regularized | halfway | 30 | 12.5% | 0.1 | 600 × 240 | 1.490 (+11.2%) | 0.1800 (+9.1%) | 0.305 | 60,000 |
| Recursive regularized | interpolated | 30 | 12.5% | 0.1 | 600 × 240 | 1.520 (+13.4%) | 0.1794 (+8.7%) | 0.322 | 60,000 |
| Recursive regularized | interpolated | 16 | 5.0% | 0.05 | 512 × 320 | 1.424 (+6.3%) | 0.1674 (+1.5%) | 0.347 | 100,000 |
| Recursive regularized | interpolated | 20 | 5.0% | 0.1 | 640 × 400 | 1.447 (+8.0%) | 0.1674 (+1.5%) | 0.646 | 60,000 |

## What the runs show

- **Smooth walls are grid-converged.** At 12.5% blockage, interpolated walls give Cd 1.526 at D = 20 and 1.520 at D = 30 (0.4% apart).
  Halfway bounce-back moves 0.9% in Cd and 12% in lift amplitude between the same two grids.
- **Mach number does not change the answer** at 12.5% blockage: inflow 0.05 at D = 16 gives Cd 1.531, St 0.178, lift 0.333, matching inflow 0.1 at D = 20.
- **Blockage explains most of Stage 1's gap.** At 5% blockage St drops from 0.179 to 0.167 (+1.5% vs reference) and Cd from 1.53 to 1.42.
- **Tunnel acoustic resonance.** With inflow 0.1 the first transverse acoustic mode of a 5% tunnel (c_s / 2H = 7.2e-4 per step) sits 13% below the shedding frequency (8.3e-4).
  That run's lift amplitude came out 0.65, about twice the reference, and was still settling. At inflow 0.05 the mode moves well above the shedding frequency and the amplitude is 0.347.
  Rule of thumb for this solver: the first mode crosses shedding at blockage ≈ 2 St u / c_s, i.e. 5.7% for u = 0.1.
