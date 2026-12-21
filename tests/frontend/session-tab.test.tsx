import { stubClientSession } from "./stub-protocol";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  renderWithApp,
  type RenderedPluginApp,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import * as plugin from "../../src/frontend/index";
import { setApp } from "../../src/frontend/runtime";
import { protocol } from "../../src/frontend/protocol";
import manifestJson from "../../manifest.json";
import locales from "../../locales/en.json";
import { ChromaMode, Codec, VideoPipeline } from "../../src/shared/gliff/types";
import type { ClientSessionEvent } from "../../src/shared/gliff/types";
import { FakeSocket, KEYFRAME, picture } from "./player/fakes";
import {
  AUTO_CONNECT_MAX_AGE_MS,
  autoConnectData,
  autoConnectRequest,
} from "../../src/frontend/auto-connect";

const manifest = manifestJson as unknown as PluginManifest;
const HOST = {
  id: "7",
  name: "desk",
  ip: "10.0.0.7",
  port: 22,
  enableSsh: true,
};

let rendered: RenderedPluginApp | null = null;
let sockets: FakeSocket[];
let wsRequests: string[];

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.scrollIntoView ??= () => {};
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => {};
});

beforeEach(() => {
  // jsdom has no 2D canvas; the player draws only when it has a context.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    null as never,
  );
  sockets = [];
  wsRequests = [];
  vi.stubGlobal(
    "WebSocket",
    class extends FakeSocket {
      constructor(
        public url: string,
        public protocols?: string[],
      ) {
        super();
        sockets.push(this);
      }
    },
  );
});

afterEach(async () => {
  await rendered?.deactivate();
  rendered = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setApp(null);
});

async function renderHostTab(tab?: Record<string, unknown>) {
  rendered = await renderWithApp(plugin, { manifest, locales, hosts: [HOST] });
  // Give the tab a socket source, as the shell's app has.
  const real = (await import("../../src/frontend/runtime")).getApp();
  setApp({
    ...(real as object),
    wsUrl: async (path: string) => {
      wsRequests.push(path);
      return {
        url: `ws://termix.test/plugin-ws/gliff${path}`,
        protocols: ["tok"],
      };
    },
  } as never);
  rendered.renderTab("gliff", {
    isVisible: true,
    host: HOST,
    ...(tab ? { tab } : {}),
  });
}

/** Opens the collapsed Options panel. */
async function openOptions() {
  const toggle = await screen.findByRole("button", {
    name: locales.session.options.toggle,
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByTestId("gliff-options")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  return screen.findByTestId("gliff-options");
}

/**
 * Picks `option` in the Options panel's select number `index` (0 screen,
 * 1 keyboard). The kit's SelectField does not tie its label to the trigger.
 */
async function pick(index: number, option: string) {
  const panel = await screen.findByTestId("gliff-options");
  const field = within(panel).getAllByRole("combobox")[index]!;
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(field.textContent).toContain(option));
}

let decoderOutputs: Array<(p: unknown) => void>;

function stubWebCodecs() {
  decoderOutputs = [];
  vi.stubGlobal(
    "VideoDecoder",
    Object.assign(
      class {
        state = "unconfigured";
        decodeQueueSize = 0;
        constructor(init: { output: (p: unknown) => void }) {
          decoderOutputs.push(init.output);
        }
        configure() {}
        decode(chunk: { timestamp: number }) {
          decoderOutputs.at(-1)!(picture(chunk.timestamp));
        }
        close() {}
      },
      { isConfigSupported: async () => ({ supported: true }) },
    ),
  );
  vi.stubGlobal(
    "EncodedVideoChunk",
    class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    },
  );
}

describe("session tab: opened from the host's gliff button", () => {
  it("connects at once for a fresh request", async () => {
    stubWebCodecs();
    await renderHostTab({ id: "t1", data: autoConnectData() });
    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(wsRequests).toEqual(["/session"]);
    expect(
      await screen.findByRole("button", { name: locales.tab.disconnect }),
    ).toBeTruthy();
  });

  it("waits for Connect when the request is stale (a restored tab)", async () => {
    stubWebCodecs();
    await renderHostTab({
      id: "t1",
      data: autoConnectData(Date.now() - AUTO_CONNECT_MAX_AGE_MS - 1_000),
    });
    expect(
      await screen.findByRole("button", { name: locales.tab.connect }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sockets).toHaveLength(0);
  });

  it("waits for Connect when opened without a request", async () => {
    stubWebCodecs();
    await renderHostTab({ id: "t1", data: {} });
    await screen.findByRole("button", { name: locales.tab.connect });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sockets).toHaveLength(0);
  });
});

