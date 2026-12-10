// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { Editor } from "@tiptap/core";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { com } from "streamplace";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { BioSettings } from "./bio-settings";

const compatibilityWarnings = vi.hoisted(() =>
  vi.spyOn(console, "warn").mockImplementation(() => {}),
);
afterAll(() => {
  const messages = compatibilityWarnings.mock.calls.map(([message]) => message);
  compatibilityWarnings.mockRestore();
  expect(
    messages.filter(
      (message) =>
        message !==
          "[@atproto/lex-data]: Uint8Array.fromBase64 / Uint8Array.prototype.toBase64 not available in this environment. Falling back to ponyfill implementation." &&
        message !==
          "Locks API not available. You should consider using a more recent browser.",
    ),
  ).toEqual([]);
});

const mockCall = vi.hoisted(() => vi.fn());

vi.mock("@/lib/store/hooks", () => ({
  useOAuthSession: () => ({ did: "did:plc:alice" }),
  usePDSAgent: () => ({ client: { call: mockCall } }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  mockCall.mockReset();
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

it("shows a conflict alert on InvalidSwap while preserving the user's unsaved draft", async () => {
  mockCall.mockImplementation(async (method: unknown, params: unknown) => {
    if (method === com.atproto.repo.getRecord) {
      return {
        cid: "bafyreicurrentcid",
        value: {
          $type: "place.stream.bio.page",
          createdAt: "2026-01-01T00:00:00Z",
          description: { plaintext: "Original about" },
        },
      };
    }
    if (method === com.atproto.repo.putRecord) {
      expect(params).toMatchObject({ swapRecord: "bafyreicurrentcid" });
      throw { error: "InvalidSwap" };
    }
    throw new Error(`unexpected call: ${String(method)}`);
  });

  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { settings: {}, common: {} } },
    defaultNS: "settings",
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const route = createRootRoute({ component: BioSettings });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory(),
  });
  await router.load();

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );

  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      container.querySelector('[role="textbox"][aria-label="About you"]'),
    ).not.toBeNull();
  });

  const about = container.querySelector<HTMLElement>(
    '[role="textbox"][aria-label="About you"]',
  ) as HTMLElement & { editor: Editor };
  await act(async () => {
    about.editor.commands.setContent("Keep my unsaved draft");
  });

  const saveBtn = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button"),
  ).find((btn) => btn.textContent === "Save bio")!;
  await act(async () => saveBtn.click());

  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "changed in another editor",
    );
  });
  expect(about.textContent).toContain("Keep my unsaved draft");
});
