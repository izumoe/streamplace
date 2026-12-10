import { expect, test, type Page } from "@playwright/test";
import { uploadFixture } from "./upload-fixture";

// VOD links carry a playback start position as `?t=` (YouTube-style: plain
// seconds, or an `1h2m3s` duration). Point it at a video with real media and
// the player must open there instead of at 0:00.
//
// The harness's own test VOD has no source tracks, so this uploads the file
// the harness is streaming (E2E_FIXTURE_MP4) through /dashboard/upload
// workflow once and reuses it across playback tests. The upload needs a
// signed-in user, so this needs the harness's HTTPS mode, like the other OAuth
// flows.
const HTTPS_URL = process.env.SERVER_HTTPS_URL;
const ACCOUNT_DID = process.env.ACCOUNT_DID;
const START_SECONDS = 151;

test.skip(!HTTPS_URL, "harness started without its HTTPS hostnames");

test.describe.serial("vod-start-time", () => {
  let uploadedWatchPath: string | undefined;

  // Uploading and transcoding the fixture takes minutes, so the playback tests
  // below share one upload.
  async function ensureUploadedVod(page: Page): Promise<string> {
    if (!uploadedWatchPath) {
      uploadedWatchPath = await uploadFixture(page);
      expect(uploadedWatchPath).toContain(ACCOUNT_DID as string);
    }
    return uploadedWatchPath;
  }

  test("vod-start-time: ?t= starts playback partway into a VOD", async ({
    page,
  }) => {
    // Uploading and transcoding the fixture can outlast the suite's default 90s
    // test timeout on a loaded CI runner.
    test.setTimeout(10 * 60_000);

    const watchPath = await ensureUploadedVod(page);

    await page.goto(`${HTTPS_URL}${watchPath}?t=${START_SECONDS}`);
    const video = page.locator("video").first();
    await expect(video).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() =>
        video.evaluate(
          (element: HTMLVideoElement) =>
            element.getVideoPlaybackQuality().totalVideoFrames,
        ),
      )
      .toBeGreaterThan(0);

    // The player opens at the requested position (the fragment containing it,
    // so the exact frame is a little after it), not at 0:00.
    await expect
      .poll(
        () =>
          video.evaluate((element: HTMLVideoElement) => element.currentTime),
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(START_SECONDS);
  });

  test("vod-start-time: playback recovers after a media request fails", async ({
    page,
  }) => {
    test.setTimeout(10 * 60_000);
    const watchPath = await ensureUploadedVod(page);
    let attempts = 0;
    let failedRequest: { url: string; range: string } | undefined;
    await page.route(
      "**/xrpc/place.stream.playback.getVideoBlob?**",
      async (route) => {
        const request = route.request();
        const range = request.headers().range;
        if (range && !failedRequest)
          failedRequest = { url: request.url(), range };
        if (
          request.url() === failedRequest?.url &&
          range === failedRequest.range
        ) {
          attempts++;
          if (attempts === 1) return route.abort("connectionreset");
        }
        await route.continue();
      },
    );

    await page.goto(`${HTTPS_URL}${watchPath}?t=${START_SECONDS}`);
    const video = page.locator("video").first();
    await expect(video).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => attempts, { timeout: 30_000 }).toBeGreaterThan(1);
    await expect
      .poll(() =>
        video.evaluate(
          (element: HTMLVideoElement) =>
            element.getVideoPlaybackQuality().totalVideoFrames,
        ),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        () =>
          video.evaluate(
            (element: HTMLVideoElement, startSeconds: number) => ({
              paused: element.paused,
              progressed: element.currentTime > startSeconds + 1,
            }),
            START_SECONDS,
          ),
        { timeout: 60_000 },
      )
      .toEqual({ paused: false, progressed: true });
  });
});

// Runs outside the serial block: the storyboard preview is independent of the
// playback flows above and should still be reported when they fail.
test("vod-start-time: hovering the seek bar previews the storyboard frame", async ({
  page,
}) => {
  test.setTimeout(10 * 60_000);
  const watchPath = await uploadFixture(page);

  const storyboard = page.waitForResponse(
    (res) =>
      res.url().includes("/xrpc/place.stream.playback.getVideoStoryboard?") &&
      res.status() === 200,
    { timeout: 120_000 },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${HTTPS_URL}${watchPath}`);
  await storyboard;

  const video = page.locator("video").first();
  await expect(video).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      video.evaluate(
        (element: HTMLVideoElement) =>
          Number.isFinite(element.duration) && element.duration > 0,
      ),
    )
    .toBe(true);

  await video.locator("..").hover();
  const slider = page.locator('[data-slot="slider"]').first();
  await expect(slider).toBeVisible();
  const box = await slider.boundingBox();
  if (!box) throw new Error("seek bar has no bounds");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  const thumb = page.getByTestId("seek-bar-preview-thumb");
  await expect(thumb).toBeVisible();
  await expect
    .poll(() =>
      thumb
        .locator("img")
        .evaluate((img: HTMLImageElement) =>
          img.complete && img.src.includes("getVideoStoryboardSheet")
            ? img.naturalWidth
            : 0,
        ),
    )
    .toBeGreaterThan(0);
});
