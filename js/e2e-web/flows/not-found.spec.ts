import { expect, test, type Page } from "@playwright/test";

async function expectPlayback(page: Page) {
  const video = page.locator("video").first();
  await expect(video).toBeVisible();
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0);
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function stubProfiles(
  page: Page,
  profiles: Array<{ did: string; handle: string }>,
) {
  await page.route(
    "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles*",
    (route) =>
      route.fulfill({
        status: 200,
        headers: { "Access-Control-Allow-Origin": "*" },
        json: { profiles },
      }),
  );
}

async function stubSearch(
  page: Page,
  actors: Array<{ did: string; handle: string }>,
) {
  await page.route(
    "**/xrpc/place.stream.live.searchActorsTypeahead*",
    (route) => route.fulfill({ json: { actors } }),
  );
}

test.describe("not-found", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("player-transport", "hls");
    });
  });

  test("non-account paths show a generic 404 with a working home action", async ({
    page,
  }) => {
    const lookups: string[] = [];
    page.on("request", (request) => {
      if (
        request.url().includes("actor=does-not-exist") ||
        request.url().includes("identifier=does-not-exist")
      ) {
        lookups.push(request.url());
      }
    });
    for (const { path, width } of [
      { path: "/does-not-exist", width: 390 },
      { path: "/does-not-exist/?q=example.com:123", width: 1280 },
    ]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: "404 — Page not found" }),
      ).toBeVisible();
      await expect(
        page.getByText("The page you're looking for doesn't exist.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator("video")).toHaveCount(0);
      const home = page
        .locator("section")
        .getByRole("link", { name: "Home", exact: true });
      await expect
        .poll(async () => (await home.boundingBox())?.width ?? Infinity)
        .toBeLessThan(width / 2);
      await test.info().attach(`404 at ${width}px`, {
        body: await page.screenshot({
          path: test.info().outputPath(`404-${width}.png`),
        }),
        contentType: "image/png",
      });
    }
    expect(lookups).toEqual([]);
    const main = page
      .locator("section")
      .filter({ hasText: "404 — Page not found" });
    await main.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("link", { name: /e2e test stream/ }),
    ).toBeVisible();
    await page.goto("/settings");
    await expect(page.getByText("Advanced", { exact: true })).toBeVisible();
  });

  test("missing handles and DIDs show a user-not-found page", async ({
    page,
  }) => {
    for (const user of [
      "missing.example.invalid",
      "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    ]) {
      await page.goto(`/${user}`);
      await expect(
        page.getByRole("heading", { name: "User not found", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(
          `We couldn't find an Atmosphere account for ${user.startsWith("did:") ? user : `@${user}`}.`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.locator("video")).toHaveCount(0);
      await expect(page.getByText("@user", { exact: true })).toHaveCount(0);
      await expect(page.getByText("404 — Page not found")).toHaveCount(0);
      await page.screenshot({
        path: test
          .info()
          .outputPath(
            user.startsWith("did:") ? "missing-did.png" : "missing-handle.png",
          ),
      });
    }
  });

  test("handles and DIDs still open a playable stream", async ({ page }) => {
    const did = process.env.ACCOUNT_DID;
    const handle = process.env.ACCOUNT_HANDLE;
    if (!did || !handle) throw new Error("harness account required");
    // Existence must not depend on a public Bluesky profile.
    await page.route("https://public.api.bsky.app/**", (route) =>
      route.fulfill({
        status: 400,
        headers: { "Access-Control-Allow-Origin": "*" },
        json: { error: "InvalidRequest", message: "Profile not found" },
      }),
    );
    for (const user of [handle, did]) {
      await page.goto(`/${user}`);
      await expectPlayback(page);
    }
  });

  test("lookup outages offer retry instead of reporting a missing user", async ({
    page,
  }) => {
    const did = process.env.ACCOUNT_DID;
    if (!did) throw new Error("harness account required");
    let unavailable = true;
    await page.route(
      "**/xrpc/com.atproto.identity.resolveIdentity?*",
      (route) =>
        unavailable
          ? route.fulfill({ status: 503, body: "temporarily unavailable" })
          : route.fallback(),
    );
    await page.goto(`/${did}`);
    await expect(
      page.getByRole("heading", { name: "We couldn't load this creator" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "User not found", exact: true }),
    ).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);
    unavailable = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expectPlayback(page);
  });

  test("switching accounts waits for the new lookup instead of reusing the player", async ({
    page,
  }) => {
    const did = process.env.ACCOUNT_DID;
    const handle = process.env.ACCOUNT_HANDLE;
    if (!did || !handle) throw new Error("harness account required");
    await stubProfiles(page, [{ did, handle }]);
    await page.goto(`/${did}`);
    await expectPlayback(page);
    const missing = {
      did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      handle: "missing.example.invalid",
    };
    // Discovery and external Bluesky pictures are fixtures; identity lookup
    // and playback still use the real node, directory and PDS.
    await stubSearch(page, [missing]);
    const { promise: held, resolve: release } = deferred();
    const { promise: lookupStarted, resolve: requested } = deferred();
    await page.route(
      "**/xrpc/com.atproto.identity.resolveIdentity?*",
      async (route) => {
        if (
          new URL(route.request().url()).searchParams.get("identifier") ===
          missing.handle
        ) {
          requested();
          await held;
        }
        await route.fallback();
      },
    );
    try {
      await page.getByRole("combobox", { name: /Search/ }).fill("missing");
      const result = page.getByRole("option").filter({
        hasText: missing.handle,
      });
      await result.click();
      await lookupStarted;
      await expect(page.locator("video")).toHaveCount(0);
      await expect(page.getByText("@user", { exact: true })).toHaveCount(0);
      release();
      await expect(
        page.getByRole("heading", { name: "User not found", exact: true }),
      ).toBeVisible();
      // Accounts with an unverified handle remain reachable by DID.
      await stubSearch(page, [{ did, handle: "handle.invalid" }]);
      await page.getByRole("combobox", { name: /Search/ }).fill(did);
      await page.getByRole("option").filter({ hasText: did }).click();
      await expectPlayback(page);
    } finally {
      release();
    }
  });
});
