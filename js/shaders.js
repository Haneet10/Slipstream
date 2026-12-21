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

// Pull-scheme stream + bounce-back + BGK/Smagorinsky collide, all in one pass.
export const STEP = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uA, uB, uC, uMask;
uniform ivec2 uN;
uniform float uU;      // inflow speed (lattice units)
uniform float uTau;    // base relaxation time
uniform float uSmag;   // Smagorinsky constant squared * 18
uniform float uInit;   // 1.0 on the first frame: write freestream equilibrium
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
layout(location = 2) out vec4 oC;
${LATTICE}

float fetchF(int i, ivec2 p) {
  if (i < 4) return texelFetch(uA, p, 0)[i];
  if (i < 8) return texelFetch(uB, p, 0)[i - 4];
  return texelFetch(uC, p, 0).x;
}
bool solid(ivec2 p) { return texelFetch(uMask, p, 0).r > 0.5; }

void write(float f[9], float rho, vec2 u) {
  oA = vec4(f[0], f[1], f[2], f[3]);
  oB = vec4(f[4], f[5], f[6], f[7]);
  oC = vec4(f[8], rho, u);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 u0 = vec2(uU, 0.0);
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
      f[i] = fetchF(OPP[i], p);                     // halfway bounce-back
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
  if (sp > 0.3) u *= 0.3 / sp;                      // stability guard

  // Smagorinsky: effective relaxation from the non-equilibrium stress.
  float fe[9];
  float pxx = 0.0, pyy = 0.0, pxy = 0.0;
  for (int i = 0; i < 9; i++) {
    fe[i] = feq(i, rho, u);
    float d = f[i] - fe[i];
    vec2 c = vec2(C9[i]);
    pxx += c.x*c.x*d; pyy += c.y*c.y*d; pxy += c.x*c.y*d;
  }
  float Q = sqrt(2.0*(pxx*pxx + pyy*pyy + 2.0*pxy*pxy));
  float tau = 0.5 * (uTau + sqrt(uTau*uTau + uSmag * Q / rho));

  for (int i = 0; i < 9; i++) f[i] -= (f[i] - fe[i]) / tau;
  write(f, rho, u);
}`;

// Momentum-exchange force per fluid cell next to the body.
export const FORCE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uA, uB, uC, uMask;
uniform ivec2 uN;
out vec4 oF;
${LATTICE}
float fetchF(int i, ivec2 p) {
  if (i < 4) return texelFetch(uA, p, 0)[i];
  if (i < 8) return texelFetch(uB, p, 0)[i - 4];
  return texelFetch(uC, p, 0).x;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 F = vec2(0.0);
  if (texelFetch(uMask, p, 0).r < 0.5) {
    for (int i = 1; i < 9; i++) {
      ivec2 q = p + C9[i];
      if (q.x < 0 || q.y < 0 || q.x >= uN.x || q.y >= uN.y) continue;
      if (texelFetch(uMask, q, 0).r > 0.5) F += 2.0 * fetchF(i, p) * vec2(C9[i]);
    }
  }
  oF = vec4(F, 0.0, 1.0);
}`;

// Semi-Lagrangian smoke advection on a finer grid than the flow.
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

