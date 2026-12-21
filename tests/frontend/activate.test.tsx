import "./stub-protocol";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  renderWithApp,
  type RenderedPluginApp,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginApiClient } from "@termix-ssh/plugin-sdk/frontend";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import * as plugin from "../../src/frontend/index";
import manifestJson from "../../manifest.json";
import locales from "../../locales/en.json";

const manifest = manifestJson as unknown as PluginManifest;

const ENABLED_HOST = {
  id: "9",
  name: "studio",
  ip: "10.0.0.9",
  port: 22,
  enableSsh: true,
  pluginSettings: { gliff: { enableGliff: true } },
};

const HOSTS = [
  { id: "7", name: "desk", ip: "10.0.0.7", port: 22, enableSsh: true },
  { id: "8", name: "laptop", ip: "10.0.0.8", port: 22, enableSsh: true },
];

let rendered: RenderedPluginApp | null = null;

// The UI kit's select is Radix; jsdom lacks the pointer and scroll calls it makes.
beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.scrollIntoView ??= () => {};
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => {};
});

afterEach(async () => {
  await rendered?.deactivate();
  rendered = null;
});

function stubApi(get: (url: string) => Promise<unknown>): PluginApiClient {
  const refuse = async () => {
    throw new Error("not used");
  };
  return {
    get: (async (url: string) => ({ data: await get(url) })) as never,
    post: refuse,
    put: refuse,
    patch: refuse,
    delete: refuse,
  };
}

function httpError(status: number, data: unknown) {
  return Object.assign(new Error(`HTTP ${status}`), {
    response: { status, data },
  });
}

describe(`${manifest.id} activate`, () => {
  it("registers the rail item, tab and host action", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    expect(rendered.registered.tabs()).toEqual(["gliff"]);
    expect(rendered.registered.railItems()).toEqual([
      expect.objectContaining({ id: "gliff", permission: "gliff.use" }),
    ]);
    expect(
      rendered.registered.hostActions().map((a) => [a.id, a.tabType]),
    ).toEqual(
      expect.arrayContaining([
        ["gliff-connect", "gliff"],
        ["gliff", "gliff"],
      ]),
    );
    expect(rendered.registered.hostActions()).toHaveLength(2);
  });

  it("offers only the 1.0 Open in gliff entry for hosts without gliff on", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    const actions = rendered.registered.hostActionsFor(HOSTS[0]);
    expect(actions.map((a) => a.id)).toEqual(["gliff"]);
    expect(actions[0]).toMatchObject({ kind: "open", tray: false });
    expect(
      rendered.registered.hostActionsFor({ ...HOSTS[0], enableSsh: false }),
    ).toHaveLength(0);
  });

  it("puts a gliff connect button on hosts with gliff on in Edit Host", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    const actions = rendered.registered.hostActionsFor(ENABLED_HOST);
    expect(actions.map((a) => a.id)).toEqual(["gliff-connect"]);
    expect(actions[0]).toMatchObject({
      kind: "connect",
      tray: true,
      tabType: "gliff",
      titleKey: "gliff:hostAction.connect",
    });
    // Below the SSH terminal (100), so gliff never becomes the default.
    expect(actions[0]!.priority).toBeLessThan(30);
    expect(
      rendered.registered.hostActionsFor({ ...ENABLED_HOST, enableSsh: false }),
    ).toHaveLength(0);
  });

  it("the button opens the host's gliff tab with a fresh connect request", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    const [action] = rendered.registered.hostActionsFor(ENABLED_HOST);
    const openTab = vi.fn();
    const before = Date.now();
    action!.run!(ENABLED_HOST as never, { openTab } as never);
    expect(openTab).toHaveBeenCalledTimes(1);
    const [host, type, options] = openTab.mock.calls[0]!;
    expect(host).toMatchObject({ id: "9", name: "studio" });
    expect(type).toBe("gliff");
    const at = (options as { data: { autoConnect: { at: number } } }).data
      .autoConnect.at;
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it("declares the Edit Host section and has every label", () => {
    const section = manifest.contributes?.settings?.host;
    expect(section).toMatchObject({
      enableKey: "enableGliff",
      editorGroup: "ssh",
    });
    const keys = [
      section!.enableLabelKey!,
      section!.enableDescriptionKey!,
      ...section!.fields.flatMap((f) => [
        f.labelKey!,
        f.descriptionKey!,
        ...(f.options ?? []).map((o) => o.labelKey),
      ]),
      "hostAction.connect",
      "hostAction.title",
      "tab.enabledHost",
    ];
    for (const key of keys) {
      const value = key
        .split(".")
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)?.[part],
          locales,
        );
      expect(typeof value, key).toBe("string");
    }
  });

  it("shows the session shell from the locale file", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales, hosts: HOSTS });
    rendered.renderTab("gliff", { isVisible: true });
    expect(await screen.findByText(locales.tab.heading)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(locales.status.idle);
    expect(screen.getByText(locales.tab.canvasEmpty)).toBeTruthy();
    const connect = screen.getByRole("button", {
      name: locales.tab.connect,
    }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    const check = screen.getByRole("button", {
      name: locales.tab.check,
    }) as HTMLButtonElement;
    expect(check.disabled).toBe(true);
  });

  it("checks a picked host and shows the version", async () => {
    const calls: string[] = [];
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      hosts: HOSTS,
      api: stubApi(async (url) => {
        calls.push(url);
        return {
          installed: true,
          path: "/usr/bin/gliff-server",
          version: "gliff-server 0.5.1",
        };
      }),
    });
    rendered.renderTab("gliff", { isVisible: true });
    const picker = await screen.findByRole("combobox");
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "laptop" }));
    await waitFor(() => expect(picker.textContent).toContain("laptop"));
    fireEvent.click(screen.getByRole("button", { name: locales.tab.check }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "gliff-server 0.5.1 found at /usr/bin/gliff-server.",
    );
    expect(calls).toEqual(["/hosts/8/server"]);
  });

  it("checks the tab's own host without a picker", async () => {
    const calls: string[] = [];
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      hosts: HOSTS,
      api: stubApi(async (url) => {
        calls.push(url);
        return { installed: false };
      }),
    });
    rendered.renderTab("gliff", { isVisible: true, host: HOSTS[0] });
    expect(screen.queryByLabelText(locales.tab.hostLabel)).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.check }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      locales.check.notInstalled,
    );
    expect(calls).toEqual(["/hosts/7/server"]);
  });

  it("shows core's host key message as given", async () => {
    const coreMessage =
      "The host key for desk is not trusted yet. Open a terminal to it once.";
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      hosts: HOSTS,
      api: stubApi(async () => {
        throw httpError(409, {
          error: "host_key_unverified",
          message: coreMessage,
        });
      }),
    });
    rendered.renderTab("gliff", { isVisible: true, host: HOSTS[0] });
    fireEvent.click(
      await screen.findByRole("button", { name: locales.tab.check }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(coreMessage);
  });

  it("lists hosts with gliff on first in the sidebar picker, marked", async () => {
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      hosts: [...HOSTS, ENABLED_HOST],
    });
    rendered.renderTab("gliff", { isVisible: true });
    const picker = await screen.findByRole("combobox");
    fireEvent.keyDown(picker, { key: "Enter" });
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "studio (gliff on)",
      "desk",
      "laptop",
    ]);
  });

  it("keeps plugin.name and plugin.description in step with the manifest", () => {
    expect(locales.plugin.name).toBe(manifest.name);
    expect(locales.plugin.description).toBe(manifest.description);
  });
});
