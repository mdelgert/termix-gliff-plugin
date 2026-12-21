import { describe, expect, it } from "vitest";
import {
  Axis,
  ChromaMode,
  Codec,
  ERROR_ENDED_BY_HOST,
  ERROR_SETUP,
  ERROR_VERSION,
  FEATURE_LOCK_STATE,
  VideoPipeline,
  type ClientMsg,
  type ClientSessionEvent,
  type ClientSessionLike,
  type GliffErrorClass,
  type GliffSessionOptions,
  type SessionState,
} from "../../../src/shared/gliff/types";
import type { ProtocolApi } from "../../../src/frontend/protocol";
import {
  GliffSession,
  type SessionDeps,
  type SessionEvents,
} from "../../../src/frontend/player/session";
import { MAX_RECONNECT_ATTEMPTS } from "../../../src/frontend/player/backoff";
import { DELTA, KEYFRAME, FakeSocket, fakeWebCodecs, picture } from "./fakes";
import { isDualPicture } from "../../../src/frontend/player/dual420";

// -- a stand-in for the protocol worker's modules ---------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Script {
  events?: ClientSessionEvent[];
  send?: ClientMsg[];
}

/** Scripts by id: a script holds Uint8Arrays, which JSON would mangle. */
const scripts: Script[] = [];

/** A server "frame" for the fake client: the events it should produce. */
const frame = (script: Script) => {
  scripts.push(script);
  return enc.encode(String(scripts.length - 1));
};

function classify(code: number): GliffErrorClass {
  if (code >= 1 && code <= 255) return "fatal";
  if (code === ERROR_SETUP) return "retry";
  if (code === ERROR_ENDED_BY_HOST) return "ended-by-host";
  return "unknown";
}

const protocol: ProtocolApi = {
  classifyGliffError: classify,
  encodeClientFrame: (msg, payload) =>
    enc.encode(JSON.stringify({ msg, payload: payload ? payload.length : 0 })),
  createClientSession: (options) => {
    const client: ClientSessionLike & { options: typeof options } = {
      options,
      ready: false,
      hello: () => enc.encode(JSON.stringify({ hello: options })),
      receive(bytes) {
        const script = scripts[Number(dec.decode(bytes))];
        for (const e of script.events ?? []) {
          if (e.type === "ready") (client as { ready: boolean }).ready = true;
        }
        return {
          events: script.events ?? [],
          send: (script.send ?? []).map((m) => protocol.encodeClientFrame(m)),
        };
      },
    };
    return client;
  },
};

// -- harness -----------------------------------------------------------------

const settle = () => new Promise((r) => setTimeout(r, 0));

const STREAM = {
  type: "streamConfig",
  config: {
    type: "StreamConfig",
    codec: Codec.H264,
    chroma: ChromaMode.Single420,
    pipeline: VideoPipeline.Gpu,
    width: 1920,
    height: 1080,
    scaleMilli: 1000,
    extradata: new Uint8Array(),
    viewWidth: 1920,
    viewHeight: 1080,
    fpsCap: 60,
  },
} as const satisfies ClientSessionEvent;

const READY = (features: string[] = []): ClientSessionEvent => ({
  type: "ready",
  helloAck: {
    type: "HelloAck",
    version: 1,
    session: { headless: false, output: "DP-1" },
    outputs: [],
    features,
  },
});

const VIDEO = (frameId: number, keyframe: boolean): ClientSessionEvent => ({
  type: "video",
  frame: {
    type: "VideoFrame",
    frameId,
    ptsUs: frameId * 16_000,
    keyframe,
    damage: [],
    dataLen: 10,
    auxLen: 0,
  },
  data: keyframe ? KEYFRAME : DELTA,
  aux: new Uint8Array(),
});

