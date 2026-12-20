import { describe, expect, it } from "vitest";
import {
  BYE_FRAME,
  FrameSizeError,
  FrameSplitter,
  checkWholeFrame,
  frameLength,
  isByeFrame,
} from "../../src/backend/frame-splitter.js";
import {
  MAX_FRAME_BODY,
  RELAY_MAX_FRAME_BYTES,
} from "../../src/shared/gliff/types.js";

/** A frame with `body` and `payload` bytes of filler, header included. */
function makeFrame(body: number, payload: number, fill = 0xab): Buffer {
  const frame = Buffer.alloc(8 + body + payload, fill);
  frame.writeUInt32LE(body, 0);
  frame.writeUInt32LE(payload, 4);
  return frame;
}

describe("FrameSplitter", () => {
  it("returns a frame that arrives in one chunk", () => {
    const splitter = new FrameSplitter();
    const frame = makeFrame(3, 5);
    const out = splitter.push(frame);
    expect(out).toHaveLength(1);
    expect(Buffer.compare(out[0]!, frame)).toBe(0);
    expect(splitter.pending).toBe(0);
  });

  it("joins a frame split byte by byte, header included", () => {
    const splitter = new FrameSplitter();
    const frame = makeFrame(4, 9, 0x11);
    const out: Buffer[] = [];
    for (const byte of frame) out.push(...splitter.push(Uint8Array.of(byte)));
    expect(out).toHaveLength(1);
    expect(Buffer.compare(out[0]!, frame)).toBe(0);
  });

  it("splits several frames out of one chunk and keeps the rest", () => {
    const splitter = new FrameSplitter();
    const a = makeFrame(2, 0, 1);
    const b = makeFrame(3, 4, 2);
    const c = makeFrame(5, 6, 3);
    const joined = Buffer.concat([a, b, c]);
    const out = splitter.push(joined.subarray(0, a.length + b.length + 4));
    expect(out.map((f) => f.length)).toEqual([a.length, b.length]);
    expect(splitter.pending).toBe(4);
    const rest = splitter.push(joined.subarray(a.length + b.length + 4));
    expect(rest).toHaveLength(1);
    expect(Buffer.compare(rest[0]!, c)).toBe(0);
  });

  it("takes plain Uint8Arrays as well as Buffers", () => {
    const splitter = new FrameSplitter();
    const frame = makeFrame(1, 1);
    const out = splitter.push(new Uint8Array(frame));
    expect(out).toHaveLength(1);
  });

  it("refuses an oversized body before buffering the frame", () => {
    const splitter = new FrameSplitter();
    const head = Buffer.alloc(8);
    head.writeUInt32LE(MAX_FRAME_BODY + 1, 0);
    expect(() => splitter.push(head)).toThrow(FrameSizeError);
  });

  it("refuses a frame over the relay limit", () => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(10, 0);
    head.writeUInt32LE(RELAY_MAX_FRAME_BYTES, 4);
    expect(() => new FrameSplitter().push(head)).toThrow(/relay/);
  });

  it("refuses a payload over MAX_FRAME_PAYLOAD", () => {
    expect(() => frameLength(0, 0xffffffff)).toThrow(FrameSizeError);
  });
});

describe("checkWholeFrame", () => {
  it("accepts a frame whose header matches its length", () => {
    expect(() => checkWholeFrame(makeFrame(3, 2))).not.toThrow();
  });

  it("refuses short, long and truncated frames", () => {
    expect(() => checkWholeFrame(new Uint8Array(4))).toThrow(FrameSizeError);
    expect(() =>
      checkWholeFrame(Buffer.concat([makeFrame(3, 2), Buffer.of(0)])),
    ).toThrow(/header says/);
    expect(() => checkWholeFrame(makeFrame(3, 2).subarray(0, 10))).toThrow(
      FrameSizeError,
    );
  });
});

describe("BYE_FRAME", () => {
  it("is a whole frame with the CBOR body [12, []]", () => {
    expect(() => checkWholeFrame(BYE_FRAME)).not.toThrow();
    expect([...BYE_FRAME.subarray(8)]).toEqual([0x82, 0x0c, 0x80]);
    expect(isByeFrame(Buffer.from(BYE_FRAME))).toBe(true);
    expect(isByeFrame(makeFrame(3, 0))).toBe(false);
    expect(isByeFrame(makeFrame(1, 0))).toBe(false);
  });
});
