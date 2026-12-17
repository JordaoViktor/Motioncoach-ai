import { expect, test } from "@playwright/test";

test("PWA manifest, service worker and self-hosted model assets are served", async ({
  request,
  page,
}) => {
  const manifestResponse = await request.get("/manifest.webmanifest");
  expect(manifestResponse.status()).toBe(200);
  const manifest = await manifestResponse.json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  expect(
    manifest.icons.some((icon: { sizes: string; purpose?: string }) => icon.sizes === "512x512"),
  ).toBe(true);
  expect(
    manifest.icons.some(
      (icon: { sizes: string; purpose?: string }) =>
        icon.sizes === "192x192" && icon.purpose === "maskable",
    ),
  ).toBe(true);

  const swResponse = await request.get("/sw.js");
  expect(swResponse.status()).toBe(200);
  const swText = await swResponse.text();
  expect(swText).toContain("motioncoach-shell");
  expect(swText).toContain("motioncoach-models");
  expect(swText).toContain("/api/");

  const modelResponse = await request.get("/models/pose_landmarker_lite.task");
  expect(modelResponse.status()).toBe(200);
  expect((await modelResponse.body()).byteLength).toBeGreaterThan(5_000_000);
  const wasmResponse = await request.get("/wasm/vision_wasm_internal.wasm");
  expect(wasmResponse.status()).toBe(200);
  expect((await wasmResponse.body()).byteLength).toBeGreaterThan(10_000_000);

  const externalRequests: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== "http://localhost:3300") externalRequests.push(req.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Hoje" })).toBeVisible();
  expect(externalRequests).toEqual([]);

  const manifestLink = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestLink).toBe("/manifest.webmanifest");
});

test("offline preparation caches shell and model, and app shell reloads offline", async ({
  page,
  context,
}) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Ajustes" })).toBeVisible();
  await page.getByRole("button", { name: "Preparar uso offline" }).click();
  await expect(page.getByText("App shell e modelo em cache para uso offline.").first()).toBeVisible({
    timeout: 60_000,
  });

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Ajustes" })).toBeVisible({ timeout: 20_000 });
  await context.setOffline(false);
});