function harness(
  overrides: Partial<SessionDeps> = {},
  extra: {
    hostId?: number;
    options?: GliffSessionOptions;
    dual420?: boolean;
    keymap?: string;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const codecs = fakeWebCodecs();
  const states: SessionState[] = [];
  const log: Record<string, unknown[]> = {};
  const push = (k: string, v: unknown) => (log[k] ??= []).push(v);
  const timeouts: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const intervals: Array<() => void> = [];
  let clock = 1000;

  const events: SessionEvents = {
    state: (s) => states.push(s),
    stats: (s) => push("stats", s),
    picture: (p) => push("picture", p),
    streamConfig: (g) => push("streamConfig", g),
    cursorShape: (c) => push("cursorShape", c),
    cursorPos: (c) => push("cursorPos", c),
    remoteClipboardOffer: (a) => push("offer", a),
    remoteClipboardText: (t) => push("text", t),
    reconnecting: (r) => push("reconnecting", r),
  };
  const deps: SessionDeps = {
    protocol,
    openSocket: async () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    webcodecs: codecs,
    now: () => clock,
    random: () => 0.5,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timeouts.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    setInterval: (fn) => {
      intervals.push(fn);
      return fn;
    },
    clearInterval: (h) => {
      const i = intervals.indexOf(h as () => void);
      if (i >= 0) intervals.splice(i, 1);
    },
    ...overrides,
  };
  const session = new GliffSession(
    {
      hostId: extra.hostId ?? 7,
      ...(extra.options ? { options: extra.options } : {}),
      ...(extra.dual420 !== undefined ? { dual420: extra.dual420 } : {}),
      ...(extra.keymap !== undefined ? { keymap: extra.keymap } : {}),
      maxWidth: 3840,
      maxHeight: 2160,
    },
    deps,
    events,
  );

  /** Binary client messages sent on a socket, decoded. */
  const sentMsgs = (s: FakeSocket) =>
    s.sent
      .filter((x): x is Uint8Array => typeof x !== "string")
      .map(
        (b) =>
          JSON.parse(dec.decode(b)) as { msg?: ClientMsg; hello?: unknown },
      );
  const sentTypes = (s: FakeSocket) =>
    sentMsgs(s).map((m) => (m.msg ? m.msg.type : "hello"));

  /** connect -> open -> relaying: handshake begun. */
  const toRelaying = async (index = 0) => {
    if (index === 0) session.connect();
    await settle();
    const s = sockets[index];
    s.open();
    s.control({ type: "status", phase: "connecting" });
    s.control({ type: "status", phase: "starting" });
    s.control({ type: "status", phase: "relaying" });
    return s;
  };
  /** Through HelloAck, StreamConfig and the first decoded picture. */
  const toStreaming = async (features: string[] = [], index = 0) => {
    const s = await toRelaying(index);
    s.binary(frame({ events: [READY(features), STREAM] }));
    s.binary(frame({ events: [VIDEO(1, true)] }));
    await settle();
    codecs.decoders.at(-1)!.init.output(picture(1));
    return s;
  };

  return {
    session,
    sockets,
    codecs,
    states,
    log,
    timeouts,
    intervals,
    sentMsgs,
    sentTypes,
    toRelaying,
    toStreaming,
    advance: (ms: number) => (clock += ms),
    last: () => states.at(-1)!,
  };
}

// -- tests -------------------------------------------------------------------

describe("handshake and streaming", () => {
  it("opens the relay, handshakes, decodes and acks", async () => {
    const h = harness();
    h.session.connect();
    await settle();
    const s = h.sockets[0];
    expect(s.binaryType).toBe("arraybuffer");
    s.open();
    expect(s.controls).toEqual([{ type: "open", v: 1, hostId: 7 }]);
    s.control({ type: "status", phase: "connecting" });
    expect(h.last().phase).toBe("connecting");
    s.control({ type: "status", phase: "starting" });
    expect(h.last().phase).toBe("starting");
    s.control({ type: "status", phase: "relaying" });
    expect(h.last().phase).toBe("handshaking");
    expect(h.sentTypes(s)).toEqual(["hello"]);
    expect(h.sentMsgs(s)[0].hello).toEqual({
      maxWidth: 3840,
      maxHeight: 2160,
      keymap: "",
      features: [],
      chroma: [ChromaMode.Single420],
    });

    s.binary(frame({ events: [READY(), STREAM] }));
    expect(h.log.streamConfig).toEqual([
      {
        width: 1920,
        height: 1080,
        scaleMilli: 1000,
        viewWidth: 1920,
        viewHeight: 1080,
      },
    ]);
    s.binary(frame({ events: [VIDEO(1, true)] }));
    await settle();
    const decoder = h.codecs.decoders[0];
    expect(decoder.chunks[0]).toMatchObject({ type: "key", timestamp: 1 });
    expect(h.last().phase).toBe("handshaking");
    decoder.init.output(picture(1));
    expect(h.last()).toEqual({
      phase: "streaming",
      stream: {
        width: 1920,
        height: 1080,
        scaleMilli: 1000,
        chroma: ChromaMode.Single420,
        pipeline: VideoPipeline.Gpu,
      },
    });
    expect(h.log.picture).toHaveLength(1);
    expect(h.sentMsgs(s).at(-1)!.msg).toMatchObject({
      type: "FrameAck",
      frameId: 1,
    });
  });

  it("sends what the protocol asked for (Pong) and passes the open options", async () => {
    const options = { lowBandwidth: true };
    const h = harness({}, { hostId: 3, options });
    h.session.connect();
    await settle();
    const s = h.sockets[0];
    s.open();
    expect(s.controls[0]).toEqual({ type: "open", v: 1, hostId: 3, options });
    s.control({ type: "status", phase: "relaying" });
    s.binary(frame({ send: [{ type: "Pong", t: 5 }] }));
    expect(h.sentMsgs(s).at(-1)!.msg).toEqual({ type: "Pong", t: 5 });
  });

  it("acks a video frame that arrives before StreamConfig", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), VIDEO(4, true)] }));
    expect(h.sentMsgs(s).at(-1)!.msg).toMatchObject({
      type: "FrameAck",
      frameId: 4,
    });
  });

  it("asks for a keyframe when deltas arrive first", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), STREAM, VIDEO(1, false)] }));
    const types = h.sentTypes(s);
    expect(types).toContain("RequestKeyframe");
    expect(
      h
        .sentMsgs(s)
        .some((m) => m.msg?.type === "FrameAck" && m.msg.frameId === 1),
    ).toBe(true);
  });

  it("ends with a decoder error when WebCodecs cannot take the config", async () => {
    const h = harness({ webcodecs: fakeWebCodecs({ supported: false }) });
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), STREAM, VIDEO(1, true)] }));
    await settle();
    expect(h.last()).toEqual({
      phase: "error",
      error: { source: "decoder", message: "avc1.42c01f" },
    });
    expect(h.timeouts).toHaveLength(0);
    expect(h.sentTypes(s)).toContain("Bye");
    expect(s.controls.at(-1)).toEqual({ type: "close" });
  });

  it("refuses a stream that is not H.264 4:2:0", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(
      frame({
        events: [
          READY(),
          {
            ...STREAM,
            config: { ...STREAM.config, chroma: ChromaMode.Dual420 },
          },
        ],
      }),
    );
    expect(h.last().error?.source).toBe("decoder");
    expect(h.timeouts).toHaveLength(0);
  });

  it("shows the no-WebCodecs error without opening a socket", async () => {
    const h = harness({ webcodecs: null });
    h.session.connect();
    await settle();
    expect(h.sockets).toHaveLength(0);
    expect(h.last()).toEqual({
      phase: "error",
      error: { source: "decoder", message: "WebCodecs" },
    });
  });

  it("errors, without retry, when there is no socket", async () => {
    const h = harness({ openSocket: async () => null });
    h.session.connect();
    await settle();
    expect(h.last().phase).toBe("error");
    expect(h.timeouts).toHaveLength(0);
  });

  it("decodes cursor shapes and forwards positions", async () => {
    const h = harness();
    const s = await h.toRelaying();
    const shape = (len: number): ClientSessionEvent => ({
      type: "cursorShape",
      shape: {
        type: "CursorShape",
        id: 3,
        width: 2,
        height: 1,
        hotX: 0,
        hotY: 0,
        argbLen: len,
      },
      argb: new Uint8Array(len).fill(255),
    });
    s.binary(
      frame({
        events: [
          READY(),
          shape(8),
          shape(7),
          {
            type: "cursorPos",
            pos: { type: "CursorPos", x: 1, y: 2, shapeId: 3, visible: true },
          },
        ],
      }),
    );
    expect(h.log.cursorShape).toHaveLength(1);
    expect(h.log.cursorPos).toEqual([
      { type: "CursorPos", x: 1, y: 2, shapeId: 3, visible: true },
    ]);
  });
});

