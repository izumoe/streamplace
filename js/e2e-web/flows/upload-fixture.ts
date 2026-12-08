import { expect, type Page } from "@playwright/test";
import { loginThroughPds } from "./login";

// Upload the harness fixture through /dashboard/upload and return the published
// video's watch path. The harness's built-in test VOD has no source tracks, so
// flows that need real media upload E2E_FIXTURE_MP4 this way.
//
// Needs the harness's HTTPS mode: the upload is a signed-in OAuth flow.
const HTTPS_URL = process.env.SERVER_HTTPS_URL;
const ACCOUNT_DID = process.env.ACCOUNT_DID;
const FIXTURE = process.env.E2E_FIXTURE_MP4;

export async function uploadFixture(
  page: Page,
  fixture = FIXTURE,
): Promise<string> {
  if (!HTTPS_URL || !fixture) {
    throw new Error(
      "uploadFixture needs SERVER_HTTPS_URL and an upload fixture",
    );
  }

  await loginThroughPds(page);
  await page.goto(`${HTTPS_URL}/dashboard/upload`);
  await page
    .getByPlaceholder("Give your video a title")
    .fill(`e2e upload ${Date.now()}`);
  await page.setInputFiles('input[type="file"][accept="video/*"]', fixture);

  const uploaded = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/upload/"),
    { timeout: 2 * 60_000 },
  );
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  expect((await uploaded).ok()).toBe(true);

  // The dashboard polls the node's processing state and enables publication.
  const publish = page.getByRole("button", { name: "Publish", exact: true });
  await expect(publish).toBeEnabled({ timeout: 8 * 60_000 });

  const published = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        "/xrpc/place.stream.media.publishVideo",
  );
  await publish.click();
  const response = await published;
  expect(response.ok()).toBe(true);
  const { uri } = (await response.json()) as {
    uri: string;
  };

  const match = uri.match(/^at:\/\/([^/]+)\/place\.stream\.video\/([^/]+)$/);
  if (!match) {
    throw new Error(`publishVideo returned an unexpected uri: ${uri}`);
  }
  const indexedVideo = new URL(
    "/xrpc/place.stream.media.getVideo",
    process.env.SERVER_URL,
  );
  indexedVideo.searchParams.set("uri", uri);
  // Publication fills the source with canonical track records, even though
  // the processing status returned no published references yet.
  await expect(async () => {
    const response = await page.request.get(indexedVideo.href);
    expect(response.ok()).toBe(true);
    const { record } = await response.json();
    expect(record.source.$type).toBe("place.stream.media.defs#sourceTracks");
    expect(record.source.tracks.length).toBeGreaterThan(0);
    for (const track of record.source.tracks) {
      expect(
        track.uri.startsWith(`at://${ACCOUNT_DID}/place.stream.media.track/`),
      ).toBe(true);
      expect(track.cid).toEqual(expect.any(String));
      expect(track.cid.length).toBeGreaterThan(0);
    }
  }).toPass({ timeout: 30_000 });
  return `/${match[1]}/video/${match[2]}`;
}
