import { useCallback, useEffect, useRef } from "react";
import { place, type StreamplaceAgent } from "streamplace";

const REMINT_MS = 15_000;

export type PlaybackSessionActions = {
  playHere: () => void;
  remint: () => void;
};

// Shared token mint/refresh/reclaim state machine for owner pre-live playback
// sessions across web and native players.
export function usePlaybackSessionLifecycle({
  enabled,
  pdsAgent,
  elsewhere,
  onSidChange,
  onLoadingChange,
  onElsewhereChange,
  onActionsChange,
}: {
  enabled: boolean;
  pdsAgent?: StreamplaceAgent | null;
  elsewhere: boolean;
  onSidChange: (sid: string | undefined) => void;
  onLoadingChange?: (loading: boolean) => void;
  onElsewhereChange: (elsewhere: boolean) => void;
  onActionsChange?: (actions: PlaybackSessionActions | undefined) => void;
}): PlaybackSessionActions {
  const elsewhereRef = useRef(elsewhere);
  elsewhereRef.current = elsewhere;

  const remintRef = useRef<(() => void) | undefined>(undefined);
  const playHereRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    if (!enabled || !pdsAgent) {
      onSidChange(undefined);
      onLoadingChange?.(false);
      if (!enabled) onElsewhereChange(false);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastMint = 0;

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!elsewhereRef.current) void fetchToken();
      }, ms);
    };

    const fetchToken = async (reclaim = false) => {
      lastMint = Date.now();
      try {
        const res = await pdsAgent.client.call(
          place.stream.playback.getPlaybackSession,
        );
        if (cancelled || (elsewhereRef.current && !reclaim)) return;
        onSidChange(res.sid);
        onLoadingChange?.(false);
        if (reclaim) onElsewhereChange(false);
        const msLeft = new Date(res.expiresAt).getTime() - Date.now();
        schedule(Math.max(60_000, msLeft - 5 * 60_000));
      } catch (e) {
        if (cancelled) return;
        console.warn("could not fetch a playback session", e);
        onLoadingChange?.(false);
        schedule(60_000);
      }
    };

    remintRef.current = () =>
      schedule(Math.max(0, lastMint + REMINT_MS - Date.now()));
    playHereRef.current = () => void fetchToken(true);
    onActionsChange?.({
      playHere: () => playHereRef.current?.(),
      remint: () => remintRef.current?.(),
    });

    if (!elsewhereRef.current) {
      onLoadingChange?.(true);
      void fetchToken();
    }

    return () => {
      cancelled = true;
      remintRef.current = undefined;
      playHereRef.current = undefined;
      if (timer) clearTimeout(timer);
      onActionsChange?.(undefined);
      onSidChange(undefined);
      onLoadingChange?.(false);
    };
  }, [
    enabled,
    pdsAgent,
    onSidChange,
    onLoadingChange,
    onElsewhereChange,
    onActionsChange,
  ]);

  const playHere = useCallback(() => {
    playHereRef.current?.();
  }, []);

  const remint = useCallback(() => {
    remintRef.current?.();
  }, []);

  return { playHere, remint };
}