describe("auto-connect request", () => {
  it("is fresh only within its window", () => {
    const now = 1_000_000;
    expect(autoConnectRequest(autoConnectData(now), now)).toBe(now);
    expect(
      autoConnectRequest(autoConnectData(now - AUTO_CONNECT_MAX_AGE_MS), now),
    ).toBe(now - AUTO_CONNECT_MAX_AGE_MS);
    expect(
      autoConnectRequest(
        autoConnectData(now - AUTO_CONNECT_MAX_AGE_MS - 1),
        now,
      ),
    ).toBeNull();
    expect(autoConnectRequest(autoConnectData(now + 5), now)).toBeNull();
    expect(autoConnectRequest(undefined, now)).toBeNull();
    expect(autoConnectRequest({ autoConnect: true }, now)).toBeNull();
    expect(autoConnectRequest({ autoConnect: { at: "x" } }, now)).toBeNull();
  });
});

describe("session tab", () => {
  it("explains a browser with no WebCodecs", async () => {
    await renderHostTab();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    const error = await screen.findByTestId("gliff-error");
    expect(error.textContent).toBe(locales.session.errors.noWebCodecs);
    expect(screen.getByRole("status").textContent).toBe(locales.status.error);
    expect(sockets).toHaveLength(0);
  });

  it("opens the relay socket for the host and shows connecting", async () => {
    stubWebCodecs();
    await renderHostTab();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(wsRequests).toEqual(["/session"]);
    const socket = sockets[0] as FakeSocket & {
      url: string;
      protocols?: string[];
    };
    expect(socket.url).toBe("ws://termix.test/plugin-ws/gliff/session");
    expect(socket.protocols).toEqual(["tok"]);
    socket.open();
    expect(socket.controls).toEqual([{ type: "open", v: 1, hostId: 7 }]);
    expect(screen.getByRole("status").textContent).toBe(
      locales.status.connecting,
    );
    const disconnect = screen.getByRole("button", {
      name: locales.tab.disconnect,
    });
    fireEvent.click(disconnect);
    expect(socket.closed).toBe(1000);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(locales.status.ended),
    );
    expect(
      screen.getByRole("button", { name: locales.tab.connect }),
    ).toBeTruthy();
  });

  it("shows a host key refusal exactly as core worded it, without retrying", async () => {
    stubWebCodecs();
    await renderHostTab();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const message =
      "The host key for desk is not trusted yet. Open a terminal to it once.";
    sockets[0].open();
    sockets[0].control({ type: "error", code: "host_key_unverified", message });
    sockets[0].drop();
    const error = await screen.findByTestId("gliff-error");
    expect(error.textContent).toBe(message);
    expect(screen.getByRole("status").textContent).toBe(locales.status.error);
    expect(sockets).toHaveLength(1);
  });

  it("explains a missing gliff-server", async () => {
    stubWebCodecs();
    await renderHostTab();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    sockets[0].control({
      type: "error",
      code: "server_missing",
      message: "exit 127",
    });
    sockets[0].drop();
    expect((await screen.findByTestId("gliff-error")).textContent).toBe(
      locales.session.errors.server_missing,
    );
  });

  it("keeps the clipboard off until the switch is flipped, then offers buttons", async () => {
    await renderHostTab();
    await openOptions();
    expect(
      screen.queryByRole("button", { name: locales.session.clipboard.send }),
    ).toBeNull();
    fireEvent.click(
      await screen.findByRole("switch", {
        name: locales.session.clipboard.toggle,
      }),
    );
    const send = await screen.findByRole("button", {
      name: locales.session.clipboard.send,
    });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: locales.session.clipboard.get,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: locales.session.clipboard.getImage,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("does not show the stats overlay while not streaming", async () => {
    await renderHostTab();
    await openOptions();
    fireEvent.click(
      await screen.findByRole("switch", { name: locales.session.stats.toggle }),
    );
    expect(screen.queryByTestId("gliff-stats")).toBeNull();
  });

  it("plays a stream: streaming status, capture hints and the stats overlay", async () => {
    stubWebCodecs();
    const script: ClientSessionEvent[][] = [
      [
        {
          type: "ready",
          helloAck: {
            type: "HelloAck",
            version: 1,
            session: { headless: false, output: "DP-1" },
            outputs: [],
            features: [],
          },
        },
        {
          type: "streamConfig",
          config: {
            type: "StreamConfig",
            codec: Codec.H264,
            chroma: ChromaMode.Single420,
            pipeline: VideoPipeline.Cpu,
            width: 1280,
            height: 720,
            scaleMilli: 1000,
            extradata: new Uint8Array(),
            viewWidth: 1280,
            viewHeight: 720,
            fpsCap: 60,
          },
        },
      ],
      [
        {
          type: "video",
          frame: {
            type: "VideoFrame",
            frameId: 1,
            ptsUs: 0,
            keyframe: true,
            damage: [],
            dataLen: KEYFRAME.length,
            auxLen: 0,
          },
          data: KEYFRAME,
          aux: new Uint8Array(),
        },
      ],
    ];
    stubClientSession(() => {
      let ready = false;
      return {
        get ready() {
          return ready;
        },
        hello: () => new Uint8Array([1]),
        receive: () => {
          const events = script.shift() ?? [];
          if (events.some((e) => e.type === "ready")) ready = true;
          return { events, send: [] };
        },
      };
    });
    await renderHostTab();
    await openOptions();
    fireEvent.click(
      await screen.findByRole("switch", { name: locales.session.stats.toggle }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    socket.open();
    socket.control({ type: "status", phase: "relaying" });
    socket.binary(new Uint8Array([1]));
    socket.binary(new Uint8Array([2]));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        locales.status.streaming,
      ),
    );
    expect(screen.getByText(locales.session.clickToCapture)).toBeTruthy();
    expect(screen.queryByText(locales.tab.canvasEmpty)).toBeNull();

    const canvas = screen
      .getByTestId("gliff-video-area")
      .querySelector("canvas")!;
    expect(canvas.width).toBe(1280);
    canvas.focus();
    await waitFor(() =>
      expect(screen.getByText(locales.session.captured)).toBeTruthy(),
    );
    canvas.blur();
    await waitFor(() =>
      expect(screen.getByText(locales.session.released)).toBeTruthy(),
    );

    const overlay = await screen.findByTestId(
      "gliff-stats",
      {},
      { timeout: 3000 },
    );
    expect(overlay.textContent).toContain("1280×720");
    expect(overlay.textContent).toContain(locales.session.pipeline.cpu);
    expect(overlay.textContent).toContain(locales.session.chroma.single420);

    fireEvent.click(
      screen.getByRole("button", { name: locales.tab.disconnect }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(locales.status.ended),
    );
  });

  it("sends no screen options when the host default is kept", async () => {
    stubWebCodecs();
    await renderHostTab();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.connect }),
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    expect(sockets[0].controls).toEqual([{ type: "open", v: 1, hostId: 7 }]);
  });

  it("opens a private headless screen when picked for this session", async () => {
    stubWebCodecs();
    await renderHostTab();
    await openOptions();
    expect(
      screen.queryByRole("switch", { name: locales.session.pointer.toggle }),
    ).toBeNull();
    await pick(0, locales.settings.host.screen.headless);
    // The local pointer switch shows only for a headless screen.
    expect(
      await screen.findByRole("switch", {
        name: locales.session.pointer.toggle,
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: locales.tab.connect }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    expect(sockets[0].controls).toEqual([
      { type: "open", v: 1, hostId: 7, options: { headless: true } },
    ]);
  });

  it("shows one monitor by name, refusing a bad name before connecting", async () => {
    stubWebCodecs();
    await renderHostTab();
    await openOptions();
    await pick(0, locales.settings.host.screen.output);
    const name = await screen.findByPlaceholderText(
      locales.settings.host.outputName.placeholder,
    );
    fireEvent.change(name, { target: { value: "DP 1;" } });
    fireEvent.click(screen.getByRole("button", { name: locales.tab.connect }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      locales.tab.badOutput,
    );
    expect(sockets).toHaveLength(0);

    fireEvent.change(name, { target: { value: "HDMI-A-1" } });
    fireEvent.click(screen.getByRole("button", { name: locales.tab.connect }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    expect(sockets[0].controls).toEqual([
      { type: "open", v: 1, hostId: 7, options: { output: "HDMI-A-1" } },
    ]);
  });

  it("sends the focused screen explicitly when picked over the host's", async () => {
    stubWebCodecs();
    await renderHostTab();
    await openOptions();
    await pick(0, locales.settings.host.screen.focused);
    fireEvent.click(screen.getByRole("button", { name: locales.tab.connect }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    expect(sockets[0].controls[0]).toMatchObject({
      options: { output: "auto" },
    });
  });
});

// -- 1.2.1: Super button, Right Alt sends Super, live session settings -----

const STREAM_SCRIPT = (): ClientSessionEvent[][] => [
  [
    {
      type: "ready",
      helloAck: {
        type: "HelloAck",
        version: 1,
        session: { headless: false, output: "DP-1" },
        outputs: [],
        features: [],
      },
    },
    {
      type: "streamConfig",
      config: {
        type: "StreamConfig",
        codec: Codec.H264,
        chroma: ChromaMode.Single420,
        pipeline: VideoPipeline.Gpu,
        width: 1280,
        height: 720,
        scaleMilli: 1000,
        extradata: new Uint8Array(),
        viewWidth: 1280,
        viewHeight: 720,
        fpsCap: 60,
      },
    },
  ],
  [
    {
      type: "video",
      frame: {
        type: "VideoFrame",
        frameId: 1,
        ptsUs: 0,
        keyframe: true,
        damage: [],
        dataLen: KEYFRAME.length,
        auxLen: 0,
      },
      data: KEYFRAME,
      aux: new Uint8Array(),
    },
  ],
];

/** Every client session's options, and every client message sent. */
let sessionOptions: Array<Record<string, unknown>>;
let sentMsgs: Array<Record<string, unknown>>;

function stubStreaming() {
  stubWebCodecs();
  sessionOptions = [];
  sentMsgs = [];
  vi.spyOn(protocol, "encodeClientFrame").mockImplementation((msg) => {
    sentMsgs.push(msg as unknown as Record<string, unknown>);
    return new Uint8Array();
  });
  stubClientSession((options) => {
    sessionOptions.push(options as unknown as Record<string, unknown>);
    const script = STREAM_SCRIPT();
    let ready = false;
    return {
      get ready() {
        return ready;
      },
      hello: () => new Uint8Array([1]),
      receive: () => {
        const events = script.shift() ?? [];
        if (events.some((e) => e.type === "ready")) ready = true;
        return { events, send: [] };
      },
    };
  });
}

/** Plays socket `index` up to streaming. */
async function stream(index: number) {
  await waitFor(() => expect(sockets.length).toBeGreaterThan(index));
  const socket = sockets[index]!;
  socket.open();
  socket.control({ type: "status", phase: "relaying" });
  socket.binary(new Uint8Array([1]));
  socket.binary(new Uint8Array([2]));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(
      locales.status.streaming,
    ),
  );
  return socket;
}

async function connectAndStream() {
  stubStreaming();
  await renderHostTab();
  fireEvent.click(
    await screen.findByRole("button", { name: locales.tab.connect }),
  );
  return stream(0);
}

const superButton = () =>
  screen.getByRole("button", {
    name: locales.session.super.label,
  }) as HTMLButtonElement;
const canvas = () =>
  screen.getByTestId("gliff-video-area").querySelector("canvas")!;
const metaKeys = () =>
  sentMsgs.filter((m) => m.type === "Key" && m.keycode === 125);

describe("session tab: Super button", () => {
  it("is off and disabled until the stream plays", async () => {
    stubStreaming();
    await renderHostTab();
    expect(superButton().disabled).toBe(true);
    expect(superButton().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: locales.tab.connect }));
    await stream(0);
    expect(superButton().disabled).toBe(false);
    expect(superButton().title).toBe(locales.session.super.hint);
  });

  it("sends Super + the next key once, keeping focus on the desktop", async () => {
    await connectAndStream();
    // Pressing the button does not move focus away from the desktop.
    expect(fireEvent.mouseDown(superButton())).toBe(false);
    fireEvent.click(superButton());
    expect(superButton().getAttribute("aria-pressed")).toBe("true");
    expect(superButton().title).toBe(locales.session.super.on);
    expect(document.activeElement).toBe(canvas());
    expect(metaKeys()).toEqual([{ type: "Key", keycode: 125, pressed: true }]);

    // Super + W: the key goes straight to the remote with Super held,
    // then Super lets go on its own.
    fireEvent.keyDown(canvas(), { code: "KeyW" });
    fireEvent.keyUp(canvas(), { code: "KeyW" });
    expect(
      sentMsgs
        .filter((m) => m.type === "Key")
        .map((m) => [m.keycode, m.pressed]),
    ).toEqual([
      [125, true],
      [17, true],
      [17, false],
      [125, false],
    ]);
    await waitFor(() =>
      expect(superButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(superButton().title).toBe(locales.session.super.hint);
  });

  it("keeps Super through Shift for Super + Shift + 2", async () => {
    await connectAndStream();
    fireEvent.click(superButton());
    fireEvent.keyDown(canvas(), { code: "ShiftLeft" });
    expect(superButton().getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(canvas(), { code: "Digit2" });
    fireEvent.keyUp(canvas(), { code: "Digit2" });
    fireEvent.keyUp(canvas(), { code: "ShiftLeft" });
    expect(
      sentMsgs
        .filter((m) => m.type === "Key")
        .map((m) => [m.keycode, m.pressed]),
    ).toEqual([
      [125, true],
      [42, true],
      [3, true],
      [3, false],
      [125, false],
      [42, false],
    ]);
    await waitFor(() =>
      expect(superButton().getAttribute("aria-pressed")).toBe("false"),
    );
  });

  it("cancels on a second click", async () => {
    await connectAndStream();
    fireEvent.click(superButton());
    fireEvent.click(superButton());
    expect(superButton().getAttribute("aria-pressed")).toBe("false");
    expect(metaKeys()).toEqual([
      { type: "Key", keycode: 125, pressed: true },
      { type: "Key", keycode: 125, pressed: false },
    ]);
    expect(document.activeElement).toBe(canvas());
  });

  it("lets go of Super when the window loses focus", async () => {
    await connectAndStream();
    fireEvent.click(superButton());
    window.dispatchEvent(new Event("blur"));
    await waitFor(() =>
      expect(superButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(metaKeys().at(-1)).toEqual({
      type: "Key",
      keycode: 125,
      pressed: false,
    });
  });

  it("lets go of Super before disconnecting", async () => {
    await connectAndStream();
    fireEvent.click(superButton());
    fireEvent.click(
      screen.getByRole("button", { name: locales.tab.disconnect }),
    );
    const types = sentMsgs.map((m) =>
      m.type === "Key" ? `Key${m.pressed ? "+" : "-"}` : m.type,
    );
    expect(types.indexOf("Key-")).toBeGreaterThan(-1);
    expect(types.indexOf("Key-")).toBeLessThan(types.indexOf("Bye"));
    await waitFor(() =>
      expect(superButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(superButton().disabled).toBe(true);
  });

  it("lets go of Super when the stream drops", async () => {
    await connectAndStream();
    fireEvent.click(superButton());
    sockets[0]!.drop();
    await waitFor(() =>
      expect(superButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(superButton().disabled).toBe(true);
  });
});

describe("session tab: Super remap removed", () => {
  afterEach(() => localStorage.clear());

  it("has no remap in Options and forgets what 1.2.1/1.2.2 stored", async () => {
    localStorage.setItem("gliff.superKey", "right-ctrl");
    localStorage.setItem("gliff.rightAltSuper", "1");
    await connectAndStream();
    await waitFor(() =>
      expect(localStorage.getItem("gliff.superKey")).toBeNull(),
    );
    expect(localStorage.getItem("gliff.rightAltSuper")).toBeNull();
    const panel = await openOptions();
    const live = within(panel).getByRole("region", {
      name: locales.session.options.liveGroup,
    });
    expect(within(live).queryByRole("combobox")).toBeNull();
    // Right Ctrl is Right Ctrl.
    canvas().focus();
    fireEvent.keyDown(canvas(), { code: "ControlRight" });
    expect(metaKeys()).toEqual([]);
    expect(sentMsgs.filter((m) => m.type === "Key").at(-1)).toEqual({
      type: "Key",
      keycode: 97,
      pressed: true,
    });
  });
});

describe("session tab: fullscreen", () => {
  let fullscreenElement: Element | null;
  let lock: ReturnType<typeof vi.fn>;
  let unlock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fullscreenElement = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement,
    });
    document.exitFullscreen = vi.fn(async () => {
      fullscreenElement = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    HTMLElement.prototype.requestFullscreen = vi.fn(async function (
      this: HTMLElement,
    ) {
      fullscreenElement = this;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    lock = vi.fn(async () => {});
    unlock = vi.fn();
    Object.defineProperty(navigator, "keyboard", {
      configurable: true,
      value: { lock, unlock },
    });
  });

  afterEach(() => {
    delete (document as { fullscreenElement?: unknown }).fullscreenElement;
    delete (HTMLElement.prototype as { requestFullscreen?: unknown })
      .requestFullscreen;
    delete (document as { exitFullscreen?: unknown }).exitFullscreen;
    delete (navigator as { keyboard?: unknown }).keyboard;
  });

  const fullscreenButton = () =>
    screen.getByRole("button", {
      name: new RegExp(
        `^(${locales.session.fullscreen.enter}|${locales.session.fullscreen.exit})$`,
      ),
    }) as HTMLButtonElement;

  it("fills the screen with the whole tab, locks the keyboard and comes back", async () => {
    await connectAndStream();
    const button = fullscreenButton();
    expect(button.getAttribute("aria-label")).toBe(
      locales.session.fullscreen.enter,
    );
    expect(button.title).toBe(locales.session.fullscreen.enterHint);
    expect(fireEvent.mouseDown(button)).toBe(false);
    fireEvent.click(button);
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("true"),
    );
    // The tab (toolbar included) is what fills the screen.
    expect(fullscreenElement).toBe(
      screen.getByTestId("gliff-video-area").closest(".bg-background"),
    );
    expect(fullscreenElement!.contains(superButton())).toBe(true);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock.mock.calls[0]).toEqual([]); // every key, Escape included
    expect(document.activeElement).toBe(canvas());
    expect(fullscreenButton().getAttribute("aria-label")).toBe(
      locales.session.fullscreen.exit,
    );

    fireEvent.click(fullscreenButton());
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(unlock).toHaveBeenCalled();
    expect(document.activeElement).toBe(canvas());
  });

  it("unlocks when fullscreen ends some other way (hold Esc)", async () => {
    await connectAndStream();
    fireEvent.click(fullscreenButton());
    await waitFor(() => expect(lock).toHaveBeenCalled());
    unlock.mockClear();
    fullscreenElement = null;
    document.dispatchEvent(new Event("fullscreenchange"));
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(unlock).toHaveBeenCalled();
  });

  it("still goes fullscreen when keyboard lock is refused or missing", async () => {
    lock.mockRejectedValue(new Error("NotAllowedError: permissions policy"));
    await connectAndStream();
    fireEvent.click(fullscreenButton());
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("true"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(fullscreenButton());
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("false"),
    );

    delete (navigator as { keyboard?: unknown }).keyboard;
    fireEvent.click(fullscreenButton());
    await waitFor(() =>
      expect(fullscreenButton().getAttribute("aria-pressed")).toBe("true"),
    );
  });

  it("says so when the page may not go fullscreen", async () => {
    HTMLElement.prototype.requestFullscreen = vi.fn(async () => {
      throw new TypeError("Disallowed by permissions policy");
    });
    await connectAndStream();
    fireEvent.click(fullscreenButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      locales.session.fullscreen.unavailable,
    );
    expect(fullscreenButton().getAttribute("aria-pressed")).toBe("false");
    expect(lock).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
  });

  it("unlocks and leaves fullscreen when the tab closes", async () => {
    await connectAndStream();
    fireEvent.click(fullscreenButton());
    await waitFor(() => expect(lock).toHaveBeenCalled());
    unlock.mockClear();
    cleanup(); // unmounts the tab
    expect(unlock).toHaveBeenCalled();
    expect(document.exitFullscreen).toHaveBeenCalled();
  });
});

describe("session tab: live screen and keyboard", () => {
  afterEach(() => localStorage.clear());

  it("keeps screen and keyboard unlocked while connected, grouped apart from live switches", async () => {
    await connectAndStream();
    const panel = await openOptions();
    const settings = within(panel).getByRole("region", {
      name: locales.session.options.screenGroup,
    });
    const boxes = within(settings).getAllByRole("combobox");
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect((box as HTMLButtonElement).disabled).toBe(false);
    }
    expect(
      within(settings).getByText(locales.session.options.screenHint),
    ).toBeTruthy();
    const live = within(panel).getByRole("region", {
      name: locales.session.options.liveGroup,
    });
    for (const name of [
      locales.session.stats.toggle,
      locales.session.clipboard.toggle,
    ]) {
      expect(within(live).getByRole("switch", { name })).toBeTruthy();
    }
  });

  it("reconnects at once with a new screen", async () => {
    await connectAndStream();
    await openOptions();
    await pick(0, locales.settings.host.screen.headless);
    await waitFor(() => expect(sockets).toHaveLength(2));
    expect(sockets[0]!.closed).toBeDefined();
    expect(sentMsgs.some((m) => m.type === "Bye")).toBe(true);
    const next = await stream(1);
    expect(next.controls[0]).toEqual({
      type: "open",
      v: 1,
      hostId: 7,
      options: { headless: true },
    });
  });

  it("reconnects at once with a new keyboard layout", async () => {
    await connectAndStream();
    await openOptions();
    await pick(1, "de");
    await waitFor(() => expect(sockets).toHaveLength(2));
    await stream(1);
    expect(sessionOptions).toHaveLength(2);
    expect(sessionOptions[1]!.keymap).toContain("pc+de+inet(evdev)");
    expect(sessionOptions[0]!.keymap ?? "").toBe("");
  });

  it("does not reconnect for a keyboard change while not connected", async () => {
    stubStreaming();
    await renderHostTab();
    await openOptions();
    await pick(1, "fr");
    expect(sockets).toHaveLength(0);
  });

  it("applies a monitor only once a valid name is given", async () => {
    await connectAndStream();
    await openOptions();
    await pick(0, locales.settings.host.screen.output);
    // No name yet: nothing happens.
    expect(sockets).toHaveLength(1);
    const name = await screen.findByPlaceholderText(
      locales.settings.host.outputName.placeholder,
    );
    fireEvent.change(name, { target: { value: "D" } });
    fireEvent.change(name, { target: { value: "DP 1;" } });
    // Typing alone never reconnects.
    expect(sockets).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: locales.session.options.apply }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      locales.tab.badOutput,
    );
    expect(sockets).toHaveLength(1);

    // Enter applies a valid name.
    fireEvent.change(name, { target: { value: "HDMI-A-1" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(sockets).toHaveLength(2));
    const second = await stream(1);
    expect(second.controls[0]).toMatchObject({
      options: { output: "HDMI-A-1" },
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // Leaving the field applies a changed name; the same name again does not.
    const field = await screen.findByPlaceholderText(
      locales.settings.host.outputName.placeholder,
    );
    fireEvent.focusOut(field);
    expect(sockets).toHaveLength(2);
    fireEvent.change(field, { target: { value: "DP-2" } });
    fireEvent.focusOut(field);
    await waitFor(() => expect(sockets).toHaveLength(3));
    const third = await stream(2);
    expect(third.controls[0]).toMatchObject({ options: { output: "DP-2" } });
  });
});
