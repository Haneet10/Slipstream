// GLSL sources for the lattice Boltzmann wind tunnel.
// D2Q9 lattice. Direction order:
//   0:( 0, 0)  1:( 1, 0)  2:( 0, 1)  3:(-1, 0)  4:( 0,-1)
//   5:( 1, 1)  6:(-1, 1)  7:(-1,-1)  8:( 1,-1)
// Distributions live in three RGBA32F textures:
//   A = f0..f3, B = f4..f7, C = (f8, rho, ux, uy)

const LATTICE = /* glsl */ `
const ivec2 C9[9] = ivec2[9](
  ivec2(0,0), ivec2(1,0), ivec2(0,1), ivec2(-1,0), ivec2(0,-1),
  ivec2(1,1), ivec2(-1,1), ivec2(-1,-1), ivec2(1,-1));
const float W9[9] = float[9](
  4.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0);
const int OPP[9] = int[9](0, 3, 4, 1, 2, 7, 8, 5, 6);

float feq(int i, float rho, vec2 u) {
  vec2 c = vec2(C9[i]);
  float cu = dot(c, u);
  return W9[i] * rho * (1.0 + 3.0*cu + 4.5*cu*cu - 1.5*dot(u, u));
}
`;

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Shared by the step and force passes: reading populations and walls.
const ACCESS = /* glsl */ `
uniform sampler2D uA, uB, uC, uMask, uQA, uQB;
uniform ivec2 uN;
float fetchF(int i, ivec2 p) {
  if (i < 4) return texelFetch(uA, p, 0)[i];
  if (i < 8) return texelFetch(uB, p, 0)[i - 4];
  return texelFetch(uC, p, 0).x;
}
bool inside(ivec2 p) { return p.x >= 0 && p.y >= 0 && p.x < uN.x && p.y < uN.y; }
bool solid(ivec2 p) { return texelFetch(uMask, p, 0).r > 0.5; }

// Fluid fraction of the link from fluid cell p along direction j (1..8).
float linkQ(ivec2 p, int j) {
  float q = j < 5 ? texelFetch(uQA, p, 0)[j - 1] : texelFetch(uQB, p, 0)[j - 5];
  return q > 0.0 ? q : 0.5;
}

// Interpolated bounce-back (Bouzidi, Firdaouss & Lallemand 2001).
// Fluid cell p, direction j points into the wall. Returns the population that
// comes back out of the wall, f_opp(j)(p, t+1), from post-collision values.
// q = 0.5 reduces to plain halfway bounce-back.
float bounce(ivec2 p, int j) {
  int k = OPP[j];
  float q = linkQ(p, j);
  float fj = fetchF(j, p);
  if (q < 0.5) {
    ivec2 b = p - C9[j];                              // one cell further from the wall
    if (!inside(b) || solid(b)) return fj;
    return 2.0*q*fj + (1.0 - 2.0*q)*fetchF(j, b);
  }
  return fj / (2.0*q) + (2.0*q - 1.0) / (2.0*q) * fetchF(k, p);
}
`;

// Pull-scheme stream + wall treatment + collision, all in one pass.
// Collision: recursive-regularized BGK with a Smagorinsky eddy viscosity.
//   Plain BGK relaxes every population towards equilibrium. Its non-equilibrium
//   part carries the physical stress but also "ghost" modes that are pure
//   lattice noise; at high Reynolds number (tau near 0.5) those get relaxed
//   very weakly, grow, and blow the simulation up. Regularization rebuilds the
//   non-equilibrium part from the stress tensor alone (Latt & Chopard 2006),
//   which filters the ghosts out every step. The recursive form also carries
//   the third-order terms D2Q9 can represent (Malaspinas 2015; Coreixas et al.
//   2017), which plain regularization drops and which matter for stability.
export const STEP = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform float uU;      // design inflow speed (lattice units)
uniform float uIn;     // current inlet speed: the fan, 0 when the wind is off
uniform float uGust;   // tiny cross-flow while the fan spins up, like a real tunnel's start
uniform float uTau;    // base relaxation time
uniform float uSmag;   // Smagorinsky constant squared * 18
uniform float uInit;   // 1.0 on the first frame: write freestream equilibrium
uniform int uModel;    // 0 = plain BGK (Stage 1), 1 = recursive regularized (Stage 2)
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
${LATTICE}
${ACCESS}

