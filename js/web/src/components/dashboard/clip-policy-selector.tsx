import { type ClipAccessMode } from "@/lib/clip";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

const OPTIONS: readonly {
  value: ClipAccessMode;
  labelKey: string;
  labelDefault: string;
  descKey: string;
  descDefault: string;
}[] = [
  {
    value: "everyone",
    labelKey: "clip-policy-on",
    labelDefault: "Everyone",
    descKey: "clip-policy-on-desc",
    descDefault: "Any signed-in viewer can clip.",
  },
  {
    value: "followers",
    labelKey: "clip-policy-following",
    labelDefault: "Followers",
    descKey: "clip-policy-following-desc",
    descDefault: "People who follow you (and clip mods) can clip.",
  },
  {
    value: "streamerFollows",
    labelKey: "clip-policy-streamer-follows",
    labelDefault: "People you follow",
    descKey: "clip-policy-streamer-follows-desc",
    descDefault: "Accounts you follow (and clip mods) can clip.",
  },
  {
    value: "mods",
    labelKey: "clip-policy-mods",
    labelDefault: "Moderators only",
    descKey: "clip-policy-mods-desc",
    descDefault: "Only moderators with the clip permission can clip.",
  },
  {
    value: "off",
    labelKey: "clip-policy-off",
    labelDefault: "Off",
    descKey: "clip-policy-off-desc",
    descDefault: "Only you can clip your stream.",
  },
];

export function ClipPolicySelector({
  value,
  onChange,
}: {
  value: ClipAccessMode;
  onChange: (next: ClipAccessMode) => void;
}) {
  const { t } = useTranslation("common");

  return (
    <div
      role="radiogroup"
      aria-label={t("clip-policy-title", {
        defaultValue: "Who can clip your streams",
      })}
      className="grid gap-2 sm:grid-cols-2"
    >
      {OPTIONS.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            className={cn(
              "rounded-lg border px-3 py-2.5 text-left transition-colors",
              selected
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border bg-card text-foreground hover:bg-muted",
            )}
          >
            <div className="text-sm font-medium">
              {t(opt.labelKey, { defaultValue: opt.labelDefault })}
            </div>
            <div className="mt-0.5 text-xs text-(--color-fg-muted)">
              {t(opt.descKey, { defaultValue: opt.descDefault })}
            </div>
          </button>
        );
      })}
    </div>
  );
}
