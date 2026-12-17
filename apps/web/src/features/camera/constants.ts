export const MODEL_VERSION = "pose_landmarker_lite-float16-1";
export const MODEL_PATH = "/models/pose_landmarker_lite.task";
export const WASM_ROOT = "/wasm";

export const INITIAL_TARGET_FPS = 12;
export const MIN_TARGET_FPS = 6;
export const MAX_TARGET_FPS = 15;

export const MODEL_ASSET_URLS = [
  MODEL_PATH,
  "/wasm/vision_wasm_internal.js",
  "/wasm/vision_wasm_internal.wasm",
  "/wasm/vision_wasm_nosimd_internal.js",
  "/wasm/vision_wasm_nosimd_internal.wasm",
  "/wasm/vision_wasm_module_internal.js",
  "/wasm/vision_wasm_module_internal.wasm",
];

export interface PoseLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
  presence?: number;
}

export interface PoseResultPayload {
  generationId: string | number;
  frameId: number;
  timestampMs: number;
  landmarks: PoseLandmark[] | null;
  width: number;
  height: number;
  inferenceMs: number;
  delegate: string;
  modelVersion: string;
}

export interface PoseMetricsPayload {
  generationId: string | number;
  framesProcessed: number;
  inferenceFps: number;
  meanInferenceMs: number;
  p95InferenceMs: number;
  droppedFrames: number;
}

export function sanitizeLandmarks(
  raw: unknown,
): PoseLandmark[] | null {
  if (!Array.isArray(raw) || raw.length !== 33) return null;
  const out: PoseLandmark[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const lm = item as Record<string, unknown>;
    const x = lm.x;
    const y = lm.y;
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const z = typeof lm.z === "number" && Number.isFinite(lm.z) ? lm.z : 0;
    const visibility =
      typeof lm.visibility === "number" && Number.isFinite(lm.visibility)
        ? lm.visibility
        : undefined;
    const presence =
      typeof lm.presence === "number" && Number.isFinite(lm.presence)
        ? lm.presence
        : undefined;
    out.push({ x, y, z, visibility, presence });
  }
  return out;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}
