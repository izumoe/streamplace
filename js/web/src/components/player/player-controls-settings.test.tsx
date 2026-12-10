import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FullscreenProvider } from "../../contexts/fullscreen-context";
import { PlayerControls } from "./player-controls";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function Harness({
  onUseWebRTCChange,
  onShowDanmuChange,
  onShowStatsChange,
}: {
  onUseWebRTCChange: (v: boolean) => void;
  onShowDanmuChange: (v: boolean) => void;
  onShowStatsChange: (v: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [useWebRTC, setUseWebRTC] = useState(true);
  const [showDanmu, setShowDanmu] = useState(false);
  const [showStats, setShowStats] = useState(false);

  return (
    <FullscreenProvider>
      <div ref={containerRef}>
        <PlayerControls
          videoRef={{ current: null }}
          containerRef={containerRef}
          isLive
          showControls
          bigPlay={false}
          qualities={[]}
          currentQuality={-1}
          onQualityChange={() => {}}
          useWebRTC={useWebRTC}
          onUseWebRTCChange={(v) => {
            setUseWebRTC(v);
            onUseWebRTCChange(v);
          }}
          showStats={showStats}
          onShowStatsChange={(v) => {
            setShowStats(v);
            onShowStatsChange(v);
          }}
          showDanmu={showDanmu}
          onShowDanmuChange={(v) => {
            setShowDanmu(v);
            onShowDanmuChange(v);
          }}
          playback={{
            playing: false,
            muted: false,
            volume: 1,
            togglePlay: () => {},
            toggleMute: () => {},
            setVolume: () => {},
          }}
        />
      </div>
    </FullscreenProvider>
  );
}

describe("player controls settings menu", () => {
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

  it("exposes latency, theatre mode, danmu, and stats items and invokes their callbacks", async () => {
    const onUseWebRTCChange = vi.fn();
    const onShowDanmuChange = vi.fn();
    const onShowStatsChange = vi.fn();

    await act(async () =>
      root.render(
        <Harness
          onUseWebRTCChange={onUseWebRTCChange}
          onShowDanmuChange={onShowDanmuChange}
          onShowStatsChange={onShowStatsChange}
        />,
      ),
    );

    const settingsBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="player-settings"]',
    )!;
    expect(settingsBtn).not.toBeNull();
    await act(async () => settingsBtn.click());

    const standardRadio = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ).find((el) => el.textContent?.includes("player-latency-standard"));
    expect(standardRadio).toBeDefined();

    const checkboxes = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
    );
    const theatreItem = checkboxes.find((el) =>
      el.textContent?.includes("player-theatre"),
    );
    const danmuItem = checkboxes.find((el) =>
      el.textContent?.includes("player-danmu"),
    );
    const statsItem = checkboxes.find((el) =>
      el.textContent?.includes("player-stats"),
    );
    expect(theatreItem).toBeDefined();
    expect(danmuItem).toBeDefined();
    expect(statsItem).toBeDefined();

    await act(async () => standardRadio!.click());
    expect(onUseWebRTCChange).toHaveBeenCalledWith(false);

    // Re-open menu if selecting radio closed it
    if (!container.querySelector('[role="menuitemcheckbox"]')) {
      await act(async () => settingsBtn.click());
    }
    const danmu = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
    ).find((el) => el.textContent?.includes("player-danmu"))!;
    await act(async () => danmu.click());
    expect(onShowDanmuChange).toHaveBeenCalledWith(true);

    if (!container.querySelector('[role="menuitemcheckbox"]')) {
      await act(async () => settingsBtn.click());
    }
    const stats = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
    ).find((el) => el.textContent?.includes("player-stats"))!;
    await act(async () => stats.click());
    expect(onShowStatsChange).toHaveBeenCalledWith(true);
  });
});
