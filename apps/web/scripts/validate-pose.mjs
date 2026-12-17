#!/usr/bin/env node
/**
 * Local-only real pose pipeline validation.
 * Launches Chromium with a fake camera fed from a local Y4M file, starts a biceps curl
 * session through the real UI (worker + MediaPipe model + overlay), and reports measured
 * inference metrics. Nothing is uploaded. Provide your own licensed Y4M asset.
 *
 * Usage:
 *   node scripts/validate-pose.mjs <path-to-video.y4m> <output.json> [baseURL]
 */
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const y4mPath = process.argv[2];
const outPath = process.argv[3] ?? "pose-validation.json";
const baseURL = process.argv[4] ?? "http://localhost:3100";

if (!y4mPath) {
  console.error("Usage: node scripts/validate-pose.mjs <video.y4m> <output.json> [baseURL]");
  process.exit(1);
}

const browser = await chromium.launch({
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-video-capture=${resolve(y4mPath)}`,
    "--autoplay-policy=no-user-gesture-required",
  ],
});

const context = await browser.newContext({
  viewport: { width: 412, height: 915 },
  permissions: ["camera"],
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
const failedResponses = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
});
page.on("pageerror", (err) => pageErrors.push(String(err).slice(0, 300)));
page.on("response", (response) => {
  if (response.status() >= 400) {
    failedResponses.push({ status: response.status(), url: response.url() });
  }
});

const result = {
  asset: resolve(y4mPath),
  timestamp: new Date().toISOString(),
  baseURL,
  ok: false,
  metrics: null,
  trackingText: null,
  angleText: null,
  overlayPixels: 0,
  diagnosticsText: null,
  consoleErrors,
  pageErrors,
  failedResponses,
};

try {
  await page.goto(`${baseURL}/settings`, { waitUntil: "networkidle" });
  const diagnosticsSwitch = page.getByRole("switch", {
    name: "Mostrar diagnósticos e métricas de inferência",
  });
  if ((await diagnosticsSwitch.getAttribute("aria-checked")) !== "true") {
    await diagnosticsSwitch.click();
    await page.waitForTimeout(600);
  }

  await page.goto(`${baseURL}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Iniciar treino" }).click();
  await page.getByRole("button", { name: "Iniciar série" }).first().click();
  await page.getByRole("button", { name: "Permitir câmera e iniciar" }).click();

  // Initialization + calibration screen.
  await page.getByRole("heading", { name: "Calibração" }).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: /Pular/ }).evaluate((el) => el.click());
  await page.getByTestId("rep-count").waitFor({ timeout: 15_000 });

  // Let the pipeline run for several seconds on the static fake video.
  await page.waitForTimeout(8000);

  result.metrics = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="pose-overlay"]');
    let pixels = 0;
    if (canvas instanceof HTMLCanvasElement) {
      const ctx = canvas.getContext("2d");
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > 0) pixels += 1;
        }
      }
    }
    return { overlayPixels: pixels };
  });
  result.overlayPixels = result.metrics.overlayPixels;

  const cardText = await page.locator("main").innerText();
  const diagStart = cardText.indexOf("Diagnósticos");
  result.diagnosticsText = diagStart >= 0 ? cardText.slice(diagStart) : null;
  const trackingMatch = cardText.match(/Rastreamento[^\n]*/);
  result.trackingText = trackingMatch ? trackingMatch[0] : null;
  const angleMatch = cardText.match(/Ângulo estimado\s*\n?\s*(\d+°|—)/);
  result.angleText = angleMatch ? angleMatch[1] : null;

  const fps = result.diagnosticsText?.match(/FPS de inferência:\s*([\d.]+)/);
  const p95 = result.diagnosticsText?.match(/Inferência p95 \(ms\):\s*([\d.]+)/);
  const dropped = result.diagnosticsText?.match(/Frames descartados:\s*(\d+)/);
  const coverage = result.diagnosticsText?.match(/Cobertura de rastreamento:\s*(\d+)%/);
  const delegate = result.diagnosticsText?.match(/delegate:\s*([A-Za-z_]+)/);
  const provider = result.diagnosticsText?.match(/provider:\s*([A-Za-z_]+)/);
  const model = result.diagnosticsText?.match(/Modelo:\s*(pose_landmarker[^\s]+)/);
  result.metrics = {
    ...result.metrics,
    inferenceFps: fps ? Number(fps[1]) : null,
    p95InferenceMs: p95 ? Number(p95[1]) : null,
    droppedFrames: dropped ? Number(dropped[1]) : null,
    trackingCoveragePct: coverage ? Number(coverage[1]) : null,
    delegate: delegate ? delegate[1].trim() : null,
    provider: provider ? provider[1].trim() : null,
    model: model ? model[1].trim() : null,
  };
  result.ok = result.overlayPixels > 0;
  await page.screenshot({
    path: outPath.replace(/\.json$/, ".png"),
    fullPage: false,
  });
} catch (error) {
  result.error = String(error).slice(0, 500);
  try {
    await page.screenshot({ path: outPath.replace(/\.json$/, ".error.png") });
  } catch {
    // ignore
  }
} finally {
  await context.close();
  await browser.close();
}

writeFileSync(outPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
