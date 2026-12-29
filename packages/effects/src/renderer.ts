import type { Effects, Lut, ParamId } from './index.js';
import { SHADERS, SPEC } from './shaders.generated.js';

const VERTEX = `#version 300 es
in vec2 at;
out vec2 uv;
uniform float flip;
void main() { uv = at * 0.5 + 0.5; gl_Position = vec4(at.x, flip > 0.5 ? -at.y : at.y, 0.0, 1.0); }`;
const HEAD =
  '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler3D;\n';

export interface Placement {
  crop: [number, number, number, number];
  position: [number, number];
  scale: number;
  angle: number;
  cover: boolean;
}
export const CENTERED: Placement = {
  crop: [0, 0, 1, 1],
  position: [0.5, 0.5],
  scale: 1,
  angle: 0,
  cover: false,
};

export interface Layer {
  image: TexImageSource;
  width: number;
  height: number;
  effects: Effects;
  placement?: Partial<Placement>;
  opacity?: number;
}

type Uniform = number | number[];
interface Target {
  texture: WebGLTexture;
  buffer: WebGLFramebuffer;
}
interface Program {
  program: WebGLProgram;
  places: Map<string, WebGLUniformLocation>;
}

const DEFAULTS = Object.fromEntries(
  SPEC.groups.flatMap((g) => g.params.map((p) => [p.id, p.default])),
) as Record<ParamId, number>;

/**
 * Draws a frame from its layers with WebGL 2.
 * services/media/streampulse_media/render.py runs the same shaders in the same order. Change both.
 */
