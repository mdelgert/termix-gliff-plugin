import { describe, expect, it } from "vitest";
import { createClientSession } from "../../src/shared/gliff/handshake.js";
import {
  decodeClientFrame,
  encodeServerFrame,
} from "../../src/shared/gliff/messages.js";
import { buildFrame } from "../../src/shared/gliff/frame.js";
import { CborEncoder } from "../../src/shared/gliff/cbor.js";
import {
  ChromaMode,
  Codec,
  ERROR_ENDED_BY_HOST,
  ERROR_SETUP,
  FEATURE_LOCK_STATE,
  PROTOCOL_VERSION,
  type ServerMsg,
} from "../../src/shared/gliff/types.js";
import { SERVER_GOLDEN, hex, toHex } from "../fixtures/golden.js";

const helloAck: ServerMsg = {
  type: "HelloAck",
  version: PROTOCOL_VERSION,
  session: { headless: false, output: "DP-1" },
  outputs: [{ name: "DP-1", width: 1920, height: 1080, scaleMilli: 1000 }],
  features: [FEATURE_LOCK_STATE],
};
const streamConfig: ServerMsg = {
  type: "StreamConfig",
  codec: Codec.H264,
  chroma: ChromaMode.Single420,
  width: 1920,
  height: 1080,
  scaleMilli: 1000,
  extradata: new Uint8Array(0),
  viewWidth: 1920,
  viewHeight: 1080,
  fpsCap: 60,
};

const session = () => createClientSession({ maxWidth: 1920, maxHeight: 1080 });
const frame = (msg: ServerMsg, payload?: Uint8Array) =>
  encodeServerFrame(msg, payload);
const sent = (out: { send: Uint8Array[] }) =>
  out.send.map((f) => {
    const d = decodeClientFrame(f);
    return d.kind === "msg" ? d.msg : d;
  });

