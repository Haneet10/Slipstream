# Slipstream

A wind tunnel in your browser. Pick or draw a shape, press **Start the wind**, and watch air flow around it in real time: thousands of tracer particles, smoke streaks, pressure maps, vortex streets, and a live force balance with lift and drag arrows on the model. The flow is solved on your GPU with a lattice Boltzmann method in WebGL2, so there is no server and no install.

**[Open the tunnel → haneet10.github.io/Slipstream](https://haneet10.github.io/Slipstream/)**

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-hero-light.jpg">
  <img src="docs/images/readme-hero-dark.jpg" alt="Slipstream with a NACA 4412 wing at 6 degrees and Reynolds number 3,000. Tracer streaks bend over the wing, faster above it, with lift and drag arrows on the wing and a force-balance panel beside the tunnel.">
</picture>

## Four ways to see the same air

A round bar at Reynolds number 200, the textbook vortex street:

| | |
| --- | --- |
| ![Flow view: thousands of tracer streaks part around the bar and wave through its wake.](docs/images/readme-views-flow.jpg) | ![Smoke view: white dye streaks bend around the bar and curl into alternating vortices behind it.](docs/images/readme-views-smoke.jpg) |
| **Flow**: tracer particles ride the air; warmer streaks move faster | **Smoke**: dye released at the inlet, like a real smoke rake |
| ![Pressure view: amber high pressure on the bar's front face, blue suction beside and behind it, with isobar lines.](docs/images/readme-views-pressure.jpg) | ![Swirl view: amber and blue blobs alternate down the wake, one per shed vortex.](docs/images/readme-views-swirl.jpg) |
| **Pressure**: amber pushes, blue pulls, thin lines of equal pressure | **Swirl**: amber spins anticlockwise, blue clockwise |

<p>
  <img src="docs/images/readme-phone-light.jpg" width="49%" alt="Phone layout, light theme: wing in the smoke view, with the wind control and readouts stacked below.">
  <img src="docs/images/readme-phone-dark.jpg" width="49%" alt="Phone layout, dark theme: a round bar in the flow view, with the wind control and readouts below.">
</p>

## Run it locally

Any static file server works:

```sh
python3 -m http.server 8000     # then open http://localhost:8000
```

URL options: `?model=cylinder|airfoil|car|plate|sketch`, `?re=1000`, `?nx=640` (grid width), `?ny=256` (grid height), `?wind=on` (start with the wind already blowing).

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

The page is laid out like a test-section console: the tunnel is framed like hardware (a fan and honeycomb at the inlet that spin up with the wind, an outlet, a ruler in reference lengths), a force-balance rail sits beside it, and the controls live in one dock below. The wind starts off; one large **Start the wind** button spins the fan up over about two and a half seconds, which also keeps the start free of the pressure slam an instant start would cause.

Rendering is built to stay sharp at any screen size: fields are sampled with Catmull-Rom (bicubic) interpolation instead of bilinear, the model is drawn as a vector outline on a separate canvas, smoke is advected on a grid three times finer than the flow, and the Flow view draws tracer particles as anti-aliased line segments at full screen resolution. Colours follow *An Album of Fluid Motion*: ink on paper in the light theme, smoke on black in the dark one, one amber (lift, push) and one steel (drag, suction) accent. Type is Archivo and IBM Plex Mono, self-hosted under the SIL Open Font License. Motion is deliberately calm: no flashing, readouts change at most four times a second, and the page honours reduced-motion settings.

`node tests/ui-shots.mjs <dir>` renders desktop and phone screenshots in both themes for design review, and `node tests/readme-shots.mjs` regenerates the images in this README from the real shaders.

Accessibility: every control is a labelled button or slider, the whole page works from the keyboard (arrow keys move the shape once the tunnel has focus), focus is always visible, and text meets WCAG AA contrast in both themes (checked with axe-core).

## Limits

Slipstream is an educational simulation, not a design tool. The flow is two-dimensional, the tunnel walls are close to the model, and Reynolds numbers top out at 20,000 (a real car or wing sees millions), so lift and drag are useful for seeing and comparing flows, not as engineering data. How close it gets on the standard benchmark is in [Validation](#validation).

## Deployment

Every push to `main` publishes the page to GitHub Pages through `.github/workflows/pages.yml`. Only the files the browser needs (`index.html`, `css/`, `js/`, `fonts/` and the link-preview image) are uploaded.

## Privacy

The page makes no network requests beyond its own files: no cookies, analytics or third-party embeds. The only thing stored is the light or dark theme choice, in your browser's local storage.

## Credits and licences

Code: [MIT](LICENSE), © 2026 Haneet Singh. Fonts: [Archivo](https://github.com/Omnibus-Type/Archivo) by Omnibus-Type and [IBM Plex Mono](https://github.com/IBM/plex) by IBM, both under the SIL Open Font License 1.1 (licence texts in `fonts/`). The visual style nods to Milton Van Dyke's *An Album of Fluid Motion* (1982); no images from it are used. All screenshots are rendered by Slipstream itself.

## Roadmap

1. Engine, shapes, bench page ✅
2. Stability and accuracy: regularized collision, smooth walls, blockage study, CI physics check ✅
3. Art-directed interface, phone layout, onboarding ✅
4. README screenshots, GitHub Pages ✅
5. Load readings from a physical wind tunnel and overlay them on the simulation
