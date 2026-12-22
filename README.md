# Slipstream

A wind tunnel in your browser. Pick or draw a shape and watch air flow around it in real time: smoke streaks, vortex streets, live lift and drag. The flow is solved on your GPU with a lattice Boltzmann method in WebGL2, so there is no server and no install.

> Work in progress, built in stages. Stage 3 (the interface) is current; README screenshots and GitHub Pages come in Stage 4.

## Run it

Any static file server works:

```sh
python3 -m http.server 8000     # then open http://localhost:8000
```

URL options: `?model=cylinder|airfoil|car|plate|sketch`, `?re=1000`, `?nx=560` (grid width), `?ny=224` (grid height).

## How it works

| Piece | File | What it does |
| --- | --- | --- |
| Flow engine | `js/solver.js` | Owns the WebGL2 state, steps the flow, reads back forces and fields |
| GPU programs | `js/shaders.js` | Stream + collide, momentum-exchange force, smoke advection, display |
| Wall geometry | `js/geometry.js` | Exact wall position on every lattice link (pure JS, unit tested) |
| Models | `js/shapes.js` | NACA 4412 wing, cylinder, car, flat plate, freehand sketch |
| Page | `index.html`, `css/app.css`, `js/main.js` | Tunnel, views, readouts, history, CSV export |
| UI pieces | `js/ui/` | Themes and GPU palettes, shape icons, first-visit tour |

**Lattice.** D2Q9, one fragment pass per step (pull streaming, walls, collision), nine populations packed in three RGBA32F textures.

**Collision.** Recursive-regularized BGK (Malaspinas 2015) with a Smagorinsky eddy viscosity. The non-equilibrium part is rebuilt from the stress tensor every step, including the third-order Hermite terms D2Q9 supports, which removes the ghost modes that make plain BGK blow up at high Reynolds number.

![Wing at Re 20,000 with no turbulence model, swirl view. Top: plain BGK dissolves into grid noise. Bottom: recursive-regularized collision keeps a clean vortex street.](docs/images/stage2-stability.png)

**Walls.** Interpolated bounce-back (Bouzidi, Firdaouss & Lallemand 2001) using the exact fraction `q` of each fluid-to-solid link, computed from analytic outlines (circle, polygons) or estimated from coverage for sketches. Forces use momentum exchange with the same interpolated populations.

**Tunnel.** Uniform inflow on the left, zero-gradient outflow on the right, free-slip top and bottom walls.

## Validation

Every push runs `npm test` (geometry unit tests) and `npm run test:physics`, which drives the real shaders in headless Chromium on a software GPU (SwiftShader) and checks:

| Check | Pass band |
| --- | --- |
| Empty tunnel stays uniform | velocity error < 0.1%, density drift < 0.01% |
| Cylinder, Re 20: steady wake | Cd 1.95–2.45, recirculation length 0.75–1.2 D |
| Cylinder, Re 100: vortex street | Cd 1.25–1.6, Strouhal 0.15–0.19 |
| Wing, Re 20,000, no turbulence model | no unstable cells, grid noise < 0.005, lift > 0.2 |

Longer studies (`npm run study:blockage`) write their traces to `docs/validation/`. Results: [docs/validation.md](docs/validation.md).

## Design

The look follows *An Album of Fluid Motion*, the classic book of smoke-tunnel photographs: ink smoke on paper in the light theme, white smoke on black in the dark one, with one amber (lift) and one steel (drag) accent. Type is Archivo and IBM Plex Mono, self-hosted under the SIL Open Font License. Motion is deliberately calm: readouts change at most four times a second and the page honours reduced-motion settings.

`node tests/ui-shots.mjs <dir>` renders desktop and phone screenshots in both themes for design review.

## Roadmap

1. Engine, shapes, bench page ✅
2. Stability and accuracy: regularized collision, smooth walls, blockage study, CI physics check ✅
3. Art-directed interface, phone layout, onboarding ✅
4. README screenshots, GitHub Pages
5. Load readings from a physical wind tunnel and overlay them on the simulation
