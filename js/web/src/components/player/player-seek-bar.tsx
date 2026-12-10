import {
  clampPreviewLeft,
  formatTime,
  previewCardSize,
  storyboardFrameAt,
  useVodStoryboard,
  type VodStoryboard,
} from "@streamplace/core";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getStreamplaceUrl } from "../../lib/streamplace-url";
import { Slider } from "../ui/slider";

export function PlayerSeekBar({
  src,
  duration,
  currentTime,
  storyboard: storyboardProp,
  onSeekInput,
}: {
  src?: string;
  duration: number;
  currentTime: number;
  storyboard?: VodStoryboard | null;
  onSeekInput: (time: number) => void;
}) {
  const { t } = useTranslation();
  const seekWrapperRef = useRef<HTMLDivElement>(null);
  const [hoverState, setHoverState] = useState<{
    time: number;
    x: number;
    width: number;
  } | null>(null);

  const node = useMemo(() => {
    try {
      return getStreamplaceUrl();
    } catch {
      return "";
    }
  }, []);

  const prefetchSheets = useCallback((sheets: string[]) => {
    if (typeof Image === "undefined") return;
    for (const url of sheets) {
      const img = new Image();
      img.src = url;
    }
  }, []);

  const storyboard = useVodStoryboard(
    node,
    "vod",
    src ?? "",
    storyboardProp,
    prefetchSheets,
  );

  if (duration <= 0) return null;

  const cardSize = storyboard ? previewCardSize(storyboard) : null;
  const frame =
    hoverState && storyboard
      ? storyboardFrameAt(storyboard, hoverState.time)
      : null;
  const approxWidth = cardSize ? cardSize.width : 56;
  const previewLeft = hoverState
    ? clampPreviewLeft(hoverState.x, hoverState.width, approxWidth)
    : 0;

  return (
    <div
      ref={seekWrapperRef}
      className="relative py-1.5"
      onPointerMove={(e) => {
        const rect = seekWrapperRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || duration <= 0) return;
        const clampedX = Math.max(
          0,
          Math.min(rect.width, e.clientX - rect.left),
        );
        setHoverState({
          time: (clampedX / rect.width) * duration,
          x: clampedX,
          width: rect.width,
        });
      }}
      onPointerLeave={() => setHoverState(null)}
    >
      {hoverState !== null && (
        <div
          data-testid="seek-bar-preview"
          className="pointer-events-none absolute bottom-full z-20 mb-2 flex flex-col items-center gap-1"
          style={{ left: previewLeft }}
        >
          {frame && cardSize && storyboard && (
            <div
              data-testid="seek-bar-preview-thumb"
              className="overflow-hidden rounded-md border border-white/20 bg-black shadow-lg"
              style={{
                width: cardSize.width,
                height: cardSize.height,
              }}
            >
              <img
                src={frame.sheetUrl}
                alt=""
                className="max-w-none"
                style={{
                  width: storyboard.cols * cardSize.width,
                  height: storyboard.rows * cardSize.height,
                  transform: `translate(${-frame.col * cardSize.width}px, ${-frame.row * cardSize.height}px)`,
                }}
              />
            </div>
          )}
          <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-xs font-medium text-white tabular-nums">
            {formatTime(hoverState.time)}
          </span>
        </div>
      )}
      <Slider
        min={0}
        max={duration}
        step={0.1}
        value={currentTime}
        onValueChange={onSeekInput}
        className="h-1 w-full min-w-full cursor-pointer sm:w-48"
        aria-label={t("player-seek")}
      />
    </div>
  );
}
