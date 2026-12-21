import type {
  PluginContext,
  PluginSshConnection,
  PluginWebSocketConnection,
} from "@termix-ssh/plugin-sdk/backend";
import {
  RELAY_ERROR_CLOSE,
  RELAY_HIGH_WATER,
  RELAY_LOW_WATER,
  RELAY_MAX_SESSIONS_PER_USER,
  RELAY_STDERR_CAP,
  RelayCloseCode,
  SESSION_WS_PATH,
  type RelayEnd,
  type RelayErrorCode,
  type RelayPhase,
  type RelayServerControl,
} from "../shared/gliff/types.js";
import {
  BYE_FRAME,
  FrameSizeError,
  FrameSplitter,
  checkWholeFrame,
  isByeFrame,
} from "./frame-splitter.js";
import {
  BadRequestError,
  buildServerCommand,
  parseRelayOpen,
} from "./session-options.js";
import { loadHostSessionOptions } from "./host-settings.js";
import { mergeSessionOptions } from "../shared/gliff/host-settings.js";

/** Time the client has to send `open` after the socket opens. */
export const OPEN_TIMEOUT_MS = 15_000;
/** Largest text (JSON control) message accepted from the client. */
export const MAX_CONTROL_BYTES = 16 * 1024;
/** How often a paused relay looks at the socket's buffer again. */
export const DRAIN_POLL_MS = 20;
/** Time to reach SSH "ready". */
export const CONNECT_TIMEOUT_MS = 30_000;
/** Exit code a shell gives for a command it can't find. */
const EXIT_NOT_FOUND = 127;

/** The parts of a `ws` WebSocket the relay uses (core's plugin-side socket). */
export interface RelaySocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | Uint8Array, options?: { binary?: boolean }): void;
  close(code?: number, reason?: string): void;
  on(event: "message", fn: (data: unknown, isBinary: boolean) => void): void;
  on(event: "close", fn: (code: number) => void): void;
  on(event: "error", fn: (error: unknown) => void): void;
  pause?: () => void;
  resume?: () => void;
}

/** The parts of an ssh2 exec channel the relay uses. */
export interface RelayChannel {
  readonly stderr?: {
    on(event: "data", fn: (chunk: Uint8Array) => void): void;
  };
  readonly writable?: boolean;
  write(chunk: Uint8Array): boolean;
  end(): void;
  close?: () => void;
  pause(): void;
  resume(): void;
  on(event: "data", fn: (chunk: Uint8Array) => void): void;
  on(event: "exit", fn: (code?: number | null) => void): void;
  on(event: "close", fn: (code?: number | null) => void): void;
  on(event: "error", fn: (error: unknown) => void): void;
  once(event: "drain", fn: () => void): void;
}

/** The parts of an ssh2 Client the relay uses. */
export interface RelayClient {
  exec(
    command: string,
    options: { pty: false },
    callback: (error: Error | undefined | null, channel: RelayChannel) => void,
  ): unknown;
}

const OPEN = 1;

function errorCodeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

/** Maps a ctx.ssh.connect failure to a relay error code. */
export function mapConnectError(error: unknown): {
  code: RelayErrorCode;
  message: string;
} {
  const message = errorMessageOf(error, "SSH connection failed");
  const code = errorCodeOf(error);
  if (code === "HOST_KEY_UNVERIFIED") {
    return { code: "host_key_unverified", message };
  }
  if (code === "HOST_KEY_CHANGED") return { code: "host_key_changed", message };
  return { code: "ssh_failed", message };
}

/** Turns a ws message into bytes: Buffer, ArrayBuffer or Buffer[]. */
function toBytes(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) return Buffer.concat(data.map(toBytes));
  if (typeof data === "string") return Buffer.from(data);
  return Buffer.alloc(0);
}

/** Keeps the last `cap` bytes of a stream. */
class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly cap: number) {}

  push(chunk: Uint8Array): void {
    const buf = Buffer.from(chunk);
    this.chunks.push(buf);
    this.size += buf.byteLength;
    while (this.size > this.cap && this.chunks.length > 0) {
      const first = this.chunks[0]!;
      const over = this.size - this.cap;
      if (first.byteLength <= over) {
        this.chunks.shift();
        this.size -= first.byteLength;
      } else {
        this.chunks[0] = first.subarray(over);
        this.size -= over;
      }
    }
  }

  text(): string | undefined {
    if (this.size === 0) return undefined;
    return Buffer.concat(this.chunks, this.size).toString("utf8");
  }
}

