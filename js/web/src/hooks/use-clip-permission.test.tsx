import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DistributionClipPolicy } from "../lib/clip";
import { useStore } from "../lib/store";
import { useClipPermission, type ClipPermission } from "./use-clip-permission";

const sessionState = vi.hoisted(() => ({
  did: "did:plc:viewer" as string | null,
}));

vi.mock("../lib/session", () => ({
  useSession: () => ({
    did: sessionState.did,
    pdsAgent: sessionState.did ? {} : null,
  }),
}));

let container: HTMLDivElement;
let root: Root;
const initialState = useStore.getState();

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

async function renderHook(args: {
  streamerDid?: string;
  distributionPolicy?: DistributionClipPolicy;
  isStreamer: boolean;
  canModClip?: boolean;
}): Promise<ClipPermission> {
  let latest!: ClipPermission;
  function Probe() {
    latest = useClipPermission(args);
    return null;
  }
  const Wrapper = makeWrapper();
  await act(async () => {
    root.render(
      <Wrapper>
        <Probe />
      </Wrapper>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return latest;
}

describe("useClipPermission", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    sessionState.did = "did:plc:viewer";
    useStore.setState({
      ...initialState,
      url: "https://node.example",
      clipsEnabled: true,
      oauthSession: null,
    });
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useStore.setState(initialState, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("blocks everyone including streamer when node disables clips", async () => {
    useStore.setState({ clipsEnabled: false });
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "on", clippingOKBy: "all" },
      isStreamer: true,
    });
    expect(perm).toMatchObject({
      allowed: false,
      reasonKey: "clip-disabled-node",
    });
  });

  it("always allows the streamer when node enables clips", async () => {
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "off" },
      isStreamer: true,
    });
    expect(perm).toMatchObject({ allowed: true, reasonKey: null });
  });

  it("prompts streamer to sign in on off policy when oauthSession issuer origin mismatches", async () => {
    useStore.setState({
      url: "https://node-b.example",
      oauthSession: {
        did: "did:plc:streamer",
        serverMetadata: { issuer: "https://node-a.example" },
      } as never,
    });
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "off" },
      isStreamer: true,
    });
    expect(perm).toMatchObject({
      allowed: true,
      needsLogin: true,
      reasonKey: null,
    });
  });

  it("defaults unset policy to everyone and prompts login when logged out", async () => {
    sessionState.did = null;
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      isStreamer: false,
    });
    expect(perm).toMatchObject({
      allowed: true,
      needsLogin: true,
      reasonKey: null,
    });
  });

  it("prompts login when oauthSession issuer origin does not match active node", async () => {
    useStore.setState({
      url: "https://node-b.example",
      oauthSession: {
        did: "did:plc:viewer",
        serverMetadata: { issuer: "https://node-a.example" },
      } as never,
    });
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "on", clippingOKBy: "all" },
      isStreamer: false,
    });
    expect(perm).toMatchObject({
      allowed: true,
      needsLogin: true,
      reasonKey: null,
    });
  });

  it("blocks non-streamers when policy is off", async () => {
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "off" },
      isStreamer: false,
    });
    expect(perm).toMatchObject({
      allowed: false,
      reasonKey: "clip-disabled-streamer",
    });
  });

  it("restricts mods policy to moderators with the clip permission", async () => {
    const denied = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "on", clippingOKBy: "mods" },
      isStreamer: false,
      canModClip: false,
    });
    expect(denied).toMatchObject({
      allowed: false,
      reasonKey: "clip-restricted-mods",
    });

    const allowed = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: { clippingPolicy: "on", clippingOKBy: "mods" },
      isStreamer: false,
      canModClip: true,
    });
    expect(allowed).toMatchObject({ allowed: true, reasonKey: null });
  });

  it("checks viewer->streamer follow when clippingOKBy is followers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ follow: { uri: "at://follow" } }), {
        status: 200,
      }),
    );
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: {
        clippingPolicy: "on",
        clippingOKBy: "followers",
      },
      isStreamer: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "userDID=did%3Aplc%3Aviewer&subjectDID=did%3Aplc%3Astreamer",
    );
    expect(perm).toMatchObject({ allowed: true, reasonKey: null });
  });

  it("checks streamer->viewer follow when clippingOKBy is streamerFollows", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    const perm = await renderHook({
      streamerDid: "did:plc:streamer",
      distributionPolicy: {
        clippingPolicy: "on",
        clippingOKBy: "streamerFollows",
      },
      isStreamer: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "userDID=did%3Aplc%3Astreamer&subjectDID=did%3Aplc%3Aviewer",
    );
    expect(perm).toMatchObject({
      allowed: false,
      reasonKey: "clip-restricted-streamer-follows",
    });
  });
});
