import { describe, expect, it } from "vitest";
import express from "express";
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
      router: () => express.Router(),
    });
    await expect(activate(mock.ctx)).resolves.toBeUndefined();
    await expect(deactivate()).resolves.toBeUndefined();
    expect(mock.httpRouters).toHaveLength(1);
  });

  it("activates again after a disable (no module state)", async () => {
    for (let i = 0; i < 2; i += 1) {
      const mock = createMockCtx({
        pluginId: manifest.id,
        manifest,
        sandbox: true,
        capabilities: manifest.capabilities,
        router: () => express.Router(),
      });
      await activate(mock.ctx);
      await deactivate();
    }
  });

  it("asks only for the capabilities the check route needs", () => {
    // ui:surface: the tab. network:serve: the route. hosts:read:
    // ctx.hosts.checkAccess. ssh:connect + credentials:use: ctx.ssh.exec.
    expect([...manifest.capabilities].sort()).toEqual(
      [
        "credentials:use",
        "hosts:read",
        "network:serve",
        "ssh:connect",
        "ui:surface",
      ].sort(),
    );
  });
});
