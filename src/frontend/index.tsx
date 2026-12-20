import { Monitor } from "lucide-react";
import {
  useTranslation,
  type TabProps,
  type TermixApp,
} from "@termix-ssh/plugin-sdk/frontend";

export const TAB_ID = "gliff";

/**
 * Placeholder tab. The gliff viewer (WebCodecs decode, canvas, input) comes
 * in Phase 3 of PLAN.md.
 */
function GliffTab(_props: TabProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 p-4">
      <h2 className="text-lg font-semibold">{t("tab.heading")}</h2>
      <p className="text-sm text-muted-foreground">{t("tab.status")}</p>
      <p className="text-sm">{t("tab.about")}</p>
    </div>
  );
}

export function activate(app: TermixApp): void {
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
    singleton: true,
    hostless: true,
  });
}