void write(float f[9], float rho, vec2 u) {
  oA = vec4(f[0], f[1], f[2], f[3]);
  oB = vec4(f[4], f[5], f[6], f[7]);
  oC = vec4(f[8], rho, u);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 u0 = vec2(uIn, uGust);
  float f[9];

  if (uInit > 0.5 || solid(p)) {
    vec2 u = solid(p) ? vec2(0.0) : u0;
    for (int i = 0; i < 9; i++) f[i] = feq(i, 1.0, u);
    write(f, 1.0, u);
    return;
  }

  // Stream: pull each population from the cell it came from.
  for (int i = 0; i < 9; i++) {
    ivec2 q = p - C9[i];
    if (q.x < 0) {
      f[i] = feq(i, 1.0, u0);                       // inlet: freestream
    } else if (q.x >= uN.x) {
      f[i] = fetchF(i, ivec2(uN.x - 1, p.y));       // outlet: zero gradient
    } else if (q.y < 0 || q.y >= uN.y) {
      // Free-slip walls: mirror the population across the wall.
      ivec2 cm = ivec2(C9[i].x, -C9[i].y);
      int j = i;
      for (int k = 0; k < 9; k++) if (C9[k] == cm) j = k;
      f[i] = fetchF(j, ivec2(clamp(q.x, 0, uN.x - 1), p.y));
    } else if (solid(q)) {
      f[i] = bounce(p, OPP[i]);                     // wall at its true position
    } else {
      f[i] = fetchF(i, q);
    }
  }

  float rho = 0.0;
  vec2 m = vec2(0.0);
  for (int i = 0; i < 9; i++) { rho += f[i]; m += f[i] * vec2(C9[i]); }
  rho = clamp(rho, 0.5, 2.0);
  vec2 u = m / rho;
  float sp = length(u);
  if (sp > 0.3) u *= 0.3 / sp;                      // last-resort guard

  // Non-equilibrium momentum flux (the viscous stress, in lattice units).
  float fe[9];
  float pxx = 0.0, pyy = 0.0, pxy = 0.0;
  for (int i = 0; i < 9; i++) {
    fe[i] = feq(i, rho, u);
    float d = f[i] - fe[i];
    vec2 c = vec2(C9[i]);
    pxx += c.x*c.x*d; pyy += c.y*c.y*d; pxy += c.x*c.y*d;
  }
  // Smagorinsky: raise the local viscosity where the flow is strained hard.
  float Q = sqrt(2.0*(pxx*pxx + pyy*pyy + 2.0*pxy*pxy));
  float tau = 0.5 * (uTau + sqrt(uTau*uTau + uSmag * Q / rho));
  float keep = 1.0 - 1.0 / tau;

  if (uModel == 0) {
    for (int i = 0; i < 9; i++) f[i] = fe[i] + keep * (f[i] - fe[i]);
  } else {
    // Recursive regularization (Malaspinas 2015): the third-order parts of the
    // equilibrium and of the stress are rebuilt from the velocity and the
    // second-order stress, so they stay consistent instead of drifting freely.
    float axxy = 2.0*u.x*pxy + u.y*pxx;
    float axyy = 2.0*u.y*pxy + u.x*pyy;
    for (int i = 0; i < 9; i++) {
      vec2 c = vec2(C9[i]);
      float hxx = c.x*c.x - 1.0/3.0, hyy = c.y*c.y - 1.0/3.0, hxy = c.x*c.y;
      float hxxy = hxx*c.y, hxyy = hyy*c.x;
      // Hermite projections: w/(2cs^4) H2:a2 + w/(2cs^6) (Hxxy a_xxy + Hxyy a_xyy)
      float eq3 = W9[i] * rho * 13.5 * (hxxy*u.x*u.x*u.y + hxyy*u.x*u.y*u.y);
      float fneq = W9[i] * (4.5 * (hxx*pxx + hyy*pyy + 2.0*hxy*pxy) + 13.5 * (hxxy*axxy + hxyy*axyy));
      f[i] = fe[i] + eq3 + keep * fneq;
    }
  }
  write(f, rho, u);
}`;

// Momentum-exchange force on the body, per fluid cell next to it.
// Each link into the wall swaps momentum twice: the population that hits the
// wall and the one the wall sends back (Ladd 1994; Mei et al. 2002 for the
// interpolated walls). Summed over the box on the CPU.
export const FORCE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
out vec4 oF;
${LATTICE}
${ACCESS}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 F = vec2(0.0);
  if (!solid(p)) {
    for (int i = 1; i < 9; i++) {
      ivec2 q = p + C9[i];
      if (!inside(q) || !solid(q)) continue;
      F += (fetchF(i, p) + bounce(p, i)) * vec2(C9[i]);
    }
  }
  oF = vec4(F, 0.0, 1.0);
}`;

