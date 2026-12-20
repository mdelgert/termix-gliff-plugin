import { useState } from "react";
import {
  useHosts,
  usePluginApi,
  useTranslation,
  type TabProps,
} from "@termix-ssh/plugin-sdk/frontend";
import { Button, SelectField } from "@termix-ssh/plugin-sdk/ui";
import type { SessionPhase } from "../shared/gliff/types.js";
import { checkHost, type CheckMessage } from "./check.js";

const TONE_CLASS: Record<CheckMessage["tone"], string> = {
  good: "text-green-600 dark:text-green-400",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-destructive",
};

/**
 * The session view. Opened from a host (host-bound) or from the sidebar
 * (pick a host here). Phase 1: host picker, "Check host", a disabled
 * Connect button, the status line and an empty video area. The player
 * (Phase 3) fills the canvas and drives the status.
 */
export function GliffTab({ host }: TabProps) {
  const { t } = useTranslation();
  const api = usePluginApi();
  const { hosts, loaded } = useHosts();
  const [picked, setPicked] = useState<string>("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<CheckMessage | null>(null);
  const phase: SessionPhase = "idle";

  const hostId = host?.id ?? picked;

  const runCheck = async () => {
    if (!hostId) return;
    setChecking(true);
    setMessage(null);
    try {
      setMessage(await checkHost(api, hostId));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <h2 className="text-lg font-semibold">
        {host ? `${t("tab.heading")}: ${host.name}` : t("tab.heading")}
      </h2>

      <div className="flex flex-wrap items-end gap-2">
        {!host && (
          <SelectField
            className="min-w-56"
            label={t("tab.hostLabel")}
            placeholder={t("tab.pickHost")}
            value={picked}
            onChange={(value) => {
              setPicked(value);
              setMessage(null);
            }}
            options={hosts.map((h) => ({
              value: String(h.id),
              label: h.name || h.ip,
            }))}
          />
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!hostId || checking}
          onClick={() => void runCheck()}
        >
          {checking ? t("tab.checking") : t("tab.check")}
        </Button>
        <Button size="sm" disabled title={t("tab.connectSoon")}>
          {t("tab.connect")}
        </Button>
      </div>

      {!host && loaded && hosts.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("tab.noHosts")}</p>
      )}

      <p role="status" className="text-sm text-muted-foreground">
        {t(`status.${phase}`)}
      </p>
      {message && (
        <p role="alert" className={`text-sm ${TONE_CLASS[message.tone]}`}>
          {t(message.key, message.values)}
        </p>
      )}

      <div
        className="relative flex min-h-48 flex-1 items-center justify-center rounded border border-dashed border-border bg-black/80"
        data-testid="gliff-video-area"
      >
        <canvas className="absolute inset-0 h-full w-full" aria-hidden />
        <span className="relative text-sm text-white/70">
          {t("tab.canvasEmpty")}
        </span>
      </div>

      <p className="text-xs text-muted-foreground">{t("tab.about")}</p>
    </div>
  );
}
