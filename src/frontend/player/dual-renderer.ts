/**
 * Draws a Dual420 frame: reads both decoded pictures' YUV planes with
 * `VideoFrame.copyTo` (exact samples; the browser's own RGB conversion
 * would clip the aux planes), uploads them as integer-addressed textures
 * and recombines 4:4:4 + converts BT.709 limited range to RGB in one
 * WebGL2 fragment shader (the per-pixel math of dual420.ts `chromaAt` and
 * `bt709LimitedToRgb`). The result is a canvas the surface draws from.
 *
 * Anything this browser can't do (no WebGL2, no copyTo, a pixel format
 * other than NV12 or I420) throws, and the session falls back to 4:2:0.
 */

import type { DecodedPicture } from "./decoder.js";
import type { DualPicture } from "./dual420.js";

/** The slice of a WebCodecs VideoFrame the renderer reads. */
interface PlaneFrame extends DecodedPicture {
  readonly format: string | null;
  readonly visibleRect?: { width: number; height: number } | null;
  allocationSize(): number;
  copyTo(
    destination: Uint8Array,
  ): Promise<Array<{ offset: number; stride: number }>>;
}

const VERTEX = `#version 300 es
in vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }
`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D mY;
uniform highp sampler2D mC0;
uniform highp sampler2D mC1;
uniform highp sampler2D aY;
uniform highp sampler2D aC0;
uniform highp sampler2D aC1;
uniform int nv12;
uniform ivec2 size;
out vec4 color;

vec2 chroma(highp sampler2D c0, highp sampler2D c1, ivec2 at) {
  if (nv12 == 1) return texelFetch(c0, at, 0).rg;
  return vec2(texelFetch(c0, at, 0).r, texelFetch(c1, at, 0).r);
}

void main() {
  // gl_FragCoord is bottom-up; the planes are top-down.
  ivec2 p = ivec2(int(gl_FragCoord.x), size.y - 1 - int(gl_FragCoord.y));
  float y = texelFetch(mY, p, 0).r;
  vec2 uv;
  if (p.y % 2 == 0) {
    ivec2 c = ivec2(p.x / 2, p.y / 2);
    uv = (p.x % 2 == 0) ? chroma(mC0, mC1, c) : chroma(aC0, aC1, c);
  } else {
    int row = (p.y - 1) / 2;
    uv = vec2(texelFetch(aY, ivec2(p.x, row), 0).r,
              texelFetch(aY, ivec2(p.x, size.y / 2 + row), 0).r);
  }
  float yl = (y * 255.0 - 16.0) / 219.0;
  float cb = (uv.x * 255.0 - 128.0) / 224.0;
  float cr = (uv.y * 255.0 - 128.0) / 224.0;
  color = vec4(clamp(vec3(yl + 1.5748 * cr,
                          yl - 0.1873 * cb - 0.4681 * cr,
                          yl + 1.8556 * cb), 0.0, 1.0), 1.0);
}
`;

const UNITS = ["mY", "mC0", "mC1", "aY", "aC0", "aC1"] as const;

interface Planes {
  format: "NV12" | "I420";
  width: number;
  height: number;
  data: Uint8Array;
  layout: Array<{ offset: number; stride: number }>;
}

async function readPlanes(picture: DecodedPicture): Promise<Planes> {
  const frame = picture as PlaneFrame;
  if (typeof frame.copyTo !== "function") {
    throw new Error("VideoFrame.copyTo is not available");
  }
  const format = frame.format;
  if (format !== "NV12" && format !== "I420") {
    throw new Error(`pixel format ${String(format)} is not NV12 or I420`);
  }
  const width = frame.visibleRect?.width ?? frame.displayWidth;
  const height = frame.visibleRect?.height ?? frame.displayHeight;
  const data = new Uint8Array(frame.allocationSize());
  const layout = await frame.copyTo(data);
  return { format, width, height, data, layout };
}

/** Whether this browser can render Dual420 at all (checked before Hello). */
export function dualRenderingSupported(
  scope: Record<string, unknown> = globalThis as Record<string, unknown>,
): boolean {
  const VideoFrameCtor = scope.VideoFrame as unknown;
  if (
    typeof VideoFrameCtor !== "function" ||
    typeof (VideoFrameCtor as { prototype?: { copyTo?: unknown } }).prototype
      ?.copyTo !== "function"
  ) {
    return false;
  }
  const doc = scope.document as Document | undefined;
  if (!doc?.createElement) return false;
  try {
    const gl = doc.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export class DualRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly textures: WebGLTexture[] = [];
  private readonly nv12: WebGLUniformLocation | null;
  private readonly size: WebGLUniformLocation | null;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement("canvas");
    const gl = this.canvas.getContext("webgl2", {
      preserveDrawingBuffer: true,
      antialias: false,
      depth: false,
      alpha: false,
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.program = link(gl);
    gl.useProgram(this.program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const pos = gl.getAttribLocation(this.program, "pos");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    UNITS.forEach((name, unit) => {
      const texture = gl.createTexture();
      if (!texture) throw new Error("WebGL2 texture allocation failed");
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
        gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(this.program, name), unit);
      this.textures.push(texture);
    });
    this.nv12 = gl.getUniformLocation(this.program, "nv12");
    this.size = gl.getUniformLocation(this.program, "size");
  }

  /** Recombines one frame into `canvas`. Throws when it can't. */
  async render(picture: DualPicture): Promise<HTMLCanvasElement> {
    const [main, aux] = await Promise.all([
      readPlanes(picture.main),
      readPlanes(picture.aux),
    ]);
    if (
      main.format !== aux.format ||
      main.width !== aux.width ||
      main.height !== aux.height ||
      main.width % 2 !== 0 ||
      main.height % 2 !== 0
    ) {
      throw new Error("the main and aux pictures do not match");
    }
    const gl = this.gl;
    const { width, height } = main;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.upload(0, main);
    this.upload(3, aux);
    gl.uniform1i(this.nv12, main.format === "NV12" ? 1 : 0);
    gl.uniform2i(this.size, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`WebGL error ${error}`);
    return this.canvas;
  }

  dispose(): void {
    const gl = this.gl;
    for (const texture of this.textures) gl.deleteTexture(texture);
    gl.deleteProgram(this.program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  /** Uploads one picture's planes into texture units first..first+2. */
  private upload(first: number, planes: Planes): void {
    const gl = this.gl;
    const { width, height, data, layout } = planes;
    const plane = (
      unit: number,
      index: number,
      w: number,
      h: number,
      channels: 1 | 2,
    ) => {
      const at = layout[index];
      if (!at) throw new Error("missing plane");
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]!);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, at.stride / channels);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        channels === 1 ? gl.R8 : gl.RG8,
        w,
        h,
        0,
        channels === 1 ? gl.RED : gl.RG,
        gl.UNSIGNED_BYTE,
        data.subarray(at.offset),
      );
    };
    plane(first, 0, width, height, 1);
    if (planes.format === "NV12") {
      plane(first + 1, 1, width / 2, height / 2, 2);
    } else {
      plane(first + 1, 1, width / 2, height / 2, 1);
      plane(first + 2, 2, width / 2, height / 2, 1);
    }
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  }
}

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("WebGL2 shader allocation failed");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`shader: ${gl.getShaderInfoLog(shader) ?? "failed"}`);
    }
    return shader;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("WebGL2 program allocation failed");
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program: ${gl.getProgramInfoLog(program) ?? "failed"}`);
  }
  return program;
}

export const SHADER_SOURCE = { vertex: VERTEX, fragment: FRAGMENT };
