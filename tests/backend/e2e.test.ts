/**
 * End to end, minus the network and the remote host: the real frontend
 * player (`GliffSession`) with the real protocol modules, talking through a
 * socket adapter to the real backend relay (`WS /plugin-ws/gliff/session`),
 * whose exec channel is played by a fake gliff-server that answers with the
 * golden wire bytes from tests/fixtures/golden.ts.
 *
 * It checks the seams the per-worker tests stub out: the relay control
 * messages both sides speak, whole-frame alignment across odd stdout chunks,
 * the handshake order (Hello, then Pong before anything else), decode of a
 * real StreamConfig + keyframe, FrameAck after decoder output, and a single
 * Bye on disconnect.
 */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import express from "express";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import type {
  PluginHostSummary,
  PluginWebSocketConnection,
} from "@termix-ssh/plugin-sdk/backend";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate } from "../../src/backend/index.js";
import { BYE_FRAME } from "../../src/backend/frame-splitter.js";
import { FrameReader } from "../../src/shared/gliff/frame.js";
import {
  decodeClientFrame,
  encodeClientFrame,
  encodeServerFrame,
} from "../../src/shared/gliff/messages.js";
import {
  ChromaMode,
  Codec,
  SESSION_WS_PATH,
  VideoPipeline,
  type ClientMsg,
  type SessionState,
} from "../../src/shared/gliff/types.js";
import { protocol } from "../../src/frontend/protocol.js";
import {
  GliffSession,
  type SessionEvents,
  type SocketLike,
} from "../../src/frontend/player/session.js";
import { KEYFRAME, fakeWebCodecs, picture } from "../frontend/player/fakes.js";
import { CLIENT_GOLDEN, SERVER_GOLDEN, hex } from "../fixtures/golden.js";

const manifest = manifestJson as unknown as PluginManifest;

const HOST: PluginHostSummary = {
  id: 7,
  userId: "user-1",
  name: "desk",
  ip: "10.0.0.7",
  port: 22,
  username: "me",
  tags: null,
  folder: null,
  authType: "key",
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await tick();
}

/** The exec channel, played by gliff-server. */
class FakeGliffServer extends EventEmitter {
  stderr = new EventEmitter();
  writable = true;
  ended = false;
  private reader = new FrameReader();
  received: ClientMsg[] = [];
  rawReceived: Uint8Array[] = [];
  pause = vi.fn();
  resume = vi.fn();
  onClientMsg: (msg: ClientMsg) => void = () => {};

  write(chunk: Uint8Array): boolean {
    for (const frame of this.reader.push(chunk)) {
      this.rawReceived.push(Uint8Array.from(frame));
      const decoded = decodeClientFrame(frame);
      if (decoded.kind !== "msg") throw new Error(`bad client frame`);
      this.received.push(decoded.msg);
      this.onClientMsg(decoded.msg);
    }
    return true;
  }
  end(): void {
    this.ended = true;
    this.writable = false;
  }
  close(): void {}

  /** Writes bytes to stdout in deliberately awkward chunk sizes. */
  stdout(bytes: Uint8Array, chunk = 5): void {
    for (let i = 0; i < bytes.length; i += chunk) {
      this.emit("data", Buffer.from(bytes.subarray(i, i + chunk)));
    }
  }
}

/** The backend's ws socket, joined to the browser socket below. */
class BackendSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  peer!: BrowserSocket;
  pause = vi.fn();
  resume = vi.fn();
  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) return;
    const copy = typeof data === "string" ? data : Uint8Array.from(data).buffer;
    queueMicrotask(() => this.peer.onmessage?.({ data: copy }));
  }
  close(code?: number): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    queueMicrotask(() => this.peer.onclose?.({ code }));
  }
}

class BrowserSocket implements SocketLike {
  binaryType = "blob";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  controls: Array<Record<string, unknown>> = [];
  constructor(private readonly backend: BackendSocket) {}
  send(data: string | Uint8Array): void {
    if (typeof data === "string") this.controls.push(JSON.parse(data));
    const isBinary = typeof data !== "string";
    const bytes = Buffer.from(data as string | Uint8Array);
    queueMicrotask(() => this.backend.emit("message", bytes, isBinary));
  }
  close(code?: number): void {
    if (this.backend.readyState !== 1) return;
    this.backend.readyState = 3;
    queueMicrotask(() =>
      this.backend.emit("close", code ?? 1000, Buffer.alloc(0)),
    );
  }
}

