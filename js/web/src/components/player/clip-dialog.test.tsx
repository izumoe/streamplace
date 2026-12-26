import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ClipDialog from "./clip-dialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:clip-preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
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

describe("ClipDialog", () => {
  it("uses X-Clip-Start-Ms for trim requests on streams shorter than 2 minutes", async () => {
    const serverStartMs = Date.parse("2026-12-26T12:01:20.000Z");
    let resolveTrim!: (res: Response) => void;
    const fetchHandler = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": "4",
            "X-Clip-Start-Ms": String(serverStartMs),
          },
        }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveTrim = resolve;
          }),
      );

    await act(async () => {
      root.render(
        <ClipDialog
          open
          onOpenChange={() => {}}
          streamer="did:plc:alice"
          handle="alice.example"
          agent={{ fetchHandler } as never}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = container.querySelector("video")!;
    expect(video).not.toBeNull();
    Object.defineProperty(video, "duration", { value: 40 });
    vi.spyOn(video, "play").mockResolvedValue(undefined);
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });

    // Click the 15s preset so trim range becomes [25s, 40s].
    const preset15 = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "15s",
    )!;
    await act(async () => {
      preset15.click();
    });

    const downloadBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("clip-download-trimmed"),
    )!;
    await act(async () => {
      downloadBtn.click();
    });

    expect(fetchHandler).toHaveBeenCalledTimes(2);
    const trimmedUrl = new URL(
      String(fetchHandler.mock.calls[1][0]),
      "https://node.example",
    );
    expect(trimmedUrl.searchParams.get("start")).toBe(
      new Date(serverStartMs + 25_000).toISOString(),
    );
    expect(trimmedUrl.searchParams.get("end")).toBe(
      new Date(serverStartMs + 40_000).toISOString(),
    );

    // While trimming, play/pause and slider handles must be disabled.
    const sliders =
      container.querySelectorAll<HTMLButtonElement>('[role="slider"]');
    expect(sliders).toHaveLength(2);
    expect(sliders[0].disabled).toBe(true);
    expect(sliders[1].disabled).toBe(true);
    const playBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="pause"], button[aria-label="play"]',
    )!;
    expect(playBtn.disabled).toBe(true);

    await act(async () => {
      resolveTrim(new Response(new Uint8Array([5]), { status: 200 }));
    });
  });
});