// Velocity lookups shared by the smoke and tracer passes (flow-grid units).
const VEL = /* glsl */ `
vec2 vel(vec2 xy) {      // bilinear velocity, xy in flow cells
  vec2 g = xy - 0.5;
  ivec2 i0 = ivec2(floor(g));
  vec2 t = fract(g);
  ivec2 hi = uN - 1;
  vec2 a = texelFetch(uC, clamp(i0, ivec2(0), hi), 0).zw;
  vec2 b = texelFetch(uC, clamp(i0 + ivec2(1,0), ivec2(0), hi), 0).zw;
  vec2 c = texelFetch(uC, clamp(i0 + ivec2(0,1), ivec2(0), hi), 0).zw;
  vec2 d = texelFetch(uC, clamp(i0 + ivec2(1,1), ivec2(0), hi), 0).zw;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
`;

// Catmull-Rom (bicubic) sampling: smooth curves between grid points instead of
// the visible diamonds and steps that bilinear sampling leaves when a coarse
// grid is stretched across a large screen.
const CUBIC = /* glsl */ `
vec4 cubicW(float t) {
  float t2 = t*t, t3 = t2*t;
  return vec4(-0.5*t3 + t2 - 0.5*t, 1.5*t3 - 2.5*t2 + 1.0, -1.5*t3 + 2.0*t2 + 0.5*t, 0.5*t3 - 0.5*t2);
}
vec4 cubic(sampler2D s, vec2 xy, ivec2 n) {   // xy in texels
  vec2 g = xy - 0.5;
  ivec2 i0 = ivec2(floor(g));
  vec2 t = fract(g);
  vec4 wx = cubicW(t.x), wy = cubicW(t.y);
  ivec2 hi = n - 1;
  vec4 acc = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 row = vec4(0.0);
    for (int i = 0; i < 4; i++) row += wx[i] * texelFetch(s, clamp(i0 + ivec2(i - 1, j - 1), ivec2(0), hi), 0);
    acc += wy[j] * row;
  }
  return acc;
}
`;

// Semi-Lagrangian smoke advection on a finer grid than the flow. Cubic
// sampling, clamped to the neighbours' range, keeps streaks thin and sharp.
export const DYE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uDye, uC, uMask;
uniform ivec2 uN;        // flow grid
uniform vec2 uDyeN;      // dye grid
uniform float uSteps;    // flow steps since last dye update
uniform float uRake;     // smoke rake spacing in flow cells
uniform float uTime;
uniform float uRakeOn;
out vec4 oD;
${VEL}
${CUBIC}