describe("errors and reconnect", () => {
  it("never reconnects after a fatal gliff error", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(
      frame({
        events: [
          {
            type: "gliffError",
            code: ERROR_VERSION,
            class: "fatal",
            message: "v2 only",
          },
        ],
      }),
    );
    expect(h.last()).toEqual({
      phase: "error",
      error: {
        source: "gliff",
        code: ERROR_VERSION,
        class: "fatal",
        message: "v2 only",
      },
    });
    expect(h.timeouts).toHaveLength(0);
    expect(s.closed).toBe(1000);
  });

  it("never reconnects after the remote ended the session (257)", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(
      frame({
        events: [
          {
            type: "gliffError",
            code: ERROR_ENDED_BY_HOST,
            class: "ended-by-host",
            message: "bye",
          },
        ],
      }),
    );
    expect(h.last().error).toMatchObject({ code: ERROR_ENDED_BY_HOST });
    expect(h.timeouts).toHaveLength(0);
  });

  it("reconnects after ERROR_SETUP (256), with backoff, on a fresh socket", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(
      frame({
        events: [
          {
            type: "gliffError",
            code: ERROR_SETUP,
            class: "retry",
            message: "no Hyprland",
          },
        ],
      }),
    );
    expect(h.last().phase).toBe("reconnecting");
    expect(h.last().error).toMatchObject({ code: ERROR_SETUP });
    expect(h.log.reconnecting.at(-1)).toEqual({ attempt: 1, delayMs: 1000 });
    expect(h.timeouts.map((t) => t.ms)).toEqual([1000]);
    h.timeouts[0].fn();
    await settle();
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[1].binaryType).toBe("arraybuffer");
  });

  it("shows host key messages as the relay sent them and does not retry", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.control({
      type: "error",
      code: "host_key_changed",
      message: "The host key for desk changed.",
    });
    s.drop();
    expect(h.last()).toEqual({
      phase: "error",
      error: {
        source: "relay",
        code: "host_key_changed",
        message: "The host key for desk changed.",
      },
    });
    expect(h.timeouts).toHaveLength(0);
  });

  it("does not retry server_missing, forbidden or host_not_found", async () => {
    for (const code of [
      "server_missing",
      "forbidden",
      "host_not_found",
    ] as const) {
      const h = harness();
      const s = await h.toRelaying();
      s.control({ type: "error", code, message: "m" });
      s.drop();
      expect(h.last().phase).toBe("error");
      expect(h.timeouts).toHaveLength(0);
    }
  });

  it("retries server_exited and a silent socket drop, then gives up", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.control({ type: "error", code: "server_exited", message: "gone" });
    s.drop();
    expect(h.last().phase).toBe("reconnecting");

    // Drops with no word from the relay keep retrying until the cap.
    let socket = s;
    for (let attempt = 2; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
      h.timeouts.at(-1)!.fn();
      await settle();
      socket = h.sockets.at(-1)!;
      socket.open();
      socket.drop();
      expect(h.last().phase).toBe("reconnecting");
    }
    expect(h.log.reconnecting.filter(Boolean)).toHaveLength(
      MAX_RECONNECT_ATTEMPTS,
    );
    h.timeouts.at(-1)!.fn();
    await settle();
    h.sockets.at(-1)!.drop();
    expect(h.last().phase).toBe("error");
    expect(h.log.reconnecting.at(-1)).toBeNull();
  });

  it("resets the attempt count once the stream plays", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.drop();
    expect(h.log.reconnecting.at(-1)).toEqual({ attempt: 1, delayMs: 1000 });
    h.timeouts[0].fn();
    await settle();
    await h.toStreaming([], 1);
    expect(h.last().phase).toBe("streaming");
    h.sockets[1].drop();
    expect(h.log.reconnecting.at(-1)).toEqual({ attempt: 1, delayMs: 1000 });
  });

  it("treats a clean end from the relay as ended, not a drop", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.control({ type: "end", reason: "server_exited", exitCode: 0 });
    s.drop();
    expect(h.last().phase).toBe("ended");
    expect(h.timeouts).toHaveLength(0);
  });

  it("fails on a protocol error with bad_frame and says Bye", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(
      frame({ events: [{ type: "protocolError", message: "garbled" }] }),
    );
    expect(h.last().error).toEqual({
      source: "relay",
      code: "bad_frame",
      message: "garbled",
    });
    expect(h.sentTypes(s)).toContain("Bye");
    expect(h.timeouts).toHaveLength(0);
  });

  it("fails on a frame the protocol module throws on", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(enc.encode("99999")); // the fake protocol throws on an unknown frame
    expect(h.last().error).toMatchObject({
      source: "relay",
      code: "bad_frame",
    });
  });

  it("disconnect() says Bye, closes cleanly and never reconnects", async () => {
    const h = harness();
    const s = await h.toStreaming();
    h.session.disconnect();
    expect(h.sentTypes(s).at(-1)).toBe("Bye");
    expect(s.controls.at(-1)).toEqual({ type: "close" });
    expect(s.closed).toBe(1000);
    expect(h.last().phase).toBe("ended");
    s.drop();
    expect(h.timeouts).toHaveLength(0);
  });

  it("disconnect() cancels a pending reconnect", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.drop();
    expect(h.timeouts).toHaveLength(1);
    h.session.disconnect();
    expect(h.timeouts[0].cleared).toBe(true);
    expect(h.last().phase).toBe("ended");
  });

  it("closes a socket that finished opening after disconnect()", async () => {
    const h = harness();
    h.session.connect();
    h.session.disconnect();
    await settle();
    expect(h.sockets[0].closed).toBe(1000);
  });
});

