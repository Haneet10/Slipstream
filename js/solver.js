// GPU lattice Boltzmann solver (WebGL2). Owns all GL state.
import { VERT, STEP, FORCE, DYE, DISPLAY } from './shaders.js';

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
  }
  return s;
}

function program(gl, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

function tex(gl, w, h, internal, format, type, filter = gl.NEAREST) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export class Solver {
  constructor(canvas, nx, ny) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This GPU cannot render to float textures.');
    this.gl = gl;
    this.canvas = canvas;
    this.progs = {
      step: program(gl, STEP), force: program(gl, FORCE),
      dye: program(gl, DYE), display: program(gl, DISPLAY),
    };
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.u = 0.1;
    this.tau = 0.6;
    this.smag = 18 * 0.14 * 0.14;
    this.mode = 0;
    this.model = 1;            // 1 = regularized collision (Stage 2), 0 = plain BGK
    this.rake = 8;
    this.rakeOn = true;
    this.colors = {};
    this.resize(nx, ny);
  }

  resize(nx, ny) {
    const gl = this.gl;
    this.nx = nx; this.ny = ny;
    this.dyeScale = 2;
    const mk = () => {
      const t = [0, 1, 2].map(() => tex(gl, nx, ny, gl.RGBA32F, gl.RGBA, gl.FLOAT));
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      t.forEach((tt, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tt, 0));
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
      return { t, fb };
    };
    this.state = [mk(), mk()];
    this.cur = 0;
    this.mask = tex(gl, nx, ny, gl.R8, gl.RED, gl.UNSIGNED_BYTE);
    this.qA = tex(gl, nx, ny, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.qB = tex(gl, nx, ny, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.shape = tex(gl, nx, ny, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    this.maskData = new Uint8Array(nx * ny);
    this.qSplit = [new Float32Array(nx * ny * 4), new Float32Array(nx * ny * 4)];

    const dw = nx * this.dyeScale, dh = ny * this.dyeScale;
    this.dye = [0, 1].map(() => {
      const t = tex(gl, dw, dh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { t, fb };
    });
    this.dyeCur = 0;

    this.forceTex = tex(gl, nx, ny, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.forceFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.forceFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.forceTex, 0);
    this.forceBuf = new Float32Array(nx * ny * 4);
    this.init = true;
    this.time = 0;
    this.pendingDye = 0;
  }

  // Upload the body: solid mask, wall-link fractions q (8 per cell) and the
  // soft coverage image used only for drawing.
  setBoundary({ mask, q, cover }) {
    const gl = this.gl, n = this.nx * this.ny;
    this.maskData = mask;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = mask[i] ? 255 : 0;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.nx, this.ny, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
    const [qa, qb] = this.qSplit;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) { qa[i * 4 + k] = q[i * 8 + k]; qb[i * 4 + k] = q[i * 8 + 4 + k]; }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.qA);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.nx, this.ny, 0, gl.RGBA, gl.FLOAT, qa);
    gl.bindTexture(gl.TEXTURE_2D, this.qB);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.nx, this.ny, 0, gl.RGBA, gl.FLOAT, qb);
    const cb = new Uint8Array(n);
    for (let i = 0; i < n; i++) cb[i] = Math.round(Math.min(1, Math.max(0, cover ? cover[i] : mask[i])) * 255);
    gl.bindTexture(gl.TEXTURE_2D, this.shape);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.nx, this.ny, 0, gl.RED, gl.UNSIGNED_BYTE, cb);
  }

  // Viscosity from Reynolds number based on a reference length in cells.
  setReynolds(re, lengthCells) {
    const nu = (this.u * lengthCells) / re;
    this.tau = Math.max(0.5 + 3 * nu, 0.5005);
    this.re = re;
  }

  reset() { this.init = true; this.clearDye(); }

  clearDye() {
    const gl = this.gl;
    for (const d of this.dye) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  bindTex(prog, name, unit, t) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(prog.u[name], unit);
  }

  step(n) {
    const gl = this.gl;
    const P = this.progs.step;
    gl.useProgram(P.p);
    gl.viewport(0, 0, this.nx, this.ny);
    gl.uniform2i(P.u.uN, this.nx, this.ny);
    gl.uniform1f(P.u.uU, this.u);
    gl.uniform1f(P.u.uTau, this.tau);
    gl.uniform1f(P.u.uSmag, this.smag);
    gl.uniform1i(P.u.uModel, this.model);
    for (let k = 0; k < n; k++) {
      const src = this.state[this.cur], dst = this.state[1 - this.cur];
      this.bindTex(P, 'uA', 0, src.t[0]);
      this.bindTex(P, 'uB', 1, src.t[1]);
      this.bindTex(P, 'uC', 2, src.t[2]);
      this.bindTex(P, 'uMask', 3, this.mask);
      this.bindTex(P, 'uQA', 4, this.qA);
      this.bindTex(P, 'uQB', 5, this.qB);
      gl.uniform1f(P.u.uInit, this.init ? 1 : 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.cur = 1 - this.cur;
      this.init = false;
      // Advect smoke at least every 10 flow steps so long batches stay accurate.
      if (++this.pendingDye >= 10 || k === n - 1) {
        this.advectDye(this.pendingDye);
        this.pendingDye = 0;
        gl.useProgram(P.p);
        gl.viewport(0, 0, this.nx, this.ny);
      }
    }
    this.time += n;
  }

  advectDye(n) {
    const gl = this.gl;
    const P = this.progs.dye;
    gl.useProgram(P.p);
    const dw = this.nx * this.dyeScale, dh = this.ny * this.dyeScale;
    gl.viewport(0, 0, dw, dh);
    const src = this.dye[this.dyeCur], dst = this.dye[1 - this.dyeCur];
    this.bindTex(P, 'uDye', 0, src.t);
    this.bindTex(P, 'uC', 1, this.state[this.cur].t[2]);
    this.bindTex(P, 'uMask', 2, this.mask);
    gl.uniform2i(P.u.uN, this.nx, this.ny);
    gl.uniform2f(P.u.uDyeN, dw, dh);
    gl.uniform1f(P.u.uSteps, n);
    gl.uniform1f(P.u.uRake, this.rake);
    gl.uniform1f(P.u.uTime, this.time);
    gl.uniform1f(P.u.uRakeOn, this.rakeOn ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.dyeCur = 1 - this.dyeCur;
  }

  // Net force on all solid cells inside the bounding box (lattice units).
  force(box) {
    const gl = this.gl;
    const P = this.progs.force;
    gl.useProgram(P.p);
    gl.viewport(0, 0, this.nx, this.ny);
    const s = this.state[this.cur];
    this.bindTex(P, 'uA', 0, s.t[0]);
    this.bindTex(P, 'uB', 1, s.t[1]);
    this.bindTex(P, 'uC', 2, s.t[2]);
    this.bindTex(P, 'uMask', 3, this.mask);
    this.bindTex(P, 'uQA', 4, this.qA);
    this.bindTex(P, 'uQB', 5, this.qB);
    gl.uniform2i(P.u.uN, this.nx, this.ny);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.forceFb);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const x0 = Math.max(0, box.x0 - 2), y0 = Math.max(0, box.y0 - 2);
    const x1 = Math.min(this.nx, box.x1 + 3), y1 = Math.min(this.ny, box.y1 + 3);
    const w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return { fx: 0, fy: 0 };
    const buf = this.forceBuf.subarray(0, w * h * 4);
    gl.readPixels(x0, y0, w, h, gl.RGBA, gl.FLOAT, buf);
    let fx = 0, fy = 0;
    for (let i = 0; i < w * h; i++) { fx += buf[i * 4]; fy += buf[i * 4 + 1]; }
    return { fx, fy };
  }

  // Read back the macroscopic field (rho, ux, uy) for probes and export.
  readField() {
    const gl = this.gl;
    const s = this.state[this.cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    const out = new Float32Array(this.nx * this.ny * 4);
    gl.readPixels(0, 0, this.nx, this.ny, gl.RGBA, gl.FLOAT, out);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    return out;
  }

  render() {
    const gl = this.gl;
    const P = this.progs.display;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.bindTex(P, 'uC', 0, this.state[this.cur].t[2]);
    this.bindTex(P, 'uMask', 1, this.mask);
    this.bindTex(P, 'uDye', 2, this.dye[this.dyeCur].t);
    this.bindTex(P, 'uShape', 3, this.shape);
    gl.uniform2i(P.u.uN, this.nx, this.ny);
    gl.uniform1f(P.u.uU, this.u);
    gl.uniform1i(P.u.uMode, this.mode);
    const c = this.colors;
    for (const k of ['uBg', 'uInk', 'uBody', 'uRim', 'uWarm', 'uCool']) if (c[k]) gl.uniform3fv(P.u[k], c[k]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