void main() {
  vec2 scale = vec2(uN) / uDyeN;
  vec2 xy = gl_FragCoord.xy * scale;                // position in flow cells
  if (texelFetch(uMask, ivec2(xy), 0).r > 0.5) { oD = vec4(0.0); return; }
  // Midpoint backtrace for smoother streaks.
  vec2 v1 = vel(xy);
  vec2 mid = xy - 0.5 * uSteps * v1;
  vec2 back = (xy - uSteps * vel(mid)) / scale;     // in dye texels
  ivec2 dn = ivec2(uDyeN);
  float d = cubic(uDye, back, dn).r;
  ivec2 b0 = ivec2(floor(back - 0.5));
  float lo = 1e9, hi = -1e9;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    float v = texelFetch(uDye, clamp(b0 + ivec2(i, j), ivec2(0), dn - 1), 0).r;
    lo = min(lo, v); hi = max(hi, v);
  }
  d = clamp(d, lo, hi) * 0.9993;
  // Surface dye: air touching the body picks up a little smoke, so the wake
  // and its vortices show up the way they do in real smoke-tunnel photographs.
  ivec2 c = ivec2(xy);
  float near = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (abs(i) + abs(j) > 1) continue;
    near = max(near, texelFetch(uMask, clamp(c + ivec2(i, j), ivec2(0), uN - 1), 0).r);
  }
  d = max(d, near * 0.75 * uRakeOn);
  // Smoke rake at the inlet: thin streams at even spacing.
  if (uRakeOn > 0.5 && xy.x < 3.0) {
    float s = abs(fract(xy.y / uRake + 0.5) - 0.5) * uRake;
    d = max(d, smoothstep(0.75, 0.25, s));
  }
  oD = vec4(d, 0.0, 0.0, 1.0);
}`;

// Tracer particles: positions live in a float texture (x, y in flow cells,
// age and lifetime in frames). Each frame every particle rides the local
// velocity (midpoint rule) and is reborn somewhere random when it leaves the
// tunnel, enters the body or reaches the end of its life.
export const PARTICLE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uP, uC, uMask;
uniform ivec2 uN;
uniform float uSteps;    // flow steps this frame
uniform float uSeed;
out vec4 oP;
${VEL}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, id, 0);
  vec2 xy = P.xy;
  vec2 v = vel(xy);
  vec2 m = xy + 0.5 * uSteps * v;
  xy += uSteps * vel(m);
  float age = P.z + 1.0, life = P.w;
  bool dead = age > life || xy.x < 0.0 || xy.x >= float(uN.x) || xy.y < 0.0 || xy.y >= float(uN.y)
    || texelFetch(uMask, ivec2(xy), 0).r > 0.5 || life < 1.0;
  if (dead) {
    vec2 r = vec2(hash(vec2(id) + uSeed), hash(vec2(id) * 1.37 + uSeed + 17.0));
    // A share of the reborn particles start at the inlet so the stream stays fed.
    float inlet = hash(vec2(id) * 0.71 + uSeed * 3.1);
    xy = vec2(inlet < 0.1 ? r.x * 0.12 * float(uN.x) : r.x * float(uN.x), r.y * float(uN.y));
    if (texelFetch(uMask, ivec2(xy), 0).r > 0.5) xy.x = 1.0;
    age = 0.0;
    life = 90.0 + 160.0 * hash(vec2(id) * 2.3 + uSeed * 0.37);
  }
  oP = vec4(xy, age, life);
}`;

// Tracer segments, drawn as anti-aliased quads from last frame's position to
// this frame's, into a trail buffer that fades a little every frame.
export const LINES_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uPrev, uCur;
uniform ivec2 uN;
uniform int uW;          // particle texture width
uniform vec2 uRes;       // trail buffer size in pixels
uniform float uHalf;     // half line width in pixels
uniform float uSteps;
uniform float uU;
out float vSide;
out float vAlpha;
out float vSpeed;
void main() {
  int i = gl_InstanceID;
  ivec2 t = ivec2(i % uW, i / uW);
  vec4 a = texelFetch(uPrev, t, 0), b = texelFetch(uCur, t, 0);
  if (b.z < a.z || b.z < 0.5) a = b;                 // just reborn: no segment
  vec2 pa = a.xy / vec2(uN) * uRes, pb = b.xy / vec2(uN) * uRes;
  vec2 d = pb - pa;
  float len = length(d);
  vec2 dir = len > 1e-3 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  int corner = gl_VertexID;                          // 0..3, triangle strip
  float end = float(corner / 2);
  float side = float(corner % 2) * 2.0 - 1.0;
  vec2 p = mix(pa, pb, end) + nrm * side * (uHalf + 1.0);
  gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
  vSide = side * (uHalf + 1.0);
  float age = b.z, life = b.w;
  float sp = len / max(uSteps * uU, 1e-5) / uRes.x * float(uN.x);
  vSpeed = sp;
  vAlpha = smoothstep(0.0, 12.0, age) * smoothstep(life, life - 24.0, age) * smoothstep(0.03, 0.35, sp);
}`;

export const LINES_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform float uHalf;
uniform vec3 uSlow, uMid, uFast;
in float vSide;
in float vAlpha;
in float vSpeed;
out vec4 o;
void main() {
  float cov = clamp(uHalf + 0.5 - abs(vSide), 0.0, 1.0);
  float a = cov * vAlpha * 0.5;
  float s = clamp(vSpeed / 1.8, 0.0, 1.0);
  vec3 col = s < 0.55 ? mix(uSlow, uMid, s / 0.55) : mix(uMid, uFast, (s - 0.55) / 0.45);
  o = vec4(col * a, a);
}`;

