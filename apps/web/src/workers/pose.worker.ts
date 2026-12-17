import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { MODEL_VERSION, sanitizeLandmarks } from "../features/camera/constants";

interface InitMessage {
  type: "init";
  generationId: string | number;
  wasmRoot: string;
  modelUrl: string;
  delegate?: "CPU" | "GPU";
}

interface FrameMessage {
  type: "frame";
  generationId: string | number;
  frameId: number;
  timestampMs: number;
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

interface ResetMessage {
  type: "reset";
  generationId: string | number;
}

interface DisposeMessage {
  type: "dispose";
}

type IncomingMessage = InitMessage | FrameMessage | ResetMessage | DisposeMessage;

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<IncomingMessage>) => void) | null;
}

const scope = self as unknown as WorkerScope;

let landmarker: PoseLandmarker | null = null;
let initialized = false;
let currentGeneration: string | number = 0;
let lastVideoTimestamp = -1;
let framesProcessed = 0;
let inferenceTimes: number[] = [];
let startedAt = 0;
let delegateUsed = "CPU";
let initGeneration: string | number | null = null;

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function resetSessionMetrics(): void {
  framesProcessed = 0;
  inferenceTimes = [];
  startedAt = now();
}

async function handleInit(message: InitMessage): Promise<void> {
  const t0 = now();
  try {
    if (landmarker) {
      try {
        landmarker.close();
      } catch {
        // ignore close errors
      }
      landmarker = null;
    }
    currentGeneration = message.generationId;
    initGeneration = message.generationId;
    const delegate = message.delegate ?? "CPU";
    const fileset = await FilesetResolver.forVisionTasks(message.wasmRoot);
    const options = {
      baseOptions: {
        modelAssetPath: message.modelUrl,
        delegate,
      },
      runningMode: "VIDEO" as const,
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
      poseWorldLandmarks: false,
      poseSeamless: false,
    };
    try {
      landmarker = await PoseLandmarker.createFromOptions(fileset, options);
      delegateUsed = delegate;
    } catch (error) {
      if (delegate !== "CPU") {
        landmarker = await PoseLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: { ...options.baseOptions, delegate: "CPU" },
        });
        delegateUsed = "CPU";
      } else {
        throw error;
      }
    }
    initialized = true;
    lastVideoTimestamp = -1;
    resetSessionMetrics();
    scope.postMessage({
      type: "ready",
      generationId: message.generationId,
      modelVersion: MODEL_VERSION,
      delegate: delegateUsed,
      initMs: Math.round(now() - t0),
    });
  } catch (error) {
    initialized = false;
    const detail = error instanceof Error ? error.message : String(error);
    scope.postMessage({
      type: "error",
      generationId: message.generationId,
      code: detail.toLowerCase().includes("model") ? "model_load_failed" : "wasm_load_failed",
      message: detail.slice(0, 300),
      recoverable: false,
    });
  }
}

function handleFrame(message: FrameMessage): void {
  const bitmap = message.bitmap;
  try {
    if (!initialized || !landmarker) {
      scope.postMessage({
        type: "error",
        generationId: message.generationId,
        code: "not_ready",
        message: "Pose landmarker not initialized",
        recoverable: true,
      });
      return;
    }
    // Strictly increasing monotonic timestamp in milliseconds.
    let ts = Math.round(message.timestampMs);
    if (ts <= lastVideoTimestamp) ts = lastVideoTimestamp + 1;
    lastVideoTimestamp = ts;

    const t0 = now();
    const result = landmarker.detectForVideo(bitmap, ts);
    const inferenceMs = now() - t0;
    framesProcessed += 1;
    inferenceTimes.push(inferenceMs);
    if (inferenceTimes.length > 120) inferenceTimes.shift();

    let landmarks = null;
    if (result.landmarks && result.landmarks.length > 0) {
      landmarks = sanitizeLandmarks(result.landmarks[0]);
    }

    scope.postMessage({
      type: "landmarks",
      generationId: message.generationId,
      frameId: message.frameId,
      timestampMs: message.timestampMs,
      landmarks,
      width: message.width,
      height: message.height,
      inferenceMs,
      delegate: delegateUsed,
      modelVersion: MODEL_VERSION,
    });

    if (framesProcessed % 10 === 0) {
      const elapsed = Math.max(1, now() - startedAt);
      const sorted = [...inferenceTimes].sort((a, b) => a - b);
      const mean = sorted.reduce((s, v) => s + v, 0) / (sorted.length || 1);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? mean;
      scope.postMessage({
        type: "metrics",
        generationId: message.generationId,
        framesProcessed,
        inferenceFps: Math.round((framesProcessed / elapsed) * 1000 * 10) / 10,
        meanInferenceMs: Math.round(mean * 100) / 100,
        p95InferenceMs: Math.round(p95 * 100) / 100,
        droppedFrames: 0,
      });
    }
  } catch (error) {
    scope.postMessage({
      type: "error",
      generationId: message.generationId,
      code: "inference_failed",
      message: error instanceof Error ? error.message.slice(0, 300) : "inference failed",
      recoverable: false,
    });
  } finally {
    try {
      bitmap.close();
    } catch {
      // ignore
    }
  }
}

scope.onmessage = (event: MessageEvent<IncomingMessage>) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  switch (message.type) {
    case "init":
      void handleInit(message);
      break;
    case "frame":
      handleFrame(message);
      break;
    case "reset":
      currentGeneration = message.generationId;
      resetSessionMetrics();
      break;
    case "dispose":
      try {
        landmarker?.close();
      } catch {
        // ignore
      }
      landmarker = null;
      initialized = false;
      initGeneration = null;
      break;
    default:
      break;
  }
};
