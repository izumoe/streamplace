import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoRetry from "../src/components/mobile-player/video-retry";
import { PlayerContext } from "../src/player-store/context";
import { PlayerStatus } from "../src/player-store/player-state";
import { makePlayerStore } from "../src/player-store/player-store";

vi.hoisted(() => {
  const buffer = (globalThis as { Buffer?: typeof Buffer }).Buffer;
  if (!buffer) return;

  const uint8Array = Uint8Array as typeof Uint8Array & {
    fromBase64?: (value: string) => Uint8Array;
  };
  if (!uint8Array.fromBase64) {
    uint8Array.fromBase64 = (value) =>
      new Uint8Array(buffer.from(value, "base64"));
  }
  const uint8ArrayPrototype = Uint8Array.prototype as Uint8Array & {
    toBase64?: () => string;
  };
  if (!uint8ArrayPrototype.toBase64) {
    uint8ArrayPrototype.toBase64 = function () {
      return buffer.from(this).toString("base64");
    };
  }
});

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("../src/storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));
vi.mock("../src/livestream-store", () => ({
  useLivestreamStore: () => ({}),
}));
vi.mock("../src/streamplace-store", () => ({
  useStreamplaceStore: () => ({}),
}));

describe("VideoRetry", () => {
  const playerId = "video-retry-test";
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("remounts repeatedly on live stalls and pauses retries in vod mode", async () => {
    const store = makePlayerStore(playerId);
    store.setState({
      mode: "vod",
      status: PlayerStatus.START,
      playbackStartedElsewhere: false,
    });
    let mounts = 0;
    function Counter() {
      useEffect(() => {
        mounts++;
      }, []);
      return null;
    }

    await act(async () =>
      root.render(
        createElement(
          PlayerContext.Provider,
          {
            value: {
              players: { [playerId]: store },
              createPlayer: () => playerId,
              removePlayer: () => {},
            },
          },
          createElement(VideoRetry, null, createElement(Counter)),
        ),
      ),
    );
    expect(mounts).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(mounts).toBe(1);

    // Switching mode from vod -> live must re-arm both retry timers and tick interval.
    await act(async () => {
      store.setState({ mode: "live" });
    });
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    expect(mounts).toBeGreaterThan(1);
    const afterFirstRetry = mounts;

    // Retrying again when status stays unchanged requires retries in deps.
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    expect(mounts).toBeGreaterThan(afterFirstRetry);
  });
});
