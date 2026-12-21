import { useCallback, useEffect, useRef, useState } from "react";
import {
  useHosts,
  usePluginApi,
  useTranslation,
  type TabProps,
} from "@termix-ssh/plugin-sdk/frontend";
import { Button, SelectField, SwitchRow } from "@termix-ssh/plugin-sdk/ui";
import {
  ChromaMode,
  VideoPipeline,
  type SessionState,
} from "../shared/gliff/types.js";
import { gliffEnabled } from "../shared/gliff/host-settings.js";
import { autoConnectRequest } from "./auto-connect.js";
import { checkHost, type CheckMessage } from "./check.js";
import { MAX_RECONNECT_ATTEMPTS } from "./player/backoff.js";
import { browserWebCodecs } from "./player/decoder.js";
import { errorText } from "./player/errors.js";
import { InputController } from "./player/input.js";
import { GliffSession } from "./player/session.js";
import { openRelaySocket } from "./player/socket.js";
import { Surface } from "./player/surface.js";
import type { StatsSnapshot } from "./player/stats.js";
import { protocol } from "./protocol.js";
import { getApp } from "./runtime.js";

const TONE_CLASS: Record<CheckMessage["tone"], string> = {
  good: "text-green-600 dark:text-green-400",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-destructive",
};

/** Largest stream the client takes (physical pixels). */
const MAX_STREAM = { width: 7680, height: 4320 };

const ACTIVE: ReadonlySet<SessionState["phase"]> = new Set([
  "connecting",
  "starting",
  "handshaking",
  "streaming",
  "reconnecting",
]);

interface Live {
  session: GliffSession;
  surface: Surface;
  input: InputController;
}

/**
 * The session view. Opened from a host (host-bound) or from the sidebar
 * (pick a host here). Check host asks the backend whether gliff-server is
 * installed; Connect opens the relay socket and plays the stream on the
 * canvas, with keyboard, pointer, optional text clipboard and stats.
 */
