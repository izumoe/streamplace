import { Clock } from "lucide-react";
import {
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  CLIP_MIN_DURATION_SECONDS,
  clampTrimRange,
  formatSeconds,
} from "../../lib/clip";
import { cn } from "../../lib/utils";

const PRESETS = [
  { label: "15s", seconds: 15 },
  { label: "30s", seconds: 30 },
  { label: "60s", seconds: 60 },
  { label: "2m", seconds: 120 },
] as const;

type DragMode = "start" | "end" | "move" | null;

export function ClipTrimTimeline({
  durationSec,
  trimStart,
  trimEnd,
  currentTime,
  disabled,
  serverExpired,
  serverSecondsLeft,
  browserTrimSupported,
  onChange,
  onScrub,
}: {
  durationSec: number;
  trimStart: number;
  trimEnd: number;
  currentTime: number;
  disabled: boolean;
  serverExpired: boolean;
  serverSecondsLeft: number;
  browserTrimSupported: boolean;
  onChange: (start: number, end: number) => void;
  onScrub: (time: number) => void;
}) {
  const { t } = useTranslation("common");
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: DragMode;
    originX: number;
    originStart: number;
    originEnd: number;
  } | null>(null);

  const selectedSpan = Math.max(0, trimEnd - trimStart);
  const startPct = durationSec > 0 ? (trimStart / durationSec) * 100 : 0;
  const endPct = durationSec > 0 ? (trimEnd / durationSec) * 100 : 100;
  const playheadPct =
    durationSec > 0
      ? Math.min(100, Math.max(0, (currentTime / durationSec) * 100))
      : 0;

  const applyRange = (start: number, end: number, scrubTo: number) => {
    const [s, e] = clampTrimRange(start, end, durationSec);
    onChange(s, e);
    onScrub(Math.max(s, Math.min(e, scrubTo)));
  };

  const applyPreset = (seconds: number) => {
    if (disabled) return;
    const [s, e] = clampTrimRange(
      durationSec - seconds,
      durationSec,
      durationSec,
    );
    onChange(s, e);
    onScrub(s);
  };

  const onTimelinePointerDown = (
    e: ReactPointerEvent<HTMLElement>,
    mode: DragMode,
  ) => {
    if (disabled) return;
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
    if (disabled || !drag || !track || durationSec <= 0) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const deltaSec = ((e.clientX - drag.originX) / rect.width) * durationSec;

    if (drag.mode === "start") {
      applyRange(
        Math.min(
          drag.originStart + deltaSec,
          trimEnd - CLIP_MIN_DURATION_SECONDS,
        ),
        trimEnd,
        drag.originStart + deltaSec,
      );
    } else if (drag.mode === "end") {
      applyRange(
        trimStart,
        Math.max(
          drag.originEnd + deltaSec,
          trimStart + CLIP_MIN_DURATION_SECONDS,
        ),
        drag.originEnd + deltaSec,
      );
    } else if (drag.mode === "move") {
      const span = drag.originEnd - drag.originStart;
      const [s] = clampTrimRange(
        drag.originStart + deltaSec,
        durationSec,
        durationSec,
        span,
      );
      applyRange(s, s + span, s);
    }
  };

  const onTimelinePointerUp = () => {
    dragRef.current = null;
  };

  const onHandleKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    handle: "start" | "end",
  ) => {
    if (disabled || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const step = e.shiftKey ? 5 : 1;
    const delta = e.key === "ArrowLeft" ? -step : step;
    if (handle === "start") {
      const next = Math.min(
        trimStart + delta,
        trimEnd - CLIP_MIN_DURATION_SECONDS,
      );
      applyRange(next, trimEnd, next);
    } else {
      const next = Math.max(
        trimEnd + delta,
        trimStart + CLIP_MIN_DURATION_SECONDS,
      );
      applyRange(trimStart, next, next);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {PRESETS.map((p) => {
            const presetDisabled = p.seconds > durationSec + 0.5 || disabled;
            const active =
              Math.abs(selectedSpan - Math.min(p.seconds, durationSec)) < 0.75;
            return (
              <button
                key={p.label}
                type="button"
                disabled={presetDisabled}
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
            ? browserTrimSupported
              ? t("clip-browser-trim-badge")
              : t("clip-full-only-badge")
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
          className={cn(
            "bg-primary/20 border-primary absolute inset-y-0 border-y-2",
            disabled
              ? "cursor-not-allowed"
              : "cursor-grab active:cursor-grabbing",
          )}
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
          disabled={disabled}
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
          className="bg-primary absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-l-md disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="bg-primary-foreground h-5 w-0.5 rounded-full" />
        </button>
        <button
          type="button"
          role="slider"
          disabled={disabled}
          aria-label={t("clip-range-end")}
          aria-valuemin={Math.round(
            Math.min(durationSec, trimStart + CLIP_MIN_DURATION_SECONDS),
          )}
          aria-valuemax={Math.round(durationSec)}
          aria-valuenow={Math.round(trimEnd)}
          onPointerDown={(e) => onTimelinePointerDown(e, "end")}
          onKeyDown={(e) => onHandleKeyDown(e, "end")}
          style={{ left: `calc(${endPct}% - 6px)` }}
          className="bg-primary absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-r-md disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="bg-primary-foreground h-5 w-0.5 rounded-full" />
        </button>
      </div>
      <div className="text-muted-foreground flex justify-between text-xs tabular-nums">
        <span>-{formatSeconds(Math.max(0, durationSec - trimStart))}</span>
        <span>-{formatSeconds(Math.max(0, durationSec - trimEnd))}</span>
      </div>
    </div>
  );
}
