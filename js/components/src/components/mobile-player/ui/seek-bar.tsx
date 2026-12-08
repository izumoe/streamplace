import {
  clampPreviewLeft,
  formatTime,
  previewCardSize,
  storyboardFrameAt,
  useVodStoryboard,
  type VodStoryboard,
} from "@streamplace/core";
import { useState } from "react";
import { Image, LayoutChangeEvent, Platform, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  borderAlphas,
  borderRadius,
  colors,
  motion,
  scrims,
  shadows,
  spacing,
  surfaces,
  tabularNums,
  textAlphas,
  touchTargets,
} from "../../../lib/theme/tokens";
import { usePlayerStore } from "../../../player-store";
import { useStreamplaceStore } from "../../../streamplace-store";
import { Text, useTheme } from "../../ui";

export { storyboardFrameAt, type VodStoryboard };

const TRACK_HEIGHT = spacing[1];
const TRACK_HEIGHT_ACTIVE = spacing[2];
const THUMB_SIZE = spacing[3];
const THUMB_SIZE_ACTIVE = spacing[4];
const EDGE_SNAP = spacing[2];

// Preview a drag locally, then commit its final position to the native player.
export function SeekBar({
  onScrubbingChange,
  storyboard: storyboardProp,
}: {
  onScrubbingChange?: (active: boolean) => void;
  storyboard?: VodStoryboard | null;
}) {
  const mode = usePlayerStore((x) => x.mode);
  const src = usePlayerStore((x) => x.src);
  const playTime = usePlayerStore((x) => x.playTime);
  const duration = usePlayerStore((x) => x.duration);
  const bufferedEnd = usePlayerStore((x) => x.bufferedEnd);
  const seekTo = usePlayerStore((x) => x.seekTo);
  const node = useStreamplaceStore((x) => x.url);
  const { theme } = useTheme();
  const storyboard = useVodStoryboard(
    node,
    mode,
    src,
    storyboardProp,
    (sheets) => {
      // Preload sprite sheets so scrubbing across sheet boundaries has no flash.
      for (const url of sheets) {
        Image.prefetch(url).catch(() => {});
      }
    },
  );

  const [containerWidth, setContainerWidth] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState(0);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [previewWidth, setPreviewWidth] = useState(0);

  // Full-bleed bar with a small magnetic snap margin at both ends so hitting
  // 0:00 or the end doesn't require pixel-exact aim at x=0 or x=width.
  const activeSpan = Math.max(0, containerWidth - EDGE_SNAP * 2);
  const timeAt = (x: number) => {
    if (activeSpan <= 0) return 0;
    const clamped = Math.max(0, Math.min(activeSpan, x - EDGE_SNAP));
    return (clamped / activeSpan) * duration;
  };

  const panBase = Gesture.Pan()
    .runOnJS(true)
    .onBegin((e) => {
      setScrubbing(true);
      onScrubbingChange?.(true);
      setScrubTime(timeAt(e.x));
    })
    .onUpdate((e) => {
      setScrubTime(timeAt(e.x));
    })
    .onEnd((e, success) => {
      if (success) seekTo(timeAt(e.x));
    })
    .onFinalize(() => {
      setScrubbing(false);
      onScrubbingChange?.(false);
    });
  const pan = Platform.OS === "web" ? panBase.minDistance(0) : panBase;

  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e, success) => {
      if (success) seekTo(timeAt(e.x));
      onScrubbingChange?.(false);
    });

  const hover = Gesture.Hover()
    .runOnJS(true)
    .onBegin((e) => {
      setHoverX(e.x);
    })
    .onUpdate((e) => {
      setHoverX(e.x);
    })
    .onFinalize(() => {
      setHoverX(null);
    });

  const gesture = Gesture.Simultaneous(hover, Gesture.Race(pan, tap));

  if (mode !== "vod" || duration <= 0) {
    return null;
  }

  const current = scrubbing ? scrubTime : playTime;
  const progressPct = Math.max(0, Math.min(1, current / duration)) * 100;
  const bufferedPct = Math.max(0, Math.min(1, bufferedEnd / duration)) * 100;

  const isActive = scrubbing || hoverX !== null;
  const trackHeight = isActive ? TRACK_HEIGHT_ACTIVE : TRACK_HEIGHT;
  const thumbSize = isActive ? THUMB_SIZE_ACTIVE : THUMB_SIZE;
  const showPreview = activeSpan > 0 && isActive;
  const previewTime = scrubbing
    ? scrubTime
    : hoverX !== null
      ? timeAt(hoverX)
      : 0;
  const previewPct = Math.max(0, Math.min(1, previewTime / duration)) * 100;
  const previewCenterX = (previewPct / 100) * containerWidth;
  const cardSize = storyboard ? previewCardSize(storyboard) : null;
  const effectivePreviewWidth = cardSize
    ? cardSize.width
    : previewWidth || spacing[16];
  const previewLeft = clampPreviewLeft(
    previewCenterX,
    containerWidth,
    effectivePreviewWidth,
    EDGE_SNAP,
  );
  const thumbLeft =
    containerWidth > 0
      ? Math.max(
          0,
          Math.min(
            containerWidth - thumbSize,
            (progressPct / 100) * containerWidth - thumbSize / 2,
          ),
        )
      : 0;
  const webTransition =
    Platform.OS === "web"
      ? ({
          transitionProperty: "height, width, top",
          transitionDuration: `${motion.fast}ms`,
          transitionTimingFunction: motion.easingCss,
        } as any)
      : undefined;
  const frame =
    showPreview && storyboard
      ? storyboardFrameAt(storyboard, previewTime)
      : null;

  return (
    <View
      style={{
        position: "relative",
        marginBottom: -spacing[2],
      }}
    >
      {showPreview && (
        <View
          testID="seek-bar-preview"
          pointerEvents="none"
          onLayout={(e: LayoutChangeEvent) =>
            setPreviewWidth(e.nativeEvent.layout.width)
          }
          style={{
            position: "absolute",
            bottom: touchTargets.minimum - spacing[2],
            left: previewLeft,
            alignItems: "center",
            gap: spacing[1],
            zIndex: 10,
          }}
        >
          {frame && cardSize && storyboard && (
            <View
              testID="seek-bar-preview-thumb"
              style={[
                {
                  width: cardSize.width,
                  height: cardSize.height,
                  borderRadius: borderRadius.md,
                  borderWidth: 1,
                  borderColor: borderAlphas.dark.strong,
                  backgroundColor: surfaces.dark[1],
                  overflow: "hidden",
                },
                shadows.lg,
              ]}
            >
              <Image
                source={{ uri: frame.sheetUrl }}
                resizeMode="stretch"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: storyboard.cols * cardSize.width,
                  height: storyboard.rows * cardSize.height,
                  transform: [
                    { translateX: -frame.col * cardSize.width },
                    { translateY: -frame.row * cardSize.height },
                  ],
                }}
              />
            </View>
          )}
          <View
            style={{
              backgroundColor: scrims.dark,
              borderRadius: borderRadius.sm,
              borderWidth: 1,
              borderColor: borderAlphas.dark.default,
              paddingHorizontal: spacing[2],
              paddingVertical: spacing[1],
            }}
          >
            <Text
              size="xs"
              weight="medium"
              style={[tabularNums, { color: colors.white }]}
            >
              {formatTime(previewTime)}
            </Text>
          </View>
        </View>
      )}
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Playback position"
          accessibilityValue={{ min: 0, max: duration, now: current }}
          onLayout={(e: LayoutChangeEvent) =>
            setContainerWidth(e.nativeEvent.layout.width)
          }
          style={{
            height: touchTargets.minimum,
            justifyContent: "center",
            ...(Platform.OS === "web" ? ({ cursor: "pointer" } as any) : {}),
          }}
        >
          <View
            testID="seek-bar-track"
            pointerEvents="none"
            style={[
              {
                height: trackHeight,
                backgroundColor: textAlphas.dark[4],
              },
              webTransition,
            ]}
          >
            <View
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: `${bufferedPct}%`,
                backgroundColor: textAlphas.dark[3],
              }}
            />
            {hoverX !== null && !scrubbing && (
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: 0,
                  width: `${previewPct}%`,
                  backgroundColor: textAlphas.dark[2],
                }}
              />
            )}
            <View
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: `${progressPct}%`,
                backgroundColor: theme.colors.primary,
              }}
            />
            <View
              style={[
                {
                  position: "absolute",
                  top: -(thumbSize - trackHeight) / 2,
                  left: thumbLeft,
                  width: thumbSize,
                  height: thumbSize,
                  borderRadius: borderRadius.full,
                  backgroundColor: colors.white,
                },
                webTransition,
              ]}
            />
          </View>
        </View>
      </GestureDetector>
    </View>
  );
}
