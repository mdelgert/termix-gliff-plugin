import { describe, expect, it } from "vitest";
import {
  CborDecoder,
  CborEncoder,
  CborError,
} from "../../src/shared/gliff/cbor.js";
import { hex, toHex } from "../fixtures/golden.js";

const enc = (fn: (e: CborEncoder) => void): string => {
  const e = new CborEncoder();
  fn(e);
  return toHex(e.finish());
};

describe("CborEncoder", () => {
  it("writes unsigned integers in the shortest form (RFC 8949 appendix A)", () => {
    expect(enc((e) => e.uint(0))).toBe("00");
    expect(enc((e) => e.uint(23))).toBe("17");
    expect(enc((e) => e.uint(24))).toBe("1818");
    expect(enc((e) => e.uint(255))).toBe("18ff");
    expect(enc((e) => e.uint(256))).toBe("190100");
    expect(enc((e) => e.uint(65535))).toBe("19ffff");
    expect(enc((e) => e.uint(65536))).toBe("1a00010000");
    expect(enc((e) => e.uint(0xffffffff))).toBe("1affffffff");
    expect(enc((e) => e.uint(0x100000000))).toBe("1b0000000100000000");
    expect(enc((e) => e.uint(Number.MAX_SAFE_INTEGER))).toBe(
      "1b001fffffffffffff",
    );
  });

  it("writes negative integers", () => {
    expect(enc((e) => e.int(-1))).toBe("20");
    expect(enc((e) => e.int(-10))).toBe("29");
    expect(enc((e) => e.int(-100))).toBe("3863");
    expect(enc((e) => e.int(-1000))).toBe("3903e7");
    expect(enc((e) => e.int(-0x80000000))).toBe("3a7fffffff");
  });

  it("writes simple values, text, bytes, arrays and floats", () => {
    expect(enc((e) => e.bool(true).bool(false).null())).toBe("f5f4f6");
    expect(enc((e) => e.text(""))).toBe("60");
    expect(enc((e) => e.text("IETF"))).toBe("6449455446");
    expect(enc((e) => e.text("\u00fc"))).toBe("62c3bc");
    expect(enc((e) => e.bytes(Uint8Array.of(1, 2, 3, 4)))).toBe("4401020304");
    expect(enc((e) => e.array(3).uint(1).uint(2).uint(3))).toBe("83010203");
    expect(enc((e) => e.f32(100000))).toBe("fa47c35000");
    expect(enc((e) => e.f64(1.1))).toBe("fb3ff199999999999a");
  });

  it("grows past its initial buffer", () => {
    const big = new Uint8Array(10_000).fill(7);
    const out = new CborEncoder().bytes(big).finish();
    expect(out.length).toBe(3 + 10_000);
    expect(new CborDecoder(out).bytes()).toEqual(big);
  });

  it("refuses values it cannot represent", () => {
    expect(() => new CborEncoder().uint(-1)).toThrow(CborError);
    expect(() => new CborEncoder().uint(1.5)).toThrow(CborError);
    expect(() => new CborEncoder().uint(2 ** 53)).toThrow(CborError);
    expect(() => new CborEncoder().int(NaN)).toThrow(CborError);
  });
});