describe("input", () => {
  it("drops input until the handshake is done", async () => {
    const h = harness();
    const s = await h.toRelaying();
    h.session.key(30, true);
    h.session.motion(1, 2);
    expect(h.sentTypes(s)).toEqual(["hello"]);
  });

  it("encodes keys, pointer, buttons and wheel", async () => {
    const h = harness();
    const s = await h.toStreaming();
    h.session.key(30, true);
    h.session.key(30, false);
    h.session.motion(10.5, 20);
    h.session.button(0x110, true);
    h.session.axis(Axis.Vertical, 45, 3, false);
    h.session.axis(Axis.Vertical, 0, undefined, true);
    expect(
      h
        .sentMsgs(s)
        .slice(-6)
        .map((m) => m.msg),
    ).toEqual([
      { type: "Key", keycode: 30, pressed: true },
      { type: "Key", keycode: 30, pressed: false },
      { type: "PointerMotion", x: 10.5, y: 20 },
      { type: "PointerButton", button: 0x110, pressed: true },
      {
        type: "PointerAxis",
        axis: Axis.Vertical,
        value: 45,
        discrete: 3,
        stop: false,
      },
      { type: "PointerAxis", axis: Axis.Vertical, value: 0, stop: true },
    ]);
  });

  it("sends Locks only to a server that lists lock-state", async () => {
    const a = harness();
    const sa = await a.toStreaming();
    a.session.locks(true, false);
    expect(a.sentTypes(sa)).not.toContain("Locks");

    const b = harness();
    const sb = await b.toStreaming([FEATURE_LOCK_STATE]);
    expect(b.session.wantsLocks).toBe(true);
    b.session.locks(true, false);
    expect(b.sentMsgs(sb).at(-1)!.msg).toEqual({
      type: "Locks",
      caps: true,
      num: false,
    });
  });

  it("sends Resize once per size, gated like gliff's client", async () => {
    const h = harness();
    const s = await h.toRelaying();
    h.session.requestResize({ width: 1600, height: 900, scale: 1 });
    expect(h.sentTypes(s)).not.toContain("Resize"); // no StreamConfig yet
    s.binary(frame({ events: [READY(), STREAM] }));
    expect(h.sentMsgs(s).at(-1)!.msg).toEqual({
      type: "Resize",
      width: 1600,
      height: 900,
      scale: 1,
    });
    h.session.requestResize({ width: 1600, height: 900, scale: 1 });
    h.session.requestResize({ width: 1600, height: 900, scale: 1 });
    expect(h.sentTypes(s).filter((t) => t === "Resize")).toHaveLength(1);
    h.session.requestResize({ width: 1280, height: 720, scale: 1 });
    expect(h.sentTypes(s).filter((t) => t === "Resize")).toHaveLength(2);
    // Same size as the server's view: nothing to ask.
    h.session.requestResize({ width: 1920, height: 1080, scale: 1 });
    expect(h.sentTypes(s).filter((t) => t === "Resize")).toHaveLength(2);
  });
});

