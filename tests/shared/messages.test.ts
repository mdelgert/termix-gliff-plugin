import { describe, expect, it } from "vitest";
import { CborEncoder } from "../../src/shared/gliff/cbor.js";
import { buildFrame } from "../../src/shared/gliff/frame.js";
import {
  classifyGliffError,
  decodeClientFrame,
  decodeServerFrame,
  encodeClientFrame,
  encodeServerFrame,
} from "../../src/shared/gliff/messages.js";
import {
  Axis,
  ChromaMode,
  Codec,
  ERROR_ENDED_BY_HOST,
  ERROR_NO_CHROMA,
  ERROR_NO_CODEC,
  ERROR_SETUP,
  ERROR_VERSION,
  VideoPipeline,
  type ClientMsg,
  type ServerMsg,
} from "../../src/shared/gliff/types.js";
import {
  CLIENT_GOLDEN,
  SERVER_GOLDEN,
  hex,
  toHex,
} from "../fixtures/golden.js";

const hello: ClientMsg = {
  type: "Hello",
  version: 1,
  keymap: "",
  caps: {
    codecs: [Codec.H264],
    maxWidth: 1920,
    maxHeight: 1080,
    chroma: [ChromaMode.Single420],
    features: [],
  },
};

describe("client messages: golden bytes", () => {
  const cases: [keyof typeof CLIENT_GOLDEN, ClientMsg, Uint8Array?][] = [
    ["hello", hello],
    ["pong", { type: "Pong", t: 5 }],
    ["keyDown", { type: "Key", keycode: 30, pressed: true }],
    ["bye", { type: "Bye" }],
    ["requestKeyframe", { type: "RequestKeyframe" }],
    ["resize", { type: "Resize", width: 1280, height: 720, scale: 1 }],
    ["pointerMotion", { type: "PointerMotion", x: 1.5, y: 2 }],
    [
      "pointerAxis",
      {
        type: "PointerAxis",
        axis: Axis.Vertical,
        value: 1.5,
        discrete: -1,
        stop: false,
      },
    ],
    ["locks", { type: "Locks", caps: false, num: true }],
    [
      "clipboardData",
      { type: "ClipboardData", id: 7, offset: 4, dataLen: 3, done: true },
      Uint8Array.of(0x61, 0x62, 0x63),
    ],
  ];

  for (const [name, msg, payload] of cases) {
    it(`encodes ${name} to the golden bytes and decodes them back`, () => {
      expect(toHex(encodeClientFrame(msg, payload))).toBe(
        CLIENT_GOLDEN[name].replace(/\s+/g, ""),
      );
      const decoded = decodeClientFrame(hex(CLIENT_GOLDEN[name]));
      expect(decoded).toEqual({
        kind: "msg",
        msg,
        payload: payload ?? new Uint8Array(0),
      });
    });
  }
});

describe("client messages: round trip", () => {
  const msgs: ClientMsg[] = [
    hello,
    {
      ...hello,
      keymap: "xkb_keymap { }",
      caps: {
        codecs: [Codec.H264, Codec.H265],
        maxWidth: 3840,
        maxHeight: 2160,
        chroma: [ChromaMode.Dual420, ChromaMode.Single420],
        features: ["lock-state", "client-repeat"],
      },
    },
    { type: "Key", keycode: 0, pressed: false },
    { type: "PointerButton", button: 272, pressed: true },
    { type: "PointerAxis", axis: Axis.Horizontal, value: -15.25, stop: true },
    { type: "FrameAck", frameId: 2 ** 40, decodedAtMs: 1_700_000_000_000 },
    { type: "Ping", t: 99 },
    { type: "ClipboardAck", id: 1, received: 2 ** 33 },
    { type: "ClipboardAbort", id: 3 },
    { type: "Keymap", keymap: "k\u00e9y" },
    {
      type: "ClipboardOffer",
      serial: 4,
      mimeTypes: ["image/png", "text/plain"],
      files: [
        { path: "a/b.txt", size: 3, dir: false },
        { path: "a", size: 0, dir: true },
      ],
      seenServer: 3,
    },
    { type: "ClipboardOffer", serial: 1, mimeTypes: [], files: [] },
    {
      type: "ClipboardRequest",
      id: 7,
      serial: 4,
      item: { kind: "file", index: 0 },
    },
    {
      type: "ClipboardRequest",
      id: 8,
      serial: 4,
      item: { kind: "mime", mime: "image/png" },
    },
  ];
  for (const msg of msgs) {
    it(`round-trips ${msg.type}`, () => {
      const out = decodeClientFrame(encodeClientFrame(msg));
      expect(out).toEqual({ kind: "msg", msg, payload: new Uint8Array(0) });
    });
  }

  it("rounds the Resize scale through f32", () => {
    const out = decodeClientFrame(
      encodeClientFrame({ type: "Resize", width: 1, height: 1, scale: 1.5 }),
    );
    expect(out).toMatchObject({ msg: { scale: 1.5 } });
  });

  it("checks ClipboardData payload against dataLen", () => {
    const msg: ClientMsg = {
      type: "ClipboardData",
      id: 1,
      offset: 0,
      dataLen: 2,
      done: false,
    };
    expect(() => encodeClientFrame(msg, Uint8Array.of(1))).toThrow(
      /declares 2/,
    );
    expect(() => encodeClientFrame({ type: "Bye" }, Uint8Array.of(1))).toThrow(
      /no payload/,
    );
  });

  it("refuses to encode a value out of range", () => {
    expect(() =>
      encodeClientFrame({ type: "Key", keycode: -1, pressed: true }),
    ).toThrow();
  });
});

