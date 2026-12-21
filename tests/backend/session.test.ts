import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import {
  createMockCtx,
  type MockPluginContext,
} from "@termix-ssh/plugin-sdk/testing";
import type {
  PluginHostSummary,
  PluginSshConnection,
  PluginWebSocketConnection,
  PluginWebSocketHandler,
} from "@termix-ssh/plugin-sdk/backend";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate } from "../../src/backend/index.js";
import { BYE_FRAME } from "../../src/backend/frame-splitter.js";
import { OPEN_TIMEOUT_MS } from "../../src/backend/session.js";
import {
  RELAY_HIGH_WATER,
  RELAY_STDERR_CAP,
  SESSION_WS_PATH,
  type RelayServerControl,
} from "../../src/shared/gliff/types.js";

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
const UNKNOWN_HOST = 999;

function makeFrame(body: number, payload: number, fill = 0xab): Buffer {
  const frame = Buffer.alloc(8 + body + payload, fill);
  frame.writeUInt32LE(body, 0);
  frame.writeUInt32LE(payload, 4);
  return frame;
}

/** Stands in for core's plugin-side `ws` socket. */
class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Array<string | Buffer> = [];
  closed: number | undefined;
  pause = vi.fn();
  resume = vi.fn();

  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) throw new Error("send after close");
    this.sent.push(typeof data === "string" ? data : Buffer.from(data));
  }

  close(code?: number): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.closed = code;
  }

  /** Control messages the backend sent, parsed. */
  controls(): RelayServerControl[] {
    return this.sent
      .filter((m): m is string => typeof m === "string")
      .map((m) => JSON.parse(m) as RelayServerControl);
  }

  binaries(): Buffer[] {
    return this.sent.filter((m): m is Buffer => typeof m !== "string");
  }

  last(): RelayServerControl | undefined {
    return this.controls().at(-1);
  }

  text(msg: unknown): void {
    this.emit(
      "message",
      Buffer.from(typeof msg === "string" ? msg : JSON.stringify(msg)),
      false,
    );
  }

  binary(bytes: Uint8Array): void {
    this.emit("message", Buffer.from(bytes), true);
  }

  /** The browser (or core, with 1008) closes the socket. */
  drop(code = 1001): void {
    this.readyState = 3;
    this.emit("close", code, Buffer.alloc(0));
  }
}

/** Stands in for the ssh2 exec channel core hands the plugin process. */
class FakeChannel extends EventEmitter {
  stderr = new EventEmitter();
  writable = true;
  written: Buffer[] = [];
  writeReturns = true;
  ended = false;
  closeCalls = 0;
  pause = vi.fn();
  resume = vi.fn();

  write(chunk: Uint8Array): boolean {
    this.written.push(Buffer.from(chunk));
    return this.writeReturns;
  }

  end(): void {
    this.ended = true;
    this.writable = false;
  }

  close(): void {
    this.closeCalls += 1;
  }

  /** gliff-server writes to stdout. */
  out(bytes: Uint8Array): void {
    this.emit("data", Buffer.from(bytes));
  }

  /** gliff-server exits. */
  exit(code: number | null): void {
    this.emit("exit", code);
    this.emit("close", code);
  }
}

interface Harness {
  mock: MockPluginContext;
  handler: PluginWebSocketHandler;
  connect: ReturnType<typeof vi.fn>;
  exec: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  channels: FakeChannel[];
  /** Opens a socket for `userId`; `unlocked` drives isDataUnlocked. */
  socket(options?: { userId?: string; unlocked?: () => boolean }): FakeSocket;
}