describe("stats and ping", () => {
  it("pings every other second and reports fps, Mbit/s and RTT", async () => {
    const h = harness();
    const s = await h.toStreaming();
    const tick = h.intervals[0];
    h.advance(1000);
    tick();
    expect(h.sentTypes(s)).not.toContain("Ping");
    h.advance(1000);
    tick();
    const ping = h.sentMsgs(s).at(-1)!.msg as { type: string; t: number };
    expect(ping.type).toBe("Ping");
    h.advance(30);
    s.binary(
      frame({
        events: [
          { type: "pong", pong: { type: "Pong", t: ping.t, serverNowMs: 0 } },
        ],
      }),
    );
    h.advance(970);
    tick();
    const stats = h.log.stats.at(-1) as {
      rttMs: number;
      width: number;
      pipeline: number;
    };
    expect(stats.rttMs).toBe(30);
    expect(stats.width).toBe(1920);
    expect(stats.pipeline).toBe(VideoPipeline.Gpu);
  });

  it("stops the timer when the session ends", async () => {
    const h = harness();
    await h.toStreaming();
    expect(h.intervals).toHaveLength(1);
    h.session.disconnect();
    expect(h.intervals).toHaveLength(0);
  });
});

describe("clipboard through the session", () => {
  it("offers only when enabled and serves a request, aborting otherwise", async () => {
    const h = harness();
    const s = await h.toStreaming();
    h.session.offerClipboard("nope");
    expect(h.sentTypes(s)).not.toContain("ClipboardOffer");

    h.session.setClipboardEnabled(true);
    h.session.offerClipboard("hi");
    expect(h.sentMsgs(s).at(-1)!.msg).toMatchObject({
      type: "ClipboardOffer",
      serial: 1,
    });
    s.binary(
      frame({
        events: [
          {
            type: "message",
            frame: {
              msg: {
                type: "ClipboardRequest",
                id: 2,
                serial: 1,
                item: { kind: "mime", mime: "text/plain" },
              },
              payload: new Uint8Array(),
            },
          },
        ],
      }),
    );
    expect(h.sentMsgs(s).at(-1)).toEqual({
      msg: { type: "ClipboardData", id: 2, offset: 0, dataLen: 2, done: true },
      payload: 2,
    });

    h.session.setClipboardEnabled(false);
    s.binary(
      frame({
        events: [
          {
            type: "message",
            frame: {
              msg: {
                type: "ClipboardRequest",
                id: 3,
                serial: 1,
                item: { kind: "mime", mime: "text/plain" },
              },
              payload: new Uint8Array(),
            },
          },
        ],
      }),
    );
    expect(h.sentMsgs(s).at(-1)!.msg).toEqual({
      type: "ClipboardAbort",
      id: 3,
    });
  });
});

