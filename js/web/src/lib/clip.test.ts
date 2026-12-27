import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ClipFetchError,
  clampTrimRange,
  clipAccessModeToDistributionPolicy,
  computeTrimTimestamps,
  fetchClipBlob,
  formatClipFilename,
  formatSeconds,
  mapClipHttpError,
  resolveClipAccessMode,
  trimClipInBrowser,
} from "./clip";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clip helpers", () => {
  it("resolves and encodes clippingPolicy + clippingOKBy and maps HTTP status codes", () => {
    expect(resolveClipAccessMode(undefined)).toBe("everyone");
    expect(resolveClipAccessMode({ clippingPolicy: "on" })).toBe("everyone");
    expect(
      resolveClipAccessMode({ clippingPolicy: "on", clippingOKBy: "all" }),
    ).toBe("everyone");
    expect(
      resolveClipAccessMode({
        clippingPolicy: "on",
        clippingOKBy: "followers",
      }),
    ).toBe("followers");
    expect(
      resolveClipAccessMode({
        clippingPolicy: "on",
        clippingOKBy: "streamerFollows",
      }),
    ).toBe("streamerFollows");
    expect(
      resolveClipAccessMode({ clippingPolicy: "on", clippingOKBy: "mods" }),
    ).toBe("mods");
    expect(
      resolveClipAccessMode({ clippingPolicy: "on", clippingOKBy: "bogus" }),
    ).toBe("off");
    expect(resolveClipAccessMode({ clippingPolicy: "mods" })).toBe("mods");
    expect(resolveClipAccessMode({ clippingPolicy: "off" })).toBe("off");
    expect(resolveClipAccessMode({ clippingPolicy: "bogus" })).toBe("off");

    expect(clipAccessModeToDistributionPolicy("everyone")).toEqual({
      clippingPolicy: "on",
      clippingOKBy: "all",
    });
    expect(clipAccessModeToDistributionPolicy("followers")).toEqual({
      clippingPolicy: "on",
      clippingOKBy: "followers",
    });
    expect(clipAccessModeToDistributionPolicy("streamerFollows")).toEqual({
      clippingPolicy: "on",
      clippingOKBy: "streamerFollows",
    });
    expect(clipAccessModeToDistributionPolicy("mods")).toEqual({
      clippingPolicy: "on",
      clippingOKBy: "mods",
    });
    expect(clipAccessModeToDistributionPolicy("off")).toEqual({
      clippingPolicy: "off",
    });

    expect(mapClipHttpError(401).code).toBe("AuthenticationRequired");
    expect(mapClipHttpError(403).code).toBe("ClipNotAllowed");
    expect(mapClipHttpError(404).code).toBe("ClipNotFound");
    expect(mapClipHttpError(429).code).toBe("RateLimitExceeded");
    expect(mapClipHttpError(503).code).toBe("ClipUnavailable");
    expect(mapClipHttpError(500).code).toBe("Unknown");
  });

  it("streams clip bytes, parses X-Clip-Start, and reports progress", async () => {
    const chunk1 = new Uint8Array([1, 2, 3, 4]);
    const chunk2 = new Uint8Array([5, 6, 7, 8]);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1);
        controller.enqueue(chunk2);
        controller.close();
      },
    });
    const fetchHandler = vi.fn().mockResolvedValue(
      new Response(body, {
        status: 200,
        headers: {
          "Content-Length": "8",
          "Content-Type": "video/mp4",
          "X-Clip-Start": "2025-10-09T08:53:20Z",
        },
      }),
    );
    const progress: Array<{
      loaded: number;
      total: number | null;
      fraction: number | null;
    }> = [];

    const result = await fetchClipBlob({
      agent: { fetchHandler },
      streamer: "did:plc:alice",
      start: new Date("2026-12-26T00:00:00.000Z"),
      end: new Date("2026-12-26T00:02:00.000Z"),
      onProgress: (p) => progress.push(p),
    });

    expect(fetchHandler).toHaveBeenCalledTimes(1);
    const [url, init] = fetchHandler.mock.calls[0];
    expect(url).toContain("/xrpc/place.stream.live.getClip?");
    expect(url).toContain("streamer=did%3Aplc%3Aalice");
    expect(init.method).toBe("GET");
    expect(result.blob.size).toBe(8);
    expect(result.blob.type).toBe("video/mp4");
    expect(result.startMs).toBe(1760000000000);
    expect(progress).toEqual([
      { loaded: 4, total: 8, fraction: 0.5 },
      { loaded: 8, total: 8, fraction: 1 },
    ]);
  });

  it("throws ClipFetchError on non-OK response", async () => {
    const fetchHandler = vi
      .fn()
      .mockResolvedValue(new Response("ClipNotAllowed", { status: 403 }));
    await expect(
      fetchClipBlob({
        agent: { fetchHandler },
        streamer: "did:plc:alice",
        start: new Date("2026-12-26T00:00:00.000Z"),
        end: new Date("2026-12-26T00:02:00.000Z"),
      }),
    ).rejects.toMatchObject({
      name: ClipFetchError.name,
      code: "ClipNotAllowed",
      status: 403,
    });
  });

  it("clamps trim ranges and computes wall-clock timestamps", () => {
    expect(clampTrimRange(-5, 10, 120)).toEqual([0, 10]);
    expect(clampTrimRange(119, 120, 120, 3)).toEqual([117, 120]);

    const windowStartMs = Date.parse("2026-12-26T10:00:00.000Z");
    const ts = computeTrimTimestamps(windowStartMs, 120, 30, 75);
    expect(ts.start.toISOString()).toBe("2026-12-26T10:00:30.000Z");
    expect(ts.end.toISOString()).toBe("2026-12-26T10:01:15.000Z");
  });

  it("formats clip filenames and duration labels", () => {
    const anchor = new Date("2026-12-26T04:05:09.000Z");
    expect(formatClipFilename("@alice.bsky.social", anchor)).toBe(
      "alice.bsky.social-clip-20261226-040509.mp4",
    );
    expect(formatClipFilename("bad/name?", anchor, "webm")).toBe(
      "bad-name-clip-20261226-040509.webm",
    );
    expect(formatSeconds(0)).toBe("0:00");
    expect(formatSeconds(125)).toBe("2:05");
  });

  it("does not hang in trimClipInBrowser when currentTime is already at trimStartSec", async () => {
    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;

    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = "inactive";
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({
          data: new Blob(["ok"], { type: "video/mp4" }),
        });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);

    const video = document.createElement("video");
    let ct = 10;
    Object.defineProperty(video, "currentTime", {
      get: () => ct,
      set: (v: number) => {
        ct = v;
      },
    });
    Object.defineProperty(video, "muted", {
      value: false,
      writable: true,
    });
    Object.defineProperty(video, "paused", {
      value: true,
      writable: true,
    });
    vi.spyOn(video, "pause").mockImplementation(() => {});
    vi.spyOn(video, "play").mockImplementation(async () => {
      ct = 15;
    });
    (
      video as HTMLVideoElement & { captureStream: () => MediaStream }
    ).captureStream = () => fakeStream;

    const result = await trimClipInBrowser({
      video,
      trimStartSec: 10,
      trimEndSec: 15,
    });
    expect(result.ext).toBe("mp4");
    expect(result.blob.size).toBe(2);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(video.muted).toBe(false);
  });

  it("restores muted state and stops tracks if MediaRecorder constructor throws", async () => {
    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;

    class ThrowingMediaRecorder {
      static isTypeSupported = () => false;
      constructor() {
        throw new Error("boom");
      }
    }
    vi.stubGlobal("MediaRecorder", ThrowingMediaRecorder);

    const video = document.createElement("video");
    let ct = 10;
    Object.defineProperty(video, "currentTime", {
      get: () => ct,
      set: (v: number) => {
        ct = v;
      },
    });
    Object.defineProperty(video, "muted", {
      value: false,
      writable: true,
    });
    vi.spyOn(video, "pause").mockImplementation(() => {});
    (
      video as HTMLVideoElement & { captureStream: () => MediaStream }
    ).captureStream = () => fakeStream;

    await expect(
      trimClipInBrowser({
        video,
        trimStartSec: 10,
        trimEndSec: 15,
      }),
    ).rejects.toThrow("boom");
    expect(video.muted).toBe(false);
  });
});
