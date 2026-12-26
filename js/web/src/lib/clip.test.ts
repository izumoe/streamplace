import { describe, expect, it, vi } from "vitest";
import {
  ClipFetchError,
  clampTrimRange,
  computeTrimTimestamps,
  fetchClipBlob,
  formatClipFilename,
  formatSeconds,
  mapClipHttpError,
} from "./clip";

describe("clip helpers", () => {
  it("maps HTTP status codes to ClipFetchError codes", () => {
    expect(mapClipHttpError(401).code).toBe("AuthenticationRequired");
    expect(mapClipHttpError(403).code).toBe("ClipNotAllowed");
    expect(mapClipHttpError(404).code).toBe("ClipNotFound");
    expect(mapClipHttpError(503).code).toBe("ClipUnavailable");
    expect(mapClipHttpError(500).code).toBe("Unknown");
  });

  it("streams clip bytes and reports determinate progress", async () => {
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
        headers: { "Content-Length": "8", "Content-Type": "video/mp4" },
      }),
    );
    const progress: Array<{
      loaded: number;
      total: number | null;
      fraction: number | null;
    }> = [];
    const start = new Date("2026-12-26T00:00:00.000Z");
    const end = new Date("2026-12-26T00:02:00.000Z");

    const blob = await fetchClipBlob({
      agent: { fetchHandler },
      streamer: "did:plc:alice",
      start,
      end,
      onProgress: (p) => progress.push(p),
    });

    expect(fetchHandler).toHaveBeenCalledTimes(1);
    const [url, init] = fetchHandler.mock.calls[0];
    expect(url).toContain("/xrpc/place.stream.live.getClip?");
    expect(url).toContain("streamer=did%3Aplc%3Aalice");
    expect(init.method).toBe("GET");
    expect(blob.size).toBe(8);
    expect(blob.type).toBe("video/mp4");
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

  it("clamps trim ranges and computes wall-clock ISO timestamps", () => {
    expect(clampTrimRange(-5, 10, 120)).toEqual([0, 10]);
    expect(clampTrimRange(119, 120, 120, 3)).toEqual([117, 120]);

    const windowStartMs = Date.parse("2026-12-26T10:00:00.000Z");
    const ts = computeTrimTimestamps(windowStartMs, 120, 30, 75);
    expect(ts.startIso).toBe("2026-12-26T10:00:30.000Z");
    expect(ts.endIso).toBe("2026-12-26T10:01:15.000Z");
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
});
