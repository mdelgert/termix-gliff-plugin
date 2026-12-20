import { beforeEach, describe, expect, it } from "vitest";
import {
  H264Pipeline,
  KEYFRAME_RETRY_MS,
  MAX_DECODE_QUEUE,
  browserWebCodecs,
  type DecodedPicture,
} from "../../../src/frontend/player/decoder";
import {
  DELTA,
  KEYFRAME,
  fakeWebCodecs,
  picture,
  type FakeDecoder,
} from "./fakes";

let clock: number;
let acks: number[];
let keyRequests: number;
let pictures: DecodedPicture[];
let fatal: string[];

function make(options: Parameters<typeof fakeWebCodecs>[0] = {}) {
  const api = fakeWebCodecs(options);
  const pipeline = new H264Pipeline(
    api,
    {
      onPicture: (p) => pictures.push(p),
      onAck: (id) => acks.push(id),
      onNeedKeyframe: () => keyRequests++,
      onFatal: (m) => fatal.push(m),
    },
    () => clock,
  );
  return { api, pipeline };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clock = 10_000;
  acks = [];
  keyRequests = 0;
  pictures = [];
  fatal = [];
});

describe("H264Pipeline", () => {
  it("configures from the first keyframe's SPS with optimizeForLatency", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    const decoder = api.decoders[0];
    expect(decoder.configured).toEqual([
      {
        codec: "avc1.42c01f",
        optimizeForLatency: true,
        hardwareAcceleration: "no-preference",
      },
    ]);
    expect(decoder.chunks).toEqual([
      { type: "key", timestamp: 1, data: KEYFRAME },
    ]);
  });

  it("acks each frame when its picture comes out and passes it on", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    expect(api.decoders[0].chunks.map((c) => [c.type, c.timestamp])).toEqual([
      ["key", 1],
      ["delta", 2],
    ]);
    expect(acks).toEqual([]);
    api.decoders[0].init.output(picture(1));
    api.decoders[0].init.output(picture(2));
    expect(acks).toEqual([1, 2]);
    expect(pictures).toHaveLength(2);
  });

  it("drops delta frames until a keyframe, acking them and asking once per second", () => {
    const { pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: false, data: DELTA });
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    expect(acks).toEqual([1, 2]);
    expect(keyRequests).toBe(1);
    clock += KEYFRAME_RETRY_MS;
    pipeline.decode({ frameId: 3, keyframe: false, data: DELTA });
    expect(keyRequests).toBe(2);
  });

  it("holds frames that arrive while the config is being checked", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    pipeline.decode({ frameId: 3, keyframe: false, data: DELTA });
    expect(acks).toEqual([]);
    await settle();
    expect(api.decoders[0].chunks.map((c) => c.timestamp)).toEqual([1, 2, 3]);
  });

  it("drops to the next keyframe when the decoder queue backs up", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    api.decoders[0].queue = MAX_DECODE_QUEUE + 1;
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    expect(acks).toEqual([2]);
    expect(keyRequests).toBe(1);
    pipeline.decode({ frameId: 3, keyframe: false, data: DELTA });
    expect(acks).toEqual([2, 3]);
    // A keyframe is decoded even with a full queue, and ends the wait.
    pipeline.decode({ frameId: 4, keyframe: true, data: KEYFRAME });
    expect(api.decoders[0].chunks.at(-1)?.timestamp).toBe(4);
    api.decoders[0].queue = 0;
    pipeline.decode({ frameId: 5, keyframe: false, data: DELTA });
    expect(api.decoders[0].chunks.at(-1)?.timestamp).toBe(5);
  });

  it("recovers from a decoder error: acks what was in flight, asks, rebuilds", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    api.decoders[0].init.error(new Error("bad bitstream"));
    expect(acks.sort()).toEqual([1, 2]);
    expect(keyRequests).toBe(1);
    expect(api.decoders[0].closedByUs).toBe(true);
    pipeline.decode({ frameId: 3, keyframe: false, data: DELTA });
    expect(acks).toContain(3);
    pipeline.decode({ frameId: 4, keyframe: true, data: KEYFRAME });
    await settle();
    expect(api.decoders).toHaveLength(2);
    expect(api.decoders[1].chunks[0].timestamp).toBe(4);
  });

  it("recovers when decode() throws", async () => {
    let boom = false;
    const { api, pipeline } = make({ decodeThrows: () => boom });
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    boom = true;
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    expect(acks).toContain(2);
    expect(keyRequests).toBe(1);
    expect(api.decoders[0].closedByUs).toBe(true);
  });

  it("reports an unsupported codec as fatal and acks what it held", async () => {
    const { pipeline } = make({ supported: false });
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    expect(fatal).toEqual(["avc1.42c01f"]);
    expect(acks).toEqual([1]);
  });

  it("treats a keyframe without an SPS as lost", () => {
    const { pipeline } = make();
    pipeline.decode({
      frameId: 1,
      keyframe: true,
      data: new Uint8Array([0, 0, 1, 0x65, 1]),
    });
    expect(acks).toEqual([1]);
    expect(keyRequests).toBe(1);
  });

  it("reset() discards the decoder; the next keyframe builds a new one", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    pipeline.reset();
    expect(api.decoders[0].closedByUs).toBe(true);
    expect(acks).toEqual([1]);
    pipeline.decode({ frameId: 2, keyframe: false, data: DELTA });
    expect(acks).toEqual([1, 2]);
    pipeline.decode({ frameId: 3, keyframe: true, data: KEYFRAME });
    await settle();
    expect(api.decoders).toHaveLength(2);
  });

  it("ignores a late configure after close() and closes late pictures", async () => {
    const { api, pipeline } = make();
    pipeline.decode({ frameId: 1, keyframe: true, data: KEYFRAME });
    await settle();
    const decoder: FakeDecoder = api.decoders[0];
    pipeline.close();
    const late = picture(1);
    decoder.init.output(late);
    expect(late.closed).toBe(true);
    pipeline.decode({ frameId: 2, keyframe: true, data: KEYFRAME });
    await settle();
    expect(api.decoders).toHaveLength(1);
  });
});

describe("browserWebCodecs", () => {
  it("is null without VideoDecoder or EncodedVideoChunk", () => {
    expect(browserWebCodecs({})).toBeNull();
    expect(browserWebCodecs({ VideoDecoder: class {} })).toBeNull();
  });

  it("wraps the globals", async () => {
    class FakeVideoDecoder {
      static isConfigSupported = async (c: Record<string, unknown>) => ({
        supported: c.codec === "ok",
      });
      constructor(public init: unknown) {}
    }
    class FakeChunk {
      constructor(public init: unknown) {}
    }
    const api = browserWebCodecs({
      VideoDecoder: FakeVideoDecoder,
      EncodedVideoChunk: FakeChunk,
    })!;
    expect(await api.isConfigSupported({ codec: "ok" })).toEqual({
      supported: true,
    });
    expect(api.createDecoder({ output() {}, error() {} })).toBeInstanceOf(
      FakeVideoDecoder,
    );
    expect(
      api.createChunk({ type: "key", timestamp: 1, data: DELTA }),
    ).toBeInstanceOf(FakeChunk);
  });
});
