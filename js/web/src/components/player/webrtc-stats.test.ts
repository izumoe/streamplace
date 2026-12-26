import { expect, it } from "vitest";
import { getWebRTCVideoTiming } from "./webrtc-stats";

it("reports receiver processing, decode and jitter buffer averages in milliseconds", () => {
  expect(
    getWebRTCVideoTiming({
      framesDecoded: 20,
      totalProcessingDelay: 0.4,
      totalDecodeTime: 0.1,
      jitterBufferDelay: 0.3,
      jitterBufferEmittedCount: 10,
    }),
  ).toEqual({ processingDelayMs: 20, decodeTimeMs: 5, jitterBufferMs: 30 });
});

it("uses each counter's denominator and retains real zero delays", () => {
  expect(
    getWebRTCVideoTiming({
      framesDecoded: 0,
      totalProcessingDelay: 1,
      totalDecodeTime: 1,
      jitterBufferDelay: 0,
      jitterBufferEmittedCount: 10,
    }),
  ).toEqual({
    processingDelayMs: undefined,
    decodeTimeMs: undefined,
    jitterBufferMs: 0,
  });
});

it.each([undefined, -1, NaN, Infinity])(
  "omits unavailable or invalid timing counters (%s)",
  (value) => {
    expect(
      getWebRTCVideoTiming({
        framesDecoded: 1,
        totalProcessingDelay: value,
        totalDecodeTime: value,
        jitterBufferDelay: value,
        jitterBufferEmittedCount: 1,
      }),
    ).toEqual({
      processingDelayMs: undefined,
      decodeTimeMs: undefined,
      jitterBufferMs: undefined,
    });
    expect(
      getWebRTCVideoTiming({
        framesDecoded: value,
        totalProcessingDelay: 0,
        totalDecodeTime: 0,
        jitterBufferDelay: 0,
        jitterBufferEmittedCount: value,
      }),
    ).toEqual({
      processingDelayMs: undefined,
      decodeTimeMs: undefined,
      jitterBufferMs: undefined,
    });
  },
);

it("computes per-interval averages when previous counters are provided", () => {
  const prev = {
    framesDecoded: 100,
    totalProcessingDelay: 2.0,
    totalDecodeTime: 0.5,
    jitterBufferDelay: 3.0,
    jitterBufferEmittedCount: 100,
  };
  const curr = {
    framesDecoded: 110,
    totalProcessingDelay: 2.8,
    totalDecodeTime: 0.65,
    jitterBufferDelay: 3.5,
    jitterBufferEmittedCount: 120,
  };
  const timing = getWebRTCVideoTiming(curr, prev);
  expect(timing.processingDelayMs).toBeCloseTo(80, 6);
  expect(timing.decodeTimeMs).toBeCloseTo(15, 6);
  expect(timing.jitterBufferMs).toBeCloseTo(25, 6);
});

it("omits interval timing when no new frames were decoded or emitted", () => {
  const sample = {
    framesDecoded: 50,
    totalProcessingDelay: 1.0,
    totalDecodeTime: 0.25,
    jitterBufferDelay: 1.5,
    jitterBufferEmittedCount: 50,
  };
  expect(getWebRTCVideoTiming(sample, sample)).toEqual({
    processingDelayMs: undefined,
    decodeTimeMs: undefined,
    jitterBufferMs: undefined,
  });
});

it("falls back to cumulative averages after a counter reset", () => {
  const prev = {
    framesDecoded: 100,
    totalProcessingDelay: 2.0,
    totalDecodeTime: 0.5,
    jitterBufferDelay: 3.0,
    jitterBufferEmittedCount: 100,
  };
  const reset = {
    framesDecoded: 10,
    totalProcessingDelay: 0.2,
    totalDecodeTime: 0.04,
    jitterBufferDelay: 0.3,
    jitterBufferEmittedCount: 10,
  };
  const timing = getWebRTCVideoTiming(reset, prev);
  expect(timing.processingDelayMs).toBeCloseTo(20, 6);
  expect(timing.decodeTimeMs).toBeCloseTo(4, 6);
  expect(timing.jitterBufferMs).toBeCloseTo(30, 6);
});
