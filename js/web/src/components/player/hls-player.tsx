// HLS backend for the <Player> component. Owns hls.js setup, manifest
// loading, and error recovery. Renders nothing; the video element
// lives in <Player> so the chrome (controls, fullscreen, error display)
// is shared across backends. When a WebRTC backend lands it will be a
// sibling of this file with the same shape.
import Hls, { HlsConfig, type Level } from "hls.js";
import { useEffect, useImperativeHandle, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { PlayerBackendHandle, PlayerStats, QualityOption } from "./player";
import { readQualityPreference } from "./player";
import { getQualityLabels } from "./quality-labels";

export type HLSPlayerProps = {
  /** The video element managed by the parent <Player>. */
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Full URL to the master HLS playlist. */
  src: string;
  /** False stops the current load and tears down hls.js. */
  active: boolean;
  /** "live" applies live-edge sync settings; "vod" optimizes buffering. */
  mode?: "live" | "vod";
  /**
   * Seconds into a VOD to start playback at, from a `?t=` URL param.
   * Applied once, when the manifest loads.
   */
  startTime?: number;
  /** Use the low-latency live preset instead of the standard live one. */
  lowLatency?: boolean;
  /**
   * Called when a fatal hls.js error occurs. The parent surfaces the
   * message to the user; recovery (network retries, media recovery)
   * happens inside this component.
   */
  onError?: (message: string) => void;
  /** Called once hls.js parses the manifest, with the available qualities. */
  onQualitiesChange?: (qualities: QualityOption[]) => void;
  /** Selected quality: -1 stays automatic while hls.js changes levels. */
  onCurrentQualityChange?: (index: number) => void;
  /** Called roughly once per second with a stats snapshot. */
  onStatsChange?: (stats: PlayerStats) => void;
  onPlaybackElsewhere?: () => void;
  onInvalidSession?: () => void;
};

const VOD_HLS_SETTINGS: Partial<HlsConfig> = {
  startLevel: -1,
  maxBufferLength: 60,
  maxMaxBufferLength: 120,
  maxBufferSize: 120 * 1000 * 1000,
  enableWorker: true,
  debug: import.meta.env.DEV,
};

const LIVE_HLS_SETTINGS: Partial<HlsConfig> = {
  maxAudioFramesDrift: 20,
  // default for streamplace is ~1s segments so this should:tm: give plenty of time
  liveSyncDuration: 4,
  liveMaxLatencyDuration: 16,
  maxLiveSyncPlaybackRate: 1.5,
  backBufferLength: 90,
  enableWorker: true,
  debug: import.meta.env.DEV,
};

const LIVE_LOWLATENCY_HLS_SETTINGS: Partial<HlsConfig> = {
  maxAudioFramesDrift: 20,
  lowLatencyMode: true,
  liveSyncDurationCount: 2.75,
  liveMaxLatencyDuration: 6,
  maxLiveSyncPlaybackRate: 1.5,
  backBufferLength: 90,
  enableWorker: true,
  debug: import.meta.env.DEV,
};

export function HLSPlayer({
  ref,
  videoRef,
  src,
  active,
  mode = "live",
  startTime,
  lowLatency = false,
  onError,
  onQualitiesChange,
  onCurrentQualityChange,
  onStatsChange,
  onPlaybackElsewhere,
  onInvalidSession,
}: HLSPlayerProps & {
  /** Imperative handle so the chrome can set quality. */
  ref?: RefObject<PlayerBackendHandle | null>;
}) {
  const hlsRef = useRef<Hls | null>(null);
  const { t } = useTranslation();
  // Ref so the stats-polling interval (a child of the main effect) can
  // call the latest onStatsChange without re-creating the interval on
  // every parent render.
  const onStatsChangeRef = useRef(onStatsChange);
  const onPlaybackElsewhereRef = useRef(onPlaybackElsewhere);
  const onInvalidSessionRef = useRef(onInvalidSession);
  onStatsChangeRef.current = onStatsChange;
  onPlaybackElsewhereRef.current = onPlaybackElsewhere;
  onInvalidSessionRef.current = onInvalidSession;

  useImperativeHandle(
    ref ?? { current: null },
    () => ({
      setQuality: (index: number) => {
        if (hlsRef.current) {
          hlsRef.current.currentLevel = index;
          onCurrentQualityChange?.(index);
        }
      },
    }),
    [onCurrentQualityChange],
  );

  useEffect(() => {
    if (!active) return;
    const video = videoRef.current;
    if (!video) return;

    if (Hls.isSupported()) {
      const settings =
        mode === "vod"
          ? startTime !== undefined && startTime > 0
            ? // Start where the link said. hls.js clamps a position past the
              // end onto the last fragment.
              { ...VOD_HLS_SETTINGS, startPosition: startTime }
            : VOD_HLS_SETTINGS
          : lowLatency
            ? LIVE_LOWLATENCY_HLS_SETTINGS
            : LIVE_HLS_SETTINGS;
      const ownLivePlaylist =
        mode === "live" &&
        new URL(src, window.location.href).pathname ===
          "/xrpc/place.stream.playback.getLivePlaylist";
      // Signed source tracks can have identical bandwidth and geometry.
      // They are independent choices, not redundant delivery pathways.
      const hls = new Hls(
        ownLivePlaylist
          ? { ...settings, contentSteeringController: undefined }
          : settings,
      );
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        onQualitiesChange?.(buildQualities(hls.levels, t));
        // Restore persisted quality preference.
        const saved = readQualityPreference();
        if (saved !== null && saved >= -1 && saved < hls.levels.length) {
          hls.currentLevel = saved;
        }
        video
          .play()
          .catch((err) => console.warn("[hls-player] play() rejected", err));
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        onCurrentQualityChange?.(hls.autoLevelEnabled ? -1 : data.level);
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        const status = data.response?.code;
        if (status === 409) {
          onPlaybackElsewhereRef.current?.();
          hls.stopLoad();
          return;
        }
        if ((status === 400 || status === 403) && onInvalidSessionRef.current) {
          onInvalidSessionRef.current();
          hls.stopLoad();
          return;
        }
        if (status === 404) {
          onError?.(t("player-error-stream-not-live"));
          hls.stopLoad();
          return;
        }
        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            onError?.(t("player-error-network-retrying"));
            hls.startLoad();
            return;
          case Hls.ErrorTypes.MEDIA_ERROR:
            onError?.(t("player-error-media-recovering"));
            hls.recoverMediaError();
            return;
          default:
            onError?.(t("player-error-playback"));
            return;
        }
      });

      hls.loadSource(src);
      try {
        hls.attachMedia(video);
      } catch {
        hls.stopLoad();
      }

      return () => {
        hls.destroy();
        hlsRef.current = null;
        // hls.js destroy() does not release the video element's source.
        // Null it out so the next backend starts clean.
        video.srcObject = null;
      };
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      // Native HLS has no hls.js config to carry the start position, so
      // seek once the element knows how long the media is.
      const onLoadedMetadata = () => {
        if (startTime === undefined || startTime <= 0) return;
        video.currentTime = Number.isFinite(video.duration)
          ? Math.min(startTime, Math.max(0, video.duration - 0.1))
          : startTime;
      };
      const onCanPlay = () => {
        video
          .play()
          .catch((err) => console.warn("[hls-player] play() rejected", err));
        video.removeEventListener("canplay", onCanPlay);
      };
      video.addEventListener("loadedmetadata", onLoadedMetadata);
      video.addEventListener("canplay", onCanPlay);
      return () => {
        video.removeEventListener("loadedmetadata", onLoadedMetadata);
        video.removeEventListener("canplay", onCanPlay);
        video.removeAttribute("src");
        video.srcObject = null;
        video.load();
      };
    } else {
      onError?.(t("player-error-hls-unsupported"));
    }
  }, [
    src,
    active,
    mode,
    startTime,
    lowLatency,
    onError,
    onQualitiesChange,
    onCurrentQualityChange,
    videoRef,
  ]);

  // Poll stats ~once per second. Cheap reads from the video element and
  // hls.js instance; we only push when the consumer is listening.
  useEffect(() => {
    if (!active) return;
    // FPS via frame-delta sampling. We can't ask the element for its
    // current fps, so we measure how many frames were decoded between
    // two polls and divide by the elapsed wall-clock time.
    const lastFpsSample = { time: 0, frames: 0 };
    const id = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      const hls = hlsRef.current;
      const playback = (
        video as HTMLVideoElement & {
          getVideoPlaybackQuality?: () => VideoPlaybackQuality;
        }
      ).getVideoPlaybackQuality?.();
      const buffered =
        video.buffered.length > 0
          ? video.buffered.end(video.buffered.length - 1) - video.currentTime
          : 0;
      const currentLevel = hls?.currentLevel ?? -1;
      // currentLevel is -1 in auto mode; loadLevel gives the actual level selected by ABR.
      const activeLevel =
        currentLevel >= 0 ? currentLevel : (hls?.loadLevel ?? -1);
      const currentLevelData =
        activeLevel >= 0 ? hls?.levels[activeLevel] : undefined;
      const totalFrames = playback?.totalVideoFrames ?? 0;
      const now = performance.now();
      let fps: number | undefined;
      if (lastFpsSample.time > 0) {
        const elapsed = now - lastFpsSample.time;
        const deltaFrames = totalFrames - lastFpsSample.frames;
        if (elapsed > 0 && deltaFrames >= 0) {
          fps = (deltaFrames / elapsed) * 1000;
        }
      }
      lastFpsSample.time = now;
      lastFpsSample.frames = totalFrames;

      // liveSyncPosition is the delayed playback target, not the live edge.
      const live = mode === "live" && hls?.latestLevelDetails?.live;
      const targetDelay = live ? hls.targetLatency : null;

      onStatsChangeRef.current?.({
        width: currentLevelData?.width ?? video.videoWidth,
        height: currentLevelData?.height ?? video.videoHeight,
        viewportWidth: typeof window === "undefined" ? 0 : window.innerWidth,
        viewportHeight: typeof window === "undefined" ? 0 : window.innerHeight,
        buffered,
        droppedFrames: playback?.droppedVideoFrames ?? 0,
        totalFrames,
        fps,
        bitrate: currentLevelData?.bitrate,
        ttfbEstimate: hls?.ttfbEstimate,
        level: currentLevel,
        codecs: currentLevelData?.codecs,
        hlsVersion: Hls.version,
        liveEdgeDelay: live ? hls.latency : undefined,
        playbackDelayMs: targetDelay === null ? undefined : targetDelay * 1000,
      });
    }, 1000);
    return () => clearInterval(id);
  }, [active, mode, videoRef]);

  return null;
}

function buildQualities(
  levels: Level[],
  t: (key: string) => string,
): QualityOption[] {
  const labels = getQualityLabels(
    levels.map((level, index) => {
      const track = new URL(level.uri).searchParams.get("track");
      return {
        id: track === null ? `Level ${index}` : `video${track}`,
        codec: level.videoCodec,
        label: labelForLevel(level, index),
      };
    }),
  );
  const explicit = labels.map((label, index) => {
    const frameRate = levels[index]?.frameRate;
    return {
      index,
      label,
      ...(frameRate ? { frameRate } : {}),
    };
  });
  // "Auto" maps to hls.js currentLevel = -1.
  return [{ index: -1, label: t("player-quality-auto") }, ...explicit];
}

function labelForLevel(level: Level, index: number): string {
  if (level.height) return `${level.height}p`;
  if (level.bitrate) {
    const kbps = Math.round(level.bitrate / 1000);
    if (kbps > 0) return `${kbps} kbps`;
  }
  return `Level ${index}`;
}
