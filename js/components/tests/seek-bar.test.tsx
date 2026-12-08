import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SeekBar,
  storyboardFrameAt,
  type VodStoryboard,
} from "../src/components/mobile-player/ui/seek-bar";
import { PlayerContext } from "../src/player-store/context";
import { makePlayerStore } from "../src/player-store/player-store";

const native = vi.hoisted(() => ({
  views: [] as any[],
  images: [] as any[],
  gestures: {} as Record<string, Record<string, (...args: any[]) => void>>,
  platform: "ios",
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return native.platform;
    },
  },
  Image: Object.assign(
    (props: any) => {
      native.images.push(props);
      return createElement("img", { src: props.source?.uri });
    },
    { prefetch: async () => true },
  ),
  View: (props: any) => {
    native.views.push(props);
    return createElement(
      "div",
      { "data-testid": props.testID },
      props.children,
    );
  },
}));
vi.mock("react-native-gesture-handler", () => {
  const builder = (kind: string) => {
    const callbacks: Record<string, (...args: any[]) => void> = {};
    native.gestures[kind] = callbacks;
    const g: any = {
      runOnJS: () => g,
      minDistance: () => g,
      hitSlop: () => g,
      onBegin: (fn: (...args: any[]) => void) => {
        callbacks.onBegin = fn;
        return g;
      },
      onUpdate: (fn: (...args: any[]) => void) => {
        callbacks.onUpdate = fn;
        return g;
      },
      onEnd: (fn: (...args: any[]) => void) => {
        callbacks.onEnd = fn;
        return g;
      },
      onFinalize: (fn: (...args: any[]) => void) => {
        callbacks.onFinalize = fn;
        return g;
      },
    };
    return g;
  };
  return {
    Gesture: {
      Hover: () => builder("hover"),
      Pan: () => builder("pan"),
      Tap: () => builder("tap"),
      Race: () => ({}),
      Simultaneous: () => ({}),
    },
    GestureDetector: ({ children }: any) => children,
  };
});
vi.mock(
  "@streamplace/components/src/player-store/player-store",
  () => import("../src/player-store/player-store"),
);
vi.mock("../src/livestream-store", () => ({}));
vi.mock("../src/streamplace-store", () => ({
  useStreamplaceStore: () => "http://node.test",
}));
vi.mock("../src/storage", () => ({ default: { getItem: async () => null } }));
vi.mock("../src/components/ui", async () => ({
  Text: ({ children }: any) => createElement("span", null, children),
  useTheme: () => ({ theme: { colors: { primary: "test-accent" } } }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let store: ReturnType<typeof makePlayerStore>;
let video: HTMLVideoElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.views = [];
  native.images = [];
  native.gestures = {};
  native.platform = "ios";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  store = makePlayerStore("seek-test");
  video = document.createElement("video");
  Object.defineProperty(video, "duration", { value: 60, configurable: true });
  store.setState({
    mode: "vod",
    duration: 60,
    playTime: 0,
    bufferedEnd: 20,
    videoRef: { current: video },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render(storyboard?: VodStoryboard | null) {
  await act(async () =>
    root.render(
      <PlayerContext.Provider
        value={{
          players: { "seek-test": store },
          createPlayer: () => "seek-test",
          removePlayer() {},
        }}
      >
        <SeekBar storyboard={storyboard} />
      </PlayerContext.Provider>,
    ),
  );
}

it.each([
  [-20, 0],
  [8, 0],
  [50, 30],
  [92, 60],
  [120, 60],
])(
  "clamps a tap at %s within the inset track (including side gutters)",
  async (x, expected) => {
    await render();
    await act(async () =>
      native.views
        .find((view) => view.accessibilityRole === "adjustable")
        .onLayout({ nativeEvent: { layout: { width: 100 } } }),
    );
    await act(async () => native.gestures.tap.onEnd({ x }, true));
    expect(store.getState().playTime).toBe(expected);
    expect(video.currentTime).toBe(expected);
  },
);

it.each([0, -1])("hides the seek bar when duration is %s", async (duration) => {
  store.setState({ duration });
  await render();
  expect(container.children).toHaveLength(0);
});

it("maps storyboard timestamps across sheet boundaries and clamps extremes", () => {
  const sb: VodStoryboard = {
    interval: 4,
    width: 160,
    height: 90,
    cols: 10,
    rows: 10,
    count: 205,
    sheets: ["/sheet-0.jpg", "/sheet-1.jpg", "/sheet-2.jpg"],
  };
  expect(storyboardFrameAt(sb, -5)).toEqual({
    sheetUrl: "/sheet-0.jpg",
    col: 0,
    row: 0,
  });
  expect(storyboardFrameAt(sb, 48)).toEqual({
    sheetUrl: "/sheet-0.jpg",
    col: 2,
    row: 1,
  });
  expect(storyboardFrameAt(sb, 404)).toEqual({
    sheetUrl: "/sheet-1.jpg",
    col: 1,
    row: 0,
  });
  expect(storyboardFrameAt(sb, 9999)).toEqual({
    sheetUrl: "/sheet-2.jpg",
    col: 4,
    row: 0,
  });
  // A clip's time 0 starts offsetMs into the storyboard.
  expect(storyboardFrameAt({ ...sb, offsetMs: 8000 }, 40)).toEqual({
    sheetUrl: "/sheet-0.jpg",
    col: 2,
    row: 1,
  });
});

it("shows a clamped storyboard preview card on hover and hides it on leave", async () => {
  const sb: VodStoryboard = {
    interval: 4,
    width: 160,
    height: 90,
    cols: 10,
    rows: 10,
    count: 16,
    sheets: ["/sheet-0.jpg"],
  };
  await render(sb);
  await act(async () =>
    native.views
      .find((view) => view.accessibilityRole === "adjustable")
      .onLayout({ nativeEvent: { layout: { width: 600 } } }),
  );
  expect(
    container.querySelector('[data-testid="seek-bar-preview"]'),
  ).toBeNull();

  // Hover in the left snap zone (0..8px): stays active, snaps to 0:00, and expands track.
  await act(async () => native.gestures.hover.onUpdate({ x: 4 }));
  expect(
    container.querySelector('[data-testid="seek-bar-preview"]')?.textContent,
  ).toBe("0:00");
  let previewView = [...native.views]
    .reverse()
    .find((v) => v.testID === "seek-bar-preview");
  expect(previewView.style.left).toBe(8);
  let trackView = [...native.views]
    .reverse()
    .find((v) => v.testID === "seek-bar-track");
  expect(trackView.style[0].height).toBe(8);

  // Hover in the right snap zone: snaps to end (1:00) and stays inset from edge.
  await act(async () => native.gestures.hover.onUpdate({ x: 596 }));
  expect(
    container.querySelector('[data-testid="seek-bar-preview"]')?.textContent,
  ).toBe("1:00");
  previewView = [...native.views]
    .reverse()
    .find((v) => v.testID === "seek-bar-preview");
  expect(previewView.style.left).toBe(432);
  const lastImage = native.images[native.images.length - 1];
  expect(lastImage.source.uri).toBe("/sheet-0.jpg");
  expect(lastImage.style.transform).toEqual([
    { translateX: -5 * 160 },
    { translateY: -1 * 90 },
  ]);

  await act(async () => native.gestures.hover.onFinalize());
  expect(
    container.querySelector('[data-testid="seek-bar-preview"]'),
  ).toBeNull();
  trackView = [...native.views]
    .reverse()
    .find((v) => v.testID === "seek-bar-track");
  expect(trackView.style[0].height).toBe(4);
  expect(trackView.pointerEvents).toBe("none");
});

it("asks again for a storyboard that's still being generated", async () => {
  vi.useFakeTimers();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 404 })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        interval: 2,
        offsetMs: 0,
        width: 160,
        height: 90,
        cols: 10,
        rows: 10,
        count: 30,
        sheets: ["/xrpc/place.stream.playback.getVideoStoryboardSheet?sheet=0"],
      }),
    });
  vi.stubGlobal("fetch", fetchMock);
  store.setState({ src: "at://did:plc:abc/place.stream.video/rkey" });
  await render();
  await act(async () =>
    native.views
      .find((view) => view.accessibilityRole === "adjustable")
      .onLayout({ nativeEvent: { layout: { width: 600 } } }),
  );
  await act(async () => native.gestures.hover.onUpdate({ x: 300 }));
  expect(
    container.querySelector('[data-testid="seek-bar-preview-thumb"]'),
  ).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(
    container.querySelector('[data-testid="seek-bar-preview-thumb"]'),
  ).not.toBeNull();
  // Sheet URLs are the node's, not the app origin's.
  expect(native.images[native.images.length - 1].source.uri).toBe(
    "http://node.test/xrpc/place.stream.playback.getVideoStoryboardSheet?sheet=0",
  );
});
