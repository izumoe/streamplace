import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FullscreenProvider } from "../../contexts/fullscreen-context";
import { PlayerControls } from "./player-controls";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("vod seek bar storyboard preview", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows the storyboard sprite tile and timestamp on pointer hover", async () => {
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { value: 20, configurable: true });
    Object.defineProperty(video, "readyState", {
      value: 1,
      configurable: true,
    });

    await act(async () =>
      root.render(
        <FullscreenProvider>
          <PlayerControls
            videoRef={{ current: video }}
            containerRef={{ current: null }}
            isLive={false}
            src="https://node.test/xrpc/place.stream.playback.getVideoPlaylist?uri=at%3A%2F%2Fdid%3Aplc%3Aabc%2Fplace.stream.video%2F123"
            storyboard={{
              interval: 2,
              width: 160,
              height: 90,
              cols: 5,
              rows: 2,
              count: 10,
              sheets: ["https://node.test/sheet0.jpg"],
            }}
            showControls
            bigPlay={false}
            qualities={[]}
            currentQuality={-1}
            onQualityChange={() => {}}
            useWebRTC={false}
            onUseWebRTCChange={() => {}}
            showStats={false}
            onShowStatsChange={() => {}}
            showDanmu={false}
            onShowDanmuChange={() => {}}
          />
        </FullscreenProvider>,
      ),
    );

    const slider = container.querySelector('[aria-label="player-seek"]');
    const wrapper = slider?.parentElement;
    expect(wrapper).toBeTruthy();

    vi.spyOn(wrapper!, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 20,
      width: 400,
      height: 20,
      toJSON: () => {},
    });

    await act(async () => {
      wrapper!.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, clientX: 200 }),
      );
    });

    const preview = container.querySelector('[data-testid="seek-bar-preview"]');
    expect(preview).not.toBeNull();
    expect(preview?.textContent).toContain("0:10");

    const thumb = container.querySelector(
      '[data-testid="seek-bar-preview-thumb"] img',
    ) as HTMLImageElement | null;
    expect(thumb?.src).toBe("https://node.test/sheet0.jpg");
    // 10s / 2s interval = frame 5 -> col 0, row 1
    expect(thumb?.style.transform).toBe("translate(0px, -90px)");

    await act(async () => {
      wrapper!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    });
    expect(
      container.querySelector('[data-testid="seek-bar-preview"]'),
    ).toBeNull();
  });
});
