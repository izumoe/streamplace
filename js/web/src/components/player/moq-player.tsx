import type * as Watch from "@moq/watch";
import { useEffect, useImperativeHandle, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { AudioMix, AudioStem } from "./audio-stems";
import { createMoqSession } from "./moq-session";
import {
  getMoqAudioStems,
  getMoqBatchDuration,
  getMoqPlaybackFloor,
  getMoqPlaybackSource,
  STALL_TIMEOUT_MS,
} from "./moq-source";
import type { PlayerBackendHandle, PlayerStats, QualityOption } from "./player";
import { getQualityLabels } from "./quality-labels";

type MoQPlayerProps = {
  audioMix?: AudioMix;
  onAudioStemsChange?: (stems: AudioStem[]) => void;
  onAudioMixStatus?: (status: "loading" | "unavailable" | undefined) => void;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  src: string;
  paused: boolean;
  muted: boolean;
  volume: number;
  onUnavailable: (reason?: string, error?: unknown) => void;
  onPlaying: () => void;
  onBufferingChange: (buffering: boolean) => void;
  onQualitiesChange: (qualities: QualityOption[]) => void;
  onCurrentQualityChange: (index: number) => void;
  onStatsChange: (stats: PlayerStats) => void;
  ref?: RefObject<PlayerBackendHandle | null>;
};

const FIRST_FRAME_TIMEOUT_MS = 2000;

type Controls = {
  paused: Watch.Signals.Signal<boolean>;
  muted: Watch.Signals.Signal<boolean>;
  volume: Watch.Signals.Signal<number>;
  target: Watch.Signals.Signal<Watch.Video.Target | undefined>;
  audioStems: Watch.Signals.Signal<
    (AudioStem & { name: Watch.Net.Path.Valid })[]
  >;
  audioMix: Watch.Signals.Signal<Record<number, number> | undefined>;
};

function updateAudioMix(controls: Controls, mix: AudioMix | undefined) {
  controls.audioMix.set(
    mix == null
      ? undefined
      : Object.fromEntries(
          controls.audioStems
            .peek()
            .map((stem) => [
              stem.alternateGroup,
              mix[stem.alternateGroup] ?? 1,
            ]),
        ),
  );
}

export function MoQPlayer(props: MoQPlayerProps) {
  const { canvasRef, src, paused, muted, volume, audioMix, ref } = props;
  const propsRef = useRef(props);
  propsRef.current = props;
  const { t } = useTranslation();
  const translationRef = useRef(t);
  translationRef.current = t;
  const controlsRef = useRef<Controls | null>(null);
  const renditionsRef = useRef<string[]>([]);

  useImperativeHandle(
    ref,
    () => ({
      setQuality(index) {
        const name = renditionsRef.current[index];
        if (index === -1 || name) {
          controlsRef.current?.target.set(name ? { name } : undefined);
        }
      },
    }),
    [],
  );

  useEffect(() => {
    controlsRef.current?.paused.set(paused);
    controlsRef.current?.muted.set(muted);
    controlsRef.current?.volume.set(volume);
    if (controlsRef.current) updateAudioMix(controlsRef.current, audioMix);
  }, [paused, muted, volume, audioMix]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const abort = new AbortController();
    let stopped = false;
    let session: ReturnType<typeof createMoqSession> | undefined;
    let player: Watch.Player | undefined;
    let connection: Watch.Net.Connection | undefined;
    let effects: Watch.Signals.Effect | undefined;
    let lastVideoProgress = Date.now();
    let lastAudioProgress = lastVideoProgress;
    let videoStarted = false;
    let videoTimestamp: number | undefined;
    let audioTimestamp: number | undefined;

    function pageHidden(event: PageTransitionEvent) {
      if (!event.persisted) session?.close();
    }
    window.addEventListener("pagehide", pageHidden);

    function close() {
      stopped = true;
      window.removeEventListener("pagehide", pageHidden);
      session?.close();
      abort.abort();
      clearInterval(watchdog);
      effects?.close();
      player?.close();
      connection?.close();
      controlsRef.current = null;
      renditionsRef.current = [];
    }

    function unavailable(reason?: string, error?: unknown) {
      if (stopped) return;
      close();
      propsRef.current.onUnavailable(reason, error);
    }

    // First-frame startup includes the SDK's intentional playout delay.
    const watchdog = setInterval(() => {
      const now = Date.now();
      const state = propsRef.current;
      const video = player?.renderer.out.timestamp.peek()?.asMillis();
      const audio = (
        player?.mixer
          ? player.mixer.out.timestamp.peek()
          : player?.audio.out.timestamp.peek()
      )?.asMillis();
      if (video !== undefined) videoStarted = true;
      const audioRenditions =
        player?.audio.source.out.catalog.peek()?.renditions;
      if (
        state.paused ||
        player?.renderer.out.visible.peek() === false ||
        (video !== undefined && video !== videoTimestamp)
      ) {
        lastVideoProgress = now;
      }
      if (
        state.paused ||
        state.muted ||
        !audioRenditions ||
        Object.keys(audioRenditions).length === 0 ||
        (audio !== undefined && audio !== audioTimestamp)
      ) {
        lastAudioProgress = now;
      }
      if (
        !state.paused &&
        ((video !== undefined && video !== videoTimestamp) ||
          (audio !== undefined && audio !== audioTimestamp))
      ) {
        void session?.touch();
      }
      videoTimestamp = video;
      audioTimestamp = audio;
      const videoTimeout = videoStarted
        ? STALL_TIMEOUT_MS
        : Math.min(
            STALL_TIMEOUT_MS,
            FIRST_FRAME_TIMEOUT_MS +
              (player?.sync.out.delay.peek()?.asMillis() ?? 0),
          );
      if (
        now - lastVideoProgress >= videoTimeout ||
        now - lastAudioProgress >= STALL_TIMEOUT_MS
      ) {
        unavailable(
          now - lastVideoProgress >= videoTimeout
            ? videoStarted
              ? "video stalled"
              : "first frame timed out"
            : "audio stalled",
        );
        return;
      }
      if (!player) return;
      const decoded = player.video.out.stats.peek();
      const frames = decoded?.frames ?? 0;
      const config = player.video.source.out.config.peek();
      const display = player.video.out.display.peek();
      const bufferedEnd = player.video.out.buffered
        .peek()
        .at(-1)
        ?.end.asMillis();
      const target = controlsRef.current?.target.peek();
      const reference = player.sync.out.reference.peek();
      const catalog = player.broadcast.out.catalog.peek();
      state.onStatsChange({
        width: display?.width ?? 0,
        height: display?.height ?? 0,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        buffered:
          bufferedEnd === undefined || video === undefined
            ? 0
            : Math.max(0, bufferedEnd - video) / 1000,
        // The sync reference is anchored to received media, not the source's wall clock.
        liveEdgeDelay:
          reference === undefined || video === undefined
            ? undefined
            : Math.max(0, performance.now() - reference - video) / 1000,
        playbackDelayMs: player.sync.out.delay.peek().asMillis(),
        publicationBatchMs: catalog && getMoqBatchDuration(catalog),
        roundTripTimeMs: connection?.probe.peek()?.rtt?.asMillis(),
        avSyncMs:
          video === undefined ||
          audio === undefined ||
          state.muted ||
          state.paused ||
          (player.mixer?.out.stalled.peek() ?? player.audio.out.stalled.peek())
            ? undefined
            : video - audio,
        totalFrames: frames,
        renditionBitrate: config?.bitrate,
        availableBandwidth: connection?.probe.peek()?.estimatedRecvRate,
        level: target?.name ? renditionsRef.current.indexOf(target.name) : -1,
        codecs:
          [
            config?.codec,
            player.mixer?.out.levels.peek() !== undefined
              ? "opus"
              : player.audio.source.out.config.peek()?.codec,
          ]
            .filter(Boolean)
            .join(", ") || undefined,
      });
    }, 1000);

    async function start() {
      try {
        const source = await getMoqPlaybackSource(src, abort.signal);
        if (stopped) return;
        if (!source) return unavailable();
        if (source.sessionUrl) {
          const sourceURL = new URL(src);
          // An owner preview token must stay on the node that issued it.
          const sid =
            source.sessionUrl.origin === sourceURL.origin
              ? (sourceURL.searchParams.get("sid") ?? "")
              : "";
          session = createMoqSession(source.sessionUrl, sid);
        }
        // The package creates browser media resources while importing it.
        const Watch = await import("@moq/watch");
        if (stopped) return;
        const controls: Controls = {
          paused: new Watch.Signals.Signal(propsRef.current.paused),
          muted: new Watch.Signals.Signal(true),
          volume: new Watch.Signals.Signal(propsRef.current.volume),
          audioStems: new Watch.Signals.Signal<
            (AudioStem & { name: Watch.Net.Path.Valid })[]
          >([]),
          audioMix: new Watch.Signals.Signal<
            Record<number, number> | undefined
          >(propsRef.current.audioMix ?? undefined),
          target: new Watch.Signals.Signal<Watch.Video.Target | undefined>(
            undefined,
          ),
        };
        const currentConnection = (connection = new Watch.Net.Connection({
          url: source.url,
          websocket: { enabled: false },
          webtransport: source.certificateHash
            ? {
                serverCertificateHashes: [{ value: source.certificateHash }],
              }
            : undefined,
        }));
        const currentPlayer = (player = new Watch.Player({
          origin: currentConnection.origin,
          name: Watch.Net.Path.from(source.name),
          follow: false,
          catalogFormat: "hang",
          paused: controls.paused,
          video: {
            canvas: canvas ?? undefined,
            target: controls.target,
          },
          audio: {
            muted: controls.muted,
            volume: controls.volume,
            stems: controls.audioStems,
            mix: controls.audioMix,
          },
          viewer: {
            viewers: currentConnection.viewers,
          },
        }));
        effects = new Watch.Signals.Effect();
        const publicationJitter = new Watch.Signals.Signal<
          Watch.Clock.Duration | undefined
        >(undefined);
        const floorTrack = currentPlayer.sync.track({
          target: publicationJitter,
        });
        effects.cleanup(() => floorTrack.close());
        effects.run((effect) => {
          const catalog = effect.get(currentPlayer.broadcast.out.catalog);
          if (catalog === undefined) {
            publicationJitter.set(undefined);
            controlsRef.current = null;
            controls.muted.set(true);
            return;
          }
          const floor = getMoqPlaybackFloor(
            catalog,
            publicationJitter.peek()?.asMillis(),
          );
          if (floor === undefined)
            return unavailable("invalid publication timing");
          const requiredDelay = Watch.Clock.Duration.millis(floor);
          publicationJitter.set(requiredDelay);
          // Signals propagate asynchronously; wait for the SDK to size its buffer.
          const ready = !effect
            .get(currentPlayer.sync.out.delay)
            .lt(requiredDelay);
          controlsRef.current = ready ? controls : null;
          controls.muted.set(!ready || propsRef.current.muted);
          if (ready) {
            controls.paused.set(propsRef.current.paused);
            controls.volume.set(propsRef.current.volume);
            updateAudioMix(controls, propsRef.current.audioMix);
          }
        });
        let lastStems: AudioStem[] = [];
        effects.run((effect) => {
          const catalog = effect.get(currentPlayer.broadcast.out.catalog);
          const stems = catalog ? getMoqAudioStems(catalog) : [];
          controls.audioStems.set(
            stems.map((stem) => ({
              ...stem,
              name: Watch.Net.Path.from(
                source.name,
                `audio-g${stem.alternateGroup}`,
              ),
            })),
          );
          updateAudioMix(controls, propsRef.current.audioMix);
          if (
            stems.length !== lastStems.length ||
            stems.some(
              (stem, index) =>
                stem.alternateGroup !== lastStems[index].alternateGroup ||
                stem.label !== lastStems[index].label,
            )
          ) {
            lastStems = stems;
            propsRef.current.onAudioStemsChange?.(stems);
          }
        });
        if (currentPlayer.mixer) {
          effects.run((effect) => {
            const mixer = currentPlayer.mixer!;
            const mode = effect.get(mixer.out.mode);
            const reason = effect.get(mixer.out.reason);
            propsRef.current.onAudioMixStatus?.(
              reason === "unsupported" || reason === "unavailable"
                ? "unavailable"
                : mode === "loading" || reason === "buffering"
                  ? "loading"
                  : undefined,
            );
          });
        }
        let waitingToPlay = true;
        effects.cleanup(
          currentPlayer.renderer.out.timestamp.subscribe((timestamp) => {
            if (stopped || timestamp === undefined || propsRef.current.paused)
              return;
            if (waitingToPlay) {
              waitingToPlay = false;
              propsRef.current.onPlaying();
            }
          }),
        );
        effects.run((effect) => {
          const paused = effect.get(controls.paused);
          const stalled = effect.get(currentPlayer.video.out.stalled);
          const error = effect.get(currentConnection.error);
          const unsupported = effect.get(currentPlayer.video.source.out.error);
          if ((error || unsupported) && !paused)
            return unavailable(
              "connection or video source failed",
              error || unsupported,
            );
          if (paused || stalled) waitingToPlay = true;
          propsRef.current.onBufferingChange(!paused && stalled);
        });
        effects.run((effect) => {
          const available = effect.get(
            currentPlayer.video.source.out.available,
          );
          const entries = Object.entries(available);
          renditionsRef.current = entries.map(([name]) => name);
          const labels = getQualityLabels(
            entries.map(([name, config]) => ({
              id: name,
              codec: config.codec,
              label:
                config.label ??
                (config.codedHeight ? `${config.codedHeight}p` : name),
            })),
          );
          propsRef.current.onQualitiesChange([
            { index: -1, label: translationRef.current("player-quality-auto") },
            ...labels.map((label, index) => ({
              index,
              label,
            })),
          ]);
          const target = effect.get(controls.target);
          propsRef.current.onCurrentQualityChange(
            target?.name ? renditionsRef.current.indexOf(target.name) : -1,
          );
        });
      } catch (error) {
        if (!stopped) unavailable("startup failed", error);
      }
    }
    void start();
    return close;
  }, [src, canvasRef]);

  return null;
}
