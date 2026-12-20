import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import express, { type Router } from "express";
import {
  createMockCtx,
  type MockPluginContext,
} from "@termix-ssh/plugin-sdk/testing";
import type {
  PluginHostSummary,
  PluginSshExecResult,
} from "@termix-ssh/plugin-sdk/backend";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate } from "../../src/backend/index.js";
import { SERVER_CHECK_COMMAND } from "../../src/backend/server-check.js";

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

let server: http.Server | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
});

type Exec = (
  host: unknown,
  command: string,
  options?: unknown,
) => Promise<PluginSshExecResult>;

function execResult(
  partial: Partial<PluginSshExecResult>,
): PluginSshExecResult {
  return {
    stdout: "",
    stderr: "",
    code: 0,
    truncated: false,
    timedOut: false,
    ...partial,
  };
}

async function start(options: {
  permissions?: string[];
  exec?: Exec;
}): Promise<{
  mock: MockPluginContext;
  port: number;
  exec: ReturnType<typeof vi.fn>;
}> {
  let router: Router | null = null;
  const mock = createMockCtx({
    pluginId: manifest.id,
    manifest,
    sandbox: true,
    capabilities: manifest.capabilities,
    router: () => (router = express.Router()),
    permissions: options.permissions ?? ["gliff.use"],
    hosts: [HOST],
  });
  const exec = vi.fn(options.exec ?? (async () => execResult({})));
  (mock.ctx.ssh as unknown as { exec: Exec }).exec = exec as unknown as Exec;
  await activate(mock.ctx);

  const app = express();
  app.use((_req, _res, next) => {
    mock.setActor("user-1");
    next();
  });
  app.use((req, res, next) => router!(req, res, next));
  server = http.createServer(app);
  await new Promise<void>((done) => server!.listen(0, done));
  return { mock, port: (server!.address() as AddressInfo).port, exec };
}

async function get(port: number, path: string) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: await response.json() };
}

describe("GET /hosts/:hostId/server", () => {
  it("refuses a caller without gliff.use and runs nothing", async () => {
    const { port, exec } = await start({ permissions: [] });
    const res = await get(port, "/hosts/7/server");
    expect(res.status).toBe(403);
    expect(exec).not.toHaveBeenCalled();
  });

  it("answers 404 for a host the caller cannot connect to", async () => {
    const { port, exec } = await start({});
    const res = await get(port, "/hosts/99/server");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: "host_not_found",
      message: "Host not found",
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it("answers 400 for a host id that is not a positive integer", async () => {
    const { port, exec } = await start({});
    for (const bad of ["abc", "0", "-1", "1.5", "1e3"]) {
      const res = await get(port, `/hosts/${bad}/server`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("bad_request");
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it("reports an installed gliff-server with path and version", async () => {
    const { port, exec } = await start({
      exec: async () =>
        execResult({ stdout: "/usr/bin/gliff-server\ngliff-server 0.5.1\n" }),
    });
    const res = await get(port, "/hosts/7/server");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      installed: true,
      path: "/usr/bin/gliff-server",
      version: "gliff-server 0.5.1",
    });
    expect(exec).toHaveBeenCalledWith(
      7,
      SERVER_CHECK_COMMAND,
      expect.objectContaining({ timeoutMs: 10_000, maxOutputBytes: 4096 }),
    );
  });

  it("reports installed without a version when --version fails", async () => {
    const { port } = await start({
      exec: async () =>
        execResult({ stdout: "/opt/gliff/bin/gliff-server\n", code: 2 }),
    });
    const res = await get(port, "/hosts/7/server");
    expect(res.body).toEqual({
      installed: true,
      path: "/opt/gliff/bin/gliff-server",
    });
  });

  it("reports not installed", async () => {
    const { port } = await start({
      exec: async () => execResult({ stdout: "", code: 1 }),
    });
    const res = await get(port, "/hosts/7/server");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ installed: false });
  });

  it("maps HOST_KEY_UNVERIFIED and HOST_KEY_CHANGED to 409 with core's message", async () => {
    for (const [code, error] of [
      ["HOST_KEY_UNVERIFIED", "host_key_unverified"],
      ["HOST_KEY_CHANGED", "host_key_changed"],
    ]) {
      const { port } = await start({
        exec: async () => {
          throw Object.assign(new Error(`core says ${code}`), { code });
        },
      });
      const res = await get(port, "/hosts/7/server");
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error, message: `core says ${code}` });
      await new Promise<void>((done) => server!.close(() => done()));
      server = null;
    }
  });

  it("maps other SSH errors to 502", async () => {
    const { port } = await start({
      exec: async () => {
        throw new Error("All configured authentication methods failed");
      },
    });
    const res = await get(port, "/hosts/7/server");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "ssh_failed",
      message: "All configured authentication methods failed",
    });
  });

  it("maps a timed out command to 504", async () => {
    const { port } = await start({
      exec: async () => execResult({ code: null, timedOut: true }),
    });
    const res = await get(port, "/hosts/7/server");
    expect(res.status).toBe(504);
    expect(res.body.error).toBe("timeout");
  });
});
