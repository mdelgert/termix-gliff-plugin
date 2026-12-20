import "./stub-protocol";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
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
    expect(rendered.registered.hostActions()).toEqual([
      expect.objectContaining({ id: "gliff", tabType: "gliff" }),
    ]);
  });

  it("offers the host action only for hosts with SSH on", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    expect(rendered.registered.hostActionsFor(HOSTS[0])).toHaveLength(1);
    expect(
      rendered.registered.hostActionsFor({ ...HOSTS[0], enableSsh: false }),
    ).toHaveLength(0);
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

  it("keeps plugin.name and plugin.description in step with the manifest", () => {
    expect(locales.plugin.name).toBe(manifest.name);
    expect(locales.plugin.description).toBe(manifest.description);
  });
});