describe("server messages: golden bytes", () => {
  const video = Uint8Array.of(1, 2, 3);
  const argb = hex("00112233 44556677 8899aabb ccddeeff");
  const cases: [keyof typeof SERVER_GOLDEN, ServerMsg, Uint8Array?][] = [
    [
      "helloAck",
      {
        type: "HelloAck",
        version: 1,
        session: { headless: false, output: "DP-1" },
        outputs: [
          { name: "DP-1", width: 1920, height: 1080, scaleMilli: 1000 },
        ],
        features: ["lock-state"],
      },
    ],
    [
      "streamConfig",
      {
        type: "StreamConfig",
        codec: Codec.H264,
        chroma: ChromaMode.Single420,
        pipeline: VideoPipeline.Gpu,
        width: 1920,
        height: 1080,
        scaleMilli: 1000,
        extradata: new Uint8Array(0),
        viewWidth: 1920,
        viewHeight: 1080,
        fpsCap: 60,
      },
    ],
    [
      "videoFrame",
      {
        type: "VideoFrame",
        frameId: 1,
        ptsUs: 1000,
        keyframe: true,
        damage: [{ x: 0, y: 0, width: 10, height: 10 }],
        dataLen: 3,
        auxLen: 0,
      },
      video,
    ],
    [
      "cursorShape",
      {
        type: "CursorShape",
        id: 7,
        width: 2,
        height: 2,
        hotX: 1,
        hotY: -1,
        argbLen: 16,
      },
      argb,
    ],
    [
      "cursorPos",
      { type: "CursorPos", x: 1.5, y: 2, shapeId: 7, visible: true },
    ],
    ["pong", { type: "Pong", t: 5, serverNowMs: 99 }],
    ["errorVersion", { type: "Error", code: 1, message: "bad", version: 1 }],
    ["errorSetup", { type: "Error", code: 256, message: "no hyprland" }],
    ["ping", { type: "Ping", t: 7 }],
    [
      "clipboardRequest",
      {
        type: "ClipboardRequest",
        id: 3,
        serial: 4,
        item: { kind: "mime", mime: "text/plain" },
      },
    ],
  ];

  for (const [name, msg, payload] of cases) {
    it(`decodes ${name} from the golden bytes and encodes it back`, () => {
      const bytes = hex(SERVER_GOLDEN[name]);
      expect(decodeServerFrame(bytes)).toEqual({
        kind: "msg",
        frame: { msg, payload: payload ?? new Uint8Array(0) },
      });
      expect(toHex(encodeServerFrame(msg, payload))).toBe(toHex(bytes));
    });
  }
});

