import { VideoSectionInner } from "@/components/stream/video-section";
import { VideoCard } from "@/components/video/video-card";
import { VodWatchHeader } from "@/components/video/vod-watch-header";
import { useFullscreen } from "@/contexts/fullscreen-context";
import { useVideoList } from "@/hooks/use-video-list";
import { useVideoRecord } from "@/hooks/use-video-record";
import { getStreamplaceUrl } from "@/lib/streamplace-url";
import { getTidFromAtUri } from "@/lib/video";
import { parseTimeParam } from "@streamplace/core";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { place } from "streamplace";

export const Route = createFileRoute("/$user/video/$tid")({
  // `?t=` is the playback start time, YouTube-style: seconds or an
  // `1h2m3s` duration. Parsed here so the player gets a number.
  validateSearch: (search: Record<string, unknown>): { t?: number } => ({
    t: parseTimeParam(search.t) ?? undefined,
  }),
  component: VodPage,
});

function VodPage() {
  const { user, tid } = Route.useParams();
  const { t: startTime } = Route.useSearch();
  const { t } = useTranslation("common");
  const { video, loading, error } = useVideoRecord(user, tid);
  const [downloading, setDownloading] = useState(false);
  const { theatre } = useFullscreen();

  const { playlistUrl, thumbnailUrl } = useMemo(() => {
    const base = getStreamplaceUrl();
    const uri = `at://${user}/place.stream.video/${tid}`;
    return {
      playlistUrl: `${base}/xrpc/place.stream.playback.getVideoPlaylist?uri=${encodeURIComponent(uri)}`,
      thumbnailUrl: `${base}/api/playback/${encodeURIComponent(user)}/video/${tid}/thumb.jpg`,
    };
  }, [user, tid]);

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    try {
      // The playlist endpoint returns an HLS master playlist, not a
      // downloadable media file. Browser-side concatenation of HLS
      // segments produces corrupt output (segments are TS, not MP4;
      // master playlist variant URLs are playlists, not media; and
      // the whole thing requires demuxing/remuxing). Until a
      // server-side download endpoint exists, point the user to the
      // playlist URL directly.
      window.open(playlistUrl, "_blank");
    } catch (e) {
      console.error("Download failed", e);
    } finally {
      setDownloading(false);
    }
  }, [playlistUrl]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="min-w-0 flex-1 overflow-y-auto">
          <VideoSectionInner
            user={user}
            liveness="live"
            segment={null}
            contentWarnings={
              (video?.record as place.stream.video.Main | undefined)
                ?.contentWarnings?.warnings ?? []
            }
            problems={[]}
            playlistUrl={playlistUrl}
            thumbnailUrl={thumbnailUrl}
            mode="vod"
            startTime={startTime}
          />
          {!theatre && (
            <>
              {loading && <VodWatchHeaderSkeleton />}
              {video && (
                <VodWatchHeader
                  video={video}
                  tid={tid}
                  downloading={downloading}
                  onDownload={handleDownload}
                />
              )}
              {error && (
                <p
                  className="mx-auto mt-4 max-w-350 px-4 text-sm text-(--color-danger) sm:px-6"
                  role="alert"
                >
                  {t("could-not-load-video", {
                    defaultValue: "Couldn't load this video. Please try again.",
                  })}
                </p>
              )}
            </>
          )}
        </div>
        {!theatre && <MoreFromChannel user={user} currentTid={tid} />}
      </div>
    </div>
  );
}

function MoreFromChannel({
  user,
  currentTid,
}: {
  user: string;
  currentTid: string;
}) {
  const { t } = useTranslation("common");
  const { videos } = useVideoList(user);
  const others = useMemo(
    () =>
      videos.filter((v) => getTidFromAtUri(v.uri) !== currentTid).slice(0, 8),
    [videos, currentTid],
  );

  if (others.length === 0) return null;

  return (
    <aside className="border-t border-(--color-border) p-3.5 sm:p-4 lg:w-80 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l">
      <h3 className="font-display mb-3 text-sm font-semibold text-(--color-fg)">
        {t("more-from-user", {
          user: user.startsWith("did:") ? user : `@${user}`,
          defaultValue: `More from ${user.startsWith("did:") ? user : `@${user}`}`,
        })}
      </h3>
      <div className="flex flex-col gap-3">
        {others.map((video) => (
          <VideoCard key={video.uri} video={video} hideAvatar compact />
        ))}
      </div>
    </aside>
  );
}

function VodWatchHeaderSkeleton() {
  return (
    <div className="mx-auto mt-5 max-w-350 animate-pulse px-4 pb-8 sm:px-6">
      <div className="h-7 w-2/3 rounded bg-(--color-bg-elevated)" />
      <div className="mt-2 h-4 w-48 rounded bg-(--color-bg-elevated)" />
      <div className="mt-4 flex items-center gap-3">
        <div className="size-11 rounded-full bg-(--color-bg-elevated)" />
        <div className="h-4 w-36 rounded bg-(--color-bg-elevated)" />
      </div>
    </div>
  );
}
