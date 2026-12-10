import { makeLivestreamStore } from "@streamplace/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ChatMessageViewHydrated } from "streamplace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "./chat-panel";

vi.mock("../../lib/session", () => ({
  useSession: () => ({
    state: { status: "unauthenticated" },
    did: null,
    pdsAgent: null,
  }),
}));
vi.mock("../../hooks/use-avatars", () => ({ default: () => ({}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function makeMessage(index: number): ChatMessageViewHydrated {
  const did = "did:plc:alice";
  const now = new Date().toISOString();
  return {
    uri: `at://${did}/place.stream.chat.message/${index}`,
    cid: `cid-${index}`,
    author: { did, handle: "alice.example" },
    record: {
      $type: "place.stream.chat.message",
      text: `message ${index}`,
      streamer: did,
      createdAt: now as ChatMessageViewHydrated["record"]["createdAt"],
    },
    indexedAt: now as ChatMessageViewHydrated["indexedAt"],
  };
}

describe("ChatPanel scroll-to-anchor behavior", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows scroll-to-bottom button when scrolled into history, counts new messages, and scrolls back on click", async () => {
    const store = makeLivestreamStore();
    store.setState({
      websocketConnected: true,
      chat: [makeMessage(1), makeMessage(2)],
    });

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    await act(async () => root.render(<ChatPanel store={store} />));

    const scroller =
      container.querySelector<HTMLDivElement>(".overflow-y-auto")!;
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      value: 400,
    });
    scroller.scrollTop = 600;

    // Simulate user wheeling into history (> 40px from bottom).
    await act(async () => {
      scroller.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -0.5, bubbles: true }),
      );
      scroller.scrollTop = 450;
      scroller.dispatchEvent(new Event("scroll"));
    });

    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="chat-scroll-to-bottom"]',
    );
    expect(button).not.toBeNull();

    // New message arriving while scrolled up increments unread badge instead of auto-scrolling.
    scrollIntoView.mockClear();
    await act(async () => {
      store.setState((s) => ({ chat: [...s.chat, makeMessage(3)] }));
    });
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(button!.textContent).toContain("1");

    // Clicking the button scrolls to the anchor and clears the unread badge.
    await act(async () => {
      button!.click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(button!.textContent).not.toContain("1");
  });
});
