export const CLIP_WINDOW_SECONDS = 120;
export const CLIP_SERVER_TIMER_SECONDS = 300;
export const CLIP_MIN_DURATION_SECONDS = 3;

export type ClippingPolicy = "on" | "off";
export type ClippingOKBy = "all" | "followers" | "streamerFollows" | "mods";
export type ClipAccessMode =
  "everyone" | "followers" | "streamerFollows" | "mods" | "off";

export type DistributionClipPolicy = {
  clippingPolicy?: string;
  clippingOKBy?: string;
};

export function resolveClipAccessMode(
  policy?: DistributionClipPolicy | null,
): ClipAccessMode {
  const cp = policy?.clippingPolicy;
  if (cp === "off") return "off";
  if (cp === "mods") return "mods";
  if (!cp || cp === "on" || cp === "everyone") {
    const ok = policy?.clippingOKBy;
    if (!ok || ok === "all") return "everyone";
    if (ok === "followers") return "followers";
    if (ok === "streamerFollows") return "streamerFollows";
    if (ok === "mods") return "mods";
    return "off";
  }
  return "off";
}

export function clipAccessModeToDistributionPolicy(mode: ClipAccessMode): {
  clippingPolicy: ClippingPolicy;
  clippingOKBy?: ClippingOKBy;
} {
  switch (mode) {
    case "everyone":
      return { clippingPolicy: "on", clippingOKBy: "all" };
    case "followers":
      return { clippingPolicy: "on", clippingOKBy: "followers" };
    case "streamerFollows":
      return { clippingPolicy: "on", clippingOKBy: "streamerFollows" };
    case "mods":
      return { clippingPolicy: "on", clippingOKBy: "mods" };
    case "off":
      return { clippingPolicy: "off" };
  }
}

export type ClipErrorCode =
  | "ClipNotAllowed"
  | "ClipNotFound"
  | "ClipUnavailable"
  | "RateLimitExceeded"
  | "AuthenticationRequired"
  | "Unknown";

export class ClipFetchError extends Error {
  code: ClipErrorCode;
  status: number;

  constructor(code: ClipErrorCode, status: number, message?: string) {
    super(message ?? code);
    this.name = "ClipFetchError";
    this.code = code;
    this.status = status;
  }
}

export type ClipFetchAgent = {
  fetchHandler: (pathname: string, init: RequestInit) => Promise<Response>;
};

export function mapClipHttpError(
  status: number,
  bodyText = "",
): ClipFetchError {
  if (status === 401) {
    return new ClipFetchError("AuthenticationRequired", status, bodyText);
  }
  if (status === 403) {
    return new ClipFetchError("ClipNotAllowed", status, bodyText);
  }
  if (status === 404) {
    return new ClipFetchError("ClipNotFound", status, bodyText);
  }
  if (status === 429) {
    return new ClipFetchError("RateLimitExceeded", status, bodyText);
  }
  if (status === 503) {
    return new ClipFetchError("ClipUnavailable", status, bodyText);
  }
  return new ClipFetchError("Unknown", status, bodyText || `HTTP ${status}`);
}

