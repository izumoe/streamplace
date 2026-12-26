import type { AudioStem } from "./audio-stems";

export const STALL_TIMEOUT_MS = 10_000;
const PLAYBACK_SCHEDULING_RESERVE_MS = 200;

export function getMoqAudioStems(
  catalog: Record<string, unknown>,
): AudioStem[] {
  const section = catalog.streamplace;
  if (typeof section !== "object" || section === null) return [];
  const descriptors = (section as Record<string, unknown>).audioStems;
  if (!Array.isArray(descriptors) || descriptors.length > 2) return [];
  const stems: AudioStem[] = [];
  for (const descriptor of descriptors) {
    if (typeof descriptor !== "object" || descriptor === null) return [];
    const { alternateGroup, label } = descriptor;
    if (
      typeof alternateGroup !== "number" ||
      !Number.isInteger(alternateGroup) ||
      alternateGroup <= 0 ||
      alternateGroup > 65535 ||
      stems.some((stem) => stem.alternateGroup === alternateGroup)
    )
      return [];
    if (
      label !== undefined &&
      (typeof label !== "string" || label.length > 256)
    )
      return [];
    stems.push({ alternateGroup, label: label || `Track ${alternateGroup}` });
  }
  return stems.sort((a, b) => a.alternateGroup - b.alternateGroup);
}

export function getMoqBatchDuration(catalog: Record<string, unknown>) {
  const timing = catalog.streamplace;
  if (typeof timing !== "object" || timing === null) return;
  const duration = (timing as Record<string, unknown>).batchDurationMs;
  if (
    typeof duration !== "number" ||
    !Number.isSafeInteger(duration) ||
    duration <= 0 ||
    duration >= STALL_TIMEOUT_MS
  )
    return;
  return duration;
}

export function getMoqPlaybackFloor(
  catalog: Record<string, unknown>,
  current?: number,
) {
  const duration = getMoqBatchDuration(catalog);
  if (duration === undefined) return;
  // Keep playing through small cadence changes that fit the allocated reserve,
  // but step down once a decayed batch duration drops below the current floor.
  const target = duration + PLAYBACK_SCHEDULING_RESERVE_MS;
  const floor =
    current !== undefined && duration <= current && target >= current
      ? current
      : target;
  return floor < STALL_TIMEOUT_MS ? floor : undefined;
}

export function supportsMoqPlayback(): boolean {
  const browser = globalThis as Record<string, unknown>;
  return (
    browser.isSecureContext === true &&
    typeof browser.WebTransport === "function" &&
    typeof browser.VideoDecoder === "function" &&
    typeof browser.AudioDecoder === "function" &&
    typeof browser.AudioContext === "function"
  );
}

export async function getMoqPlaybackSource(src: string, signal: AbortSignal) {
  const source = new URL(src);
  const streamer = source.searchParams.get("streamer");
  if (!streamer) return;

  const discovery = new URL(
    "/xrpc/place.stream.playback.getPlaybackServer",
    source,
  );
  discovery.searchParams.set("stream", streamer);
  const response = await fetch(discovery, { signal });
  if (!response.ok) {
    throw new Error(`MoQ playback discovery failed: ${response.status}`);
  }
  const { moq } = await response.json();
  if (!moq) return;
  if (
    typeof moq.url !== "string" ||
    typeof moq.name !== "string" ||
    !moq.name.trim()
  ) {
    throw new Error("Invalid MoQ playback advertisement");
  }

  const advertised = new URL(moq.url);
  const url =
    advertised.protocol === "moqt:"
      ? new URL(`https:${advertised.href.slice("moqt:".length)}`)
      : advertised;
  if (url.protocol !== "https:") {
    throw new Error("MoQ playback requires HTTPS");
  }
  const certificateHash = url.searchParams.get("certhash") ?? undefined;
  if (
    certificateHash !== undefined &&
    !/^[a-f\d]{64}$/i.test(certificateHash)
  ) {
    throw new Error("Invalid MoQ certificate fingerprint");
  }
  url.searchParams.delete("certhash");
  let sessionUrl: URL | undefined;
  if (typeof moq.sessionUrl === "string") {
    try {
      const endpoint = new URL(moq.sessionUrl);
      if (
        endpoint.protocol === "https:" &&
        !endpoint.username &&
        !endpoint.password
      )
        sessionUrl = endpoint;
    } catch {
      /* Reporting is optional; malformed reporting metadata cannot break playback. */
    }
  }
  return {
    url,
    name: moq.name as string,
    certificateHash,
    ...(sessionUrl ? { sessionUrl } : {}),
  };
}
