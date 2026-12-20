import { SESSION_WS_PATH } from "../../shared/gliff/types.js";
import type { SocketLike } from "./session.js";

/** What of `TermixApp` the opener needs. */
export interface WsUrlSource {
  wsUrl(
    path: string,
  ): Promise<{ url: string; protocols?: string[] } | null | undefined>;
}

/**
 * Opens the relay socket: `app.wsUrl` gives the URL and the auth
 * subprotocols (null when the plugin has no socket access), then a plain
 * WebSocket connects. Binary frames arrive as ArrayBuffers.
 */
export async function openRelaySocket(
  app: WsUrlSource,
  WebSocketImpl: new (url: string, protocols?: string[]) => unknown = WebSocket,
): Promise<SocketLike | null> {
  const target = await app.wsUrl(SESSION_WS_PATH);
  if (!target?.url) return null;
  return new WebSocketImpl(target.url, target.protocols) as SocketLike;
}