async function setup() {
  const servers: FakeGliffServer[] = [];
  const commands: string[] = [];
  const exec = vi.fn(
    (
      command: string,
      _opts: unknown,
      cb: (error: Error | undefined, channel?: FakeGliffServer) => void,
    ) => {
      commands.push(command);
      const server = new FakeGliffServer();
      servers.push(server);
      queueMicrotask(() => cb(undefined, server));
    },
  );
  const mock = createMockCtx({
    pluginId: manifest.id,
    manifest,
    sandbox: true,
    capabilities: manifest.capabilities,
    router: () => express.Router(),
    permissions: ["gliff.use"],
    hosts: [HOST],
    sshClient: { exec },
    actor: "user-1",
  });
  await activate(mock.ctx);
  const route = mock.wsRoutes.find((r) => r.path === SESSION_WS_PATH);
  if (!route?.handler) throw new Error("session route not registered");
  const handler = route.handler;

  const openSocket = async (): Promise<SocketLike> => {
    const backend = new BackendSocket();
    const browser = new BrowserSocket(backend);
    backend.peer = browser;
    const conn = {
      userId: "user-1",
      socket: backend,
      request: {},
      clientIp: "127.0.0.1",
      requestOrigin: "https://termix.test",
      isDataUnlocked: () => true,
    } satisfies PluginWebSocketConnection;
    void handler(conn);
    setTimeout(() => browser.onopen?.({}), 0);
    return browser;
  };

  const codecs = fakeWebCodecs();
  const states: SessionState[] = [];
  const pictures: unknown[] = [];
  const cursorShapes: unknown[] = [];
  const events: SessionEvents = {
    state: (s) => states.push(s),
    stats: () => {},
    picture: (p) => pictures.push(p),
    streamConfig: () => {},
    cursorShape: (c) => cursorShapes.push(c),
    cursorPos: () => {},
    remoteClipboardOffer: () => {},
    remoteClipboardText: () => {},
    reconnecting: () => {},
  };
  const session = new GliffSession(
    { hostId: HOST.id, maxWidth: 1920, maxHeight: 1080 },
    { protocol, openSocket, webcodecs: codecs },
    events,
  );
  return { session, servers, commands, codecs, states, pictures, cursorShapes };
}

const KEYFRAME_FRAME = encodeServerFrame(
  {
    type: "VideoFrame",
    frameId: 1,
    ptsUs: 16_000,
    keyframe: true,
    damage: [],
    dataLen: KEYFRAME.length,
    auxLen: 0,
  },
  KEYFRAME,
);

describe("player ⇄ relay ⇄ gliff-server, with golden bytes", () => {
  it("encodes the golden Bye the relay knows", () => {
    expect(encodeClientFrame({ type: "Bye" })).toEqual(hex(CLIENT_GOLDEN.bye));
    expect(Uint8Array.from(BYE_FRAME)).toEqual(hex(CLIENT_GOLDEN.bye));
  });

  it("handshakes, decodes a keyframe, acks it and says Bye once", async () => {
    const t = await setup();
    t.session.connect();
    await settle();

    const server = t.servers[0]!;
    expect(t.commands).toEqual(["exec 'gliff-server' '--stdio'"]);
    // Hello is the first thing the server reads, with the caps we promise.
    expect(server.received[0]).toEqual({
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
    });
    expect(t.states.at(-1)?.phase).toBe("handshaking");

    // HelloAck + Ping, then StreamConfig and a keyframe, split mid-frame.
    server.stdout(
      Buffer.concat([
        hex(SERVER_GOLDEN.helloAck),
        hex(SERVER_GOLDEN.ping),
        hex(SERVER_GOLDEN.streamConfig),
        KEYFRAME_FRAME,
        hex(SERVER_GOLDEN.cursorShape),
      ]),
      7,
    );
    await settle();

    // The Pong (golden t=7 answered as [16, [7]]) is the first thing after Hello.
    expect(server.received[1]).toEqual({ type: "Pong", t: 7 });
    expect(server.rawReceived[1]).toEqual(hex("04000000 00000000 82 10 81 07"));
    // "streaming" starts with the first decoded picture, not before.
    expect(t.states.at(-1)?.phase).toBe("handshaking");

    const decoder = t.codecs.decoders.at(-1)!;
    expect(decoder.configured.at(-1)).toMatchObject({ codec: "avc1.42c01f" });
    expect(decoder.chunks).toHaveLength(1);
    expect(decoder.chunks[0]).toMatchObject({ type: "key" });
    expect(Uint8Array.from(decoder.chunks[0]!.data)).toEqual(KEYFRAME);
    expect(t.cursorShapes).toHaveLength(1);

    // The decoder outputs the picture: a FrameAck for frame 1 reaches the server.
    decoder.init.output(picture(decoder.chunks[0]!.timestamp));
    await settle();
    expect(t.pictures).toHaveLength(1);
    expect(t.states.at(-1)?.phase).toBe("streaming");
    expect(t.states.at(-1)?.stream).toMatchObject({
      width: 1920,
      height: 1080,
      chroma: ChromaMode.Single420,
      pipeline: VideoPipeline.Gpu,
    });
    expect(server.received).toContainEqual(
      expect.objectContaining({ type: "FrameAck", frameId: 1 }),
    );

    // Disconnect: exactly one Bye reaches the server, then stdin ends.
    t.session.disconnect();
    await settle();
    expect(server.received.filter((m) => m.type === "Bye")).toHaveLength(1);
    expect(server.ended).toBe(true);
    expect(t.states.at(-1)?.phase).toBe("ended");
  });

  it("reports a setup error from gliff-server as retryable", async () => {
    const t = await setup();
    t.session.connect();
    await settle();
    const server = t.servers[0]!;
    server.stdout(hex(SERVER_GOLDEN.errorSetup));
    await settle();
    const state = t.states.find((s) => s.error);
    expect(state?.error).toMatchObject({
      source: "gliff",
      code: 256,
      class: "retry",
    });
    t.session.disconnect();
    await settle();
  });
});