vec2 vel(vec2 xy) {      // bilinear velocity in flow-grid units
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

void main() {
  vec2 scale = vec2(uN) / uDyeN;
  vec2 xy = gl_FragCoord.xy * scale;                // position in flow cells
  if (texelFetch(uMask, ivec2(xy), 0).r > 0.5) { oD = vec4(0.0); return; }
  // Midpoint backtrace for smoother streaks.
  vec2 v1 = vel(xy);
  vec2 mid = xy - 0.5 * uSteps * v1;
  vec2 back = xy - uSteps * vel(mid);
  float d = texture(uDye, back / vec2(uN)).r;
  d *= 0.9985;
  // Smoke rake at the inlet: thin streams at even spacing.
  if (uRakeOn > 0.5 && xy.x < 3.0) {
    float s = abs(fract(xy.y / uRake + 0.5) - 0.5) * uRake;
    d = max(d, smoothstep(0.9, 0.35, s));
  }
  oD = vec4(d, 0.0, 0.0, 1.0);
}`;

// Display: smoke / speed / swirl / pressure.
export const DISPLAY = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uC, uMask, uDye;
uniform ivec2 uN;
uniform float uU;
uniform int uMode;       // 0 smoke, 1 speed, 2 swirl, 3 pressure
uniform vec3 uBg, uInk, uBody, uWarm, uCool;
uniform float uDark;
in vec2 vUv;
out vec4 outColor;

vec2 velAt(ivec2 p) { return texelFetch(uC, clamp(p, ivec2(0), uN - 1), 0).zw; }

vec4 bilinC(vec2 xy) {
  vec2 g = xy - 0.5;
  ivec2 i0 = ivec2(floor(g));
  vec2 t = fract(g);
  ivec2 hi = uN - 1;
  vec4 a = texelFetch(uC, clamp(i0, ivec2(0), hi), 0);
  vec4 b = texelFetch(uC, clamp(i0 + ivec2(1,0), ivec2(0), hi), 0);
  vec4 c = texelFetch(uC, clamp(i0 + ivec2(0,1), ivec2(0), hi), 0);
  vec4 d = texelFetch(uC, clamp(i0 + ivec2(1,1), ivec2(0), hi), 0);
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

float maskAt(vec2 xy) {  // smooth body edge
  vec2 g = xy - 0.5;
  ivec2 i0 = ivec2(floor(g));
  vec2 t = fract(g);
  ivec2 hi = uN - 1;
  float a = texelFetch(uMask, clamp(i0, ivec2(0), hi), 0).r;
  float b = texelFetch(uMask, clamp(i0 + ivec2(1,0), ivec2(0), hi), 0).r;
  float c = texelFetch(uMask, clamp(i0 + ivec2(0,1), ivec2(0), hi), 0).r;
  float d = texelFetch(uMask, clamp(i0 + ivec2(1,1), ivec2(0), hi), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

vec3 diverge(float s) {  // -1..1 -> cool..bg..warm
  s = clamp(s, -1.0, 1.0);
  vec3 col = s < 0.0 ? mix(uBg, uCool, -s) : mix(uBg, uWarm, s);
  return col;
}

void main() {
  vec2 xy = vUv * vec2(uN);
  vec4 c = bilinC(xy);
  vec3 col;
  if (uMode == 0) {
    float d = texture(uDye, vUv).r;
    d = smoothstep(0.02, 0.9, d);
    col = mix(uBg, uInk, d * 0.92);
  } else if (uMode == 1) {
    float s = length(c.zw) / max(uU, 1e-4);
    float t = clamp(s / 2.0, 0.0, 1.0);          // freestream sits mid-scale
    col = mix(uBg, uCool, smoothstep(0.0, 0.55, t));
    col = mix(col, uInk, smoothstep(0.55, 1.0, t));
  } else if (uMode == 2) {
    ivec2 p = ivec2(xy);
    float w = (velAt(p + ivec2(1,0)).y - velAt(p - ivec2(1,0)).y)
            - (velAt(p + ivec2(0,1)).x - velAt(p - ivec2(0,1)).x);
    w /= max(uU, 1e-4);
    float s = sign(w) * pow(min(abs(w) * 4.0, 1.0), 0.7);
    col = diverge(s);
  } else {
    float pr = (c.y - 1.0) / 3.0;                  // p' = c_s^2 (rho - 1)
    float cp = pr / (0.5 * uU * uU);
    col = diverge(clamp(cp, -1.5, 1.5) / 1.5);
  }
  // Faint dye ghost under the field views keeps the flow readable.
  if (uMode != 0) {
    float d = texture(uDye, vUv).r;
    col = mix(col, uInk, smoothstep(0.1, 1.0, d) * 0.12);
  }
  float m = smoothstep(0.35, 0.65, maskAt(xy));
  col = mix(col, uBody, m);
  outColor = vec4(col, 1.0);
}`;