interface Session {
  /** Ends the session as the plugin goes away. */
  shutdown(): void;
}

/**
 * Registers `WS /plugin-ws/gliff/session`, the SSH ⇄ WebSocket relay.
 * Contract: src/shared/gliff/types.ts ("WebSocket relay contract").
 *
 * State lives in this closure, not the module, so disable/enable starts
 * clean. One disposer ends every live session on deactivate.
 */
export function registerSessionSocket(ctx: PluginContext): void {
  const sessions = new Set<Session>();
  /** Sessions opening or relaying, per user, for the per-user cap. */
  const perUser = new Map<string, number>();

  ctx.disposables.add(() => {
    for (const session of [...sessions]) session.shutdown();
  });

  /**
   * @openapi
   * /plugin-ws/gliff/session:
   *   get:
   *     summary: Relay a gliff remote-desktop session to a host (WebSocket)
   *     description: >
   *       WebSocket upgrade. The client's first text message is
   *       `{"type":"open","v":1,"hostId":<id>,"options":{...}}`. The backend
   *       checks the gliff.use permission and connect access to the host,
   *       opens an SSH connection through Termix's pipeline and runs
   *       `gliff-server --stdio` with only the allow-listed flags (--output,
   *       --headless, --low-bandwidth, --video, --capture, --bitrate). It
   *       answers `{"type":"status","phase":"connecting"|"starting"|"relaying"}`;
   *       from `relaying` on, every binary message is one whole gliff frame in
   *       either direction. The session ends with one `{"type":"end",...}` or
   *       `{"type":"error","code":...,"message":...}` text message and a close.
   *       Close codes: 1000 normal, 1008 login locked or ended, 4400 bad
   *       request or bad frame, 4403 no gliff.use permission, 4404 no such
   *       host or no connect access, 4409 host key not trusted or changed,
   *       4429 too many sessions (4 per user), 4500 internal, 4502 SSH failed,
   *       4503 gliff-server missing or exited.
   *     tags:
   *       - gliff
   *     responses:
   *       101:
   *         description: Switching protocols; the relay starts
   *       401:
   *         description: Not signed in
   */
  ctx.ws.route(SESSION_WS_PATH, (conn: PluginWebSocketConnection) => {
    const session = startSession(ctx, conn, {
      reserve: (userId) => {
        const count = perUser.get(userId) ?? 0;
        if (count >= RELAY_MAX_SESSIONS_PER_USER) return false;
        perUser.set(userId, count + 1);
        return true;
      },
      release: (userId) => {
        const count = (perUser.get(userId) ?? 0) - 1;
        if (count > 0) perUser.set(userId, count);
        else perUser.delete(userId);
      },
      done: (s) => sessions.delete(s),
    });
    sessions.add(session);
  });
}

interface SessionHooks {
  reserve: (userId: string) => boolean;
  release: (userId: string) => void;
  done: (session: Session) => void;
}

type State = "awaiting_open" | "opening" | "relaying" | "closed";

