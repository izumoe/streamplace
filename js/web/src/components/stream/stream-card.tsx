// Stream card for the home feed. Horizontal row on mobile, compact vertical
// card on sm+. Shows thumbnail, LIVE badge, viewer count, avatar (sm+),
// title, handle, and optional activity label. Links to /$user.

import { formatHandle, formatHandleWithAt } from "@streamplace/core";
import { Link } from "@tanstack/react-router";
import { useMemo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { place } from "streamplace";
import { getDidAccentColor } from "../../lib/color";
import { formatViewers, isPositiveCount } from "../../lib/format";
import { useStreamplaceUrl } from "../../lib/store/hooks";
import { StreamReportMenu } from "./report-dialog";

const ACTIVITY_I18N_KEYS: Record<string, string> = {
  events: "activity-events",
  just_chatting: "activity-just-chatting",
  music: "activity-music",
  art: "activity-art",
  software_dev: "activity-software-dev",
  cooking: "activity-cooking",
  miniatures: "activity-miniatures",
  makers_crafting: "activity-makers-crafting",
  fitness: "activity-fitness",
  sports: "activity-sports",
};

export function getStreamActivity(
  record: place.stream.livestream.Main,
  t: (key: string) => string,
): string | undefined {
  if (!record.activity) return undefined;
  const act = record.activity;
  if (act.$type === "place.stream.defs#activityGame") {
    return (act as place.stream.defs.ActivityGame).name ?? undefined;
  }
  if (act.$type === "place.stream.defs#activityLabel") {
    const label = act as place.stream.defs.ActivityLabel;
    return t(ACTIVITY_I18N_KEYS[label.label] ?? label.label);
  }
  return undefined;
}

interface StreamCardProps {
  stream: place.stream.livestream.LivestreamView;
  avatarUrl?: string;
}

export function StreamCard({ stream, avatarUrl }: StreamCardProps) {
  const { t } = useTranslation("common");
  const streamplaceUrl = useStreamplaceUrl();
  const record = stream.record as place.stream.livestream.Main;
  const user = formatHandle(stream.author);
  const title = record.title || t("default-stream-title");
  const activity = getStreamActivity(record, t);
  const viewers = stream.viewerCount?.count;
  const handleWithAt = formatHandleWithAt(stream.author);

  // Keep a streamer's accent stable even if their handle changes.
  const borderColor = useMemo(
    () => getDidAccentColor(stream.author.did),
    [stream.author.did],
  );

  return (
    <Link
      to="/$user"
      params={{ user }}
      className="group flex flex-row items-start gap-3 focus-visible:rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--color-primary) sm:flex-col sm:gap-0"
    >
      {/* Thumbnail */}
      <div
        className="relative aspect-video w-36 shrink-0 overflow-clip rounded-lg bg-black ring-0 outline outline-(--color-border) transition-[border-radius,box-shadow] duration-200 group-hover:ring-2 sm:w-full sm:rounded-xl"
        style={{ "--tw-ring-color": borderColor } as CSSProperties}
      >
        <img
          src={`${streamplaceUrl}/api/playback/${user}/stream.jpg?ts=${(Date.now() / 120000).toFixed(0)}`}
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-50 blur-sm"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
        <img
          src={`${streamplaceUrl}/api/playback/${user}/stream.jpg?ts=${(Date.now() / 120000).toFixed(0)}`}
          alt=""
          className="absolute inset-0 h-full w-full object-contain"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
        {/* Live badge */}
        <div className="absolute top-1.5 left-1.5 flex items-center gap-1 rounded bg-(--color-live) px-1.5 py-0.5 text-[10px] leading-none font-semibold text-white uppercase sm:top-2 sm:left-2">
          <div className="size-1.5 rounded-full bg-white" />
          {t("live-badge")}
        </div>
        {/* Viewer count */}
        {isPositiveCount(viewers) && (
          <div className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium text-white tabular-nums backdrop-blur-sm sm:bottom-2 sm:left-2">
            {formatViewers(viewers)}
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex min-w-0 flex-1 items-start gap-2.5 pt-0.5 sm:mt-2.5 sm:w-full sm:pt-0">
        {/* Avatar (desktop/tablet grid only) */}
        <div className="hidden h-8 w-8 shrink-0 overflow-hidden rounded-full border border-(--color-border) bg-(--color-surface-elevated) sm:block">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt=""
              className="h-full w-full object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs font-medium text-(--color-fg-muted)">
              {user[0]?.toUpperCase() ?? "?"}
            </div>
          )}
        </div>

        {/* Text */}
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[13px] leading-snug font-semibold text-(--color-fg) transition-colors group-hover:text-(--color-primary) sm:text-sm">
            {title}
          </div>
          <div className="mt-0.5 truncate text-xs text-(--color-fg-muted)">
            {handleWithAt}
            {activity ? ` · ${activity}` : ""}
          </div>
        </div>
        <StreamReportMenu livestreamUri={stream.uri} variant="icon" />
      </div>
    </Link>
  );
}
