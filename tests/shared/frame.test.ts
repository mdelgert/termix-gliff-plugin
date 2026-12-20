import { describe, expect, it } from "vitest";
import {
  FrameReader,
  buildFrame,
  readFrameHeader,
  splitFrame,
} from "../../src/shared/gliff/frame.js";
import {
  HEADER_LEN,
  MAX_FRAME_BODY,
  MAX_FRAME_PAYLOAD,
} from "../../src/shared/gliff/types.js";

const header = (bodyLen: number, payloadLen: number): Uint8Array => {
  const h = new Uint8Array(8);
  const v = new DataView(h.buffer);
  v.setUint32(0, bodyLen, true);
  v.setUint32(4, payloadLen, true);
  return h;
};

const frame = (body: number[], payload: number[] = []): Uint8Array =>
  buildFrame(Uint8Array.from(body), Uint8Array.from(payload));

describe("readFrameHeader", () => {
  it("reads two little-endian u32 values", () => {
    expect(readFrameHeader(Uint8Array.from([1, 0, 0, 0, 2, 1, 0, 0]))).toEqual({
      bodyLen: 1,
      payloadLen: 258,
    });
  });

  it("returns null until 8 bytes are there", () => {
    expect(readFrameHeader(new Uint8Array(7))).toBeNull();
    expect(readFrameHeader(new Uint8Array(0))).toBeNull();
  });

  it("honours an offset and a subarray's byteOffset", () => {
    const outer = new Uint8Array(20);
    outer.set(header(5, 9), 6);
    expect(readFrameHeader(outer, 6)).toEqual({ bodyLen: 5, payloadLen: 9 });
    expect(readFrameHeader(outer.subarray(6))).toEqual({
      bodyLen: 5,
      payloadLen: 9,
    });
    expect(readFrameHeader(outer, 13)).toBeNull();
  });

  it("reads the full u32 range", () => {
    expect(readFrameHeader(header(0xffffffff, 0xfffffffe))).toEqual({
      bodyLen: 0xffffffff,
      payloadLen: 0xfffffffe,
    });
  });
});

describe("splitFrame", () => {
  it("splits body and payload as views", () => {
    const f = frame([1, 2, 3], [9, 8]);
    const { body, payload } = splitFrame(f);
    expect(Array.from(body)).toEqual([1, 2, 3]);
    expect(Array.from(payload)).toEqual([9, 8]);
    expect(body.buffer).toBe(f.buffer);
  });

  it("gives an empty payload when there is none", () => {
    expect(splitFrame(frame([1])).payload.length).toBe(0);
  });

  it("rejects frames whose length disagrees with the header", () => {
    const f = frame([1, 2, 3], [4]);
    expect(() => splitFrame(f.subarray(0, f.length - 1))).toThrow(
      /does not match/,
    );
    expect(() => splitFrame(new Uint8Array([...f, 0]))).toThrow(
      /does not match/,
    );
    expect(() => splitFrame(new Uint8Array(3))).toThrow(/shorter/);
  });

  it("rejects an oversized header", () => {
    expect(() => splitFrame(header(MAX_FRAME_BODY + 1, 0))).toThrow(
      expect.objectContaining({ name: "FrameLimitError" }),
    );
  });
});

describe("buildFrame", () => {
  it("writes the header, body and payload", () => {
    expect(Array.from(frame([7, 7], [5]))).toEqual([
      2, 0, 0, 0, 1, 0, 0, 0, 7, 7, 5,
    ]);
  });

  it("refuses a body over MAX_FRAME_BODY", () => {
    expect(() => buildFrame(new Uint8Array(MAX_FRAME_BODY + 1))).toThrow(
      /body/,
    );
  });
});

describe("FrameReader", () => {
  const frames = [
    frame([1, 2, 3], [4, 5, 6, 7]),
    frame([8]),
    frame([9, 9], [1]),
  ];
  const all = new Uint8Array(frames.flatMap((f) => Array.from(f)));

  it("returns whole frames from one big chunk", () => {
    const out = new FrameReader().push(all);
    expect(out).toEqual(frames);
  });

  it("returns the same frames when fed one byte at a time", () => {
    const reader = new FrameReader();
    const out: Uint8Array[] = [];
    for (const b of all) out.push(...reader.push(Uint8Array.of(b)));
    expect(out).toEqual(frames);
    expect(reader.pending).toBe(0);
  });

  it("returns the same frames for every split point", () => {
    for (let cut = 0; cut <= all.length; cut++) {
      const reader = new FrameReader();
      const out = [
        ...reader.push(all.subarray(0, cut)),
        ...reader.push(all.subarray(cut)),
      ];
      expect(out).toEqual(frames);
    }
  });

  it("reports pending bytes for an incomplete frame", () => {
    const reader = new FrameReader();
    expect(reader.push(frames[0]!.subarray(0, 5))).toEqual([]);
    expect(reader.pending).toBe(5);
    expect(reader.push(frames[0]!.subarray(5, 11))).toEqual([]);
    expect(reader.pending).toBe(11);
    expect(reader.push(frames[0]!.subarray(11))).toEqual([frames[0]]);
    expect(reader.pending).toBe(0);
  });

  it("handles empty chunks and empty frames", () => {
    const reader = new FrameReader();
    expect(reader.push(new Uint8Array(0))).toEqual([]);
    const empty = buildFrame(new Uint8Array(0));
    expect(empty.length).toBe(HEADER_LEN);
    expect(reader.push(empty)).toEqual([empty]);
  });

  it("returns frames that do not alias the chunk the caller passed", () => {
    const reader = new FrameReader();
    const chunk = Uint8Array.from(frames[1]!);
    const [out] = reader.push(chunk);
    chunk.fill(0xff);
    expect(out).toEqual(frames[1]);
  });

  it("rejects an oversized body before buffering the frame", () => {
    const reader = new FrameReader();
    expect(() => reader.push(header(MAX_FRAME_BODY + 1, 0))).toThrow(
      expect.objectContaining({ name: "FrameLimitError" }),
    );
    expect(reader.pending).toBe(0);
  });

  it("rejects an oversized payload header", () => {
    const reader = new FrameReader();
    expect(() => reader.push(header(1, MAX_FRAME_PAYLOAD + 1))).toThrow(
      expect.objectContaining({ name: "FrameLimitError" }),
    );
  });

  it("accepts a header at exactly the limits without buffering the payload", () => {
    const reader = new FrameReader();
    expect(reader.push(header(MAX_FRAME_BODY, MAX_FRAME_PAYLOAD))).toEqual([]);
    expect(reader.pending).toBe(HEADER_LEN);
  });

  it("keeps failing after a limit error", () => {
    const reader = new FrameReader();
    expect(() => reader.push(header(MAX_FRAME_BODY + 1, 0))).toThrow();
    expect(() => reader.push(frames[1]!)).toThrow(
      expect.objectContaining({ name: "FrameLimitError" }),
    );
  });
});
