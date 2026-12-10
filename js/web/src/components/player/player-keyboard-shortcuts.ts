import { clampSeekTime } from "@streamplace/core";
import { type RefObject, useEffect } from "react";

const PLAYER_SHORTCUTS_SELECTOR = "[data-player-shortcuts]";
const SHORTCUTS_BLOCKED_BY_CONTROLS =
  'input, textarea, select, a, [contenteditable], [role="textbox"], [role="slider"], [role="menu"], [role="dialog"]';
const PLAYER_BUTTON = 'button, [role="button"]';

function ownsKeyboardShortcuts(container: HTMLElement | null) {
  if (!container) return false;
  const activePlayer =
    document.querySelector<HTMLElement>(`${PLAYER_SHORTCUTS_SELECTOR}:hover`) ??
    document.activeElement?.closest<HTMLElement>(PLAYER_SHORTCUTS_SELECTOR);
  if (activePlayer) return activePlayer === container;
  return document.querySelectorAll(PLAYER_SHORTCUTS_SELECTOR).length === 1;
}

export function usePlayerKeyboardShortcuts({
  videoRef,
  playback,
  containerRef,
  togglePlay,
  toggleMute,
  toggleFullscreen,
  theatre,
  onTheatreChange,
  isLive,
  settingsOpen,
  onVolumeInput,
  onSeekInput,
  onPlaybackRateChange,
  stepFrame,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  playback?: { volume: number };
  containerRef: RefObject<HTMLElement | null>;
  togglePlay: () => void;
  toggleMute: () => void;
  toggleFullscreen: () => void;
  theatre: boolean;
  onTheatreChange: (theatre: boolean) => void;
  isLive: boolean;
  settingsOpen: boolean;
  onVolumeInput: (volume: number) => void;
  onSeekInput: (time: number) => void;
  onPlaybackRateChange: (rate: number) => void;
  stepFrame: (direction: number) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing
      ) {
        return;
      }
      // Preserve typing, focused controls, and popup keyboard navigation.
      const target = e.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.closest?.(SHORTCUTS_BLOCKED_BY_CONTROLS)
      ) {
        return;
      }
      if (settingsOpen) return;
      if (!ownsKeyboardShortcuts(containerRef.current)) return;
      const video = videoRef.current;
      if (!video && !playback) return;
      const key = e.key.toLowerCase();
      const isPlayerButton = target?.closest?.(PLAYER_BUTTON);
      if (key === " " || key === "k") {
        // Let a focused button keep its native Space activation behavior.
        if (isPlayerButton && key !== "k") return;
        e.preventDefault();
        if (e.repeat) return;
        togglePlay();
      } else if (
        isPlayerButton &&
        key !== "," &&
        key !== "." &&
        key !== "<" &&
        key !== ">"
      ) {
        return;
      } else if (key === "m") {
        e.preventDefault();
        toggleMute();
      } else if (key === "f") {
        e.preventDefault();
        toggleFullscreen();
      } else if (key === "t") {
        e.preventDefault();
        onTheatreChange(!theatre);
      } else if (key === "arrowup" || key === "arrowdown") {
        e.preventDefault();
        const currentVolume = playback ? playback.volume : video!.volume;
        onVolumeInput(
          Math.max(
            0,
            Math.min(1, currentVolume + (key === "arrowup" ? 0.05 : -0.05)),
          ),
        );
      } else if (!isLive && video) {
        if (key === "<" || key === ">") {
          e.preventDefault();
          onPlaybackRateChange(
            video.playbackRate + (key === ">" ? 0.25 : -0.25),
          );
        } else if ((key === "," || key === ".") && video.paused) {
          e.preventDefault();
          stepFrame(key === "." ? 1 : -1);
        } else if (Number.isFinite(video.duration) && video.duration > 0) {
          let time: number;
          switch (key) {
            case "arrowleft":
              time = video.currentTime - 15;
              break;
            case "arrowright":
              time = video.currentTime + 15;
              break;
            case "j":
              time = video.currentTime - 10;
              break;
            case "l":
              time = video.currentTime + 10;
              break;
            case "home":
              time = 0;
              break;
            case "end":
              time = video.duration;
              break;
            default:
              if (!/^[0-9]$/.test(key)) return;
              time = (Number(key) / 10) * video.duration;
          }
          e.preventDefault();
          onSeekInput(clampSeekTime(time, video.duration));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    videoRef,
    playback,
    containerRef,
    togglePlay,
    toggleMute,
    toggleFullscreen,
    theatre,
    onTheatreChange,
    isLive,
    settingsOpen,
    onVolumeInput,
    onSeekInput,
    onPlaybackRateChange,
    stepFrame,
  ]);
}
