import { afterEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import {
  renderWithApp,
  type RenderedPluginApp,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import * as plugin from "../../src/frontend/index";
import manifestJson from "../../manifest.json";
import locales from "../../locales/en.json";

const manifest = manifestJson as unknown as PluginManifest;

let rendered: RenderedPluginApp | null = null;

afterEach(async () => {
  await rendered?.deactivate();
  rendered = null;
});

describe(`${manifest.id} activate`, () => {
  it("registers the rail item and tab", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    expect(rendered.registered.tabs()).toEqual(["gliff"]);
    expect(rendered.registered.railItems()).toEqual([
      expect.objectContaining({ id: "gliff", permission: "gliff.use" }),
    ]);
  });

  it("shows the placeholder text from the locale file", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    rendered.renderTab("gliff", { isVisible: true });
    expect(await screen.findByText(locales.tab.heading)).toBeTruthy();
    expect(screen.getByText(locales.tab.status)).toBeTruthy();
  });

  it("keeps plugin.name and plugin.description in step with the manifest", () => {
    expect(locales.plugin.name).toBe(manifest.name);
    expect(locales.plugin.description).toBe(manifest.description);
  });
});