export async function fetchClipBlob({
  agent,
  streamer,
  start,
  end,
  signal,
  onProgress,
}: {
  agent: ClipFetchAgent;
  streamer: string;
  start: Date;
  end: Date;
  signal?: AbortSignal;
  onProgress?: (progress: {
    loaded: number;
    total: number | null;
    fraction: number | null;
  }) => void;
}): Promise<{ blob: Blob; startMs: number | null }> {
  const params = new URLSearchParams({
    streamer,
    start: start.toISOString(),
    end: end.toISOString(),
  });
  const res = await agent.fetchHandler(
    `/xrpc/place.stream.live.getClip?${params.toString()}`,
    { method: "GET", signal },
  );
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw mapClipHttpError(res.status, bodyText);
  }

  const startHeader = res.headers.get("X-Clip-Start");
  const parsedStart = startHeader ? Date.parse(startHeader) : NaN;
  const startMs = Number.isFinite(parsedStart) ? parsedStart : null;

  const contentLengthHeader = res.headers.get("Content-Length");
  const total =
    contentLengthHeader && /^\d+$/.test(contentLengthHeader)
      ? Number(contentLengthHeader)
      : null;

  if (!res.body) {
    const blob = await res.blob();
    onProgress?.({ loaded: blob.size, total: total ?? blob.size, fraction: 1 });
    return {
      blob: blob.type ? blob : new Blob([blob], { type: "video/mp4" }),
      startMs,
    };
  }

  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    // Avoid doubling heap on multi-MB clips when the backing store is already an ArrayBuffer.
    if (value.buffer instanceof ArrayBuffer) {
      chunks.push(value as Uint8Array<ArrayBuffer>);
    } else {
      const copy = new Uint8Array(value.byteLength);
      copy.set(value);
      chunks.push(copy);
    }
    loaded += value.byteLength;
    onProgress?.({
      loaded,
      total,
      fraction: total && total > 0 ? Math.min(1, loaded / total) : null,
    });
  }

  return { blob: new Blob(chunks, { type: "video/mp4" }), startMs };
}

export function clampTrimRange(
  startSec: number,
  endSec: number,
  durationSec: number,
  minDurationSec = CLIP_MIN_DURATION_SECONDS,
): [number, number] {
  const safeDuration = Math.max(0, durationSec);
  const minSpan = Math.min(minDurationSec, safeDuration);
  let s = Math.max(0, Math.min(startSec, safeDuration - minSpan));
  let e = Math.max(s + minSpan, Math.min(endSec, safeDuration));
  if (e - s < minSpan) {
    s = Math.max(0, e - minSpan);
  }
  return [s, e];
}

export function computeTrimTimestamps(
  windowStartMs: number,
  windowDurationSec: number,
  trimStartSec: number,
  trimEndSec: number,
): { start: Date; end: Date } {
  const [s, e] = clampTrimRange(trimStartSec, trimEndSec, windowDurationSec, 0);
  return {
    start: new Date(windowStartMs + Math.round(s * 1000)),
    end: new Date(windowStartMs + Math.round(e * 1000)),
  };
}

export function formatClipFilename(
  handle: string,
  anchorDate: Date,
  ext = "mp4",
): string {
  const safeHandle =
    handle
      .replace(/^@/, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "stream";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    anchorDate.getUTCFullYear(),
    pad(anchorDate.getUTCMonth() + 1),
    pad(anchorDate.getUTCDate()),
    "-",
    pad(anchorDate.getUTCHours()),
    pad(anchorDate.getUTCMinutes()),
    pad(anchorDate.getUTCSeconds()),
  ].join("");
  return `${safeHandle}-clip-${stamp}.${ext}`;
}

