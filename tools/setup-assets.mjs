#!/usr/bin/env node
/**
 * Prepares self-hosted MediaPipe WASM and pose model assets.
 * - Copies pinned @mediapipe/tasks-vision WASM files from node_modules.
 * - Downloads the pinned Pose Landmarker Lite model and validates SHA-256.
 * Safe to re-run; works offline after the first successful download.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "apps/web/public");
const wasmOut = join(publicDir, "wasm");
const modelsOut = join(publicDir, "models");
const MODEL_VERSION = "pose_landmarker_lite-float16-1";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const MODEL_SHA256 =
  "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a";
const MODEL_FILE = "pose_landmarker_lite.task";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function findWasmDir() {
  const candidates = [
    join(root, "apps/web/node_modules/@mediapipe/tasks-vision/wasm"),
    join(root, "node_modules/@mediapipe/tasks-vision/wasm"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  // pnpm virtual store fallback.
  const pnpmDir = join(root, "node_modules/.pnpm");
  if (existsSync(pnpmDir)) {
    for (const entry of readdirSync(pnpmDir)) {
      if (entry.startsWith("@mediapipe+tasks-vision@")) {
        const candidate = join(pnpmDir, entry, "node_modules/@mediapipe/tasks-vision/wasm");
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

async function main() {
  mkdirSync(wasmOut, { recursive: true });
  mkdirSync(modelsOut, { recursive: true });

  const wasmSource = findWasmDir();
  if (!wasmSource) {
    console.error(
      "WASM files not found. Run `pnpm install` before `node tools/setup-assets.mjs`.",
    );
    process.exitCode = 1;
    return;
  }
  const wasmFiles = readdirSync(wasmSource).filter((f) => f.endsWith(".js") || f.endsWith(".wasm"));
  for (const file of wasmFiles) {
    copyFileSync(join(wasmSource, file), join(wasmOut, file));
  }
  console.log(`Copied ${wasmFiles.length} WASM files -> apps/web/public/wasm`);

  const modelPath = join(modelsOut, MODEL_FILE);
  let ok = false;
  if (existsSync(modelPath)) {
    const actual = sha256File(modelPath);
    if (actual === MODEL_SHA256) {
      ok = true;
      console.log(`Model already present and checksum verified: ${MODEL_FILE}`);
    } else {
      console.warn(`Existing model checksum mismatch (${actual}); re-downloading.`);
    }
  }
  if (!ok) {
    console.log(`Downloading ${MODEL_URL} ...`);
    const response = await fetch(MODEL_URL);
    if (!response.ok) {
      console.error(`Model download failed: HTTP ${response.status}`);
      process.exitCode = 1;
      return;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const actual = createHash("sha256").update(buffer).digest("hex");
    if (actual !== MODEL_SHA256) {
      console.error(`Checksum mismatch! expected ${MODEL_SHA256}, got ${actual}`);
      process.exitCode = 1;
      return;
    }
    writeFileSync(modelPath, buffer);
    console.log(`Downloaded and verified ${MODEL_FILE} (${buffer.length} bytes)`);
  }

  const licensePath = join(modelsOut, "MODEL_INFO.json");
  writeFileSync(
    licensePath,
    JSON.stringify(
      {
        model_version: MODEL_VERSION,
        file: MODEL_FILE,
        source_url: MODEL_URL,
        sha256: MODEL_SHA256,
        license_note:
          "MediaPipe Pose Landmarker model provided by Google under Apache-2.0 (see docs/MODEL_LICENSES.md and model card). Independently licensed from this application; pin and review before redistribution.",
      },
      null,
      2,
    ),
  );
  console.log("Asset setup complete.");
}

await main();
