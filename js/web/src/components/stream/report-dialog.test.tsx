// @vitest-environment jsdom
import { useStore as useAppStore } from "@/lib/store";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { StreamReportMenu } from "./report-dialog";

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

const session = vi.hoisted(() => ({ did: null as string | null }));
const toastShow = vi.hoisted(() => vi.fn());
const submitReport = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  useSession: () => ({ did: session.did }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ show: toastShow }),
}));

vi.mock("@/hooks/use-moderation-actions", () => ({
  useModerationActions: () => ({ submitReport }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initialState = useAppStore.getState();
let root: Root;
let container: HTMLDivElement;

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
  toastShow.mockReset();
  submitReport.mockReset();
  submitReport.mockResolvedValue(undefined);
  session.did = "did:plc:viewer";
  useAppStore.setState({
    ...initialState,
    url: "https://node.example",
    anonPDSAgent: null,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useAppStore.setState(initialState, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderMenu(props: ComponentProps<typeof StreamReportMenu>) {
  await act(async () => root.render(<StreamReportMenu {...props} />));
}

async function openMenu() {
  const trigger = container.querySelector<HTMLButtonElement>(
    '[data-slot="dropdown-menu-trigger"]',
  );
  expect(trigger).not.toBeNull();
  await act(async () => trigger!.click());
}

function menuItem(text: string) {
  return Array.from(document.querySelectorAll('[role="menuitem"]')).find(
    (item) => item.textContent === text,
  ) as HTMLElement | undefined;
}

it("hides the menu for the streamer and reports a user AT URI otherwise", async () => {
  session.did = "did:plc:streamer";
  await renderMenu({ userUri: "at://did:plc:streamer" });
  expect(
    container.querySelector('[data-slot="dropdown-menu-trigger"]'),
  ).toBeNull();

  session.did = "did:plc:viewer";
  await renderMenu({ userUri: "at://did:plc:streamer" });
  await openMenu();

  expect(menuItem("report-live-stream")).toBeUndefined();
  const reportUser = menuItem("report-something-else");
  expect(reportUser).toBeDefined();
  await act(async () => reportUser!.click());

  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-slot="dialog-title"]')?.textContent,
    ).toBe("report-title");
  });
});

it("resolves a livestream AT URI to a strongRef before reporting", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname.endsWith("com.atproto.repo.getRecord")) {
      expect(url.searchParams.get("repo")).toBe("did:plc:streamer");
      expect(url.searchParams.get("collection")).toBe(
        "place.stream.livestream",
      );
      expect(url.searchParams.get("rkey")).toBe("abc");
      return Response.json({
        uri: "at://did:plc:streamer/place.stream.livestream/abc",
        cid: "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
        value: {},
      });
    }
    return new Response("Not Found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);

  await renderMenu({
    livestreamUri: "at://did:plc:streamer/place.stream.livestream/abc",
  });
  await openMenu();

  expect(menuItem("report-something-else")).toBeDefined();
  const reportLivestream = menuItem("report-live-stream");
  expect(reportLivestream).toBeDefined();
  await act(async () => reportLivestream!.click());

  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-slot="dialog-title"]')?.textContent,
    ).toBe("report-title");
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const reason = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("report-reason-spam"),
  );
  expect(reason).toBeDefined();
  await act(async () => reason!.click());
  const submit = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === "report-submit",
  );
  expect(submit).toBeDefined();
  await act(async () => submit!.click());

  await vi.waitFor(() => expect(submitReport).toHaveBeenCalledTimes(1));
  expect(submitReport.mock.calls[0]?.[0]).toEqual({
    $type: "com.atproto.repo.strongRef",
    uri: "at://did:plc:streamer/place.stream.livestream/abc",
    cid: "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
  });
});

it("does not let menu trigger clicks bubble into an enclosing link", async () => {
  const linkClick = vi.fn();
  await act(async () =>
    root.render(
      <a href="/elsewhere" onClick={linkClick}>
        <StreamReportMenu userUri="at://did:plc:streamer" />
      </a>,
    ),
  );

  await openMenu();

  expect(menuItem("report-something-else")).toBeDefined();
  expect(linkClick).not.toHaveBeenCalled();
});

it("prompts logged-out viewers to log in", async () => {
  session.did = null;
  await renderMenu({
    livestreamUri: "at://did:plc:streamer/place.stream.livestream/abc",
  });
  await openMenu();

  expect(menuItem("log-in-to-report")).toBeDefined();
  expect(menuItem("report-live-stream")).toBeUndefined();
  expect(menuItem("report-something-else")).toBeUndefined();
});
