import {
  OAuthSession,
  type BrowserOAuthClient,
} from "@atproto/oauth-client-browser";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { StreamplaceAgent } from "streamplace";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStore } from "../../lib/store";
import { SyndicateButton } from "./syndicate-button";

const { toastShow } = vi.hoisted(() => ({ toastShow: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ show: toastShow }),
}));

const initialState = useStore.getState();
const targetDID = "did:plc:targetstreamer";
const serverMetadata: OAuthSession["serverMetadata"] = {
  issuer: "https://node.example",
  authorization_endpoint: "https://node.example/oauth/authorize",
  token_endpoint: "https://node.example/oauth/token",
  token_endpoint_auth_methods_supported: ["private_key_jwt"],
};

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toastShow.mockReset();
  notifyManager.setNotifyFunction((callback) => {
    act(callback);
  });
  const session: OAuthSession = vi.mockObject(OAuthSession.prototype);
  vi.spyOn(session, "did", "get").mockReturnValue("did:plc:admin");
  vi.spyOn(session, "serverMetadata", "get").mockReturnValue(serverMetadata);

  useStore.setState({
    ...initialState,
    url: "https://node.example",
    oauthSession: session,
    client: {
      clientMetadata: { redirect_uris: ["https://node.example/login"] },
    } as unknown as BrowserOAuthClient,
    pdsAgent: new StreamplaceAgent("https://node.example"),
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  notifyManager.setNotifyFunction((callback) => callback());
  container.remove();
  useStore.setState(initialState, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockNodeFetch({
  syncing,
  syndicated,
  syndicateResponse,
}: {
  syncing: boolean;
  syndicated: boolean;
  syndicateResponse?: Response;
}) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const request = new Request(input);
    const method = new URL(request.url).pathname.split(".").at(-1)!;
    if (method === "getStatus") {
      return Response.json({
        revision: 1,
        capabilities: [
          {
            capability: "admin",
            mode: "allowlist",
            allowed: true,
            reason: "admin",
            enforced: true,
          },
        ],
      });
    }
    if (method === "getSyndication") {
      return Response.json({ did: targetDID, syncing, syndicated });
    }
    if (method === "syndicate") {
      return (
        syndicateResponse ??
        Response.json({ did: targetDID, syncing: true, syndicated: true })
      );
    }
    return new Response("Not Found", { status: 404 });
  });
  useStore.setState({ pdsAgent: new StreamplaceAgent("https://node.example") });
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderButton() {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(SyndicateButton, { did: targetDID }),
      ),
    ),
  );
}

it("offers the Syndicate button for an unsyndicated account even while syncing, then invalidates node-access queries", async () => {
  mockNodeFetch({ syncing: true, syndicated: false });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  await renderButton();

  await vi.waitFor(async () => {
    await flush();
    expect(
      container.querySelector('[data-testid="syndicate-button"]'),
    ).not.toBeNull();
  });
  expect(
    container.querySelector('[data-testid="syndicate-status"]'),
  ).toBeNull();

  await act(async () => {
    (
      container.querySelector(
        '[data-testid="syndicate-button"]',
      ) as HTMLButtonElement
    ).click();
  });

  await vi.waitFor(async () => {
    await flush();
    expect(
      container.querySelector('[data-testid="syndicate-status"]'),
    ).not.toBeNull();
  });
  expect(
    container.querySelector('[data-testid="syndicate-button"]'),
  ).toBeNull();
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: ["node-access", "https://node.example"],
  });
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: ["node-access-grants", "https://node.example"],
  });
});

it("shows syndicated status on load whenever res.syndicated is true", async () => {
  mockNodeFetch({ syncing: false, syndicated: true });
  await renderButton();

  await vi.waitFor(async () => {
    await flush();
    expect(
      container.querySelector('[data-testid="syndicate-status"]'),
    ).not.toBeNull();
  });
  expect(
    container.querySelector('[data-testid="syndicate-button"]'),
  ).toBeNull();
});

it("keeps the button available and avoids invalidating access caches if syndicating fails", async () => {
  mockNodeFetch({
    syncing: false,
    syndicated: false,
    syndicateResponse: Response.json(
      { error: "SyndicationDisabled", message: "Remote carriage is off." },
      { status: 409 },
    ),
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  await renderButton();

  await vi.waitFor(async () => {
    await flush();
    expect(
      container.querySelector('[data-testid="syndicate-button"]'),
    ).not.toBeNull();
  });

  await act(async () => {
    (
      container.querySelector(
        '[data-testid="syndicate-button"]',
      ) as HTMLButtonElement
    ).click();
  });

  await vi.waitFor(async () => {
    await flush();
    expect(toastShow).toHaveBeenCalled();
  });
  expect(
    container.querySelector('[data-testid="syndicate-button"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[data-testid="syndicate-status"]'),
  ).toBeNull();
  expect(invalidate).not.toHaveBeenCalled();
});
