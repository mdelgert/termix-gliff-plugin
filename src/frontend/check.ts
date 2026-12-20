import type { PluginApiClient } from "@termix-ssh/plugin-sdk/frontend";
import type {
  ServerCheckErrorCode,
  ServerCheckResult,
} from "../shared/gliff/types.js";

/** What the "Check host" button shows: a locale key and its values. */
export interface CheckMessage {
  tone: "good" | "warn" | "bad";
  key: string;
  values?: Record<string, string>;
}

const KNOWN_ERRORS: ReadonlySet<string> = new Set<ServerCheckErrorCode>([
  "bad_request",
  "host_not_found",
  "host_key_unverified",
  "host_key_changed",
  "timeout",
  "ssh_failed",
]);

/** Path of the check route for a host, relative to /plugin-api/gliff. */
export function serverCheckPath(hostId: number | string): string {
  return `/hosts/${encodeURIComponent(String(hostId))}/server`;
}

/** Turns a 200 answer into a message. */
export function resultMessage(result: ServerCheckResult): CheckMessage {
  if (!result.installed || !result.path) {
    return { tone: "warn", key: "check.notInstalled" };
  }
  if (result.version) {
    return {
      tone: "good",
      key: "check.installedVersion",
      values: { version: result.version, path: result.path },
    };
  }
  return {
    tone: "good",
    key: "check.installed",
    values: { path: result.path },
  };
}

/** Turns a failed request (axios-style error) into a message. */
export function errorMessage(error: unknown): CheckMessage {
  const response = (
    error as {
      response?: {
        status?: number;
        data?: { error?: unknown; message?: unknown };
      };
    }
  )?.response;
  const code =
    typeof response?.data?.error === "string" ? response.data.error : "";
  const message =
    typeof response?.data?.message === "string" ? response.data.message : "";
  if (KNOWN_ERRORS.has(code)) {
    return { tone: "bad", key: `check.errors.${code}`, values: { message } };
  }
  if (response?.status === 403) {
    return { tone: "bad", key: "check.errors.forbidden" };
  }
  return { tone: "bad", key: "check.errors.unknown" };
}

/** Runs the check and always resolves to a message. */
export async function checkHost(
  api: PluginApiClient,
  hostId: number | string,
): Promise<CheckMessage> {
  try {
    const { data } = await api.get<ServerCheckResult>(serverCheckPath(hostId));
    return resultMessage(data);
  } catch (error) {
    return errorMessage(error);
  }
}