describe("server messages: compatibility rules", () => {
  /** A server frame from raw CBOR built by the test. */
  const raw = (
    build: (e: CborEncoder) => void,
    payload = new Uint8Array(0),
  ) => {
    const e = new CborEncoder();
    build(e);
    return buildFrame(e.finish(), payload);
  };

  it("skips an unknown message variant, with its payload", () => {
    const f = raw(
      (e) => e.array(2).uint(99).array(1).uint(1),
      Uint8Array.of(1, 2),
    );
    expect(decodeServerFrame(f)).toEqual({ kind: "unknown", variant: 99 });
  });

  it("ignores extra trailing fields in a known message", () => {
    const f = raw((e) =>
      e.array(2).uint(12).array(3).uint(7).text("x").array(1).uint(0),
    );
    expect(decodeServerFrame(f)).toMatchObject({
      kind: "msg",
      frame: { msg: { type: "Ping", t: 7 } },
    });
  });

  it("ignores extra elements after the fields in the outer array", () => {
    const f = raw((e) => e.array(3).uint(12).array(1).uint(7).text("later"));
    expect(decodeServerFrame(f)).toMatchObject({
      kind: "msg",
      frame: { msg: { type: "Ping" } },
    });
  });

  it("reads a missing trailing optional field as absent", () => {
    const f = raw((e) => e.array(2).uint(9).array(2).uint(2).text("no chroma"));
    expect(decodeServerFrame(f)).toEqual({
      kind: "msg",
      frame: {
        msg: { type: "Error", code: 2, message: "no chroma" },
        payload: new Uint8Array(0),
      },
    });
  });

  it("reads an unknown optional enum (pipeline) as absent but fails an unknown required one", () => {
    const config = (codec: number, pipeline: number) =>
      raw((e) => {
        e.array(2).uint(1).array(11).uint(codec).uint(2).uint(pipeline);
        e.uint(1).uint(1).uint(1000).bytes(new Uint8Array(0)).null();
        e.uint(1).uint(1).uint(30);
      });
    const ok = decodeServerFrame(config(1, 9));
    expect(ok).toMatchObject({
      kind: "msg",
      frame: { msg: { type: "StreamConfig", codec: 1 } },
    });
    if (ok.kind === "msg" && ok.frame.msg.type === "StreamConfig") {
      expect("pipeline" in ok.frame.msg).toBe(false);
    }
    expect(decodeServerFrame(config(9, 0))).toMatchObject({
      kind: "error",
      message: /unknown Codec 9/,
    });
  });

  it("fails a known message that lacks a required field", () => {
    const f = raw((e) => e.array(2).uint(8).array(1).uint(5));
    expect(decodeServerFrame(f)).toMatchObject({
      kind: "error",
      message: /missing field serverNowMs/,
    });
  });

  it("fails a known message with a wrongly typed field", () => {
    const f = raw((e) => e.array(2).uint(12).array(1).text("nope"));
    expect(decodeServerFrame(f)).toMatchObject({ kind: "error" });
  });

  it("rejects a u64 above Number.MAX_SAFE_INTEGER in a message", () => {
    const f = buildFrame(hex("82 0c 81 1bffffffffffffffff"));
    expect(decodeServerFrame(f)).toMatchObject({
      kind: "error",
      message: /MAX_SAFE_INTEGER/,
    });
  });

  it("accepts indefinite-length containers and half-float coordinates", () => {
    // [4, [_ 0.5 (half), 1.0 (single), 3, true]] with an indefinite field array
    const body = hex("82 04 9f f93800 fa3f800000 03 f5 ff");
    expect(decodeServerFrame(buildFrame(body))).toMatchObject({
      kind: "msg",
      frame: {
        msg: { type: "CursorPos", x: 0.5, y: 1, shapeId: 3, visible: true },
      },
    });
  });

  it("errors when the payload length differs from what the message declares", () => {
    const frame = hex(SERVER_GOLDEN.videoFrame);
    const longer = new Uint8Array([...frame, 9]);
    new DataView(longer.buffer).setUint32(4, 4, true);
    expect(decodeServerFrame(longer)).toMatchObject({
      kind: "error",
      message: /declares 3 payload bytes/,
    });
  });

  it("errors on malformed framing and malformed CBOR", () => {
    expect(decodeServerFrame(new Uint8Array(3))).toMatchObject({
      kind: "error",
    });
    expect(
      decodeServerFrame(buildFrame(Uint8Array.of(0x82, 0x0c))),
    ).toMatchObject({ kind: "error" });
    expect(decodeServerFrame(buildFrame(new Uint8Array(0)))).toMatchObject({
      kind: "error",
    });
    expect(decodeServerFrame(buildFrame(Uint8Array.of(0xa0)))).toMatchObject({
      kind: "error",
    });
  });

  it("splits a Dual420 video payload by dataLen on the receiving side", () => {
    const f = encodeServerFrame(
      {
        type: "VideoFrame",
        frameId: 1,
        ptsUs: 1,
        keyframe: false,
        damage: [],
        dataLen: 2,
        auxLen: 1,
      },
      Uint8Array.of(1, 2, 3),
    );
    expect(decodeServerFrame(f)).toMatchObject({
      kind: "msg",
      frame: { payload: Uint8Array.of(1, 2, 3) },
    });
  });
});

describe("client message decoding drops unknown Hello list entries", () => {
  it("drops unknown codec and chroma values like upstream", () => {
    const body = new CborEncoder();
    body.array(2).uint(0).array(3).uint(1).text("");
    body.array(5).array(3).uint(1).uint(77).uint(2).uint(1920).uint(1080);
    body.array(2).uint(2).uint(55).array(0);
    const out = decodeClientFrame(buildFrame(body.finish()));
    expect(out).toMatchObject({
      kind: "msg",
      msg: {
        caps: {
          codecs: [Codec.H264, Codec.H265],
          chroma: [ChromaMode.Single420],
        },
      },
    });
  });

  it("skips an unknown client variant", () => {
    const e = new CborEncoder().array(2).uint(200).array(0);
    expect(decodeClientFrame(buildFrame(e.finish()))).toEqual({
      kind: "unknown",
      variant: 200,
    });
  });
});

describe("classifyGliffError", () => {
  it("treats 1-255 as fatal", () => {
    for (const code of [
      ERROR_VERSION,
      ERROR_NO_CHROMA,
      ERROR_NO_CODEC,
      4,
      255,
    ]) {
      expect(classifyGliffError(code)).toBe("fatal");
    }
  });

  it("lets setup failures retry and tells ended-by-host apart", () => {
    expect(classifyGliffError(ERROR_SETUP)).toBe("retry");
    expect(classifyGliffError(ERROR_ENDED_BY_HOST)).toBe("ended-by-host");
  });

  it("does not guess about other codes", () => {
    for (const code of [0, 258, 1000, 65535]) {
      expect(classifyGliffError(code)).toBe("unknown");
    }
  });
});
