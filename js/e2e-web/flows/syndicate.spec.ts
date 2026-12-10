import { expect, request, test, type Page } from "@playwright/test";
import { loginThroughPds } from "./login";

// The harness node runs with SP_INDEX_DEPTH=1 and the harness account as its
// admin, so a fresh PDS account nobody follows is one the node does not sync.
const SERVER_URL = process.env.SERVER_URL;
const HTTPS_URL = process.env.SERVER_HTTPS_URL;
const PDS_URL = process.env.PDS_HTTPS_URL;
const PASSWORD = process.env.ACCOUNT_PASSWORD!;

test.skip(!HTTPS_URL, "harness started without its HTTPS hostnames");

// Unique per attempt: retries run against the same PDS, which caps a
// service-domain label at 18 characters.
async function createUnsyncedAccount(): Promise<{
  did: string;
  handle: string;
}> {
  // the PDS's throwaway CA is trusted by the harness's browsers, not by Node
  const pds = await request.newContext({ ignoreHTTPSErrors: true });
  const label = `synd${Date.now().toString(36).slice(-6)}`;
  const handle = `${label}.${new URL(PDS_URL!).hostname}`;
  const created = await pds.post(
    `${PDS_URL}/xrpc/com.atproto.server.createAccount`,
    { data: { handle, email: `${label}@example.com`, password: PASSWORD } },
  );
  expect(
    created.ok(),
    `createAccount: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const { did } = (await created.json()) as { did: string };
  await pds.dispose();
  return { did, handle };
}

async function expectOfflineCard(page: Page, handle: string) {
  await expect(
    page
      .getByText(`${handle} is not currently streaming`)
      .or(page.getByText(`@${handle} is offline`))
      .first(),
  ).toBeVisible({
    timeout: 30_000,
  });
}

function xrpcResponse(page: Page, nsid: string) {
  return page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/xrpc/${nsid}`,
    { timeout: 30_000 },
  );
}

