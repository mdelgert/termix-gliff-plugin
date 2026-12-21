import { describe, expect, it } from "vitest";
import {
  DualPairer,
  bt709LimitedToRgb,
  chromaAt,
  dualPicture,
  isDualPicture,
  recombine,
  type Nv12Planes,
} from "../../../src/frontend/player/dual420";
import type { DecodedPicture } from "../../../src/frontend/player/decoder";
import { picture } from "./fakes";

function pairer() {
  const out: DecodedPicture[] = [];
  return { out, pairer: new DualPairer((p) => out.push(p)) };
}

describe("DualPairer", () => {
  it("pairs main and aux pictures of the same frame, in either order", () => {
    const { out, pairer: p } = pairer();
    const m1 = picture(1);
    const a1 = picture(1);
    p.addMain(m1);
    expect(out).toHaveLength(0);
    p.addAux(a1);
    expect(out).toHaveLength(1);
    expect(isDualPicture(out[0])).toBe(true);
    const a2 = picture(2);
    const m2 = picture(2);
    p.addAux(a2);
    p.addMain(m2);
    expect(out).toHaveLength(2);
    const dual = out[1]!;
    if (!isDualPicture(dual)) throw new Error("not dual");
    expect(dual.main).toBe(m2);
    expect(dual.aux).toBe(a2);
    dual.close();
    dual.close();
    expect([m2.closed, a2.closed]).toEqual([true, true]);
    expect(p.waiting).toBe(0);
  });

  it("shows the main picture alone when the frame has no aux", () => {
    const { out, pairer: p } = pairer();
    const m1 = picture(1);
    p.addMain(m1);
    p.auxMissing(1);
    expect(out).toEqual([m1]);
    // Told before the main picture comes.
    p.auxMissing(2);
    const m2 = picture(2);
    p.addMain(m2);
    expect(out).toEqual([m1, m2]);
  });

  it("lets a main picture go alone once the aux decoder is done without one", () => {
    const { out, pairer: p } = pairer();
    const m1 = picture(1);
    p.addMain(m1);
    p.auxSettled(1);
    expect(out).toEqual([m1]);
    // Settled with its aux waiting: nothing changes.
    const a2 = picture(2);
    p.addAux(a2);
    p.auxSettled(2);
    expect(out).toHaveLength(1);
  });

  it("closes stale and late pictures", () => {
    const { out, pairer: p } = pairer();
    const m1 = picture(1);
    p.addMain(m1);
    p.addMain(picture(2));
    p.addAux(picture(2));
    expect(out).toHaveLength(1);
    expect(m1.closed).toBe(true);
    const late = picture(1);
    p.addAux(late);
    expect(late.closed).toBe(true);
    expect(p.waiting).toBe(0);
  });

  it("keeps at most a few pictures waiting", () => {
    const { pairer: p } = pairer();
    const pics = Array.from({ length: 12 }, (_, i) => picture(i));
    for (const pic of pics) p.addMain(pic);
    expect(p.waiting).toBe(8);
    expect(pics.slice(0, 4).every((x) => x.closed)).toBe(true);
    expect(pics.slice(4).some((x) => x.closed)).toBe(false);
  });

  it("closes everything on reset and close", () => {
    const { out, pairer: p } = pairer();
    const m = picture(5);
    const a = picture(6);
    p.addMain(m);
    p.addAux(a);
    p.reset();
    expect([m.closed, a.closed]).toEqual([true, true]);
    // After reset, older timestamps are welcome again.
    p.addMain(picture(1));
    p.addAux(picture(1));
    expect(out).toHaveLength(1);
    p.close();
    const after = picture(9);
    p.addMain(after);
    expect(after.closed).toBe(true);
  });

  it("builds a dual picture with the main picture's size and time", () => {
    const main = { ...picture(3), displayWidth: 40, displayHeight: 20 };
    const dual = dualPicture(main, picture(3));
    expect([dual.timestamp, dual.displayWidth, dual.displayHeight]).toEqual([
      3, 40, 20,
    ]);
    expect(isDualPicture(main)).toBe(false);
    expect(isDualPicture(null)).toBe(false);
  });
});

/**
 * JS port of upstream `split_yuv444` (crates/gliff-proto/src/chroma.rs at
 * 09b7686): planar 4:4:4 into main and aux NV12 pictures.
 */
function splitYuv444(
  w: number,
  h: number,
  y: Uint8Array,
  u: Uint8Array,
  v: Uint8Array,
): { main: Nv12Planes; aux: Nv12Planes } {
  const half = h / 2;
  const main: Nv12Planes = {
    width: w,
    height: h,
    y: y.slice(),
    uv: new Uint8Array(w * half),
  };
  const aux: Nv12Planes = {
    width: w,
    height: h,
    y: new Uint8Array(w * h),
    uv: new Uint8Array(w * half),
  };
  for (let r = 0; r < half; r += 1) {
    for (let x = 0; x < w; x += 1) {
      aux.y[r * w + x] = u[(2 * r + 1) * w + x]!;
      aux.y[(half + r) * w + x] = v[(2 * r + 1) * w + x]!;
    }
    for (let c = 0; c < w / 2; c += 1) {
      const even = 2 * r * w;
      main.uv[r * w + 2 * c] = u[even + 2 * c]!;
      main.uv[r * w + 2 * c + 1] = v[even + 2 * c]!;
      aux.uv[r * w + 2 * c] = u[even + 2 * c + 1]!;
      aux.uv[r * w + 2 * c + 1] = v[even + 2 * c + 1]!;
    }
  }
  return { main, aux };
}

describe("Dual420 recombine", () => {
  it("undoes upstream's split exactly (lossless 4:4:4)", () => {
    const w = 8;
    const h = 6;
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed & 0xff;
    };
    const y = Uint8Array.from({ length: w * h }, rand);
    const u = Uint8Array.from({ length: w * h }, rand);
    const v = Uint8Array.from({ length: w * h }, rand);
    const { main, aux } = splitYuv444(w, h, y, u, v);
    const out = recombine(main, aux);
    expect([...out.y]).toEqual([...y]);
    expect([...out.u]).toEqual([...u]);
    expect([...out.v]).toEqual([...v]);
    expect(chromaAt(main, aux, 3, 3)).toEqual([u[3 * w + 3], v[3 * w + 3]]);
  });

  it("converts BT.709 limited range to RGB", () => {
    expect(bt709LimitedToRgb(16, 128, 128)).toEqual([0, 0, 0]);
    expect(bt709LimitedToRgb(235, 128, 128)).toEqual([255, 255, 255]);
    // BT.709 limited red, green and blue.
    const [r1, g1, b1] = bt709LimitedToRgb(63, 102, 240);
    expect(r1).toBeGreaterThan(252);
    expect(g1).toBeLessThan(3);
    expect(b1).toBeLessThan(3);
    const [r, g, b] = bt709LimitedToRgb(173, 42, 26);
    expect(r).toBeLessThan(3);
    expect(g).toBeGreaterThan(252);
    expect(b).toBeLessThan(3);
    const [r2, g2, b2] = bt709LimitedToRgb(32, 240, 118);
    expect(r2).toBeLessThan(3);
    expect(g2).toBeLessThan(3);
    expect(b2).toBeGreaterThan(252);
  });
});