describe("createClientSession", () => {
  it("builds a Hello with H.264 and Single420 only", () => {
    const hello = decodeClientFrame(session().hello());
    expect(hello).toMatchObject({
      kind: "msg",
      msg: {
        type: "Hello",
        version: PROTOCOL_VERSION,
        keymap: "",
        caps: {
          codecs: [Codec.H264],
          maxWidth: 1920,
          maxHeight: 1080,
          chroma: [ChromaMode.Single420],
          features: [],
        },
      },
    });
  });

  it("produces the golden Hello bytes", () => {
    expect(toHex(session().hello())).toBe(
      "1100000000000000820083016085" + "81011907801904388102" + "80",
    );
  });

  it("passes a keymap and features through", () => {
    const s = createClientSession({
      maxWidth: 800,
      maxHeight: 600,
      keymap: "xkb",
      features: [FEATURE_LOCK_STATE],
    });
    expect(decodeClientFrame(s.hello())).toMatchObject({
      msg: { keymap: "xkb", caps: { features: [FEATURE_LOCK_STATE] } },
    });
  });

  it("is not ready until HelloAck, then reports ready", () => {
    const s = session();
    expect(s.ready).toBe(false);
    const out = s.receive(frame(helloAck));
    expect(s.ready).toBe(true);
    expect(out.send).toEqual([]);
    expect(out.events).toEqual([{ type: "ready", helloAck }]);
  });

  it("also takes the golden HelloAck bytes", () => {
    const s = session();
    const out = s.receive(hex(SERVER_GOLDEN.helloAck));
    expect(out.events[0]).toMatchObject({
      type: "ready",
      helloAck: { version: 1 },
    });
  });

  it("answers Ping with Pong carrying the same t", () => {
    const s = session();
    s.receive(frame(helloAck));
    const out = s.receive(frame({ type: "Ping", t: 424242 }));
    expect(sent(out)).toEqual([{ type: "Pong", t: 424242 }]);
    expect(out.events).toEqual([]);
  });

  it("runs the whole stream: Ping, StreamConfig, video, cursor, Pong", () => {
    const s = session();
    s.receive(frame(helloAck));
    expect(sent(s.receive(frame({ type: "Ping", t: 1 })))).toEqual([
      { type: "Pong", t: 1 },
    ]);

    expect(s.receive(frame(streamConfig)).events).toEqual([
      { type: "streamConfig", config: streamConfig },
    ]);

    const videoMsg = {
      type: "VideoFrame" as const,
      frameId: 1,
      ptsUs: 0,
      keyframe: true,
      damage: [],
      dataLen: 3,
      auxLen: 2,
    };
    const video = s.receive(frame(videoMsg, Uint8Array.of(1, 2, 3, 4, 5)));
    expect(video.events).toEqual([
      {
        type: "video",
        frame: videoMsg,
        data: Uint8Array.of(1, 2, 3),
        aux: Uint8Array.of(4, 5),
      },
    ]);

    const shapeMsg = {
      type: "CursorShape" as const,
      id: 1,
      width: 1,
      height: 1,
      hotX: 0,
      hotY: 0,
      argbLen: 4,
    };
    expect(
      s.receive(frame(shapeMsg, Uint8Array.of(9, 9, 9, 9))).events,
    ).toEqual([
      { type: "cursorShape", shape: shapeMsg, argb: Uint8Array.of(9, 9, 9, 9) },
    ]);

    const pos = {
      type: "CursorPos" as const,
      x: 1,
      y: 2,
      shapeId: 1,
      visible: true,
    };
    expect(s.receive(frame(pos)).events).toEqual([{ type: "cursorPos", pos }]);

    const pong = { type: "Pong" as const, t: 5, serverNowMs: 6 };
    expect(s.receive(frame(pong)).events).toEqual([{ type: "pong", pong }]);
  });

  it("gives an empty aux for a single-stream frame", () => {
    const s = session();
    s.receive(frame(helloAck));
    const out = s.receive(
      frame(
        {
          type: "VideoFrame",
          frameId: 1,
          ptsUs: 0,
          keyframe: false,
          damage: [],
          dataLen: 2,
          auxLen: 0,
        },
        Uint8Array.of(1, 2),
      ),
    );
    expect(out.events[0]).toMatchObject({
      type: "video",
      aux: new Uint8Array(0),
    });
  });

  it("hands clipboard messages over as generic messages", () => {
    const s = session();
    s.receive(frame(helloAck));
    const msg: ServerMsg = {
      type: "ClipboardData",
      id: 1,
      offset: 0,
      dataLen: 2,
      done: true,
    };
    const out = s.receive(frame(msg, Uint8Array.of(7, 8)));
    expect(out.events).toEqual([
      { type: "message", frame: { msg, payload: Uint8Array.of(7, 8) } },
    ]);
  });

  it("skips unknown variants silently, before and after HelloAck", () => {
    const s = session();
    const unknown = buildFrame(
      new CborEncoder().array(2).uint(99).array(0).finish(),
      Uint8Array.of(1),
    );
    expect(s.receive(unknown)).toEqual({ send: [], events: [] });
    s.receive(frame(helloAck));
    expect(s.receive(unknown)).toEqual({ send: [], events: [] });
    expect(s.ready).toBe(true);
  });

  describe("errors", () => {
    it("reports a fatal gliff Error before HelloAck", () => {
      const s = session();
      const out = s.receive(
        frame({
          type: "Error",
          code: 1,
          message: "Client version is too old",
          version: 2,
        }),
      );
      expect(out.events).toEqual([
        {
          type: "gliffError",
          code: 1,
          class: "fatal",
          message: "Client version is too old",
        },
      ]);
      expect(s.ready).toBe(false);
    });

    it("reports retryable and ended-by-host errors after HelloAck", () => {
      for (const [code, cls] of [
        [ERROR_SETUP, "retry"],
        [ERROR_ENDED_BY_HOST, "ended-by-host"],
        [999, "unknown"],
      ] as const) {
        const s = session();
        s.receive(frame(helloAck));
        const out = s.receive(frame({ type: "Error", code, message: "m" }));
        expect(out.events).toEqual([
          { type: "gliffError", code, class: cls, message: "m" },
        ]);
      }
    });

    it("ignores frames after an Error", () => {
      const s = session();
      s.receive(frame({ type: "Error", code: 256, message: "m" }));
      expect(s.receive(frame(helloAck))).toEqual({ send: [], events: [] });
      expect(s.ready).toBe(false);
    });

    it("rejects anything but HelloAck or Error before HelloAck", () => {
      for (const msg of [streamConfig, { type: "Ping", t: 1 } as ServerMsg]) {
        const s = session();
        const out = s.receive(frame(msg));
        expect(out.send).toEqual([]);
        expect(out.events).toMatchObject([
          { type: "protocolError", message: /expected HelloAck/ },
        ]);
        expect(s.ready).toBe(false);
      }
    });

    it("rejects a HelloAck for another protocol version", () => {
      const s = session();
      const out = s.receive(frame({ ...helloAck, version: 2 } as ServerMsg));
      expect(out.events).toMatchObject([
        { type: "protocolError", message: /version 2/ },
      ]);
      expect(s.ready).toBe(false);
    });

    it("rejects a second HelloAck", () => {
      const s = session();
      s.receive(frame(helloAck));
      expect(s.receive(frame(helloAck)).events).toMatchObject([
        { type: "protocolError" },
      ]);
    });

    it("rejects a StreamConfig the client did not offer", () => {
      const s = session();
      s.receive(frame(helloAck));
      for (const bad of [
        { ...streamConfig, codec: Codec.H265 },
        { ...streamConfig, chroma: ChromaMode.Dual420 },
      ] as ServerMsg[]) {
        const t = createClientSession({ maxWidth: 1, maxHeight: 1 });
        t.receive(frame(helloAck));
        expect(t.receive(frame(bad)).events).toMatchObject([
          { type: "protocolError", message: /did not offer/ },
        ]);
      }
    });

    it("reports an undecodable known message as a protocol error and then stops", () => {
      const s = session();
      s.receive(frame(helloAck));
      const bad = buildFrame(
        new CborEncoder().array(2).uint(8).array(0).finish(),
      );
      const out = s.receive(bad);
      expect(out.events).toMatchObject([
        { type: "protocolError", message: /missing field/ },
      ]);
      expect(s.receive(frame({ type: "Ping", t: 1 }))).toEqual({
        send: [],
        events: [],
      });
    });

    it("reports malformed framing as a protocol error", () => {
      const s = session();
      expect(s.receive(new Uint8Array(4)).events).toMatchObject([
        { type: "protocolError" },
      ]);
    });
  });
});