describe("Dual420 (4:4:4)", () => {
  const DUAL_STREAM = {
    type: "streamConfig",
    config: { ...STREAM.config, chroma: ChromaMode.Dual420 },
  } as const satisfies ClientSessionEvent;
  const DUAL_VIDEO = (frameId: number, aux: boolean): ClientSessionEvent => ({
    type: "video",
    frame: {
      type: "VideoFrame",
      frameId,
      ptsUs: frameId * 16_000,
      keyframe: true,
      damage: [],
      dataLen: KEYFRAME.length,
      auxLen: aux ? KEYFRAME.length : 0,
    },
    data: KEYFRAME,
    aux: aux ? KEYFRAME.slice() : new Uint8Array(),
  });
  const hello = (h: ReturnType<typeof harness>, s: FakeSocket) =>
    h.sentMsgs(s)[0].hello as { chroma: number[]; keymap: string };

  it("asks for 4:2:0 only unless the page can show 4:4:4", async () => {
    const h = harness();
    const s = await h.toRelaying();
    expect(hello(h, s).chroma).toEqual([ChromaMode.Single420]);
    expect(h.session.dual420Allowed).toBe(false);
  });

  it("advertises Dual420 first, and sends the chosen keymap", async () => {
    const h = harness({}, { dual420: true, keymap: "xkb_keymap {};" });
    const s = await h.toRelaying();
    expect(hello(h, s)).toMatchObject({
      chroma: [ChromaMode.Dual420, ChromaMode.Single420],
      keymap: "xkb_keymap {};",
    });
  });

  it("refuses a Dual420 stream it did not ask for", async () => {
    const h = harness();
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), DUAL_STREAM] }));
    await settle();
    expect(h.last().phase).toBe("error");
  });

  it("decodes both halves and shows them as one picture, acking once", async () => {
    const h = harness({}, { dual420: true });
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), DUAL_STREAM] }));
    expect(h.log.streamConfig).toHaveLength(1);
    s.binary(frame({ events: [DUAL_VIDEO(1, true)] }));
    await settle();
    expect(h.codecs.decoders).toHaveLength(2);
    for (const d of h.codecs.decoders) {
      expect(d.chunks.map((c) => c.timestamp)).toEqual([1]);
    }
    const [first, second] = h.codecs.decoders;
    first!.init.output(picture(1));
    expect(h.log.picture ?? []).toHaveLength(0);
    second!.init.output(picture(1));
    await settle();
    expect(h.log.picture).toHaveLength(1);
    expect(isDualPicture(h.log.picture![0])).toBe(true);
    expect(h.last().phase).toBe("streaming");
    const acks = h.sentMsgs(s).filter((m) => m.msg?.type === "FrameAck");
    expect(acks).toHaveLength(1);
  });

  it("shows the main picture alone for a frame sent without aux", async () => {
    const h = harness({}, { dual420: true });
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), DUAL_STREAM] }));
    s.binary(frame({ events: [DUAL_VIDEO(1, false)] }));
    await settle();
    // Only the main decoder had anything to decode.
    const busy = h.codecs.decoders.filter((d) => d.chunks.length > 0);
    expect(busy).toHaveLength(1);
    const main = picture(1);
    busy[0]!.init.output(main);
    expect(h.log.picture).toEqual([main]);
  });

  it("goes back to 4:2:0 for a plain StreamConfig, closing the aux decoder", async () => {
    const h = harness({}, { dual420: true });
    const s = await h.toRelaying();
    s.binary(frame({ events: [READY(), DUAL_STREAM] }));
    s.binary(frame({ events: [DUAL_VIDEO(1, true)] }));
    await settle();
    expect(h.codecs.decoders).toHaveLength(2);
    s.binary(frame({ events: [STREAM, VIDEO(2, true)] }));
    await settle();
    // Only one decoder is left open, and it gets the new frame.
    const open = h.codecs.decoders.filter((d) => d.state !== "closed");
    expect(open).toHaveLength(1);
    expect(open[0]!.chunks.map((c) => c.timestamp)).toContain(2);
    const live = h.codecs.decoders.find((d) =>
      d.chunks.some((c) => c.timestamp === 2),
    )!;
    const p = picture(2);
    live.init.output(p);
    expect(h.log.picture).toEqual([p]);
  });

  it("reconnects asking for 4:2:0 when 4:4:4 cannot be shown", async () => {
    const h = harness({}, { dual420: true });
    const s = await h.toStreaming();
    h.session.fallBackToSingle420();
    expect(h.session.dual420Allowed).toBe(false);
    expect(h.sentTypes(s)).toContain("Bye");
    expect(s.controls.at(-1)).toEqual({ type: "close" });
    await settle();
    expect(h.sockets).toHaveLength(2);
    const next = await h.toRelaying(1);
    expect(hello(h, next).chroma).toEqual([ChromaMode.Single420]);
    // Only once.
    h.session.fallBackToSingle420();
    await settle();
    expect(h.sockets).toHaveLength(2);
  });
});
