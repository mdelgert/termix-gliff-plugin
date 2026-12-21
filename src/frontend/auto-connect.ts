/**
 * Tab data the host row's gliff button passes so the tab connects at once.
 * The tab keeps its data and gets it back when the page reloads, so the
 * request carries the time it was made and goes stale after a short while:
 * a restored tab waits for Connect instead of dialing out on its own.
 * With `reuseByHost`, clicking the button again for an open tab hands it new
 * data; a fresh `at` is what tells the tab it was asked again.
 */
export const AUTO_CONNECT_KEY = "autoConnect";
export const AUTO_CONNECT_MAX_AGE_MS = 60_000;

export function autoConnectData(now: number = Date.now()): {
  [AUTO_CONNECT_KEY]: { at: number };
} {
  return { [AUTO_CONNECT_KEY]: { at: now } };
}

/** The request's time when the tab data holds a fresh one, else null. */
export function autoConnectRequest(
  data: Record<string, unknown> | undefined,
  now: number = Date.now(),
): number | null {
  const request = data?.[AUTO_CONNECT_KEY];
  if (typeof request !== "object" || request === null) return null;
  const at = (request as { at?: unknown }).at;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  const age = now - at;
  return age >= 0 && age <= AUTO_CONNECT_MAX_AGE_MS ? at : null;
}
