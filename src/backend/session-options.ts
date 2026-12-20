import { shellQuote } from "@termix-ssh/plugin-sdk/host-scripts";
import {
  BITRATE_MAX,
  BITRATE_MIN,
  GLIFF_SERVER_BIN,
  OUTPUT_NAME_PATTERN,
  RELAY_VERSION,
  type GliffSessionOptions,
  type RelayOpen,
} from "../shared/gliff/types.js";

/** Why a control message or option was refused (sent as `bad_request`). */
export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

const OPTION_KEYS = new Set<keyof GliffSessionOptions>([
  "output",
  "headless",
  "lowBandwidth",
  "video",
  "capture",
  "bitrate",
]);
const VIDEO = new Set(["gpu", "cpu"]);
const CAPTURE = new Set(["auto", "dmabuf", "shm"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Checks the browser's session options against the allow-list. Unknown keys
 * and bad values are refused, never ignored. Returns a fresh object holding
 * only the checked values.
 */
export function parseSessionOptions(raw: unknown): GliffSessionOptions {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw))
    throw new BadRequestError("options must be an object");
  for (const key of Object.keys(raw)) {
    if (!OPTION_KEYS.has(key as keyof GliffSessionOptions)) {
      throw new BadRequestError(`unknown option "${key.slice(0, 40)}"`);
    }
  }
  const out: GliffSessionOptions = {};
  const { output, headless, lowBandwidth, video, capture, bitrate } = raw;
  if (output !== undefined) {
    if (typeof output !== "string" || !OUTPUT_NAME_PATTERN.test(output)) {
      throw new BadRequestError(
        "output must be an output name like DP-1 or auto",
      );
    }
    out.output = output;
  }
  if (headless !== undefined) {
    if (typeof headless !== "boolean") {
      throw new BadRequestError("headless must be true or false");
    }
    out.headless = headless;
  }
  if (out.output !== undefined && out.headless) {
    throw new BadRequestError("output and headless can't be used together");
  }
  if (lowBandwidth !== undefined) {
    if (typeof lowBandwidth !== "boolean") {
      throw new BadRequestError("lowBandwidth must be true or false");
    }
    out.lowBandwidth = lowBandwidth;
  }
  if (video !== undefined) {
    if (typeof video !== "string" || !VIDEO.has(video)) {
      throw new BadRequestError("video must be gpu or cpu");
    }
    out.video = video as GliffSessionOptions["video"];
  }
  if (capture !== undefined) {
    if (typeof capture !== "string" || !CAPTURE.has(capture)) {
      throw new BadRequestError("capture must be auto, dmabuf or shm");
    }
    out.capture = capture as GliffSessionOptions["capture"];
  }
  if (bitrate !== undefined) {
    if (
      typeof bitrate !== "number" ||
      !Number.isInteger(bitrate) ||
      bitrate < BITRATE_MIN ||
      bitrate > BITRATE_MAX
    ) {
      throw new BadRequestError(
        `bitrate must be a whole number from ${BITRATE_MIN} to ${BITRATE_MAX}`,
      );
    }
    out.bitrate = bitrate;
  }
  return out;
}

/** Checks the client's first message. Throws BadRequestError. */
export function parseRelayOpen(raw: Record<string, unknown>): RelayOpen {
  if (raw.v !== RELAY_VERSION) {
    throw new BadRequestError(
      `unsupported relay version (want ${RELAY_VERSION})`,
    );
  }
  const hostId = raw.hostId;
  if (
    typeof hostId !== "number" ||
    !Number.isSafeInteger(hostId) ||
    hostId < 1
  ) {
    throw new BadRequestError("hostId must be a positive integer");
  }
  return {
    type: "open",
    v: RELAY_VERSION,
    hostId,
    options: parseSessionOptions(raw.options),
  };
}

/**
 * The remote command for a session: `exec gliff-server --stdio` plus the
 * flags for the checked options, every word through shellQuote(). Nothing
 * else from the browser reaches the command line. `exec` replaces the login
 * shell, so closing the channel signals gliff-server itself.
 */
export function buildServerCommand(options: GliffSessionOptions): string {
  const args: string[] = [GLIFF_SERVER_BIN, "--stdio"];
  if (options.output !== undefined) args.push("--output", options.output);
  if (options.headless) args.push("--headless");
  if (options.lowBandwidth) args.push("--low-bandwidth");
  if (options.video !== undefined) args.push("--video", options.video);
  if (options.capture !== undefined) args.push("--capture", options.capture);
  if (options.bitrate !== undefined) {
    args.push("--bitrate", String(options.bitrate));
  }
  return `exec ${args.map(shellQuote).join(" ")}`;
}
