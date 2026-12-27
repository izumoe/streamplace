import {
  Download,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StreamplaceAgent } from "streamplace";
import {
  CLIP_SERVER_TIMER_SECONDS,
  CLIP_WINDOW_SECONDS,
  ClipFetchError,
  computeTrimTimestamps,
  fetchClipBlob,
  formatClipFilename,
  formatSeconds,
  supportsBrowserTrim,
  triggerBlobDownload,
  trimClipInBrowser,
  type ClipErrorCode,
} from "../../lib/clip";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Loader } from "../ui/loader";
import { ClipTrimTimeline } from "./clip-trim-timeline";

const CLIP_ERROR_KEYS: Record<ClipErrorCode, string> = {
  ClipNotAllowed: "clip-error-not-allowed",
  ClipNotFound: "clip-error-not-found",
  ClipUnavailable: "clip-error-unavailable",
  RateLimitExceeded: "clip-error-rate-limited",
  AuthenticationRequired: "clip-login-required",
  Unknown: "clip-error-generic",
};

export default function ClipDialog({
  open,
  onOpenChange,
  streamer,
  handle,
  agent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  streamer: string;
  handle: string;
  agent: StreamplaceAgent | null;
}) {
  const { t } = useTranslation("common");
  const [phase, setPhase] = useState<
    "loading" | "ready" | "trimming" | "error"
  >("loading");
  const [progress, setProgress] = useState<number | null>(null);
  const [errorKey, setErrorKey] = useState<string>("clip-error-generic");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [windowStartMs, setWindowStartMs] = useState(0);
  const [hasServerStartMs, setHasServerStartMs] = useState(false);
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [durationSec, setDurationSec] = useState(CLIP_WINDOW_SECONDS);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(CLIP_WINDOW_SECONDS);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [serverExpiresAtMs, setServerExpiresAtMs] = useState<number | null>(
    null,
  );
  const [serverSecondsLeft, setServerSecondsLeft] = useState(
    CLIP_SERVER_TIMER_SECONDS,
  );
  const [serverExpired, setServerExpired] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trimAbortRef = useRef<AbortController | null>(null);
  const agentRef = useRef(agent);
  const streamerRef = useRef(streamer);
  agentRef.current = agent;
  streamerRef.current = streamer;
  const browserTrimSupported = supportsBrowserTrim();

  const startCapture = useCallback(() => {
    const activeAgent = agentRef.current;
    const activeStreamer = streamerRef.current;
    if (!activeAgent) {
      setErrorKey("clip-login-required");
      setPhase("error");
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    const anchor = new Date();
    const start = new Date(anchor.getTime() - CLIP_WINDOW_SECONDS * 1000);
    setAnchorDate(anchor);
    setWindowStartMs(start.getTime());
    setHasServerStartMs(false);
    setPhase("loading");
    setProgress(null);
    setInlineError(null);
    setServerExpired(false);
    setServerExpiresAtMs(null);
    setServerSecondsLeft(CLIP_SERVER_TIMER_SECONDS);
    setBlob(null);
    setObjectUrl(null);

    void fetchClipBlob({
      agent: activeAgent,
      streamer: activeStreamer,
      start,
      end: anchor,
      signal: ac.signal,
      onProgress: ({ fraction }) => setProgress(fraction),
    })
      .then(({ blob: fetched, startMs }) => {
        if (ac.signal.aborted) return;
        const url = URL.createObjectURL(fetched);
        setBlob(fetched);
        setObjectUrl(url);
        if (startMs !== null) {
          setWindowStartMs(startMs);
          setHasServerStartMs(true);
        }
        setDurationSec(CLIP_WINDOW_SECONDS);
        setTrimStart(0);
        setTrimEnd(CLIP_WINDOW_SECONDS);
        setCurrentTime(0);
        setServerExpiresAtMs(Date.now() + CLIP_SERVER_TIMER_SECONDS * 1000);
        setProgress(null);
        setPhase("ready");
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        setErrorKey(
          err instanceof ClipFetchError
            ? CLIP_ERROR_KEYS[err.code]
            : "clip-error-generic",
        );
        setPhase("error");
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    startCapture();
    return () => {
      abortRef.current?.abort();
      trimAbortRef.current?.abort();
    };
  }, [open, startCapture]);

  useEffect(() => {
    if (!objectUrl) return;
    return () => URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);

  useEffect(() => {
    if (!open || serverExpiresAtMs === null || serverExpired) return;
    const tick = () => {
      const remaining = Math.max(
        0,
        Math.ceil((serverExpiresAtMs - Date.now()) / 1000),
      );
      setServerSecondsLeft(remaining);
      if (remaining === 0) setServerExpired(true);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [open, serverExpiresAtMs, serverExpired]);

  const isTrimmed = trimStart > 0.5 || trimEnd < durationSec - 0.5;
  const selectedSpan = Math.max(0, trimEnd - trimStart);
  const isTrimming = phase === "trimming";

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    const d = v.duration;
    setDurationSec(d);
    if (!hasServerStartMs) {
      setWindowStartMs(anchorDate.getTime() - Math.round(d * 1000));
    }
    setTrimStart(0);
    setTrimEnd(d);
    setCurrentTime(0);
    void v.play().catch(() => setPlaying(false));
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || isTrimming) return;
    if (v.currentTime >= trimEnd) {
      v.currentTime = trimStart;
      setCurrentTime(trimStart);
      if (playing && v.paused) {
        void v.play().catch(() => setPlaying(false));
      }
      return;
    }
    setCurrentTime(v.currentTime);
  };

  const handleEnded = () => {
    const v = videoRef.current;
    if (!v || isTrimming) return;
    v.currentTime = trimStart;
    setCurrentTime(trimStart);
    void v.play().catch(() => setPlaying(false));
  };

  const togglePlay = useCallback(() => {
    if (isTrimming) return;
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < trimStart || v.currentTime >= trimEnd) {
        v.currentTime = trimStart;
      }
      void v.play().catch(() => setPlaying(false));
    } else {
      v.pause();
    }
  }, [isTrimming, trimStart, trimEnd]);

  useEffect(() => {
    if (!open || phase !== "ready") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey)
        return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, textarea, select, [role="slider"]')) {
        return;
      }
      e.preventDefault();
      togglePlay();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, phase, togglePlay]);

  const handleScrub = (time: number) => {
    if (isTrimming) return;
    if (videoRef.current) videoRef.current.currentTime = time;
    setCurrentTime(time);
  };

  const handleDownloadFull = () => {
    if (!blob) return;
    triggerBlobDownload(blob, formatClipFilename(handle, anchorDate, "mp4"));
  };

  const runBrowserTrim = async () => {
    const video = videoRef.current;
    if (!video) return;
    trimAbortRef.current?.abort();
    const ac = new AbortController();
    trimAbortRef.current = ac;
    setPhase("trimming");
    setProgress(0);
    setInlineError(null);
    try {
      const { blob: trimmed, ext } = await trimClipInBrowser({
        video,
        trimStartSec: trimStart,
        trimEndSec: trimEnd,
        onProgress: setProgress,
        signal: ac.signal,
      });
      triggerBlobDownload(trimmed, formatClipFilename(handle, anchorDate, ext));
      setPhase("ready");
      setProgress(null);
    } catch {
      if (ac.signal.aborted) return;
      setInlineError(t("clip-error-generic"));
      setPhase("ready");
      setProgress(null);
    }
  };

  const handlePrimaryDownload = async () => {
    if (!blob || isTrimming) return;
    if (!isTrimmed) {
      handleDownloadFull();
      return;
    }
    if (serverExpired || !agent) {
      await runBrowserTrim();
      return;
    }
    trimAbortRef.current?.abort();
    const ac = new AbortController();
    trimAbortRef.current = ac;
    setPhase("trimming");
    setProgress(null);
    setInlineError(null);
    try {
      const { start, end } = computeTrimTimestamps(
        windowStartMs,
        durationSec,
        trimStart,
        trimEnd,
      );
      const { blob: trimmed } = await fetchClipBlob({
        agent,
        streamer,
        start,
        end,
        signal: ac.signal,
        onProgress: ({ fraction }) => setProgress(fraction),
      });
      triggerBlobDownload(trimmed, formatClipFilename(handle, end, "mp4"));
      setPhase("ready");
      setProgress(null);
    } catch (err) {
      if (ac.signal.aborted) return;
      if (err instanceof ClipFetchError && err.code === "ClipNotFound") {
        // Short ranges can miss all segment boundaries without the window being expired.
        if (selectedSpan >= 10) {
          setServerExpired(true);
          setServerSecondsLeft(0);
          setInlineError(t("clip-server-window-expired"));
        } else {
          setInlineError(t("clip-error-not-found"));
        }
      } else if (err instanceof ClipFetchError) {
        setInlineError(t(CLIP_ERROR_KEYS[err.code]));
      } else {
        setInlineError(t("clip-error-generic"));
      }
      setPhase("ready");
      setProgress(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card text-foreground max-w-2xl p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scissors className="text-primary size-4" aria-hidden />
            {t("clip-dialog-title")}
          </DialogTitle>
          <DialogDescription>{t("clip-dialog-description")}</DialogDescription>
        </DialogHeader>

        {phase === "loading" && (
          <div className="bg-muted/50 border-border flex flex-col items-center gap-4 rounded-xl border px-6 py-12">
            <Loader label={t("clip-loading")} />
            <p className="text-sm font-medium">{t("clip-loading")}</p>
            <div className="bg-muted h-2 w-full max-w-sm overflow-hidden rounded-full">
              <div
                className={cn(
                  "bg-primary h-full transition-all duration-150",
                  progress === null && "w-1/3 animate-pulse",
                )}
                style={
                  progress !== null
                    ? { width: `${Math.round(progress * 100)}%` }
                    : undefined
                }
              />
            </div>
            {progress !== null && (
              <span className="text-muted-foreground text-xs tabular-nums">
                {Math.round(progress * 100)}%
              </span>
            )}
          </div>
        )}

        {phase === "error" && (
          <div className="bg-muted/40 border-border flex flex-col items-center gap-3 rounded-xl border px-6 py-10 text-center">
            <p className="text-sm font-medium">{t(errorKey)}</p>
            <Button type="button" variant="outline" onClick={startCapture}>
              <RotateCcw className="size-4" aria-hidden />
              {t("clip-retry")}
            </Button>
          </div>
        )}

        {(phase === "ready" || isTrimming) && objectUrl && (
          <div className="space-y-4">
            <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
              <video
                ref={videoRef}
                src={objectUrl}
                muted={muted}
                playsInline
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onEnded={handleEnded}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onClick={togglePlay}
                className={cn(
                  "h-full w-full object-contain",
                  isTrimming ? "cursor-default" : "cursor-pointer",
                )}
              />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/75 to-transparent px-3 py-2">
                <div className="pointer-events-auto flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isTrimming}
                    onClick={togglePlay}
                    className="flex size-8 items-center justify-center rounded-md text-white hover:bg-white/15 disabled:opacity-40"
                    aria-label={playing ? t("pause") : t("play")}
                  >
                    {playing ? (
                      <Pause className="size-4" />
                    ) : (
                      <Play className="size-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={isTrimming}
                    onClick={() => setMuted((m) => !m)}
                    className="flex size-8 items-center justify-center rounded-md text-white hover:bg-white/15 disabled:opacity-40"
                    aria-label={muted ? t("unmute") : t("mute")}
                  >
                    {muted ? (
                      <VolumeX className="size-4" />
                    ) : (
                      <Volume2 className="size-4" />
                    )}
                  </button>
                  <span className="text-xs font-medium text-white tabular-nums">
                    {formatSeconds(Math.max(0, currentTime - trimStart))} /{" "}
                    {formatSeconds(selectedSpan)}
                  </span>
                </div>
                <span className="rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white tabular-nums">
                  {formatSeconds(selectedSpan)}
                </span>
              </div>
            </div>

            <ClipTrimTimeline
              durationSec={durationSec}
              trimStart={trimStart}
              trimEnd={trimEnd}
              currentTime={currentTime}
              disabled={isTrimming}
              serverExpired={serverExpired}
              serverSecondsLeft={serverSecondsLeft}
              browserTrimSupported={browserTrimSupported}
              onChange={(s, e) => {
                setTrimStart(s);
                setTrimEnd(e);
              }}
              onScrub={handleScrub}
            />

            {serverExpired && (
              <p className="text-muted-foreground bg-muted/60 border-border rounded-lg border px-3 py-2 text-xs">
                {browserTrimSupported
                  ? t("clip-server-window-expired")
                  : t("clip-browser-trim-unsupported")}
              </p>
            )}

            {inlineError && !serverExpired && (
              <p className="text-destructive text-xs" role="alert">
                {inlineError}
              </p>
            )}

            {isTrimming && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium">
                    {serverExpired
                      ? t("clip-trimming-in-browser")
                      : t("clip-downloading-trim")}
                  </span>
                  {progress !== null && (
                    <span className="text-muted-foreground tabular-nums">
                      {Math.round(progress * 100)}%
                    </span>
                  )}
                </div>
                <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    className={cn(
                      "bg-primary h-full transition-all duration-150",
                      progress === null && "w-1/3 animate-pulse",
                    )}
                    style={
                      progress !== null
                        ? { width: `${Math.round(progress * 100)}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {isTrimmed && serverExpired && (
                <Button
                  type="button"
                  variant={browserTrimSupported ? "outline" : "default"}
                  disabled={isTrimming}
                  onClick={handleDownloadFull}
                >
                  <Download className="size-4" aria-hidden />
                  {t("clip-download-full")}
                </Button>
              )}
              {(!isTrimmed || !serverExpired || browserTrimSupported) && (
                <Button
                  type="button"
                  disabled={isTrimming}
                  onClick={() => void handlePrimaryDownload()}
                >
                  <Download className="size-4" aria-hidden />
                  {!isTrimmed
                    ? t("clip-download")
                    : serverExpired
                      ? t("clip-trim-in-browser")
                      : t("clip-download-trimmed")}
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
