import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize, Minimize } from "lucide-react";
import {
  useHosts,
  usePluginApi,
  useTranslation,
  type TabProps,
} from "@termix-ssh/plugin-sdk/frontend";
import {
  Button,
  SelectField,
  SwitchRow,
  TextField,
} from "@termix-ssh/plugin-sdk/ui";
import {
  ChromaMode,
  VideoPipeline,
  type SessionState,
} from "../shared/gliff/types.js";
import {
  gliffEnabled,
  hostSettingsOf,
  type ScreenChoice,
} from "../shared/gliff/host-settings.js";
import { autoConnectRequest } from "./auto-connect.js";
import { checkHost, type CheckMessage } from "./check.js";
import { imageExtension, readLocalClipboard } from "./clipboard-local.js";
import {
  KEYBOARD_LAYOUTS,
  planLaunch,
  type KeyboardPick,
  type LaunchChoices,
  type ScreenPick,
} from "./launch.js";
import { MAX_RECONNECT_ATTEMPTS } from "./player/backoff.js";
import {
  forgetRetiredSettings,
  lockKeyboard,
  unlockKeyboard,
} from "./fullscreen.js";
import type { ClipboardImage } from "./player/clipboard.js";
import { browserWebCodecs } from "./player/decoder.js";
import {
  DualRenderer,
  dualRenderingSupported,
} from "./player/dual-renderer.js";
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

/** localStorage key of the "Show local pointer" choice. */
const LOCAL_POINTER_KEY = "gliff.showLocalPointer";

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

