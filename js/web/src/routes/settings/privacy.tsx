import { Card, CardRow } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/lib/session";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../lib/store";
import {
  useIsReady,
  useServerSettings,
  useStreamplaceUrl,
} from "../../lib/store/hooks";

export const Route = createFileRoute("/settings/privacy")({
  component: PrivacySettings,
});

type ClipPolicy = "off" | "following" | "streamerFollows" | "on";

const CLIP_POLICY_OPTIONS: readonly {
  value: ClipPolicy;
  labelKey: string;
  descKey: string;
}[] = [
  {
    value: "on",
    labelKey: "clip-policy-on",
    descKey: "clip-policy-on-desc",
  },
  {
    value: "following",
    labelKey: "clip-policy-following",
    descKey: "clip-policy-following-desc",
  },
  {
    value: "streamerFollows",
    labelKey: "clip-policy-streamer-follows",
    descKey: "clip-policy-streamer-follows-desc",
  },
  {
    value: "off",
    labelKey: "clip-policy-off",
    descKey: "clip-policy-off-desc",
  },
];

function isClipPolicy(value: unknown): value is ClipPolicy {
  return (
    value === "off" ||
    value === "following" ||
    value === "streamerFollows" ||
    value === "on"
  );
}

function PrivacySettings() {
  const { t } = useTranslation("settings");
  const isReady = useIsReady();
  const serverSettings = useServerSettings();
  const url = useStreamplaceUrl();
  const { state: sessionState } = useSession();
  const getServerSettingsFromPDS = useStore((s) => s.getServerSettingsFromPDS);
  const createServerSettingsRecord = useStore(
    (s) => s.createServerSettingsRecord,
  );
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAuthenticated = sessionState.status === "authenticated";

  useEffect(() => {
    if (isReady && isAuthenticated) getServerSettingsFromPDS();
  }, [isReady, isAuthenticated]);

  const debugRecordingOn = serverSettings?.debugRecording === true;
  // Defaults on (unlike debugRecording): only an explicit `false` turns it off.
  const livestreamRecordingOn = serverSettings?.livestreamRecording !== false;
  // Opt-in: only an explicit `true` turns it on.
  const autoPublishVodsOn = serverSettings?.autoPublishVods === true;
  const clipPolicy: ClipPolicy = isClipPolicy(serverSettings?.clipPolicy)
    ? serverSettings.clipPolicy
    : "on";
  const u = new URL(url);

  const handleToggle = async (patch: {
    debugRecording?: boolean;
    livestreamRecording?: boolean;
    autoPublishVods?: boolean;
    clipPolicy?: ClipPolicy;
  }) => {
    if (!isAuthenticated || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await createServerSettingsRecord(patch);
    } catch (error) {
      console.error("Failed to update privacy setting:", error);
      setError(
        t("privacy-update-failed", {
          defaultValue: "Failed to update setting",
        }),
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="font-display text-xl font-semibold">
        {t("privacy-security")}
      </h1>

      {!isAuthenticated ? (
        <p className="text-sm text-(--color-fg-muted)">
          {t("log-in-to-manage-privacy", {
            defaultValue: "Log in to manage privacy settings.",
          })}
        </p>
      ) : (
        <Card>
          <CardRow>
            <div className="flex items-center justify-between">
              <div className="pr-4">
                <div className="text-sm font-medium">
                  {t("debug-recording-title", { host: u.host })}
                </div>
              </div>
              <Switch
                checked={debugRecordingOn}
                onCheckedChange={(v) => handleToggle({ debugRecording: v })}
                disabled={!isAuthenticated || saving}
              />
            </div>
          </CardRow>
        </Card>
      )}

      {isAuthenticated && (
        <Card>
          <CardRow>
            <div className="flex items-center justify-between">
              <div className="pr-4">
                <div className="text-sm font-medium">
                  {t("livestream-recording-title", { host: u.host })}
                </div>
                <div className="mt-0.5 text-xs text-(--color-fg-muted)">
                  {t("livestream-recording-description")}
                </div>
              </div>
              <Switch
                checked={livestreamRecordingOn}
                onCheckedChange={(v) =>
                  handleToggle({ livestreamRecording: v })
                }
                disabled={!isAuthenticated || saving}
              />
            </div>
          </CardRow>
          <CardRow>
            <div className="flex items-center justify-between">
              <div className="pr-4">
                <div className="text-sm font-medium">
                  {t("auto-publish-vods-title")}
                </div>
                <div className="mt-0.5 text-xs text-(--color-fg-muted)">
                  {t("auto-publish-vods-description", { host: u.host })}
                </div>
              </div>
              <Switch
                checked={autoPublishVodsOn}
                onCheckedChange={(v) => handleToggle({ autoPublishVods: v })}
                disabled={!isAuthenticated || saving}
              />
            </div>
          </CardRow>
          <CardRow>
            <div className="space-y-3">
              <div>
                <div className="text-sm font-medium">
                  {t("clip-policy-title", { host: u.host })}
                </div>
                <div className="mt-0.5 text-xs text-(--color-fg-muted)">
                  {t("clip-policy-description")}
                </div>
              </div>
              <div
                role="radiogroup"
                aria-label={t("clip-policy-title", { host: u.host })}
                className="grid gap-2 sm:grid-cols-2"
              >
                {CLIP_POLICY_OPTIONS.map((opt) => {
                  const selected = clipPolicy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!isAuthenticated || saving}
                      onClick={() => handleToggle({ clipPolicy: opt.value })}
                      className={
                        selected
                          ? "border-primary bg-primary/10 text-foreground rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-50"
                          : "border-border bg-card text-foreground hover:bg-muted rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-50"
                      }
                    >
                      <div className="text-sm font-medium">
                        {t(opt.labelKey)}
                      </div>
                      <div className="mt-0.5 text-xs text-(--color-fg-muted)">
                        {t(opt.descKey)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </CardRow>
        </Card>
      )}

      {error && (
        <p className="text-sm text-(--color-danger)" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
