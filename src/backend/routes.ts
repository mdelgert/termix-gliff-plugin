import type { Request, Response, Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import type { ServerCheckError } from "../shared/gliff/types.js";
import {
  SERVER_CHECK_COMMAND,
  SERVER_CHECK_MAX_OUTPUT,
  SERVER_CHECK_TIMEOUT_MS,
  mapSshError,
  parseHostId,
  parseServerCheck,
} from "./server-check.js";

export function registerRoutes(router: Router, ctx: PluginContext): void {
  router.use(ctx.rbac.require("use") as never);

  /**
   * @openapi
   * /plugin-api/gliff/hosts/{hostId}/server:
   *   get:
   *     summary: Check whether gliff-server is installed on a host
   *     description: >
   *       Runs the fixed command `command -v gliff-server && gliff-server --version`
   *       on the host over Termix's SSH pipeline, as the signed-in user. Needs the
   *       gliff.use permission and connect access to the host.
   *     tags:
   *       - gliff
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Whether gliff-server was found, with its path and version
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 installed:
   *                   type: boolean
   *                 path:
   *                   type: string
   *                 version:
   *                   type: string
   *       400:
   *         description: hostId is not a positive integer
   *       403:
   *         description: Missing the gliff.use permission
   *       404:
   *         description: No such host, or no connect access to it
   *       409:
   *         description: The host key is not trusted yet or has changed (core's message as given)
   *       502:
   *         description: The SSH connection failed
   *       504:
   *         description: The check timed out
   */
  router.get("/hosts/:hostId/server", async (req: Request, res: Response) => {
    const fail = (status: number, body: ServerCheckError) =>
      res.status(status).json(body);

    const hostId = parseHostId(req.params.hostId);
    if (hostId === null) {
      return fail(400, {
        error: "bad_request",
        message: "hostId must be a positive integer",
      });
    }
    const access = await ctx.hosts.checkAccess(hostId, "connect");
    if (!access.hasAccess) {
      return fail(404, {
        error: "host_not_found",
        message: "Host not found",
      });
    }

    let result;
    try {
      result = await ctx.ssh.exec(hostId, SERVER_CHECK_COMMAND, {
        purpose: "gliff-server-check",
        timeoutMs: SERVER_CHECK_TIMEOUT_MS,
        maxOutputBytes: SERVER_CHECK_MAX_OUTPUT,
      });
    } catch (error) {
      const mapped = mapSshError(error);
      return fail(mapped.status, mapped.body);
    }
    if (result.timedOut) {
      return fail(504, {
        error: "timeout",
        message: "The check timed out",
      });
    }
    return res.json(parseServerCheck(result));
  });
}
