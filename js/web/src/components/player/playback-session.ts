import { usePlaybackSessionLifecycle } from "@streamplace/core";
import { useCallback, useRef, useState } from "react";
import type { StreamplaceAgent } from "streamplace";

export function withPlaybackSession(src: string, sid?: string): string {
  if (!sid) return src;
  try {
    const base =
      typeof window !== "undefined" ? window.location.href : "http://localhost";
    const url = new URL(src, base);
    url.searchParams.set("sid", sid);
    return src.startsWith("/")
      ? `${url.pathname}${url.search}`
      : url.toString();
  } catch {
    const sep = src.includes("?") ? "&" : "?";
    return `${src}${sep}sid=${encodeURIComponent(sid)}`;
  }
}

export function usePlaybackSession(
  enabled: boolean,
  pdsAgent?: StreamplaceAgent | null,
) {
  const [sid, setSid] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [playbackStartedElsewhere, setPlaybackStartedElsewhere] =
    useState(false);

  const { playHere, remint } = usePlaybackSessionLifecycle({
    enabled,
    pdsAgent,
    elsewhere: playbackStartedElsewhere,
    onSidChange: setSid,
    onLoadingChange: setLoading,
    onElsewhereChange: setPlaybackStartedElsewhere,
  });
  const remintRef = useRef(remint);
  remintRef.current = remint;
  const playHereRef = useRef(playHere);
  playHereRef.current = playHere;

  const onPlaybackElsewhere = useCallback(() => {
    setPlaybackStartedElsewhere(true);
  }, []);

  const onInvalidSession = useCallback(() => {
    remintRef.current();
  }, []);

  const stablePlayHere = useCallback(() => {
    playHereRef.current();
  }, []);

  return {
    sid,
    sessionLoading: enabled && !!pdsAgent && loading,
    playbackStartedElsewhere,
    onPlaybackElsewhere,
    onInvalidSession,
    playHere: stablePlayHere,
  };
}