function storedFlag(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

function storeFlag(key: string, value: boolean): void {
  try {
    globalThis.localStorage?.setItem(key, value ? "1" : "0");
  } catch {
    // storage refused: the choice lasts for this tab only
  }
}

/**
 * The session view. Opened from a host (host-bound) or from the sidebar
 * (pick a host here). Check host asks the backend whether gliff-server is
 * installed; Connect opens the relay socket and plays the stream on the
 * canvas, with keyboard, pointer, optional clipboard and stats. Session
 * options (screen, keyboard layout, pointer, clipboard) sit in a panel
 * that stays closed until asked for.
 */
export function GliffTab({ host, tab }: TabProps) {
  const { t } = useTranslation();
  const api = usePluginApi();
  const { hosts, loaded } = useHosts();
  const [picked, setPicked] = useState<string>("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<CheckMessage | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [state, setState] = useState<SessionState>({ phase: "idle" });
  const [retry, setRetry] = useState<{
    attempt: number;
    delayMs: number;
  } | null>(null);
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [screenPick, setScreenPick] = useState<ScreenPick>("host");
  const [outputName, setOutputName] = useState("");
  const [keyboardPick, setKeyboardPick] = useState<KeyboardPick>("host");
  const [showLocalPointer, setShowLocalPointer] = useState(() =>
    storedFlag(LOCAL_POINTER_KEY),
  );
  const [superOn, setSuperOn] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [liveScreen, setLiveScreen] = useState<ScreenChoice | null>(null);
  const [captured, setCaptured] = useState(false);
  const [wasCaptured, setWasCaptured] = useState(false);
  const [clipboardOn, setClipboardOn] = useState(false);
  const [remoteText, setRemoteText] = useState(false);
  const [remoteImageOffered, setRemoteImageOffered] = useState(false);
  const [received, setReceived] = useState<{
    url: string;
    name: string;
  } | null>(null);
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
  const hostRecord = host ?? hosts.find((h) => String(h.id) === picked);
  const hostSettings = hostSettingsOf(hostRecord);
  const phase = state.phase;
  const active = ACTIVE.has(phase);
  activeRef.current = active;
  const dualSupported = useMemo(() => dualRenderingSupported(), []);

  // Show the host's own monitor name as the starting point.
  useEffect(() => {
    setOutputName(hostSettings.outputName);
  }, [hostId, hostSettings.outputName]);

  useEffect(() => {
    return () => {
      if (received) URL.revokeObjectURL(received.url);
    };
  }, [received]);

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
    // Key releases first, while the session can still send them.
    current.input.detach();
    current.session.disconnect();
    current.surface.dispose();
  }, []);

  useEffect(() => stop, [stop]);

  // 1.2.3 dropped the Super remap: forget what 1.2.1/1.2.2 stored.
  useEffect(() => {
    try {
      forgetRetiredSettings(globalThis.localStorage);
    } catch {
      // no storage here
    }
  }, []);

  // Fullscreen (ours or not, entered or left by any means): lock the
  // keyboard while this tab fills the screen, unlock otherwise.
  useEffect(() => {
    const root = rootRef.current;
    const doc = root?.ownerDocument;
    if (!root || !doc) return;
    const sync = () => {
      const on = doc.fullscreenElement === root;
      setFullscreen(on);
      if (on) void lockKeyboard();
      else unlockKeyboard();
      live.current?.surface.inputElement.focus({ preventScroll: true });
    };
    doc.addEventListener("fullscreenchange", sync);
    return () => {
      doc.removeEventListener("fullscreenchange", sync);
      unlockKeyboard();
      if (doc.fullscreenElement === root) {
        void doc.exitFullscreen?.().catch(() => {});
      }
    };
  }, []);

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

  const receiveImage = (image: ClipboardImage) => {
    const blob = new Blob([image.bytes as Uint8Array<ArrayBuffer>], {
      type: image.mime,
    });
    setReceived({
      url: URL.createObjectURL(blob),
      name: `remote-clipboard.${imageExtension(image.mime)}`,
    });
    setClipboardMsg("session.clipboard.imageReceived");
  };

  /** The screen options and keymap the running session was started with. */
  const applied = useRef<string | null>(null);

  const connect = (
    choices: LaunchChoices = {
      screen: screenPick,
      outputName,
      keyboard: keyboardPick,
    },
  ) => {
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
    const plan = planLaunch(choices, hostSettings);
    if (!plan.ok) {
      setLaunchError(t("tab.badOutput"));
      setShowOptions(true);
      return;
    }
    stop();
    applied.current = launchKey(plan.options, plan.keymap);
    setLaunchError(null);
    setMessage(null);
    setStats(null);
    setCaptured(false);
    setWasCaptured(false);
    setRemoteText(false);
    setRemoteImageOffered(false);
    setClipboardMsg(null);
    setSuperOn(false);
    setLiveScreen(plan.screen);
    pendingText.current = null;

    let session: GliffSession;
    let input: InputController | null = null;
    let streaming = false;
    const surface = new Surface(
      { container, canvas, overlay },
      {
        onResize: (want) => session.requestResize(want),
        createDualRenderer: () => new DualRenderer(),
        onDualFailure: () => session.fallBackToSingle420(),
      },
    );
    surface.setPointerMode({
      headless: plan.screen === "headless",
      showLocalPointer,
    });
    session = new GliffSession(
      {
        hostId: hostNumber,
        maxWidth: MAX_STREAM.width,
        maxHeight: MAX_STREAM.height,
        ...(Object.keys(plan.options).length > 0
          ? { options: plan.options }
          : {}),
        dual420: dualSupported,
        keymap: plan.keymap,
      },
      {
        protocol,
        openSocket: () => openRelaySocket(app),
        webcodecs: browserWebCodecs(),
        now: () => performance.now(),
      },
      {
        state: (next) => {
          // Leaving the stream (ended, dropped, reconnecting): let go of
          // every held key, the Super latch included, so nothing sticks.
          if (streaming && next.phase !== "streaming") input?.releaseAll();
          streaming = next.phase === "streaming";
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
        remoteClipboardImageOffer: setRemoteImageOffered,
        remoteClipboardImage: receiveImage,
        reconnecting: setRetry,
      },
    );
    input = new InputController({
      element: surface.inputElement,
      sink: session,
      geometry: () => session.streamGeometry,
      wantsLocks: () => session.wantsLocks,
      onCapture: (value) => {
        setCaptured(value);
        if (value) setWasCaptured(true);
      },
      onSuperLatch: setSuperOn,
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

  const toggleLocalPointer = (value: boolean) => {
    setShowLocalPointer(value);
    storeFlag(LOCAL_POINTER_KEY, value);
    live.current?.surface.setPointerMode({
      headless: liveScreen === "headless",
      showLocalPointer: value,
    });
  };

  /**
   * A screen or keyboard change while connected: reconnect with it at once,
   * unless it changes nothing. A bad monitor name is shown, not applied.
   */
  const applyLive = (choices: LaunchChoices) => {
    if (!activeRef.current) {
      setLaunchError(null);
      return;
    }
    const plan = planLaunch(choices, hostSettings);
    if (!plan.ok) {
      setLaunchError(t("tab.badOutput"));
      return;
    }
    setLaunchError(null);
    if (launchKey(plan.options, plan.keymap) === applied.current) return;
    connect(choices);
  };

  const changeScreen = (value: ScreenPick) => {
    setScreenPick(value);
    // A monitor waits for its name (Enter, Apply or leaving the field).
    if (value === "output" && !outputName.trim()) return;
    applyLive({ screen: value, outputName, keyboard: keyboardPick });
  };

  const changeKeyboard = (value: KeyboardPick) => {
    setKeyboardPick(value);
    applyLive({ screen: screenPick, outputName, keyboard: value });
  };

  const applyMonitor = (force: boolean) => {
    if (!force && !outputName.trim()) return;
    applyLive({ screen: "output", outputName, keyboard: keyboardPick });
  };

  const toggleSuper = () => {
    const current = live.current;
    if (!current) return;
    // Straight back to the desktop, so the next key goes with Super.
    current.surface.inputElement.focus({ preventScroll: true });
    current.input.setSuperLatch(!current.input.superLatched);
  };

  const focusDesktop = () =>
    live.current?.surface.inputElement.focus({ preventScroll: true });

  const toggleFullscreen = async () => {
    const root = rootRef.current;
    const doc = root?.ownerDocument;
    if (!root || !doc) return;
    try {
      if (doc.fullscreenElement === root) {
        await doc.exitFullscreen();
      } else {
        if (typeof root.requestFullscreen !== "function") {
          throw new Error("no fullscreen");
        }
        await root.requestFullscreen();
        setLaunchError(null);
      }
    } catch {
      setLaunchError(t("session.fullscreen.unavailable"));
    }
    focusDesktop();
  };

  const toggleClipboard = (value: boolean) => {
    setClipboardOn(value);
    live.current?.session.setClipboardEnabled(value);
    setClipboardMsg(null);
    if (!value) {
      setRemoteText(false);
      setRemoteImageOffered(false);
    }
  };

  const sendClipboard = async () => {
    const local = await readLocalClipboard(
      (globalThis.navigator as Navigator | undefined)?.clipboard,
    );
    if (local.kind !== "items") {
      setClipboardMsg(`session.clipboard.${local.kind}`);
      return;
    }
    live.current?.session.offerClipboardItems({
      ...(local.text !== undefined ? { text: local.text } : {}),
      ...(local.image ? { image: local.image } : {}),
    });
    setClipboardMsg(
      local.image ? "session.clipboard.sentImage" : "session.clipboard.sent",
    );
  };

  const error = state.error ? errorText(state.error) : null;
  const showEmpty = phase === "idle" || phase === "ended" || phase === "error";
  const plannedHeadless =
    (screenPick === "host"
      ? hostSettings.enabled && hostSettings.screen === "headless"
      : screenPick === "headless") || liveScreen === "headless";

  const hostScreenLabel = t(
    `settings.host.screen.${hostSettings.enabled ? hostSettings.screen : "focused"}`,
  );
  const hostKeyboardLabel =
    hostSettings.enabled && hostSettings.keyboardLayout
      ? hostSettings.keyboardLayout
      : t("session.keyboard.remote");

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-col gap-2 overflow-hidden bg-background p-3"
    >
      <div className="flex flex-wrap items-end gap-2">
        <h2 className="mr-auto self-center text-base font-semibold">
          {host ? `${t("tab.heading")}: ${host.name}` : t("tab.heading")}
        </h2>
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
        <Button
          variant={superOn ? "default" : "outline"}
          size="sm"
          className={
            superOn
              ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
              : undefined
          }
          aria-pressed={superOn}
          title={t(superOn ? "session.super.on" : "session.super.hint")}
          disabled={phase !== "streaming"}
          // Keep focus on the desktop: no focus moves to the button.
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleSuper}
        >
          {t("session.super.label")}
        </Button>
        <Button
          variant={fullscreen ? "default" : "outline"}
          size="icon-sm"
          aria-pressed={fullscreen}
          aria-label={t(
            fullscreen ? "session.fullscreen.exit" : "session.fullscreen.enter",
          )}
          title={t(
            fullscreen
              ? "session.fullscreen.exitHint"
              : "session.fullscreen.enterHint",
          )}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void toggleFullscreen()}
        >
          {fullscreen ? <Minimize /> : <Maximize />}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
        >
          {t("session.options.toggle")}
        </Button>
        {active ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              // Let go of held keys (and the Super latch) before the Bye.
              live.current?.input.releaseAll();
              live.current?.session.disconnect();
            }}
          >
            {t("tab.disconnect")}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!hostId || !Number.isInteger(hostNumber)}
            onClick={() => connect()}
          >
            {t("tab.connect")}
          </Button>
        )}
      </div>

      {showOptions && (
        <div
          data-testid="gliff-options"
          className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto rounded border border-border p-2"
        >
          <section
            aria-label={t("session.options.screenGroup")}
            className="flex flex-col gap-2"
          >
            <h3 className="text-xs font-semibold text-muted-foreground">
              {t("session.options.screenGroup")}
            </h3>
            <div className="flex flex-wrap items-end gap-2">
              <SelectField
                className="min-w-52"
                label={t("session.screen.label")}
                value={screenPick}
                onChange={(value) => changeScreen(value as ScreenPick)}
                options={[
                  {
                    value: "host",
                    label: t("session.screen.host", { value: hostScreenLabel }),
                  },
                  {
                    value: "focused",
                    label: t("settings.host.screen.focused"),
                  },
                  {
                    value: "headless",
                    label: t("settings.host.screen.headless"),
                  },
                  { value: "output", label: t("settings.host.screen.output") },
                ]}
              />
              {screenPick === "output" && (
                <div
                  className="flex items-end gap-1"
                  data-testid="gliff-monitor"
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    applyMonitor(true);
                  }}
                  onBlur={(e) => {
                    // Leaving the name field (not for the Apply button).
                    if (e.currentTarget.contains(e.relatedTarget as Node)) {
                      return;
                    }
                    applyMonitor(false);
                  }}
                >
                  <TextField
                    className="w-40"
                    label={t("settings.host.outputName.label")}
                    placeholder={t("settings.host.outputName.placeholder")}
                    value={outputName}
                    mono
                    onChange={setOutputName}
                  />
                  {active && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => applyMonitor(true)}
                    >
                      {t("session.options.apply")}
                    </Button>
                  )}
                </div>
              )}
              <SelectField
                className="min-w-44"
                label={t("session.keyboard.label")}
                value={keyboardPick}
                onChange={changeKeyboard}
                options={[
                  {
                    value: "host",
                    label: t("session.keyboard.host", {
                      value: hostKeyboardLabel,
                    }),
                  },
                  { value: "remote", label: t("session.keyboard.remote") },
                  ...KEYBOARD_LAYOUTS.map((layout) => ({
                    value: layout,
                    label: layout,
                  })),
                ]}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("session.options.screenHint")}
            </p>
          </section>
          <section
            aria-label={t("session.options.liveGroup")}
            className="flex flex-col gap-2 border-t border-border pt-2"
          >
            <h3 className="text-xs font-semibold text-muted-foreground">
              {t("session.options.liveGroup")}
            </h3>
            {plannedHeadless && (
              <SwitchRow
                label={t("session.pointer.toggle")}
                description={t("session.pointer.hint")}
                checked={showLocalPointer}
                onChange={toggleLocalPointer}
              />
            )}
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
                  onClick={() => live.current?.session.requestClipboard("text")}
                >
                  {t("session.clipboard.get")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={phase !== "streaming" || !remoteImageOffered}
                  onClick={() =>
                    live.current?.session.requestClipboard("image")
                  }
                >
                  {t("session.clipboard.getImage")}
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
                {received && (
                  <a
                    className="flex items-center gap-2 text-xs underline"
                    href={received.url}
                    download={received.name}
                    data-testid="gliff-received-image"
                  >
                    <img
                      src={received.url}
                      alt=""
                      className="h-10 max-w-24 rounded border border-border object-contain"
                    />
                    {t("session.clipboard.download")}
                  </a>
                )}
              </div>
            )}
          </section>
        </div>
      )}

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
      {launchError && (
        <p role="alert" className={`text-sm ${TONE_CLASS.bad}`}>
          {launchError}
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
        className="relative min-h-32 flex-1 overflow-hidden rounded bg-black"
        data-testid="gliff-video-area"
      >
        <canvas ref={canvasRef} aria-hidden />
        <canvas ref={overlayRef} aria-hidden />
        {showEmpty && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-white/70">
            <span>{t("tab.canvasEmpty")}</span>
            <span className="max-w-xl text-xs text-white/50">
              {t("tab.about")}
            </span>
          </div>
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

/** Compares what two launches ask the remote for. */
function launchKey(options: object, keymap: string): string {
  return JSON.stringify({ options, keymap });
}
