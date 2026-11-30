import { expect, test } from "@playwright/test";
import { observeAudioOutput } from "./audio-observer";
import { createLatencyExperiment } from "./live-latency-browser";
import { makeLatencyMarker } from "./live-latency-marker";

test.use({
  trace: "off",
  video: "off",
  viewport: { width: 1360, height: 900 },
});
test.skip(
  process.env.E2E_LATENCY !== "1" ||
    process.env.E2E_LATENCY_TRANSPORT === "whep",
  "requires the external WHIP publisher and MoQ listener",
);

test("an open MoQ viewer follows a quick same-DID republish", async ({
  page,
}) => {
  const server = process.env.SERVER_URL!;
  const did = process.env.ACCOUNT_DID!;
  const key = process.env.E2E_STREAM_KEY!;
  expect(Boolean(server && did && key)).toBe(true);
  await page.addInitScript((url) => {
    localStorage.setItem("streamplaceUrl", url);
    localStorage.setItem("player-transport", "webrtc");
  }, server);
  await page.addInitScript(observeAudioOutput);
  // Same-origin canvas readback requires the real embed's isolation policy
  // on this test-owned publisher page as well.
  await page.route("**/republish-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Document-Isolation-Policy": "isolate-and-credentialless" },
      body: "<!doctype html><title>Publisher reconnect</title>",
    }),
  );
  await page.goto(`${server}/republish-test`);
  await page.addScriptTag({
    content: `window.latencyExperiment = (${createLatencyExperiment.toString()})((${makeLatencyMarker.toString()})(), ${JSON.stringify(server)}, ${JSON.stringify(did)});`,
  });
  const player = page
    .frameLocator("iframe")
    .locator("[data-playback-transport]");
  const hear = (hz: number) =>
    player.evaluate(
      (_, frequency) =>
        window.moqAudioAnalysers?.some((analyser) => {
          if (analyser.context.state !== "running") return false;
          const bins = new Float32Array(analyser.frequencyBinCount);
          analyser.getFloatFrequencyData(bins);
          const level = (at: number) =>
            bins[
              Math.round((at * analyser.fftSize) / analyser.context.sampleRate)
            ];
          const expected = level(frequency);
          return (
            expected > -50 &&
            expected > level(frequency === 440 ? 880 : 440) + 10
          );
        }) ?? false,
      hz,
    );
  const latest = (transport: "moq" | "whep") =>
    page.evaluate(
      (which) => window.latencyExperiment.latestMarkers()[which],
      transport,
    );
  try {
    await page.evaluate((key) => window.latencyExperiment.start(key), key);
    await page.evaluate(() => window.latencyExperiment.openViewers());
    await expect(player).toHaveAttribute("data-playback-transport", "moq");
    await player.hover();
    await player.locator('button[title="Unmute"]').click();
    await expect.poll(() => hear(440)).toBe(true);
    const first = await latest("moq");
    await expect.poll(() => latest("moq")).toBeGreaterThan(first + 60);

    let navigations = 0;
    let fallbacks = 0;
    page.on("framenavigated", () => navigations++);
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname.endsWith(
          "/place.stream.playback.whep",
        ) &&
        request.frame().parentFrame()
      )
        fallbacks++;
    });
    const restarted = await page.evaluate(
      (key) => window.latencyExperiment.restartPublisher(key),
      key,
    );
    await expect
      .poll(() => latest("whep"), {
        message: "replacement publisher reaches the independent WHEP viewer",
      })
      .toBeGreaterThan(restarted);
    let resumed = -1;
    await expect
      .poll(
        async () => {
          resumed = await latest("moq");
          return resumed;
        },
        {
          message: "replacement publisher reaches the original MoQ canvas",
        },
      )
      .toBeGreaterThan(restarted);
    await expect.poll(() => hear(880)).toBe(true);
    await expect.poll(() => latest("moq")).toBeGreaterThan(resumed + 60);
    await expect(player).toHaveAttribute("data-playback-transport", "moq");
    expect(navigations, "the viewer document stayed open").toBe(0);
    expect(fallbacks, "the embedded viewer stayed on MoQ").toBe(0);
  } finally {
    await page.evaluate(() => window.latencyExperiment.stop());
  }
});
