import type { PluginSshExecResult } from "@termix-ssh/plugin-sdk/backend";
import type {
  ServerCheckError,
  ServerCheckResult,
} from "../shared/gliff/types.js";

/**
 * The one command the check runs. A fixed string with no user input: it
 * prints the path of gliff-server and then its version, or exits non-zero
 * with no output when gliff-server is not on the PATH of a non-interactive
 * SSH session. If the binary path ever becomes configurable, build this with
 * shellQuote() from @termix-ssh/plugin-sdk/host-scripts.
 */
export const SERVER_CHECK_COMMAND =
  "command -v gliff-server && gliff-server --version";

export const SERVER_CHECK_TIMEOUT_MS = 10_000;
export const SERVER_CHECK_MAX_OUTPUT = 4096;

/** Turns the command's output into the route's answer. */
export function parseServerCheck(
  result: PluginSshExecResult,
): ServerCheckResult {
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const path = lines[0];
  // `command -v` prints an absolute path for a binary; anything else (an
  // alias or function name from a login shell) does not count as installed.
  if (!path || !path.startsWith("/")) return { installed: false };
  const out: ServerCheckResult = { installed: true, path };
  const version = lines[1];
  if (result.code === 0 && version) out.version = version.slice(0, 200);
  return out;
}

/** HTTP status and body for an error thrown by ctx.ssh.exec. */
export function mapSshError(error: unknown): {
  status: number;
  body: ServerCheckError;
} {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "SSH connection failed";
  if (code === "HOST_KEY_UNVERIFIED") {
    return { status: 409, body: { error: "host_key_unverified", message } };
  }
  if (code === "HOST_KEY_CHANGED") {
    return { status: 409, body: { error: "host_key_changed", message } };
  }
  return { status: 502, body: { error: "ssh_failed", message } };
}

/** Parses a route's :hostId; null unless it is a positive integer. */
export function parseHostId(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,15}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}