export function GliffTab({ host, tab }: TabProps) {
  const { t } = useTranslation();
  const api = usePluginApi();
  const { hosts, loaded } = useHosts();
  const [picked, setPicked] = useState<string>("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<CheckMessage | null>(null);
  const [state, setState] = useState<SessionState>({ phase: "idle" });
  const [retry, setRetry] = useState<{
    attempt: number;
    delayMs: number;
  } | null>(null);
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [captured, setCaptured] = useState(false);
  const [wasCaptured, setWasCaptured] = useState(false);
  const [clipboardOn, setClipboardOn] = useState(false);
  const [remoteText, setRemoteText] = useState(false);
  const [clipboardMsg, setClipboardMsg] = useState<string | null>(null);
  const pendingText = useRef<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const live = useRef<Live | null>(null);
  const clipboardOnRef = useRef(false);
  clipboardOnRef.current = clipboardOn;

  const autoAt = host ? autoConnectRequest(tab?.data) : null;
  const handledAuto = useRef<number | null>(null);
  const activeRef = useRef(false);

  const hostId = host?.id ?? picked;
  const hostNumber = Number(hostId);
  const phase = state.phase;
  const active = ACTIVE.has(phase);
  activeRef.current = active;

  const runCheck = async () => {
    if (!hostId) return;
    setChecking(true);
    setMessage(null);
    try {
      setMessage(await checkHost(api, hostId));
    } finally {
      setChecking(false);
    }
  };

  const stop = useCallback(() => {
    const current = live.current;
    live.current = null;
    if (!current) return;
    current.session.disconnect();
    current.input.detach();
    current.surface.dispose();
  }, []);

  useEffect(() => stop, [stop]);

  const writeLocal = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pendingText.current = null;
      setClipboardMsg("session.clipboard.received");
    } catch {
      pendingText.current = text;
      setClipboardMsg("session.clipboard.ready");
    }
  };

  const connect = () => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    const app = getApp();
    if (
      !container ||
      !canvas ||
      !overlay ||
      !app ||
      !Number.isInteger(hostNumber)
    ) {
      return;
    }
    stop();
    setMessage(null);
    setStats(null);
    setCaptured(false);
    setWasCaptured(false);
    setRemoteText(false);
    setClipboardMsg(null);
    pendingText.current = null;

    let session: GliffSession;
    const surface = new Surface(
      { container, canvas, overlay },
      { onResize: (want) => session.requestResize(want) },
    );
    session = new GliffSession(
      {
        hostId: hostNumber,
        maxWidth: MAX_STREAM.width,
        maxHeight: MAX_STREAM.height,
      },
      {
        protocol,
        openSocket: () => openRelaySocket(app),
        webcodecs: browserWebCodecs(),
        now: () => performance.now(),
      },
      {
        state: (next) => {
          setState(next);
          if (
            next.phase === "error" ||
            next.phase === "ended" ||
            next.phase === "idle"
          ) {
            surface.reset();
          }
        },
        stats: setStats,
        picture: (picture) => surface.present(picture),
        streamConfig: (geometry) => surface.setGeometry(geometry),
        cursorShape: (image) => surface.setCursorShape(image),
        cursorPos: (pos) => surface.setCursorPos(pos),
        remoteClipboardOffer: setRemoteText,
        remoteClipboardText: (text) => void writeLocal(text),
        reconnecting: setRetry,
      },
    );
    const input = new InputController({
      element: surface.inputElement,
      sink: session,
      geometry: () => session.streamGeometry,
      wantsLocks: () => session.wantsLocks,
      onCapture: (value) => {
        setCaptured(value);
        if (value) setWasCaptured(true);
      },
    });
    input.attach();
    session.setClipboardEnabled(clipboardOnRef.current);
    live.current = { session, surface, input };
    session.connect();
  };

  // Opened from the host row's gliff button: connect at once, once per
  // click. A tab that is already connected or connecting is left alone.
  useEffect(() => {
    if (autoAt === null || handledAuto.current === autoAt) return;
    handledAuto.current = autoAt;
    if (!activeRef.current) connect();
    // connect reads refs only, so the effect runs per new request.
  }, [autoAt]);

  const toggleClipboard = (value: boolean) => {
    setClipboardOn(value);
    live.current?.session.setClipboardEnabled(value);
    setClipboardMsg(null);
    if (!value) setRemoteText(false);
  };

  const sendClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        setClipboardMsg("session.clipboard.empty");
        return;
      }
      live.current?.session.offerClipboard(text);
      setClipboardMsg("session.clipboard.sent");
    } catch {
      setClipboardMsg("session.clipboard.denied");
    }
  };

  const error = state.error ? errorText(state.error) : null;
  const showEmpty = phase === "idle" || phase === "ended" || phase === "error";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <h2 className="text-lg font-semibold">
        {host ? `${t("tab.heading")}: ${host.name}` : t("tab.heading")}
      </h2>

      <div className="flex flex-wrap items-end gap-2">
        {!host && (
          <SelectField
            className="min-w-56"
            label={t("tab.hostLabel")}
            placeholder={t("tab.pickHost")}
            value={picked}
            disabled={active}
            onChange={(value) => {
              setPicked(value);
              setMessage(null);
            }}
            options={pickerOptions(hosts, (name) =>
              t("tab.enabledHost", { name }),
            )}
          />
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!hostId || checking}
          onClick={() => void runCheck()}
        >
          {checking ? t("tab.checking") : t("tab.check")}
        </Button>
        {active ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => live.current?.session.disconnect()}
          >
            {t("tab.disconnect")}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!hostId || !Number.isInteger(hostNumber)}
            onClick={connect}
          >
            {t("tab.connect")}
          </Button>
        )}
      </div>

      {!host && loaded && hosts.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("tab.noHosts")}</p>
      )}

      <p role="status" className="text-sm text-muted-foreground">
        {t(`status.${phase}`)}
        {phase === "reconnecting" && retry
          ? ` ${t("session.reconnectIn", {
              attempt: String(retry.attempt),
              max: String(MAX_RECONNECT_ATTEMPTS),
              seconds: String(Math.ceil(retry.delayMs / 1000)),
            })}`
          : ""}
      </p>
      {message && (
        <p role="alert" className={`text-sm ${TONE_CLASS[message.tone]}`}>
          {t(message.key, message.values)}
        </p>
      )}
      {error && (
        <p
          role="alert"
          data-testid="gliff-error"
          className={`text-sm ${TONE_CLASS.bad}`}
        >
          {t(error.key, error.values)}
        </p>
      )}

      <div
        ref={containerRef}
        className="relative min-h-48 flex-1 overflow-hidden rounded border border-dashed border-border bg-black/80"
        data-testid="gliff-video-area"
      >
        <canvas ref={canvasRef} aria-hidden />
        <canvas ref={overlayRef} aria-hidden />
        {showEmpty && (
          <span className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
            {t("tab.canvasEmpty")}
          </span>
        )}
        {showStats && stats && phase === "streaming" && (
          <div
            data-testid="gliff-stats"
            className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-2 py-1 font-mono text-xs text-white"
          >
            {t("session.stats.line", {
              fps: stats.fps.toFixed(0),
              mbit: stats.mbit.toFixed(1),
              width: String(stats.width),
              height: String(stats.height),
              pipeline: t(
                `session.pipeline.${
                  stats.pipeline === VideoPipeline.Gpu
                    ? "gpu"
                    : stats.pipeline === VideoPipeline.Cpu
                      ? "cpu"
                      : "unknown"
                }`,
              ),
              chroma: t(`session.chroma.${chromaKey(stats.chroma)}`),
              rtt:
                stats.rttMs === null
                  ? t("session.stats.rttNone")
                  : `${stats.rttMs.toFixed(0)} ms`,
            })}
            {stats.dropped > 0
              ? ` · ${t("session.stats.dropped", { count: String(stats.dropped) })}`
              : ""}
          </div>
        )}
      </div>

      {phase === "streaming" && (
        <p className="text-xs text-muted-foreground">
          {captured
            ? t("session.captured")
            : wasCaptured
              ? t("session.released")
              : t("session.clickToCapture")}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <SwitchRow
          label={t("session.stats.toggle")}
          checked={showStats}
          onChange={setShowStats}
        />
        <SwitchRow
          label={t("session.clipboard.toggle")}
          description={t("session.clipboard.hint")}
          checked={clipboardOn}
          onChange={toggleClipboard}
        />
        {clipboardOn && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={phase !== "streaming"}
              onClick={() => void sendClipboard()}
            >
              {t("session.clipboard.send")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={phase !== "streaming" || !remoteText}
              onClick={() => live.current?.session.requestClipboard()}
            >
              {t("session.clipboard.get")}
            </Button>
            {clipboardMsg === "session.clipboard.ready" && (
              <Button
                size="sm"
                onClick={() => {
                  const text = pendingText.current;
                  if (text !== null) void writeLocal(text);
                }}
              >
                {t("session.clipboard.copy")}
              </Button>
            )}
            {clipboardMsg && (
              <span className="text-xs text-muted-foreground">
                {t(clipboardMsg)}
              </span>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">{t("tab.about")}</p>
    </div>
  );
}

/**
 * The sidebar picker's hosts: those with gliff on in Edit Host first and
 * marked, then the rest, each group in the shell's order.
 */
export function pickerOptions(
  hosts: ReadonlyArray<{ id: string | number; name?: string; ip?: string }>,
  markEnabled: (name: string) => string,
): { value: string; label: string }[] {
  const enabled = hosts.filter((h) => gliffEnabled(h));
  const others = hosts.filter((h) => !gliffEnabled(h));
  return [
    ...enabled.map((h) => ({
      value: String(h.id),
      label: markEnabled(h.name || h.ip || String(h.id)),
    })),
    ...others.map((h) => ({
      value: String(h.id),
      label: h.name || h.ip || String(h.id),
    })),
  ];
}

function chromaKey(chroma: ChromaMode | undefined): string {
  if (chroma === ChromaMode.Native444) return "native444";
  if (chroma === ChromaMode.Dual420) return "dual420";
  return "single420";
}