export function formatSeconds(sec: number): string {
  const clamped = Math.max(0, Math.round(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

type CaptureStreamVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

export function supportsBrowserTrim(): boolean {
  if (typeof MediaRecorder === "undefined") return false;
  if (typeof HTMLVideoElement === "undefined") return false;
  return (
    "captureStream" in HTMLVideoElement.prototype ||
    "mozCaptureStream" in HTMLVideoElement.prototype
  );
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

const mediaSourceNodes = new WeakMap<
  HTMLVideoElement,
  { ctx: AudioContext; source: MediaElementAudioSourceNode }
>();

export async function trimClipInBrowser({
  video,
  trimStartSec,
  trimEndSec,
  onProgress,
  signal,
}: {
  video: HTMLVideoElement;
  trimStartSec: number;
  trimEndSec: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; ext: "mp4" | "webm" }> {
  const capVideo = video as CaptureStreamVideo;
  const capture =
    typeof capVideo.captureStream === "function"
      ? () => capVideo.captureStream!()
      : typeof capVideo.mozCaptureStream === "function"
        ? () => capVideo.mozCaptureStream!()
        : null;
  if (!capture || typeof MediaRecorder === "undefined") {
    throw new Error("In-browser trimming is not supported in this browser.");
  }

  const span = Math.max(0.1, trimEndSec - trimStartSec);
  const mimeType = pickRecorderMimeType();
  const ext: "mp4" | "webm" = mimeType.startsWith("video/mp4") ? "mp4" : "webm";

  const prevMuted = video.muted;
  const prevTime = video.currentTime;
  const prevPaused = video.paused;
  let stream: MediaStream | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let audioRouting: {
    ctx: AudioContext;
    source: MediaElementAudioSourceNode;
  } | null = null;

  try {
    video.pause();
    const hasAudioCtx = typeof AudioContext !== "undefined";
    // Route audio through a disconnected MediaStreamDestination when available
    // so Chromium keeps audio tracks in the recording without speaker output.
    video.muted = !hasAudioCtx;

    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    // Setting currentTime to its existing value never fires `seeked`.
    if (Math.abs(video.currentTime - trimStartSec) > 0.01) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          video.removeEventListener("seeked", onSeeked);
          video.removeEventListener("error", onError);
          signal?.removeEventListener("abort", onAbort);
        };
        const onSeeked = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("Could not seek preview video."));
        };
        const onAbort = () => {
          cleanup();
          reject(new DOMException("Aborted", "AbortError"));
        };
        video.addEventListener("seeked", onSeeked, { once: true });
        video.addEventListener("error", onError, { once: true });
        signal?.addEventListener("abort", onAbort, { once: true });
        video.currentTime = trimStartSec;
      });
    }

    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const captured = capture();
    if (hasAudioCtx) {
      let existing = mediaSourceNodes.get(video);
      if (!existing || existing.ctx.state === "closed") {
        const ctx = new AudioContext();
        existing = { ctx, source: ctx.createMediaElementSource(video) };
        mediaSourceNodes.set(video, existing);
      }
      audioRouting = existing;
      if (existing.ctx.state === "suspended") {
        await existing.ctx.resume().catch(() => {});
      }
      audioDest = existing.ctx.createMediaStreamDestination();
      existing.source.disconnect();
      existing.source.connect(audioDest);
      stream = new MediaStream([
        ...captured.getVideoTracks(),
        ...audioDest.stream.getAudioTracks(),
      ]);
    } else {
      stream = captured;
    }
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
    const chunks: BlobPart[] = [];

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    return await new Promise<{ blob: Blob; ext: "mp4" | "webm" }>(
      (resolve, reject) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearInterval(poll);
          signal?.removeEventListener("abort", onAbort);
          video.pause();
          if (recorder.state !== "inactive") recorder.stop();
        };
        const onAbort = () => {
          finish();
          reject(new DOMException("Aborted", "AbortError"));
        };
        recorder.onstop = () => {
          if (signal?.aborted) return;
          onProgress?.(1);
          resolve({
            blob: new Blob(chunks, {
              type: mimeType || (ext === "mp4" ? "video/mp4" : "video/webm"),
            }),
            ext,
          });
        };
        recorder.onerror = () => {
          finish();
          reject(new Error("In-browser recording failed."));
        };

        const poll = setInterval(() => {
          const frac = Math.min(
            1,
            Math.max(0, (video.currentTime - trimStartSec) / span),
          );
          onProgress?.(frac);
          if (video.currentTime >= trimEndSec || video.ended) {
            finish();
          }
        }, 100);

        signal?.addEventListener("abort", onAbort, { once: true });
        recorder.start(250);
        void video.play().catch((err) => {
          finish();
          reject(err);
        });
      },
    );
  } finally {
    if (audioRouting) {
      try {
        audioRouting.source.disconnect();
        audioRouting.source.connect(audioRouting.ctx.destination);
      } catch {
        // ignore if element or context is already torn down
      }
    }
    audioDest?.stream.getTracks().forEach((t) => t.stop());
    stream?.getTracks().forEach((t) => t.stop());
    video.muted = prevMuted;
    video.currentTime = prevTime;
    if (!prevPaused) {
      void video.play().catch(() => {});
    }
  }
}