test("syndicate: an admin enables carriage in /settings/access, syndicates accounts, and manages grants", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const account = await createUnsyncedAccount();
  await loginThroughPds(page);

  const initialState = xrpcResponse(
    page,
    "place.stream.broadcast.getSyndication",
  );
  await page.goto(`${HTTPS_URL}/${account.handle}`);
  await expectOfflineCard(page, account.handle);
  expect(await (await initialState).json()).toMatchObject({
    syncing: false,
    syndicated: false,
  });

  // With startup default mode (off), syndicating refuses with a clear error.
  const button = page.getByTestId("syndicate-button");
  await expect(button).toBeVisible({ timeout: 30_000 });
  const disabledResp = xrpcResponse(page, "place.stream.broadcast.syndicate");
  await button.click();
  expect((await disabledResp).status()).toBe(409);
  await expect(page.getByTestId("syndicate-status")).toHaveCount(0);
  await expect(button).toBeVisible();

  // Enable Remote carriage (allowlist) through /settings/access.
  await page.goto(`${HTTPS_URL}/settings/access`);
  const policyEditor = page.locator("[data-access-policy-editor]");
  await policyEditor.locator(":scope > summary").click();
  const carriageDetails = policyEditor
    .locator("details")
    .filter({ hasText: "Remote streams carried here" });
  await carriageDetails.locator(":scope > summary").click();
  await page
    .getByRole("combobox", { name: "Remote streams carried here", exact: true })
    .selectOption("allowlist");
  const modeSaved = xrpcResponse(page, "place.stream.access.setMode");
  await page.locator('[data-policy-save="syndicate"]').click();
  expect((await modeSaved).ok()).toBe(true);

  let cleanupGrant = true;
  try {
    // Accounts that already sync (e.g. the logged-in admin) still offer Syndicate when syndicated=false.
    const ownHandle = process.env.ACCOUNT_HANDLE!;
    const ownState = xrpcResponse(
      page,
      "place.stream.broadcast.getSyndication",
    );
    await page.goto(`${HTTPS_URL}/${ownHandle}`);
    expect(await (await ownState).json()).toMatchObject({
      syncing: true,
      syndicated: false,
    });
    const ownSyndicateBtn = page.getByTestId("syndicate-button");
    await expect(ownSyndicateBtn).toBeVisible({ timeout: 30_000 });

    // Now syndicate the unsynced account via the channel page button.
    await page.goto(`${HTTPS_URL}/${account.handle}`);
    await expectOfflineCard(page, account.handle);
    await expect(button).toBeVisible({ timeout: 30_000 });
    const syndicated = xrpcResponse(page, "place.stream.broadcast.syndicate");
    await button.click();
    const response = await syndicated;
    expect(
      response.ok(),
      `syndicate: ${response.status()} ${await response.text()}`,
    ).toBe(true);
    expect(await response.json()).toMatchObject({
      did: account.did,
      syndicated: true,
    });
    await expect(page.getByTestId("syndicate-status")).toBeVisible();
    await expect(button).toHaveCount(0);

    // Persists across reload because access.Syndicate now backs getSyndication.
    const reloadedState = xrpcResponse(
      page,
      "place.stream.broadcast.getSyndication",
    );
    await page.reload();
    await expectOfflineCard(page, account.handle);
    expect(await (await reloadedState).json()).toMatchObject({
      syncing: true,
      syndicated: true,
    });
    await expect(page.getByTestId("syndicate-status")).toBeVisible();
    await expect(button).toHaveCount(0);

    // The grant appears under Remote carriage in /settings/access and can be revoked there.
    await page.goto(`${HTTPS_URL}/settings/access`);
    const cell = page.locator(
      `[data-access-subject="${account.did}"] [data-access-capability="syndicate"]`,
    );
    await expect(cell).toContainText("permitted");
    await cell.locator("summary").click();
    const revokeResp = xrpcResponse(page, "place.stream.access.deleteGrant");
    await cell
      .getByRole("button", { name: "Revoke approval", exact: true })
      .click();
    expect((await revokeResp).ok()).toBe(true);
    cleanupGrant = false;
    await expect(
      page.locator(`[data-access-subject="${account.did}"]`),
    ).toHaveCount(0);

    // Revisit the channel after revocation: syndicated flips back to false.
    const revokedState = xrpcResponse(
      page,
      "place.stream.broadcast.getSyndication",
    );
    await page.goto(`${HTTPS_URL}/${account.handle}`);
    await expectOfflineCard(page, account.handle);
    expect(await (await revokedState).json()).toMatchObject({
      syndicated: false,
    });
    await expect(button).toBeVisible();
  } finally {
    await page.goto(`${HTTPS_URL}/settings/access`);
    if (cleanupGrant) {
      const cell = page.locator(
        `[data-access-subject="${account.did}"] [data-access-capability="syndicate"]`,
      );
      if ((await cell.locator("summary").count()) > 0) {
        await cell.locator("summary").click();
        await cell
          .getByRole("button", { name: "Revoke approval", exact: true })
          .click();
      }
    }
    const resetPolicyEditor = page.locator("[data-access-policy-editor]");
    await resetPolicyEditor.locator(":scope > summary").click();
    await resetPolicyEditor
      .locator("details")
      .filter({ hasText: "Remote streams carried here" })
      .locator(":scope > summary")
      .click();
    const resetBtn = page.locator('[data-policy-reset="syndicate"]');
    if ((await resetBtn.count()) > 0) {
      const resetResp = xrpcResponse(page, "place.stream.access.setMode");
      await resetBtn.click();
      await resetResp;
    }
  }
});

test("syndicate: a logged-out visitor sees no Syndicate button", async ({
  page,
}) => {
  const account = await createUnsyncedAccount();
  await page.goto(`${SERVER_URL}/${account.handle}`);
  await expectOfflineCard(page, account.handle);
  await expect(page.getByTestId("syndicate-button")).toHaveCount(0);
});
