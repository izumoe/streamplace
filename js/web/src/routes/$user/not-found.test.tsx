import { makeLivestreamStore } from "@streamplace/core";
import { isNotFound } from "@tanstack/react-router";
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "./index";

const fixture = vi.hoisted(() => ({
  user: "missing.example.invalid",
  store: null as unknown as ReturnType<typeof makeLivestreamStore>,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ user: fixture.user }),
  }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/hooks/use-livestream-store", () => ({
  useLivestreamStore: () => ({ store: fixture.store, ready: true }),
}));
vi.mock("@/hooks/use-liveness-state", () => ({
  useLivenessState: () => "live",
}));
vi.mock("@/hooks/use-stream-avatar", () => ({
  useStreamAvatar: () => undefined,
}));
vi.mock("@/hooks/use-avatars", () => ({ default: () => ({}) }));
vi.mock("@/hooks/use-bio", () => ({ useBio: () => ({ data: undefined }) }));
vi.mock("@/contexts/fullscreen-context", () => ({
  useFullscreen: () => ({ theatre: false, fullscreen: false }),
}));
vi.mock("@/lib/store/hooks", () => ({
  useStreamplaceUrl: () => "https://node.example",
}));
vi.mock("@/components/stream/video-section", () => ({
  VideoSection: () => <video />,
}));
vi.mock("@/components/stream/chat-sidebar", () => ({
  ChatSidebar: () => null,
}));
vi.mock("@/components/stream/stream-info", () => ({
  StreamInfo: () => null,
  CopyButton: () => null,
  activityLabel: () => null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) =>
      params?.handle ? `${key}:${params.handle}` : key,
  }),
}));

describe("stream route actor lookup states", () => {
  let container: HTMLDivElement;
  let root: Root;
  const StreamPage = Route.options.component as ComponentType;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    fixture.store = makeLivestreamStore();
    fixture.user = "missing.example.invalid";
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

  it("rejects non-account paths in beforeLoad without issuing a lookup", () => {
    const beforeLoad = Route.options.beforeLoad as (ctx: {
      params: { user: string };
    }) => void;
    let thrown: unknown;
    try {
      beforeLoad({ params: { user: "does-not-exist" } });
    } catch (error) {
      thrown = error;
    }
    expect(isNotFound(thrown)).toBe(true);
    expect(() =>
      beforeLoad({ params: { user: "alice.example" } }),
    ).not.toThrow();
    expect(() =>
      beforeLoad({ params: { user: "did:plc:alice" } }),
    ).not.toThrow();
  });

  it.each([
    ["missing.example.invalid", "@missing.example.invalid"],
    ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"],
  ])("shows user-not-found for missing %s", async (user, expectedHandle) => {
    fixture.user = user;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "HandleNotFound" }, { status: 404 }),
      ),
    );
    await act(async () => root.render(<StreamPage />));
    await vi.waitFor(() => {
      expect(container.textContent).toContain("creator-not-found-title");
      expect(container.textContent).toContain(
        `creator-not-found-description:${expectedHandle}`,
      );
    });
    expect(container.querySelector("video")).toBeNull();
  });

  it("offers retry on 503 lookup outage and loads the player once recovered", async () => {
    fixture.user = "did:plc:alice";
    let unavailable = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        unavailable
          ? new Response("temporarily unavailable", { status: 503 })
          : Response.json({ did: "did:plc:alice", handle: "alice.example" }),
      ),
    );

    await act(async () => root.render(<StreamPage />));
    await vi.waitFor(() => {
      expect(container.textContent).toContain("creator-lookup-failed-title");
    });
    expect(container.querySelector("video")).toBeNull();

    unavailable = false;
    const retry = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "try-again",
    )!;
    await act(async () => retry.click());
    await vi.waitFor(() => {
      expect(container.querySelector("video")).not.toBeNull();
    });
  });

  it("aborts the previous lookup and hides the player while switching accounts", async () => {
    fixture.user = "did:plc:alice";
    const signals: AbortSignal[] = [];
    let releaseMissing!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        const url = String(input);
        if (url.includes("did%3Aplc%3Aalice")) {
          return Promise.resolve(
            Response.json({ did: "did:plc:alice", handle: "alice.example" }),
          );
        }
        return new Promise<Response>((resolve) => {
          releaseMissing = resolve;
        });
      }),
    );

    await act(async () => root.render(<StreamPage />));
    await vi.waitFor(() => {
      expect(container.querySelector("video")).not.toBeNull();
    });

    fixture.user = "missing.example.invalid";
    await act(async () => root.render(<StreamPage />));
    expect(container.querySelector("video")).toBeNull();

    // Switching again before the slow lookup finishes aborts the in-flight request.
    fixture.user = "did:plc:alice";
    await act(async () => root.render(<StreamPage />));
    expect(signals[1]?.aborted).toBe(true);
    releaseMissing(Response.json({ error: "HandleNotFound" }, { status: 404 }));
    await vi.waitFor(() => {
      expect(container.querySelector("video")).not.toBeNull();
    });
  });
});
