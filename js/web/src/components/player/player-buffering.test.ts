import { describe, expect, it } from "vitest";
import { getBufferingState } from "./player-buffering";

describe("getBufferingState", () => {
  it.each(["loadstart", "waiting", "seeking"] as const)(
    "starts buffering on %s",
    (event) => {
      expect(getBufferingState(event)).toBe(true);
    },
  );

  it("does not report buffering when downloads stall but playback can continue", () => {
    expect(getBufferingState("stalled")).toBe(false);
  });

  it.each(["canplay", "playing", "seeked", "pause", "ended", "error"] as const)(
    "stops buffering on %s",
    (event) => {
      expect(getBufferingState(event)).toBe(false);
    },
  );
});