async function start(
  options: {
    permissions?: string[];
    connectError?: unknown;
    execError?: Error;
    /** Holds ctx.ssh.connect until the returned function is called. */
    holdConnect?: boolean;
  } = {},
): Promise<Harness & { releaseConnect: () => void }> {
  const channels: FakeChannel[] = [];
  const exec = vi.fn(
    (
      _command: string,
      _opts: unknown,
      cb: (error: Error | undefined, channel?: FakeChannel) => void,
    ) => {
      if (options.execError) {
        cb(options.execError);
        return;
      }
      const channel = new FakeChannel();
      channels.push(channel);
      queueMicrotask(() => cb(undefined, channel));
    },
  );
  const mock = createMockCtx({
    pluginId: manifest.id,
    manifest,
    sandbox: true,
    capabilities: manifest.capabilities,
    router: () => express.Router(),
    permissions: options.permissions ?? ["gliff.use"],
    hosts: [HOST],
    sshClient: { exec },
    actor: "user-1",
  });
  const dispose = vi.fn();
  let release: () => void = () => {};
  const gate = options.holdConnect
    ? new Promise<void>((resolve) => (release = resolve))
    : Promise.resolve();
  // Keep the sandboxed connect (it checks the arguments cross the process
  // boundary) and wrap it to fail on demand and observe dispose().
  const original = mock.ctx.ssh.connect.bind(mock.ctx.ssh);
  const connect = vi.fn(async (host: number, opts: unknown) => {
    await gate;
    if (options.connectError) throw options.connectError;
    const conn = (await original(
      host,
      opts as never,
    )) as PluginSshConnection<unknown>;
    return { ...conn, dispose };
  });
  (mock.ctx.ssh as unknown as { connect: unknown }).connect = connect;
  await activate(mock.ctx);
  const route = mock.wsRoutes.find((r) => r.path === SESSION_WS_PATH);
  if (!route?.handler) throw new Error("session route not registered");
  const handler = route.handler;
  return {
    mock,
    handler,
    connect,
    exec,
    dispose,
    channels,
    releaseConnect: () => release(),
    socket: ({ userId = "user-1", unlocked = () => true } = {}) => {
      const socket = new FakeSocket();
      const conn = {
        userId,
        socket,
        request: {},
        clientIp: "127.0.0.1",
        requestOrigin: "https://termix.test",
        isDataUnlocked: unlocked,
      } satisfies PluginWebSocketConnection;
      void handler(conn);
      return socket;
    },
  };
}

