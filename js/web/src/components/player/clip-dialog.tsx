import {
  Clock,
  Download,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { StreamplaceAgent } from "streamplace";
import {
  CLIP_MIN_DURATION_SECONDS,
  CLIP_SERVER_TIMER_SECONDS,
  CLIP_WINDOW_SECONDS,
  ClipFetchError,
  clampTrimRange,
  computeTrimTimestamps,
  fetchClipBlob,
  formatClipFilename,
  formatSeconds,
  supportsBrowserTrim,
  triggerBlobDownload,
  trimClipInBrowser,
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

const PRESETS = [
  { label: "15s", seconds: 15 },
  { label: "30s", seconds: 30 },
  { label: "60s", seconds: 60 },
  { label: "2m", seconds: 120 },
] as const;

type DragMode = "start" | "end" | "move" | null;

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
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const [trimProgress, setTrimProgress] = useState<number | null>(null);
  const [errorKey, setErrorKey] = useState<string>("clip-error-generic");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [windowStartMs, setWindowStartMs] = useState(0);
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [durationSec, setDurationSec] = useState(CLIP_WINDOW_SECONDS);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(CLIP_WINDOW_SECONDS);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [serverSecondsLeft, setServerSecondsLeft] = useState(
    CLIP_SERVER_TIMER_SECONDS,
  );
  const [serverExpired, setServerExpired] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trimAbortRef = useRef<AbortController | null>(null);
  const dragRef = useRef<{
    mode: DragMode;
    originX: number;
    originStart: number;
    originEnd: number;
  } | null>(null);

  const browserTrimSupported = supportsBrowserTrim();

  const startCapture = useCallback(() => {
    if (!agent) {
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
    setPhase("loading");
    setLoadProgress(null);
    setTrimProgress(null);
    setInlineError(null);
    setServerExpired(false);
    setServerSecondsLeft(CLIP_SERVER_TIMER_SECONDS);
    setBlob(null);
    setObjectUrl(null);

    void fetchClipBlob({
      agent,
      streamer,
      start,
      end: anchor,
      signal: ac.signal,
      onProgress: ({ fraction }) => setLoadProgress(fraction),
    })
      .then((fetched) => {
        if (ac.signal.aborted) return;
        const url = URL.createObjectURL(fetched);
        setBlob(fetched);
        setObjectUrl(url);
        setDurationSec(CLIP_WINDOW_SECONDS);
        setTrimStart(0);
        setTrimEnd(CLIP_WINDOW_SECONDS);
        setCurrentTime(0);
        setPhase("ready");
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        if (err instanceof ClipFetchError) {
          if (err.code === "ClipNotAllowed")
            setErrorKey("clip-error-not-allowed");
          else if (err.code === "ClipNotFound")
            setErrorKey("clip-error-not-found");
          else if (err.code === "ClipUnavailable")
            setErrorKey("clip-error-unavailable");
          else if (err.code === "AuthenticationRequired")
            setErrorKey("clip-login-required");
          else setErrorKey("clip-error-generic");
        } else {
          setErrorKey("clip-error-generic");
        }
        setPhase("error");
      });
  }, [agent, streamer]);

  useEffect(() => {
    if (!open) return;
    startCapture();
    return () => {
      abortRef.current?.abort();
      trimAbortRef.current?.abort();
    };
  }, [open, startCapture]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      trimAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!objectUrl) return;
    return () => URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);

  useEffect(() => {
    if (!open || phase !== "ready" || serverExpired) return;
    const timer = setInterval(() => {
      setServerSecondsLeft((prev) => {
        if (prev <= 1) {
          setServerExpired(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [open, phase, serverExpired]);

  const isTrimmed = trimStart > 0.5 || trimEnd < durationSec - 0.5;
  const selectedSpan = Math.max(0, trimEnd - trimStart);

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    const d = v.duration;
    setDurationSec(d);
    setTrimStart(0);
    setTrimEnd(d);
    setCurrentTime(0);
    void v.play().catch(() => setPlaying(false));
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || phase === "trimming") return;
    if (v.currentTime >= trimEnd) {
      v.currentTime = trimStart;
      setCurrentTime(trimStart);
      return;
    }
    setCurrentTime(v.currentTime);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < trimStart || v.currentTime >= trimEnd) {
        v.currentTime = trimStart;
      }
      void v.play().catch(() => {});
      setPlaying(true);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const applyPreset = (seconds: number) => {
    const [s, e] = clampTrimRange(
      durationSec - seconds,
      durationSec,
      durationSec,
    );
    setTrimStart(s);
    setTrimEnd(e);
    if (videoRef.current) videoRef.current.currentTime = s;
    setCurrentTime(s);
  };

  const onTimelinePointerDown = (
    e: ReactPointerEvent<HTMLElement>,
    mode: DragMode,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      originX: e.clientX,
      originStart: trimStart,
      originEnd: trimEnd,
    };
  };

  const onTimelinePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const track = timelineRef.current;
    if (!drag || !track || durationSec <= 0) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const deltaSec = ((e.clientX - drag.originX) / rect.width) * durationSec;

    if (drag.mode === "start") {
      const nextStart = Math.max(
        0,
        Math.min(
          drag.originStart + deltaSec,
          trimEnd - CLIP_MIN_DURATION_SECONDS,
        ),
      );
      setTrimStart(nextStart);
      if (videoRef.current) videoRef.current.currentTime = nextStart;
      setCurrentTime(nextStart);
    } else if (drag.mode === "end") {
      const nextEnd = Math.min(
        durationSec,
        Math.max(
          drag.originEnd + deltaSec,
          trimStart + CLIP_MIN_DURATION_SECONDS,
        ),
      );
      setTrimEnd(nextEnd);
      if (videoRef.current) videoRef.current.currentTime = nextEnd;
      setCurrentTime(nextEnd);
    } else if (drag.mode === "move") {
      const span = drag.originEnd - drag.originStart;
      const nextStart = Math.max(
        0,
        Math.min(drag.originStart + deltaSec, durationSec - span),
      );
      setTrimStart(nextStart);
      setTrimEnd(nextStart + span);
      if (videoRef.current) videoRef.current.currentTime = nextStart;
      setCurrentTime(nextStart);
    }
  };

  const onTimelinePointerUp = () => {
    dragRef.current = null;
  };

  const onHandleKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    handle: "start" | "end",
  ) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 5 : 1;
    const delta = e.key === "ArrowLeft" ? -step : step;
    if (handle === "start") {
      const next = Math.max(
        0,
        Math.min(trimStart + delta, trimEnd - CLIP_MIN_DURATION_SECONDS),
      );
      setTrimStart(next);
      if (videoRef.current) videoRef.current.currentTime = next;
      setCurrentTime(next);
    } else {
      const next = Math.min(
        durationSec,
        Math.max(trimEnd + delta, trimStart + CLIP_MIN_DURATION_SECONDS),
      );
      setTrimEnd(next);
      if (videoRef.current) videoRef.current.currentTime = next;
      setCurrentTime(next);
    }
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
    setTrimProgress(0);
    setInlineError(null);
    try {
      const { blob: trimmed, ext } = await trimClipInBrowser({
        video,
        trimStartSec: trimStart,
        trimEndSec: trimEnd,
        onProgress: setTrimProgress,
        signal: ac.signal,
      });
      triggerBlobDownload(trimmed, formatClipFilename(handle, anchorDate, ext));
      setPhase("ready");
      setTrimProgress(null);
    } catch {
      if (ac.signal.aborted) return;
      setInlineError(t("clip-error-generic"));
      setPhase("ready");
      setTrimProgress(null);
    }
  };

  const handlePrimaryDownload = async () => {
    if (!blob) return;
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
    setTrimProgress(null);
    setInlineError(null);
    try {
      const { start, end } = computeTrimTimestamps(
        windowStartMs,
        durationSec,
        trimStart,
        trimEnd,
      );
      const trimmed = await fetchClipBlob({
        agent,
        streamer,
        start,
        end,
        signal: ac.signal,
        onProgress: ({ fraction }) => setTrimProgress(fraction),
      });
      triggerBlobDownload(trimmed, formatClipFilename(handle, end, "mp4"));
      setPhase("ready");
      setTrimProgress(null);
    } catch (err) {
      if (ac.signal.aborted) return;
      if (err instanceof ClipFetchError && err.code === "ClipNotFound") {
        setServerExpired(true);
        setServerSecondsLeft(0);
        setInlineError(t("clip-server-window-expired"));
      } else {
        setInlineError(t("clip-error-generic"));
      }
      setPhase("ready");
      setTrimProgress(null);
    }
  };

  const startPct = durationSec > 0 ? (trimStart / durationSec) * 100 : 0;
  const endPct = durationSec > 0 ? (trimEnd / durationSec) * 100 : 100;
  const playheadPct =
    durationSec > 0
      ? Math.min(100, Math.max(0, (currentTime / durationSec) * 100))
      : 0;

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
                  loadProgress === null && "w-1/3 animate-pulse",
                )}
                style={
                  loadProgress !== null
                    ? { width: `${Math.round(loadProgress * 100)}%` }
                    : undefined
                }
              />
            </div>
            {loadProgress !== null && (
              <span className="text-muted-foreground text-xs tabular-nums">
                {Math.round(loadProgress * 100)}%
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

        {(phase === "ready" || phase === "trimming") && objectUrl && (
          <div className="space-y-4">
            <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
              <video
                ref={videoRef}
                src={objectUrl}
                muted={muted}
                playsInline
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onClick={togglePlay}
                className="h-full w-full cursor-pointer object-contain"
              />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/75 to-transparent px-3 py-2">
                <div className="pointer-events-auto flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="flex size-8 items-center justify-center rounded-md text-white hover:bg-white/15"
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
                    onClick={() => setMuted((m) => !m)}
                    className="flex size-8 items-center justify-center rounded-md text-white hover:bg-white/15"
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

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {PRESETS.map((p) => {
                    const disabled = p.seconds > durationSec + 0.5;
                    const active =
                      Math.abs(
                        selectedSpan - Math.min(p.seconds, durationSec),
                      ) < 0.75;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        disabled={disabled || phase === "trimming"}
                        onClick={() => applyPreset(p.seconds)}
                        className={cn(
                          "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40",
                          active
                            ? "border-primary bg-primary/15 text-foreground"
                            : "border-border bg-muted/50 text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs tabular-nums",
                    serverExpired
                      ? "border-border bg-muted text-muted-foreground"
                      : "border-primary/30 bg-primary/10 text-foreground",
                  )}
                >
                  <Clock className="size-3" aria-hidden />
                  {serverExpired
                    ? "Browser trim"
                    : t("clip-server-window-remaining", {
                        time: formatSeconds(serverSecondsLeft),
                      })}
                </span>
              </div>

              <div
                ref={timelineRef}
                onPointerMove={onTimelinePointerMove}
                onPointerUp={onTimelinePointerUp}
                onPointerCancel={onTimelinePointerUp}
                className="bg-muted border-border relative h-12 touch-none overflow-hidden rounded-lg border select-none"
              >
                <div
                  className="bg-primary/20 border-primary absolute inset-y-0 cursor-grab border-y-2 active:cursor-grabbing"
                  style={{
                    left: `${startPct}%`,
                    width: `${endPct - startPct}%`,
                  }}
                  onPointerDown={(e) => onTimelinePointerDown(e, "move")}
                />
                <div
                  className="bg-foreground/90 pointer-events-none absolute inset-y-0 w-0.5"
                  style={{ left: `${playheadPct}%` }}
                />
                <button
                  type="button"
                  role="slider"
                  aria-label={t("clip-range-start")}
                  aria-valuemin={0}
                  aria-valuemax={Math.max(
                    0,
                    Math.round(trimEnd - CLIP_MIN_DURATION_SECONDS),
                  )}
                  aria-valuenow={Math.round(trimStart)}
                  onPointerDown={(e) => onTimelinePointerDown(e, "start")}
                  onKeyDown={(e) => onHandleKeyDown(e, "start")}
                  style={{ left: `calc(${startPct}% - 6px)` }}
                  className="bg-primary absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-l-md"
                >
                  <span className="bg-primary-foreground h-5 w-0.5 rounded-full" />
                </button>
                <button
                  type="button"
                  role="slider"
                  aria-label={t("clip-range-end")}
                  aria-valuemin={Math.round(
                    Math.min(
                      durationSec,
                      trimStart + CLIP_MIN_DURATION_SECONDS,
                    ),
                  )}
                  aria-valuemax={Math.round(durationSec)}
                  aria-valuenow={Math.round(trimEnd)}
                  onPointerDown={(e) => onTimelinePointerDown(e, "end")}
                  onKeyDown={(e) => onHandleKeyDown(e, "end")}
                  style={{ left: `calc(${endPct}% - 6px)` }}
                  className="bg-primary absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-r-md"
                >
                  <span className="bg-primary-foreground h-5 w-0.5 rounded-full" />
                </button>
              </div>
              <div className="text-muted-foreground flex justify-between text-xs tabular-nums">
                <span>
                  -{formatSeconds(Math.max(0, durationSec - trimStart))}
                </span>
                <span>
                  -{formatSeconds(Math.max(0, durationSec - trimEnd))}
                </span>
              </div>
            </div>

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

            {phase === "trimming" && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium">
                    {serverExpired
                      ? t("clip-trimming-in-browser")
                      : t("clip-downloading-trim")}
                  </span>
                  {trimProgress !== null && (
                    <span className="text-muted-foreground tabular-nums">
                      {Math.round(trimProgress * 100)}%
                    </span>
                  )}
                </div>
                <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    className={cn(
                      "bg-primary h-full transition-all duration-150",
                      trimProgress === null && "w-1/3 animate-pulse",
                    )}
                    style={
                      trimProgress !== null
                        ? { width: `${Math.round(trimProgress * 100)}%` }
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
                  disabled={phase === "trimming"}
                  onClick={handleDownloadFull}
                >
                  <Download className="size-4" aria-hidden />
                  {t("clip-download-full")}
                </Button>
              )}
              {(!isTrimmed || !serverExpired || browserTrimSupported) && (
                <Button
                  type="button"
                  disabled={phase === "trimming"}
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
