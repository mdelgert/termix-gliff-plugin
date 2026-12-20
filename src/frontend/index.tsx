import { Monitor } from "lucide-react";
import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { GliffTab } from "./GliffTab.js";
import { setApp } from "./runtime.js";

export const TAB_ID = "gliff";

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
  app.registerHostAction({
    id: TAB_ID,
    titleKey: "hostAction.title",
    icon: Monitor,
    kind: "open",
    tabType: TAB_ID,
    tray: false,
    when: (host) => host.enableSsh !== false,
  });
}