export const FADE = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uT;
uniform float uFade;
in vec2 vUv;
out vec4 o;
void main() { o = texture(uT, vUv) * uFade; }`;

// Derived fields at grid resolution, once per frame: speed ratio, pressure
// coefficient and vorticity. The display then needs one smooth lookup.
export const FIELD = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uC, uMask;
uniform ivec2 uN;
uniform float uU;
out vec4 o;
vec4 at(ivec2 p) { return texelFetch(uC, clamp(p, ivec2(0), uN - 1), 0); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float U = max(uU, 1e-4);
  vec4 c = at(p);
  float w = 0.5 * ((at(p + ivec2(1, 0)).w - at(p - ivec2(1, 0)).w) - (at(p + ivec2(0, 1)).z - at(p - ivec2(0, 1)).z)) / U;
  // Pressure relative to the oncoming air, sampled just downstream of the
  // inlet, so the map reads the same while the fan speeds up or slows down.
  float pinf = (at(ivec2(3, uN.y / 4)).y + at(ivec2(3, uN.y / 2)).y + at(ivec2(3, 3 * uN.y / 4)).y) / 3.0;
  float cp = ((c.y - pinf) / 3.0) / (0.5 * U * U);
  if (texelFetch(uMask, p, 0).r > 0.5) { w = 0.0; }
  o = vec4(length(c.zw) / U, cp, w, 0.0);
}`;

// Display: flow / smoke / pressure / swirl.
export const DISPLAY = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uF, uDye, uShape, uTrail;
uniform ivec2 uN;
uniform ivec2 uDyeN;
uniform float uTrails;   // 1 when tracer trails are composited
uniform float uGain;     // trail strength (lighter on paper than on black)
uniform float uLive;     // 0..1, how much wind there is (fades the field maps in)
uniform int uMode;       // 0 flow, 1 smoke, 2 pressure, 3 swirl
uniform vec3 uBg, uInk, uBody, uWarm, uCool, uDeep;
in vec2 vUv;
out vec4 outColor;
${CUBIC}

vec3 diverge(float s) {  // -1..1 -> cool..bg..warm
  s = clamp(s, -1.0, 1.0);
  return s < 0.0 ? mix(uBg, uCool, smoothstep(0.0, 1.0, -s)) : mix(uBg, uWarm, smoothstep(0.0, 1.0, s));
}

// Thin anti-aliased contour lines of a scalar field, every 'step'.
float contour(float v, float step) {
  float f = v / step;
  float w = max(fwidth(f), 1e-4);
  float d = abs(fract(f + 0.5) - 0.5);
  return 1.0 - smoothstep(0.5 * w, 1.5 * w, d);
}

void main() {
  vec2 xy = vUv * vec2(uN);
  vec3 col;
  if (uMode == 1) {
    float d = cubic(uDye, vUv * vec2(uDyeN), uDyeN).r;
    d = smoothstep(0.04, 0.85, d);
    col = mix(uBg, uInk, d * 0.94);
  } else {
    vec4 f = cubic(uF, xy, uN);
    if (uMode == 0) {
      // Flow: a quiet speed map under the tracer trails.
      float s = f.x;
      col = mix(uBg, uDeep, smoothstep(0.0, 1.0, s) * 0.9 * uLive);
      col = mix(col, uCool, smoothstep(1.05, 1.9, s) * 0.32);
    } else if (uMode == 2) {
      float cp = f.y * uLive;
      col = diverge(clamp(cp, -1.5, 1.5) / 1.5);
      col = mix(col, uInk, contour(clamp(cp, -3.0, 3.0), 0.2) * 0.2 * smoothstep(0.1, 0.35, abs(cp)));
    } else {
      float w = f.z * uLive;
      float s = sign(w) * pow(min(abs(w) * 6.0, 1.0), 0.75);
      col = diverge(s);
    }
  }
  if (uTrails > 0.5) {
    vec4 t = texture(uTrail, vUv);
    float a = 1.0 - exp(-t.a * uGain);
    col = mix(col, t.rgb / max(t.a, 1e-4), a);
  }
  // Anti-aliased body from the cubic-sampled coverage image, edge width set
  // in screen pixels so it stays crisp however large the tunnel is drawn.
  float cv = cubic(uShape, xy, uN).r;
  float fw = max(fwidth(cv), 1e-4);
  float m = clamp((cv - 0.5) / fw + 0.5, 0.0, 1.0);
  col = mix(col, uBody, m);
  outColor = vec4(col, 1.0);
}`;