/** Lets the relay's awaits (rbac, checkAccess, connect, exec) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function openRelay(
  h: Harness,
  options?: Record<string, unknown>,
  socketOptions?: Parameters<Harness["socket"]>[0],
): Promise<{ socket: FakeSocket; channel: FakeChannel }> {
  const socket = h.socket(socketOptions);
  socket.text({ type: "open", v: 1, hostId: HOST.id, options });
  await settle();
  expect(socket.last()).toEqual({ type: "status", phase: "relaying" });
  return { socket, channel: h.channels.at(-1)! };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WS /plugin-ws/gliff/session: opening", () => {
  it("registers the socket route", async () => {
    const h = await start();
    expect(h.mock.wsRoutes.map((r) => r.path)).toEqual([SESSION_WS_PATH]);
  });

  it("reports connecting, starting, relaying and runs gliff-server with no PTY", async () => {
    const h = await start();
    const { socket } = await openRelay(h);
    expect(socket.controls()).toEqual([
      { type: "status", phase: "connecting" },
      { type: "status", phase: "starting" },
      { type: "status", phase: "relaying" },
    ]);
    expect(h.connect).toHaveBeenCalledWith(HOST.id, {
      purpose: "gliff-session",
      profile: "stream",
      timeoutMs: 30_000,
    });
    expect(h.exec).toHaveBeenCalledTimes(1);
    expect(h.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");
    expect(h.exec.mock.calls[0]![1]).toEqual({ pty: false });
  });

  it("passes allow-listed options as shell-quoted flags", async () => {
    const h = await start();
    await openRelay(h, {
      output: "DP-1",
      lowBandwidth: true,
      video: "gpu",
      capture: "auto",
      bitrate: 4_000_000,
    });
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--output' 'DP-1' '--low-bandwidth' " +
        "'--video' 'gpu' '--capture' 'auto' '--bitrate' '4000000'",
    );
  });

  it("adds the host's Edit Host overrides when gliff is on for it", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "video", "cpu");
    await h.mock.ctx.settings.setHost(HOST.id, "lowBandwidth", true);
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--low-bandwidth' '--video' 'cpu'",
    );
  });

  it("ignores the overrides while gliff is off for the host", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "video", "cpu");
    await h.mock.ctx.settings.setHost(HOST.id, "lowBandwidth", true);
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");
  });

  it("lets the browser's checked options win over the host's", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "video", "cpu");
    await openRelay(h, { video: "gpu" });
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--video' 'gpu'",
    );
  });

  it("never puts a bad stored value on the command line", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "video", "gpu; rm -rf /");
    await h.mock.ctx.settings.setHost(HOST.id, "lowBandwidth", "yes");
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");
  });

  it("opens the host's private headless screen", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "screen", "headless");
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--headless'",
    );
  });

  it("shows the host's named monitor", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "screen", "output");
    await h.mock.ctx.settings.setHost(HOST.id, "outputName", "DP-1");
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--output' 'DP-1'",
    );
  });

  it("drops a bad stored monitor name and an unknown screen", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "screen", "output");
    await h.mock.ctx.settings.setHost(HOST.id, "outputName", "DP-1'; reboot");
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");

    const h2 = await start();
    await h2.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h2.mock.ctx.settings.setHost(HOST.id, "screen", "--headless");
    await openRelay(h2);
    expect(h2.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");
  });

  it("lets the session's screen replace the host's, never adding both", async () => {
    const h = await start();
    await h.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h.mock.ctx.settings.setHost(HOST.id, "screen", "headless");
    await h.mock.ctx.settings.setHost(HOST.id, "video", "cpu");
    await openRelay(h, { output: "auto" });
    expect(h.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--output' 'auto' '--video' 'cpu'",
    );

    const h2 = await start();
    await h2.mock.ctx.settings.setHost(HOST.id, "enableGliff", true);
    await h2.mock.ctx.settings.setHost(HOST.id, "screen", "output");
    await h2.mock.ctx.settings.setHost(HOST.id, "outputName", "HDMI-A-1");
    await openRelay(h2, { headless: true });
    expect(h2.exec.mock.calls[0]![0]).toBe(
      "exec 'gliff-server' '--stdio' '--headless'",
    );
  });

  it("runs with gliff-server's defaults when reading host settings fails", async () => {
    const h = await start();
    vi.spyOn(h.mock.ctx.settings, "getHost").mockRejectedValue(
      new Error("settings store down"),
    );
    await openRelay(h);
    expect(h.exec.mock.calls[0]![0]).toBe("exec 'gliff-server' '--stdio'");
  });

  it("refuses a caller without gliff.use (4403) before touching SSH", async () => {
    const h = await start({ permissions: [] });
    const socket = h.socket();
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(socket.controls()).toEqual([
      { type: "error", code: "forbidden", message: "Forbidden" },
    ]);
    expect(socket.closed).toBe(4403);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("answers host_not_found (4404) for a host without access", async () => {
    const h = await start();
    const socket = h.socket();
    socket.text({ type: "open", v: 1, hostId: UNKNOWN_HOST });
    await settle();
    expect(socket.last()).toEqual({
      type: "error",
      code: "host_not_found",
      message: "Host not found",
    });
    expect(socket.closed).toBe(4404);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{oops"],
    ["a JSON array", "[]"],
    ["an unknown type", { type: "hello" }],
    ["a wrong version", { type: "open", v: 9, hostId: 7 }],
    ["a string host id", { type: "open", v: 1, hostId: "7" }],
    ["an unknown option", { type: "open", v: 1, hostId: 7, options: { x: 1 } }],
    [
      "output with headless",
      {
        type: "open",
        v: 1,
        hostId: 7,
        options: { output: "DP-1", headless: true },
      },
    ],
    ["an overlong message", "x".repeat(20_000)],
  ])("answers bad_request (4400) for %s", async (_name, msg) => {
    const h = await start();
    const socket = h.socket();
    socket.text(msg);
    await settle();
    expect(socket.last()).toMatchObject({ type: "error", code: "bad_request" });
    expect(socket.closed).toBe(4400);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("refuses binary frames before relaying", async () => {
    const h = await start();
    const socket = h.socket();
    socket.binary(makeFrame(1, 0));
    expect(socket.last()).toMatchObject({ code: "bad_request" });
    expect(socket.closed).toBe(4400);
  });

  it("refuses a second open", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    expect(socket.last()).toMatchObject({ code: "bad_request" });
    expect(channel.closeCalls).toBe(1);
    expect(h.dispose).toHaveBeenCalledTimes(1);
  });

  it("closes a socket that never sends open", async () => {
    vi.useFakeTimers();
    const h = await start();
    const socket = h.socket();
    vi.advanceTimersByTime(OPEN_TIMEOUT_MS + 1);
    expect(socket.last()).toMatchObject({ code: "bad_request" });
    expect(socket.closed).toBe(4400);
  });

  it("checks isDataUnlocked on every message (1008 data_locked)", async () => {
    const h = await start();
    let unlocked = true;
    const { socket, channel } = await openRelay(h, undefined, {
      unlocked: () => unlocked,
    });
    unlocked = false;
    socket.binary(makeFrame(2, 0));
    expect(socket.last()).toMatchObject({ code: "data_locked" });
    expect(socket.closed).toBe(1008);
    expect(channel.written.map((b) => [...b])).toEqual([[...BYE_FRAME]]);
  });

  it("refuses a locked login's open without connecting", async () => {
    const h = await start();
    const socket = h.socket({ unlocked: () => false });
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(socket.closed).toBe(1008);
    expect(h.connect).not.toHaveBeenCalled();
  });
});

describe("WS /plugin-ws/gliff/session: SSH failures", () => {
  it("shows core's host key message as given (4409)", async () => {
    const error = Object.assign(new Error("Open a terminal to desk once"), {
      code: "HOST_KEY_UNVERIFIED",
    });
    const h = await start({ connectError: error });
    const socket = h.socket();
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(socket.last()).toEqual({
      type: "error",
      code: "host_key_unverified",
      message: "Open a terminal to desk once",
    });
    expect(socket.closed).toBe(4409);
  });

  it("maps a changed host key and other failures", async () => {
    const changed = await start({
      connectError: Object.assign(new Error("changed"), {
        code: "HOST_KEY_CHANGED",
      }),
    });
    const a = changed.socket();
    a.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(a.last()).toMatchObject({ code: "host_key_changed" });

    const other = await start({ connectError: new Error("auth failed") });
    const b = other.socket();
    b.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(b.last()).toEqual({
      type: "error",
      code: "ssh_failed",
      message: "auth failed",
    });
    expect(b.closed).toBe(4502);
  });

  it("answers ssh_failed when the exec channel can't open, and disposes", async () => {
    const h = await start({ execError: new Error("channel open failure") });
    const socket = h.socket();
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(socket.last()).toMatchObject({
      code: "ssh_failed",
      message: "channel open failure",
    });
    expect(socket.closed).toBe(4502);
    expect(h.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("WS /plugin-ws/gliff/session: relaying", () => {
  it("sends each whole stdout frame as one binary message", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    const a = makeFrame(3, 10, 1);
    const b = makeFrame(4, 0, 2);
    const c = makeFrame(2, 5, 3);
    const stream = Buffer.concat([a, b, c]);
    channel.out(stream.subarray(0, 5));
    channel.out(stream.subarray(5, a.length + 2));
    channel.out(stream.subarray(a.length + 2));
    expect(socket.binaries().map((f) => f.toString("hex"))).toEqual(
      [a, b, c].map((f) => f.toString("hex")),
    );
  });

  it("writes whole browser frames to stdin", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    const frame = makeFrame(5, 7, 9);
    socket.binary(frame);
    expect(channel.written).toHaveLength(1);
    expect(channel.written[0]!.equals(frame)).toBe(true);
  });

  it("refuses a browser frame whose header does not match (bad_frame)", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    socket.binary(makeFrame(5, 7).subarray(0, 12));
    expect(socket.last()).toMatchObject({ type: "error", code: "bad_frame" });
    expect(socket.closed).toBe(4400);
    // Only the Bye the relay sends on the way out reached stdin.
    expect(channel.written.map((b) => [...b])).toEqual([[...BYE_FRAME]]);
  });

  it("refuses an oversized frame from gliff-server", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    const head = Buffer.alloc(8);
    head.writeUInt32LE((1 << 20) + 1, 0);
    channel.out(head);
    expect(socket.last()).toMatchObject({ code: "bad_frame" });
    expect(socket.closed).toBe(4400);
    expect(socket.binaries()).toHaveLength(0);
  });

  it("pauses stdout above the high water mark and resumes below the low one", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    socket.bufferedAmount = RELAY_HIGH_WATER + 1;
    channel.out(makeFrame(1, 1));
    expect(channel.pause).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(channel.resume).not.toHaveBeenCalled();
    socket.bufferedAmount = 0;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(channel.resume).toHaveBeenCalledTimes(1);
  });

  it("pauses the socket while stdin is full and resumes on drain", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    channel.writeReturns = false;
    socket.binary(makeFrame(1, 0));
    socket.binary(makeFrame(1, 0));
    expect(socket.pause).toHaveBeenCalledTimes(1);
    channel.emit("drain");
    expect(socket.resume).toHaveBeenCalledTimes(1);
  });
});

describe("WS /plugin-ws/gliff/session: ending", () => {
  it("ends cleanly when gliff-server exits 0", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    channel.out(makeFrame(1, 0));
    channel.exit(0);
    expect(socket.last()).toEqual({
      type: "end",
      reason: "server_exited",
      exitCode: 0,
    });
    expect(socket.closed).toBe(1000);
    expect(h.dispose).toHaveBeenCalledTimes(1);
    expect(channel.written).toHaveLength(0);
  });

  it("reports server_missing with stderr when gliff-server is not found", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    channel.stderr.emit("data", Buffer.from("sh: gliff-server: not found\n"));
    channel.exit(127);
    expect(socket.last()).toEqual({
      type: "error",
      code: "server_missing",
      message: "gliff-server was not found on the host",
      stderr: "sh: gliff-server: not found\n",
    });
    expect(socket.closed).toBe(4503);
  });

  it("reports server_exited for a non-zero exit or a signal", async () => {
    const h = await start();
    const a = await openRelay(h);
    a.channel.exit(1);
    expect(a.socket.last()).toMatchObject({
      code: "server_exited",
      message: "gliff-server exited with code 1",
    });
    expect(a.socket.closed).toBe(4503);

    const b = await openRelay(h);
    b.channel.out(makeFrame(1, 0));
    b.channel.exit(127);
    // After frames, 127 is just an exit code, not a missing binary.
    expect(b.socket.last()).toMatchObject({ code: "server_exited" });

    const c = await openRelay(h);
    c.channel.exit(null);
    expect(c.socket.last()).toMatchObject({
      code: "server_exited",
      message: "gliff-server stopped",
    });
  });

  it("keeps only the last RELAY_STDERR_CAP bytes of stderr", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    channel.stderr.emit("data", Buffer.alloc(RELAY_STDERR_CAP, "a"));
    channel.stderr.emit("data", Buffer.from("tail"));
    channel.exit(2);
    const last = socket.last() as { stderr: string };
    expect(last.stderr).toHaveLength(RELAY_STDERR_CAP);
    expect(last.stderr.endsWith("aaatail")).toBe(true);
  });

  it("on close, sends Bye for the client, closes the channel and disposes", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    socket.text({ type: "close" });
    expect(socket.last()).toEqual({ type: "end", reason: "client_closed" });
    expect(socket.closed).toBe(1000);
    expect(channel.written.map((b) => [...b])).toEqual([[...BYE_FRAME]]);
    expect(channel.ended).toBe(true);
    expect(channel.closeCalls).toBe(1);
    expect(h.dispose).toHaveBeenCalledTimes(1);
  });

  it("does not send a second Bye when the client sent one", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    socket.binary(BYE_FRAME);
    socket.text({ type: "close" });
    expect(channel.written.map((b) => [...b])).toEqual([[...BYE_FRAME]]);
  });

  it("treats a socket close (1008 from core) as a normal teardown", async () => {
    const h = await start();
    const { socket, channel } = await openRelay(h);
    const before = socket.sent.length;
    socket.drop(1008);
    expect(socket.sent).toHaveLength(before);
    expect(channel.written.map((b) => [...b])).toEqual([[...BYE_FRAME]]);
    expect(channel.closeCalls).toBe(1);
    expect(h.dispose).toHaveBeenCalledTimes(1);
    // A late exit after teardown is ignored.
    channel.exit(0);
    expect(socket.sent).toHaveLength(before);
  });

  it("disposes a connection that finishes after the socket closed", async () => {
    const h = await start({ holdConnect: true });
    const socket = h.socket();
    socket.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(socket.last()).toEqual({ type: "status", phase: "connecting" });
    socket.drop();
    h.releaseConnect();
    await settle();
    expect(h.dispose).toHaveBeenCalledTimes(1);
    expect(h.exec).not.toHaveBeenCalled();
  });

  it("ends every live session on deactivate", async () => {
    const h = await start();
    const a = await openRelay(h);
    const b = await openRelay(h);
    for (const dispose of h.mock.disposals) await dispose();
    for (const { socket, channel } of [a, b]) {
      expect(socket.last()).toMatchObject({ type: "error", code: "internal" });
      expect(socket.closed).toBe(4500);
      expect(channel.closeCalls).toBe(1);
    }
    expect(h.dispose).toHaveBeenCalledTimes(2);
  });
});

describe("WS /plugin-ws/gliff/session: per-user cap", () => {
  it("allows four sessions per user and refuses the fifth", async () => {
    const h = await start();
    const open = [];
    for (let i = 0; i < 4; i += 1) open.push(await openRelay(h));
    const fifth = h.socket();
    fifth.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(fifth.last()).toMatchObject({ code: "too_many_sessions" });
    expect(fifth.closed).toBe(4429);
    expect(h.connect).toHaveBeenCalledTimes(4);

    // Another user is counted on their own.
    const other = h.socket({ userId: "user-2" });
    other.text({ type: "open", v: 1, hostId: HOST.id });
    await settle();
    expect(other.last()).toEqual({ type: "status", phase: "relaying" });

    // Ending one frees a slot.
    open[0]!.socket.drop();
    await openRelay(h);
  });

  it("frees the slot when opening fails", async () => {
    const h = await start({ connectError: new Error("down") });
    for (let i = 0; i < 6; i += 1) {
      const socket = h.socket();
      socket.text({ type: "open", v: 1, hostId: HOST.id });
      await settle();
      expect(socket.last()).toMatchObject({ code: "ssh_failed" });
    }
  });
});