export class FrameRenderer {
  readonly gl: WebGL2RenderingContext;
  private programs = new Map<string, Program>();
  private targets: Target[] = [];
  private sources: WebGLTexture[] = [];
  private luts = new Map<string, { texture: WebGLTexture; size: number }>();
  private noLut: WebGLTexture;
  private width = 0;
  private height = 0;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This browser has no WebGL 2.');
    this.gl = gl;
    const square = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, square);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.noLut = this.lutTexture({ size: 2, data: new Float32Array(32) });
  }

  get renderer(): string {
    const ext = this.gl.getExtension('WEBGL_debug_renderer_info');
    return String(
      this.gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER) ?? 'WebGL 2',
    );
  }

  addLut(id: string, lut: Lut): void {
    if (!this.luts.has(id)) this.luts.set(id, { texture: this.lutTexture(lut), size: lut.size });
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = this.canvas.width = width;
    this.height = this.canvas.height = height;
    for (const t of this.targets) {
      this.gl.deleteTexture(t.texture);
      this.gl.deleteFramebuffer(t.buffer);
    }
    this.targets = Array.from({ length: 6 }, () => this.target());
  }

  /** Draws the layers, first at the back. */
  draw(layers: Layer[], frame: number, seconds: number): void {
    const gl = this.gl;
    let base = this.targets[4]!;
    let spare = this.targets[5]!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, base.buffer);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    layers.forEach((layer, i) => {
      const done = this.layer(layer, i, frame, seconds);
      this.pass(
        'over',
        spare,
        { below: base.texture, above: done.texture },
        {
          opacity: layer.opacity ?? 1,
        },
      );
      [base, spare] = [spare, base];
    });
    this.pass('copy', null, { source: base.texture }, {});
  }

  /** The finished picture, RGBA, top row first. */
  read(): Uint8Array {
    const { width, height, gl } = this;
    const out = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    const row = width * 4;
    const top = new Uint8Array(row);
    for (let y = 0; y < height >> 1; y++) {
      const a = y * row;
      const b = (height - 1 - y) * row;
      top.set(out.subarray(a, a + row));
      out.copyWithin(a, b, b + row);
      out.set(top, b);
    }
    return out;
  }

  private layer(layer: Layer, index: number, frame: number, seconds: number): Target {
    const fx = { ...DEFAULTS, ...layer.effects };
    const p = { ...CENTERED, ...layer.placement };
    const [a, b, c, d] = this.targets as [Target, Target, Target, Target];
    const pixel = [1 / this.width, 1 / this.height];
    this.pass(
      'place',
      a,
      { source: this.upload(index, layer.image) },
      {
        source_size: [layer.width, layer.height],
        frame_size: [this.width, this.height],
        crop: p.crop,
        position: p.position,
        scale: p.scale,
        angle: p.angle,
        cover: p.cover ? 1 : 0,
      },
    );
    const lut = this.luts.get(fx.lut ?? '');
    this.pass(
      'grade',
      b,
      { source: a.texture },
      {
        lut_size: lut?.size ?? 2,
        lut_amount: lut ? fx.lut_amount : 0,
        key_color: fx.key_color ?? [0, 1, 0],
        ...pick(fx, ['key_on', 'key_tolerance', 'key_softness', 'key_spill', 'key_view']),
        ...pick(fx, ['exposure', 'contrast', 'saturation', 'temperature', 'lift', 'gamma']),
        ...pick(fx, ['gain_r', 'gain_g', 'gain_b']),
      },
      lut?.texture,
    );
    // Sizes are given at 1080p, so a small preview looks like the full render.
    const unit = this.height / 1080;
    let picture = b;
    let free = a;
    if (fx.blur > 0) {
      const sigma = fx.blur * unit;
      this.pass('blur', a, { source: b.texture }, { direction: [pixel[0]!, 0], sigma });
      this.pass('blur', b, { source: a.texture }, { direction: [0, pixel[1]!], sigma });
    }
    if (fx.bloom > 0) {
      const sigma = 14 * unit;
      this.pass('bright', c, { source: b.texture }, { threshold: fx.bloom_threshold });
      this.pass('blur', d, { source: c.texture }, { direction: [pixel[0]!, 0], sigma });
      this.pass('blur', c, { source: d.texture }, { direction: [0, pixel[1]!], sigma });
    }
    const finishing = pick(fx, [
      'bloom',
      'sharpen',
      'edges',
      'vignette',
      'grain',
      'embers',
      'hologram',
    ]);
    if (Object.values(finishing).some((v) => v > 0)) {
      this.pass(
        'finish',
        free,
        { source: b.texture, glow: c.texture },
        {
          ...finishing,
          pixel,
          frame,
          seconds,
        },
      );
      [picture, free] = [free, picture];
    }
    return picture;
  }

  private pass(
    name: keyof typeof SHADERS | 'copy',
    to: Target | null,
    textures: Record<string, WebGLTexture>,
    values: Record<string, Uniform>,
    lut?: WebGLTexture,
  ): void {
    const gl = this.gl;
    const { program, places } = this.program(name);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.buffer ?? null);
    gl.viewport(0, 0, this.width, this.height);
    let unit = 0;
    for (const [key, texture] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(places.get(key) ?? null, unit++);
    }
    if (places.has('lut')) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_3D, lut ?? this.noLut);
      gl.uniform1i(places.get('lut')!, unit);
    }
    // Inside, row 0 is the top. Only the screen has it at the bottom.
    gl.uniform1f(places.get('flip') ?? null, to ? 0 : 1);
    for (const [key, v] of Object.entries(values)) {
      const at = places.get(key);
      if (!at) continue;
      if (typeof v === 'number') gl.uniform1f(at, v);
      else if (v.length === 2) gl.uniform2fv(at, v);
      else if (v.length === 3) gl.uniform3fv(at, v);
      else gl.uniform4fv(at, v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private program(name: keyof typeof SHADERS | 'copy'): Program {
    const known = this.programs.get(name);
    if (known) return known;
    const gl = this.gl;
    const body =
      name === 'copy'
        ? 'in vec2 uv; out vec4 color; uniform sampler2D source; void main() { color = vec4(texture(source, uv).rgb, 1.0); }'
        : `${SHADERS.common}\n${SHADERS[name]}`;
    const program = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, HEAD + body],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
      }
      gl.attachShader(program, s);
    }
    gl.bindAttribLocation(program, 0, 'at');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`${name}: ${gl.getProgramInfoLog(program)}`);
    }
    const places = new Map<string, WebGLUniformLocation>();
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(program, i)!;
      places.set(u.name, gl.getUniformLocation(program, u.name)!);
    }
    const made = { program, places };
    this.programs.set(name, made);
    return made;
  }

  private upload(index: number, image: TexImageSource): WebGLTexture {
    const gl = this.gl;
    this.sources[index] ??= this.texture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sources[index]!);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    return this.sources[index]!;
  }

  private texture(kind: number = this.gl.TEXTURE_2D): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(kind, t);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) {
      if (axis !== gl.TEXTURE_WRAP_R || kind === gl.TEXTURE_3D) {
        gl.texParameteri(kind, axis, gl.CLAMP_TO_EDGE);
      }
    }
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  private target(): Target {
    const gl = this.gl;
    const texture = this.texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.width, this.height);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, buffer };
  }

  private lutTexture(lut: Lut): WebGLTexture {
    const gl = this.gl;
    const t = this.texture(gl.TEXTURE_3D);
    const n = lut.size;
    const data = lut.data;
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, n, n, n, 0, gl.RGBA, gl.FLOAT, data);
    return t;
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function pick<K extends ParamId>(fx: Record<ParamId, number>, keys: K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, fx[k]])) as Record<K, number>;
}