function startSession(
  ctx: PluginContext,
  conn: PluginWebSocketConnection,
  hooks: SessionHooks,
): Session {
  const socket = conn.socket as RelaySocket;
  const userId = conn.userId;
  let state: State = "awaiting_open";
  let reserved = false;
  let connection: PluginSshConnection<RelayClient> | null = null;
  let channel: RelayChannel | null = null;
  let exitCode: number | null | undefined;
  let framesFromServer = 0;
  let sawClientBye = false;
  let stdoutPaused = false;
  let socketPaused = false;
  let drainTimer: ReturnType<typeof setTimeout> | null = null;
  const stderr = new TailBuffer(RELAY_STDERR_CAP);
  const splitter = new FrameSplitter();

  const openTimer = setTimeout(() => {
    if (state === "awaiting_open") {
      fail("bad_request", "No open message received in time");
    }
  }, OPEN_TIMEOUT_MS);

  const sendControl = (msg: RelayServerControl): void => {
    if (socket.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // The socket went away between the check and the send.
    }
  };

  const status = (phase: RelayPhase): void => {
    sendControl({ type: "status", phase });
  };

  /** Ends the SSH side: Bye if the browser left without one, then close. */
  const releaseSsh = (sendBye: boolean): void => {
    const ch = channel;
    channel = null;
    if (ch) {
      try {
        if (sendBye && !sawClientBye && ch.writable !== false) {
          ch.write(BYE_FRAME);
        }
        ch.end();
      } catch {
        // Already closed.
      }
      try {
        ch.close?.();
      } catch {
        // Already closed.
      }
    }
    const c = connection;
    connection = null;
    if (c) {
      try {
        c.dispose();
      } catch {
        // Core already ended it.
      }
    }
  };

  /** Common teardown. `final` is sent before closing when given. */
  const finish = (
    final: RelayServerControl | null,
    closeCode: number | null,
    sendBye: boolean,
  ): void => {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(openTimer);
    if (drainTimer) clearTimeout(drainTimer);
    drainTimer = null;
    if (final) sendControl(final);
    if (closeCode !== null && socket.readyState === OPEN) {
      try {
        socket.close(closeCode);
      } catch {
        // Already closing.
      }
    }
    releaseSsh(sendBye);
    if (reserved) {
      reserved = false;
      hooks.release(userId);
    }
    hooks.done(session);
  };

  const fail = (code: RelayErrorCode, message: string): void => {
    const error: RelayServerControl = { type: "error", code, message };
    const tail = stderr.text();
    if (tail !== undefined) error.stderr = tail;
    finish(error, RELAY_ERROR_CLOSE[code], true);
  };

  const end = (reason: RelayEnd["reason"]): void => {
    const msg: RelayEnd = { type: "end", reason };
    if (exitCode !== undefined) msg.exitCode = exitCode;
    const tail = stderr.text();
    if (tail !== undefined) msg.stderr = tail;
    finish(msg, RelayCloseCode.Normal, reason === "client_closed");
  };

  // ---- stdout → browser, with backpressure ------------------------------

  const watchDrain = (): void => {
    if (drainTimer || state === "closed") return;
    drainTimer = setTimeout(() => {
      drainTimer = null;
      if (state === "closed" || !channel) return;
      if (socket.bufferedAmount < RELAY_LOW_WATER) {
        stdoutPaused = false;
        channel.resume();
      } else {
        watchDrain();
      }
    }, DRAIN_POLL_MS);
  };

  const onStdout = (chunk: Uint8Array): void => {
    if (state !== "relaying") return;
    let frames: Buffer[];
    try {
      frames = splitter.push(chunk);
    } catch (error) {
      if (error instanceof FrameSizeError) {
        fail("bad_frame", `gliff-server sent a bad frame: ${error.message}`);
      } else {
        fail("internal", "The relay failed");
      }
      return;
    }
    for (const frame of frames) {
      framesFromServer += 1;
      if (socket.readyState !== OPEN) return;
      socket.send(frame, { binary: true });
    }
    if (!stdoutPaused && socket.bufferedAmount > RELAY_HIGH_WATER && channel) {
      stdoutPaused = true;
      channel.pause();
      watchDrain();
    }
  };

  const onChannelClose = (code?: number | null): void => {
    if (exitCode === undefined) exitCode = code ?? null;
    if (state !== "relaying") return;
    if (exitCode === EXIT_NOT_FOUND && framesFromServer === 0) {
      fail("server_missing", "gliff-server was not found on the host");
      return;
    }
    if (exitCode === 0) {
      end("server_exited");
      return;
    }
    fail(
      "server_exited",
      exitCode === null
        ? "gliff-server stopped"
        : `gliff-server exited with code ${exitCode}`,
    );
  };

  // ---- browser → stdin ---------------------------------------------------

  const onBinary = (bytes: Buffer): void => {
    if (state !== "relaying" || !channel) {
      fail("bad_request", "Binary message before the relay started");
      return;
    }
    try {
      checkWholeFrame(bytes);
    } catch (error) {
      if (error instanceof FrameSizeError) {
        fail("bad_frame", error.message);
        return;
      }
      throw error;
    }
    if (isByeFrame(bytes)) sawClientBye = true;
    const ok = channel.write(bytes);
    if (!ok && !socketPaused && socket.pause) {
      socketPaused = true;
      socket.pause();
      channel.once("drain", () => {
        socketPaused = false;
        if (state !== "closed") socket.resume?.();
      });
    }
  };

  const onText = (text: string): void => {
    if (text.length > MAX_CONTROL_BYTES) {
      fail("bad_request", "Control message too long");
      return;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      fail("bad_request", "Control messages must be JSON");
      return;
    }
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
      fail("bad_request", "Control messages must be JSON objects");
      return;
    }
    const type = (msg as { type?: unknown }).type;
    if (type === "open") {
      if (state !== "awaiting_open") {
        fail("bad_request", "The session is already open");
        return;
      }
      clearTimeout(openTimer);
      state = "opening";
      void open(msg as Record<string, unknown>).catch((error) => {
        ctx.log.error(
          `gliff session failed: ${errorMessageOf(error, "unknown error")}`,
        );
        fail("internal", "The session could not be started");
      });
      return;
    }
    if (type === "close") {
      end("client_closed");
      return;
    }
    fail("bad_request", "Unknown control message");
  };

  // ---- open --------------------------------------------------------------

  const open = async (raw: Record<string, unknown>): Promise<void> => {
    if (!(await ctx.rbac.has("use"))) {
      fail("forbidden", "Forbidden");
      return;
    }
    if (state !== "opening") return;
    let request;
    try {
      request = parseRelayOpen(raw);
    } catch (error) {
      if (error instanceof BadRequestError) {
        fail("bad_request", error.message);
        return;
      }
      throw error;
    }
    const access = await ctx.hosts.checkAccess(request.hostId, "connect");
    if (state !== "opening") return;
    if (!access.hasAccess) {
      fail("host_not_found", "Host not found");
      return;
    }
    // The host's gliff section in Edit Host (video encoder, low bandwidth).
    const hostOptions = await loadHostSessionOptions(ctx, request.hostId);
    if (state !== "opening") return;
    if (!hooks.reserve(userId)) {
      fail(
        "too_many_sessions",
        `At most ${RELAY_MAX_SESSIONS_PER_USER} gliff sessions at once`,
      );
      return;
    }
    reserved = true;
    const command = buildServerCommand(
      mergeSessionOptions(hostOptions, request.options ?? {}),
    );

    status("connecting");
    let conn: PluginSshConnection<RelayClient>;
    try {
      conn = await ctx.ssh.connect<RelayClient>(request.hostId, {
        purpose: "gliff-session",
        profile: "stream",
        timeoutMs: CONNECT_TIMEOUT_MS,
      });
    } catch (error) {
      const mapped = mapConnectError(error);
      fail(mapped.code, mapped.message);
      return;
    }
    if (state !== "opening") {
      try {
        conn.dispose();
      } catch {
        // Already gone.
      }
      return;
    }
    connection = conn;

    status("starting");
    let ch: RelayChannel;
    try {
      ch = await new Promise<RelayChannel>((resolve, reject) => {
        conn.client.exec(command, { pty: false }, (error, stream) => {
          if (error) reject(error);
          else resolve(stream);
        });
      });
    } catch (error) {
      fail("ssh_failed", errorMessageOf(error, "Could not start gliff-server"));
      return;
    }
    if (state !== "opening") {
      try {
        ch.close?.();
      } catch {
        // Already closed.
      }
      return;
    }
    channel = ch;
    ch.on("data", onStdout);
    ch.stderr?.on("data", (chunk) => stderr.push(chunk));
    ch.on("exit", (code) => {
      if (exitCode === undefined) exitCode = code ?? null;
    });
    ch.on("close", onChannelClose);
    ch.on("error", (error) => {
      if (state === "relaying" || state === "opening") {
        fail("server_exited", errorMessageOf(error, "The SSH channel failed"));
      }
    });
    state = "relaying";
    status("relaying");
  };

  // ---- socket events -----------------------------------------------------

  socket.on("message", (data, isBinary) => {
    if (state === "closed") return;
    try {
      if (!conn.isDataUnlocked()) {
        fail("data_locked", "The login that opened this session is locked");
        return;
      }
      if (isBinary) onBinary(toBytes(data));
      else onText(toBytes(data).toString("utf8"));
    } catch (error) {
      ctx.log.error(
        `gliff relay error: ${errorMessageOf(error, "unknown error")}`,
      );
      fail("internal", "The relay failed");
    }
  });

  // The browser left, or core closed the socket (1008 when the login ends):
  // a normal teardown, never an error.
  socket.on("close", () => finish(null, null, true));
  socket.on("error", () => {
    // ws reports errors before "close"; teardown happens there.
  });

  const session: Session = {
    shutdown: () => fail("internal", "The gliff plugin stopped"),
  };
  return session;
}
