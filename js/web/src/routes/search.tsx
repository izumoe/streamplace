// Search page. Searches live streams, actors (via searchActorsTypeahead),
// and videos with compact filter tabs.
import { StreamCard } from "@/components/stream/stream-card";
import { VideoCard } from "@/components/video/video-card";
import useAvatars from "@/hooks/use-avatars";
import { useLiveUsers } from "@/hooks/use-live-users";
import { useNodeActorSearch } from "@/hooks/use-node-actor-search";
import { useVideoList } from "@/hooks/use-video-list";
import { formatHandle, formatHandleWithAt } from "@streamplace/core";
import { IconSearch, IconX } from "@tabler/icons-react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { place } from "streamplace";
import { Input } from "../components/ui/input";

type SearchTab = "all" | "live" | "channels" | "videos";

export const Route = createFileRoute("/search")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { q: string | undefined } => ({
    q: typeof search.q === "string" ? search.q : undefined,
  }),
  component: SearchPage,
});

function SearchPage() {
  const { t } = useTranslation("common");
  const { q: initialQ } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [query, setQuery] = useState(initialQ ?? "");
  const [tab, setTab] = useState<SearchTab>("all");
  const { results, searching, error } = useNodeActorSearch(query, 20);
  const { data: liveStreams } = useLiveUsers();
  const { videos } = useVideoList();
  const inputRef = useRef<HTMLInputElement>(null);

  const normalizedQuery = query.trim().toLowerCase();

  const matchingLive = useMemo(() => {
    if (!normalizedQuery || !liveStreams) return [];
    return liveStreams.filter((stream) => {
      const record = stream.record as place.stream.livestream.Main;
      const handle = formatHandle(stream.author).toLowerCase();
      const displayName = stream.author.displayName?.toLowerCase() ?? "";
      const title = record.title?.toLowerCase() ?? "";
      const act = record.activity;
      const activity =
        act && "name" in act && typeof act.name === "string"
          ? act.name.toLowerCase()
          : "";
      return (
        handle.includes(normalizedQuery) ||
        displayName.includes(normalizedQuery) ||
        title.includes(normalizedQuery) ||
        activity.includes(normalizedQuery)
      );
    });
  }, [liveStreams, normalizedQuery]);

  const matchingVideos = useMemo(() => {
    if (!normalizedQuery) return [];
    return videos.filter((video) => {
      const record = video.record as place.stream.video.Main;
      const title = record.title?.toLowerCase() ?? "";
      const handle = formatHandle(video.author).toLowerCase();
      return (
        title.includes(normalizedQuery) || handle.includes(normalizedQuery)
      );
    });
  }, [videos, normalizedQuery]);

  const allDids = useMemo(() => {
    const set = new Set<string>();
    for (const r of results) set.add(r.did);
    for (const s of matchingLive) set.add(s.author.did);
    for (const v of matchingVideos) set.add(v.author.did);
    return Array.from(set);
  }, [results, matchingLive, matchingVideos]);
  const avatars = useAvatars(allDids);

  useEffect(() => {
    setQuery(initialQ ?? "");
    inputRef.current?.focus();
  }, [initialQ]);

  const handleChange = (value: string) => {
    setQuery(value);
    navigate({ search: { q: value || undefined }, replace: true });
  };

  const showLive = (tab === "all" || tab === "live") && matchingLive.length > 0;
  const showChannels =
    (tab === "all" || tab === "channels") && results.length > 0;
  const showVideos =
    (tab === "all" || tab === "videos") && matchingVideos.length > 0;
  const hasAnyResult = showLive || showChannels || showVideos;

  const tabs: { id: SearchTab; label: string }[] = [
    { id: "all", label: t("search-tab-all", { defaultValue: "All" }) },
    { id: "live", label: t("search-tab-live", { defaultValue: "Live" }) },
    {
      id: "channels",
      label: t("search-tab-channels", { defaultValue: "Channels" }),
    },
    { id: "videos", label: t("nav-videos", { defaultValue: "Videos" }) },
  ];

  return (
    <div className="mx-auto w-full max-w-5xl px-3.5 py-4 sm:px-5 sm:py-5">
      <div className="mb-5 flex flex-col gap-3">
        <div className="relative w-full max-w-lg">
          <IconSearch
            stroke={1.8}
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-(--color-fg-muted)"
          />
          <Input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => handleChange(e.target.value)}
            placeholder={t("search-for-streamers")}
            aria-label={t("search-for-streamers")}
            className="h-9 rounded-full border-(--color-border) bg-(--color-surface) pr-9 pl-9 text-sm focus-visible:border-(--color-border-strong) [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                handleChange("");
                inputRef.current?.focus();
              }}
              aria-label={t("close")}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-(--color-fg-muted) hover:text-(--color-fg)"
            >
              <IconX stroke={1.8} className="size-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4 border-b border-(--color-border)">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`border-b-2 px-0.5 pb-2 text-sm font-medium transition-colors ${
                tab === item.id
                  ? "border-(--color-primary) text-(--color-fg)"
                  : "border-transparent text-(--color-fg-muted) hover:text-(--color-fg)"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {searching && !hasAnyResult && (
        <div
          className="flex justify-center py-12"
          role="status"
          aria-label={t("loading")}
        >
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-(--color-border) border-t-(--color-primary)" />
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-(--color-danger)">
          {t("search-failed")}
        </p>
      )}

      {!searching && !error && normalizedQuery && !hasAnyResult && (
        <div className="py-12 text-center">
          <p className="text-sm text-(--color-fg-muted)">
            {t("no-results-for", { query })}
          </p>
        </div>
      )}

      {normalizedQuery && hasAnyResult && (
        <div className="space-y-6">
          {showLive && (
            <section>
              <h2 className="font-display mb-3 text-sm font-semibold text-(--color-fg)">
                {t("live-now-count", { count: matchingLive.length })}
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
                {matchingLive.map((stream) => (
                  <StreamCard
                    key={stream.uri}
                    stream={stream}
                    avatarUrl={avatars[stream.author.did]?.avatar}
                  />
                ))}
              </div>
            </section>
          )}

          {showChannels && (
            <section>
              <h2 className="font-display mb-3 text-sm font-semibold text-(--color-fg)">
                {t("search-channels-count", {
                  count: results.length,
                  defaultValue: `Channels (${results.length})`,
                })}
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {results.map((actor) => (
                  <Link
                    key={actor.did}
                    to="/$user"
                    params={{ user: formatHandle(actor) }}
                    className="flex items-center gap-3 rounded-xl border border-(--color-border) bg-(--color-surface) p-3 transition-colors hover:border-(--color-border-strong) hover:bg-(--color-surface-hover)"
                  >
                    {avatars[actor.did]?.avatar ? (
                      <img
                        src={avatars[actor.did].avatar}
                        alt=""
                        className="size-10 shrink-0 rounded-full bg-(--color-bg) object-cover"
                      />
                    ) : (
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-(--color-border) bg-(--color-surface-elevated) text-sm font-medium text-(--color-fg-muted)">
                        {(
                          avatars[actor.did]?.displayName?.[0] ||
                          formatHandle(actor)[0] ||
                          "?"
                        ).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-(--color-fg)">
                        {avatars[actor.did]?.displayName || formatHandle(actor)}
                      </div>
                      <div className="truncate text-xs text-(--color-fg-muted)">
                        {formatHandleWithAt(actor)}
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {showVideos && (
            <section>
              <h2 className="font-display mb-3 text-sm font-semibold text-(--color-fg)">
                {t("search-videos-count", {
                  count: matchingVideos.length,
                  defaultValue: `Videos (${matchingVideos.length})`,
                })}
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
                {matchingVideos.map((video) => (
                  <VideoCard
                    key={video.uri}
                    video={video}
                    avatarUrl={avatars[video.author.did]?.avatar}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {!normalizedQuery && (
        <div className="py-16 text-center">
          <IconSearch
            stroke={1.6}
            className="mx-auto mb-3 size-8 text-(--color-fg-muted)"
          />
          <p className="text-sm text-(--color-fg-muted)">
            {t("find-streamers")}
          </p>
        </div>
      )}
    </div>
  );
}
