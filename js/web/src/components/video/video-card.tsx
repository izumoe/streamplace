// Video card for the VOD browse page. Web-native Tailwind port of
// js/app/components/video/video-card.tsx. Shows thumbnail, duration
// badge, avatar, title, handle, view/like count. Links to
// /$user/vod/:tid.

import { formatHandle, formatHandleWithAt } from "@streamplace/core";
import { IconVideo } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { place } from "streamplace";
import type { VideoView } from "../../hooks/use-video-list";
import { getDidAccentColor } from "../../lib/color";
import { isPositiveCount } from "../../lib/format";
import {
  formatDuration,
  getTidFromAtUri,
  getVideoThumbnailUrl,
} from "../../lib/video";

export function VideoCard({
  video,
  avatarUrl,
  hideAvatar = false,
  compact = false,
}: {
  video: VideoView;
  avatarUrl?: string;
  hideAvatar?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation("common");
  const record = video.record as place.stream.video.Main;
  const author = video.author;
  const user = formatHandle(author);
  const tid = getTidFromAtUri(video.uri);
  const title = record.title || t("untitled");
  const thumbnailUrl = getVideoThumbnailUrl(record, author.did);
  const duration = formatDuration(record.durationMs);
  const viewCount = video.viewCounts?.count ?? 0;
  const likeCount = video.likeCount ?? 0;
  const ringColor = getDidAccentColor(author.did);

  return (
    <Link
      to="/$user/video/$tid"
      params={{ user, tid }}
      className={
        compact
          ? "group flex flex-row items-start gap-2.5 focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--color-primary)"
          : "group flex flex-row items-start gap-3 focus-visible:rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--color-primary) sm:flex-col sm:gap-2"
      }
    >
      {/* Thumbnail */}
      <div
        className={
          compact
            ? "relative aspect-video w-32 shrink-0 overflow-clip rounded-lg bg-black ring-0 outline outline-(--color-border) transition-[border-radius,box-shadow] duration-200 group-hover:ring-2"
            : "relative aspect-video w-36 shrink-0 overflow-clip rounded-lg bg-black ring-0 outline outline-(--color-border) transition-[border-radius,box-shadow] duration-200 group-hover:ring-2 sm:w-full sm:rounded-xl"
        }
        style={{ "--tw-ring-color": ringColor } as CSSProperties}
      >
        {thumbnailUrl ? (
          <img
            src={thumbnailUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-(--color-fg-muted)">
            <IconVideo stroke={1.6} className="size-7 opacity-40" />
          </div>
        )}
        {duration && (
          <div className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium text-white tabular-nums">
            {duration}
          </div>
        )}
      </div>

      {/* Metadata */}
      <div
        className={
          compact
            ? "flex min-w-0 flex-1 items-start pt-0.5"
            : "flex min-w-0 flex-1 items-start gap-2.5 pt-0.5 sm:w-full sm:px-0.5 sm:pt-0"
        }
      >
        {!hideAvatar && !compact && (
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
        )}
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[13px] leading-snug font-semibold text-(--color-fg) transition-colors group-hover:text-(--color-primary) sm:text-sm">
            {title}
          </div>
          {!hideAvatar && (
            <div className="mt-0.5 truncate text-xs text-(--color-fg-muted)">
              {formatHandleWithAt(author)}
            </div>
          )}
          {(isPositiveCount(viewCount) || isPositiveCount(likeCount)) && (
            <div className="mt-0.5 text-xs text-(--color-fg-muted)">
              {isPositiveCount(viewCount) &&
                t("views-count", { count: viewCount })}
              {isPositiveCount(viewCount) &&
                isPositiveCount(likeCount) &&
                " · "}
              {isPositiveCount(likeCount) &&
                t("likes-count", { count: likeCount })}
            </div>
          )}
        </div>
      </div>
    </Link>
  );
}
