import { makeLivestreamStore } from "@streamplace/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "../ui/sidebar";
import { ChatSidebar } from "./chat-sidebar";

vi.mock("./chat-panel", () => ({ ChatPanel: () => null }));
vi.mock("./chat-input", () => ({ ChatInput: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("ChatSidebar popout link", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("links to /chat-popout/<handle> in a new tab with noopener noreferrer", async () => {
    const store = makeLivestreamStore();
    store.setState({
      livestream: {
        uri: "at://did:plc:alice/place.stream.livestream/1",
        cid: "cid-1",
        author: { did: "did:plc:alice", handle: "alice.example" },
        record: {
          $type: "place.stream.livestream",
          title: "Test stream",
          createdAt: "2026-01-01T00:00:00Z" as never,
        },
        indexedAt: "2026-01-01T00:00:00Z" as never,
      },
    });

    await act(async () =>
      root.render(
        <SidebarProvider>
          <ChatSidebar store={store} />
        </SidebarProvider>,
      ),
    );

    const popout = container.querySelector<HTMLAnchorElement>(
      'a[aria-label="chat-pop-out"]',
    );
    expect(popout).not.toBeNull();
    expect(popout!.getAttribute("href")).toBe("/chat-popout/alice.example");
    expect(popout!.getAttribute("target")).toBe("_blank");
    expect(popout!.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("falls back to the encoded DID when the handle is invalid", async () => {
    const store = makeLivestreamStore();
    store.setState({
      livestream: {
        uri: "at://did:plc:alice/place.stream.livestream/1",
        cid: "cid-1",
        author: { did: "did:plc:alice", handle: "handle.invalid" },
        record: {
          $type: "place.stream.livestream",
          title: "Test stream",
          createdAt: "2026-01-01T00:00:00Z" as never,
        },
        indexedAt: "2026-01-01T00:00:00Z" as never,
      },
    });

    await act(async () =>
      root.render(
        <SidebarProvider>
          <ChatSidebar store={store} />
        </SidebarProvider>,
      ),
    );

    const popout = container.querySelector<HTMLAnchorElement>(
      'a[aria-label="chat-pop-out"]',
    );
    expect(popout!.getAttribute("href")).toBe(
      `/chat-popout/${encodeURIComponent("did:plc:alice")}`,
    );
  });
});
