import { Monitor } from "lucide-react";
import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { GliffTab } from "./GliffTab.js";
import { setApp } from "./runtime.js";
import { gliffEnabled } from "../shared/gliff/host-settings.js";
import { autoConnectData } from "./auto-connect.js";

export const TAB_ID = "gliff";
/** The host row button for hosts with gliff on in Edit Host. */
export const CONNECT_ACTION_ID = "gliff-connect";

/**
 * gliff is a host-bound tab, not a host protocol: `contributes.protocols`
 * and `app.registerHostProtocol` are for protocols with their own port and
 * a per-host login core stores (RDP, VNC). gliff has neither; it rides the
 * host's SSH login. So it is a tab opened from a host action (and the host
 * context menu) for that host, or from the sidebar with a host picker.
 */
export function activate(app: TermixApp): void {
  setApp(app);
  app.onDispose(() => setApp(null));
  app.registerRailItem({
    id: TAB_ID,
    icon: Monitor,
    titleKey: "tab.title",
    kind: "tab",
    permission: "use",
  });
  app.registerTab(TAB_ID, GliffTab, {
    icon: Monitor,
    titleKey: "tab.title",
    hostless: true,
    reuseByHost: true,
  });
  // Hosts with gliff on in Edit Host: a quick button on the host row that
  // opens the tab and connects at once. A low priority keeps the SSH
  // terminal (100) and remote desktop protocols as the host's default
  // connection; gliff is only ever the one you click.
  app.registerHostAction({
    id: CONNECT_ACTION_ID,
    titleKey: "hostAction.connect",
    icon: Monitor,
    kind: "connect",
    priority: 20,
    order: 110,
    tray: true,
    tabType: TAB_ID,
    when: (host) => host.enableSsh !== false && gliffEnabled(host),
    run: (host, shell) =>
      shell.openTab(host, TAB_ID, { data: autoConnectData() }),
  });
  // Other SSH hosts keep the 1.0 entry (no row button): it opens the tab for
  // the host without connecting, like the host context menu does.
  app.registerHostAction({
    id: TAB_ID,
    titleKey: "hostAction.title",
    icon: Monitor,
    kind: "open",
    tabType: TAB_ID,
    tray: false,
    when: (host) => host.enableSsh !== false && !gliffEnabled(host),
  });
}
