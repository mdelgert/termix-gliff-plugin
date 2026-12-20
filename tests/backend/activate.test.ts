import { describe, expect, it } from "vitest";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate, deactivate } from "../../src/backend/index.js";

const manifest = manifestJson as unknown as PluginManifest;

describe("backend activate", () => {
  it("activates in the plugin process sandbox with only the declared capabilities", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      sandbox: true,
      capabilities: manifest.capabilities,
    });
    await expect(activate(mock.ctx)).resolves.toBeUndefined();
    await expect(deactivate()).resolves.toBeUndefined();
  });

  it("asks for no more than ui:surface until a phase needs more", () => {
    expect(manifest.capabilities).toEqual(["ui:surface"]);
  });
});
