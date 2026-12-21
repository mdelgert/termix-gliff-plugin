/**
 * Dual420 ("4:4:4 over two 4:2:0 streams", upstream
 * `crates/gliff-proto/src/chroma.rs`): the main stream is an ordinary
 * 4:2:0 picture; the aux stream carries the chroma samples 4:2:0 leaves
 * out. Recombined they give full-resolution colour, so coloured text stays
 * sharp. Layout per frame (W x H, both even):
 *
 * - main.Y = Y444; main.UV = U444/V444 at (2y, 2x)
 * - aux.Y rows 0..H/2 = U444 odd rows, rows H/2..H = V444 odd rows
 * - aux.UV = U444/V444 at (2y, 2x+1)
 *
 * This module is pure (no DOM): it pairs the two decoders' pictures by frame
 * id and holds a reference recombine + BT.709 conversion that the WebGL
 * shader in dual-renderer.ts mirrors (and the tests check against
 * upstream's split).
 */

import type { DecodedPicture } from "./decoder.js";

/** Both halves of one Dual420 frame. Closing it closes both. */
export interface DualPicture extends DecodedPicture {
  readonly main: DecodedPicture;
  readonly aux: DecodedPicture;
}

export function isDualPicture(picture: unknown): picture is DualPicture {
  return (
    typeof picture === "object" &&
    picture !== null &&
    "main" in picture &&
    "aux" in picture
  );
}

export function dualPicture(
  main: DecodedPicture,
  aux: DecodedPicture,
): DualPicture {
  let closed = false;
  return {
    main,
    aux,
    timestamp: main.timestamp,
    displayWidth: main.displayWidth,
    displayHeight: main.displayHeight,
    close() {
      if (closed) return;
      closed = true;
      main.close();
      aux.close();
    },
  };
}

/** Pictures kept waiting for their other half before the oldest goes. */
const MAX_WAITING = 8;

/**
 * Pairs main and aux pictures by timestamp (= frame id). A frame whose aux
 * half never comes (the server sent none, or the aux decoder dropped it)
 * is shown from the main picture alone, as 4:2:0. Older unpaired pictures
 * are closed when a newer frame completes: the player shows only the
 * newest picture anyway.
 */
export class DualPairer {
  private readonly mains = new Map<number, DecodedPicture>();
  private readonly auxes = new Map<number, DecodedPicture>();
  private readonly auxless = new Set<number>();
  private closed = false;
  /** The newest frame shown; anything at or below it is settled. */
  private lastDone = -Infinity;

  constructor(private readonly emit: (picture: DecodedPicture) => void) {}

  addMain(picture: DecodedPicture): void {
    if (this.closed) return picture.close();
    const t = picture.timestamp;
    if (t <= this.lastDone) return picture.close();
    const aux = this.auxes.get(t);
    if (aux) {
      this.auxes.delete(t);
      this.done(t, dualPicture(picture, aux));
    } else if (this.auxless.has(t)) {
      this.auxless.delete(t);
      this.done(t, picture);
    } else {
      this.keep(this.mains, t, picture);
    }
  }

  addAux(picture: DecodedPicture): void {
    if (this.closed) return picture.close();
    const t = picture.timestamp;
    if (t <= this.lastDone) return picture.close();
    const main = this.mains.get(t);
    if (main) {
      this.mains.delete(t);
      this.done(t, dualPicture(main, picture));
    } else {
      this.keep(this.auxes, t, picture);
    }
  }

  /** Frame `t` will have no aux picture: show its main picture alone. */
  auxMissing(t: number): void {
    if (this.closed) return;
    const main = this.mains.get(t);
    if (main) {
      this.mains.delete(t);
      this.done(t, main);
      return;
    }
    if (this.auxes.has(t)) return;
    this.auxless.add(t);
    if (this.auxless.size > MAX_WAITING) {
      this.auxless.delete(this.auxless.values().next().value as number);
    }
  }

  /**
   * The aux decoder is done with frame `t` (picture out, or dropped). If no
   * aux picture for it is waiting and it was not shown yet, it never will
   * be: let the main picture show alone.
   */
  auxSettled(t: number): void {
    if (this.closed || t <= this.lastDone || this.auxes.has(t)) return;
    this.auxMissing(t);
  }

  /** Closes everything held (new StreamConfig, session end). */
  reset(): void {
    this.lastDone = -Infinity;
    for (const p of this.mains.values()) p.close();
    for (const p of this.auxes.values()) p.close();
    this.mains.clear();
    this.auxes.clear();
    this.auxless.clear();
  }

  close(): void {
    this.closed = true;
    this.reset();
  }

  /** Pictures waiting for their other half (for tests). */
  get waiting(): number {
    return this.mains.size + this.auxes.size;
  }

  private keep(
    map: Map<number, DecodedPicture>,
    t: number,
    picture: DecodedPicture,
  ): void {
    map.get(t)?.close();
    map.set(t, picture);
    while (map.size > MAX_WAITING) {
      const oldest = Math.min(...map.keys());
      map.get(oldest)?.close();
      map.delete(oldest);
    }
  }

  private done(t: number, picture: DecodedPicture): void {
    // Anything older can no longer be the newest picture.
    for (const map of [this.mains, this.auxes]) {
      for (const [key, p] of map) {
        if (key < t) {
          p.close();
          map.delete(key);
        }
      }
    }
    for (const key of this.auxless) if (key < t) this.auxless.delete(key);
    this.lastDone = Math.max(this.lastDone, t);
    this.emit(picture);
  }
}

// ---------------------------------------------------------------------------
// Reference recombine (the shader does the same per pixel)
// ---------------------------------------------------------------------------

/** One NV12 picture, tightly packed: Y is w*h, UV is w*(h/2) interleaved. */
export interface Nv12Planes {
  width: number;
  height: number;
  y: Uint8Array;
  uv: Uint8Array;
}

/** The (U, V) of pixel (x, y), as the shader reads them. */
export function chromaAt(
  main: Nv12Planes,
  aux: Nv12Planes,
  x: number,
  y: number,
): [number, number] {
  const w = main.width;
  if (y % 2 === 0) {
    const c = (y / 2) * w + (x - (x % 2));
    const plane = x % 2 === 0 ? main.uv : aux.uv;
    return [plane[c]!, plane[c + 1]!];
  }
  const row = (y - 1) / 2;
  const half = main.height / 2;
  return [aux.y[row * w + x]!, aux.y[(half + row) * w + x]!];
}

/** Planar 4:4:4 from a main and aux NV12 picture (upstream recombine_yuv444). */
export function recombine(
  main: Nv12Planes,
  aux: Nv12Planes,
): { y: Uint8Array; u: Uint8Array; v: Uint8Array } {
  const { width: w, height: h } = main;
  const u = new Uint8Array(w * h);
  const v = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [cu, cv] = chromaAt(main, aux, x, y);
      u[y * w + x] = cu;
      v[y * w + x] = cv;
    }
  }
  return { y: main.y.slice(), u, v };
}

/** BT.709 limited range YCbCr (8-bit) -> RGB 0..255, as upstream's CPU path. */
export function bt709LimitedToRgb(
  y: number,
  u: number,
  v: number,
): [number, number, number] {
  const yl = (y - 16) / 219;
  const cb = (u - 128) / 224;
  const cr = (v - 128) / 224;
  const clamp = (n: number) => Math.min(255, Math.max(0, Math.round(n * 255)));
  return [
    clamp(yl + 1.5748 * cr),
    clamp(yl - 0.1873 * cb - 0.4681 * cr),
    clamp(yl + 1.8556 * cb),
  ];
}