describe("CborDecoder", () => {
  it("round-trips integers over the whole range", () => {
    for (const n of [
      0,
      1,
      23,
      24,
      255,
      256,
      65535,
      65536,
      2 ** 32 - 1,
      2 ** 32,
      2 ** 53 - 1,
    ]) {
      expect(new CborDecoder(new CborEncoder().uint(n).finish()).uint()).toBe(
        n,
      );
    }
    for (const n of [-1, -24, -25, -256, -257, -(2 ** 31)]) {
      expect(new CborDecoder(new CborEncoder().int(n).finish()).int()).toBe(n);
    }
  });

  it("accepts non-shortest integer encodings", () => {
    expect(new CborDecoder(hex("1800")).uint()).toBe(0);
    expect(new CborDecoder(hex("1b0000000000000005")).uint()).toBe(5);
  });

  it("rejects u64 above Number.MAX_SAFE_INTEGER", () => {
    expect(() => new CborDecoder(hex("1b0020000000000000")).uint()).toThrow(
      /MAX_SAFE_INTEGER/,
    );
    expect(() => new CborDecoder(hex("1bffffffffffffffff")).uint()).toThrow(
      CborError,
    );
  });

  it("enforces uint and int ranges", () => {
    expect(() => new CborDecoder(hex("190100")).uint(255)).toThrow(/above/);
    expect(() => new CborDecoder(hex("3a80000000")).int()).toThrow(
      /out of range/,
    );
    expect(() => new CborDecoder(hex("1a80000000")).int()).toThrow(
      /out of range/,
    );
    expect(() => new CborDecoder(hex("20")).uint()).toThrow(/unsigned/);
    expect(() => new CborDecoder(hex("f6")).uint()).toThrow(/unsigned/);
  });

  it("reads half, single and double floats", () => {
    expect(new CborDecoder(hex("f93c00")).float()).toBe(1);
    expect(new CborDecoder(hex("f9c000")).float()).toBe(-2);
    expect(new CborDecoder(hex("f97bff")).float()).toBe(65504);
    expect(new CborDecoder(hex("f90001")).float()).toBe(2 ** -24);
    expect(new CborDecoder(hex("f97c00")).float()).toBe(Infinity);
    expect(new CborDecoder(hex("f97e00")).float()).toBeNaN();
    expect(new CborDecoder(hex("fa47c35000")).float()).toBe(100000);
    expect(new CborDecoder(hex("fb3ff199999999999a")).float()).toBe(1.1);
    expect(() => new CborDecoder(hex("01")).float()).toThrow(/float/);
  });

  it("reads text, including multi-byte UTF-8, and rejects invalid UTF-8", () => {
    expect(new CborDecoder(hex("62c3bc")).text()).toBe("\u00fc");
    expect(() => new CborDecoder(hex("62c328")).text()).toThrow();
  });

  it("reads indefinite strings and arrays", () => {
    expect(new CborDecoder(hex("7f6161626263ff")).text()).toBe("abc");
    expect(
      Array.from(new CborDecoder(hex("5f42010243030405ff")).bytes()),
    ).toEqual([1, 2, 3, 4, 5]);
    const d = new CborDecoder(hex("9f0102ff"));
    const len = d.array();
    expect(len).toBe(-1);
    const items: number[] = [];
    while (!d.arrayEnd(len, items.length)) items.push(d.uint());
    expect(items).toEqual([1, 2]);
    expect(d.done).toBe(true);
  });

  it("enforces string size limits", () => {
    expect(() => new CborDecoder(hex("6361626364")).text(2)).toThrow(
      /too long/,
    );
    expect(() => new CborDecoder(hex("7f616161616161ff")).text(2)).toThrow(
      /too long/,
    );
  });

  it("fails on truncated input rather than reading past the end", () => {
    for (const h of [
      "18",
      "1901",
      "1a000100",
      "62c3",
      "82",
      "fb3ff1",
      "7f61",
    ]) {
      const d = new CborDecoder(hex(h));
      expect(() => {
        d.skip();
      }).toThrow(CborError);
    }
  });

  it("skips every kind of item, including nested and indefinite ones", () => {
    const d = new CborDecoder(
      hex(
        "a2 01 82 02 03 6161 9f 01 ff c1 1a514b67b0 7f6161ff f6 f5 fb3ff0000000000000 05",
      ),
    );
    // map {1:[2,3], "a": [_ 1]}, tag 1(...), indefinite text, null, true, float, then 5
    d.skip();
    d.skip();
    d.skip();
    d.skip();
    d.skip();
    d.skip();
    expect(d.uint()).toBe(5);
    expect(d.done).toBe(true);
  });

  it("limits nesting depth when skipping", () => {
    const deep = new Uint8Array(1000).fill(0x81);
    expect(() => new CborDecoder(deep).skip()).toThrow(/deeply/);
  });

  it("rejects a bare break and reserved additional info", () => {
    expect(() => new CborDecoder(hex("ff")).skip()).toThrow(CborError);
    expect(() => new CborDecoder(hex("1c")).uint()).toThrow(CborError);
    expect(() => new CborDecoder(hex("1f")).uint()).toThrow(CborError);
  });

  it("detects null without consuming other values", () => {
    const d = new CborDecoder(hex("f6 05"));
    expect(d.optionalNull()).toBe(true);
    expect(d.optionalNull()).toBe(false);
    expect(d.uint()).toBe(5);
  });
});
