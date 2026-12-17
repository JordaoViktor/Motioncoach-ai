import {
  MODEL_PATH,
  MODEL_VERSION,
  WASM_ROOT,
  sanitizeLandmarks,
  type PoseResultPayload,
} from "./constants";
import {
  closeBitmap,
  type PoseProvider,
  type PoseProviderCallbacks,
  type PoseProviderReady,
} from "./poseWorkerClient";

interface PendingFrame {
  bitmap: ImageBitmap;
  timestampMs: number;
  frameId: number;
  width: number;
  height: number;
  generationId: string | number;
}

/**
 * Throttled main-thread CPU/WASM fallback used only when Web Workers are unavailable
 * or fail to initialize. The caller throttles frame submission to <= 8 FPS.
 */
export class PoseMainThreadProvider implements PoseProvider {
  readonly kind = "main_thread" as const;
  private landmarker: {
    detectForVideo(input: ImageBitmap, timestampMs: number): {
      landmarks?: Array<Array<{ x: number; y: number; z?: number; visibility?: number }>>;
    };
    close(): void;
  } | null = null;
  private currentGeneration: string | number = 0;
  private inFlight = false;
  private pending: PendingFrame | null = null;
  private disposed = false;
  private lastTimestamp = -1;
  private delegate = "CPU";

  constructor(private readonly callbacks: PoseProviderCallbacks) {}

  async init(generationId: string | number): Promise<PoseProviderReady> {
    this.currentGeneration = generationId;
    const t0 = performance.now();
    try {
      const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
      const fileset = await FilesetResolver.forVisionTasks(WASM_ROOT);
      this.landmarker = (await PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
        runningMode: "VIDEO",
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      })) as unknown as NonNullable<PoseMainThreadProvider["landmarker"]>;
      this.delegate = "CPU";
      return {
        modelVersion: MODEL_VERSION,
        delegate: this.delegate,
        initMs: Math.round(performance.now() - t0),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = message.toLowerCase().includes("model")
        ? "model_load_failed"
        : "wasm_load_failed";
      this.callbacks.onError({ code, message, recoverable: false });
      throw error instanceof Error ? error : new Error(message);
    }
  }

  reset(generationId: string | number): void {
    this.currentGeneration = generationId;
  }

  sendFrame(
    bitmap: ImageBitmap,
    timestampMs: number,
    frameId: number,
    width: number,
    height: number,
    generationId: string | number,
  ): void {
    if (this.disposed || !this.landmarker) {
      this.callbacks.onDroppedFrame?.();
      closeBitmap(bitmap);
      return;
    }
    if (this.inFlight) {
      if (this.pending) {
        closeBitmap(this.pending.bitmap);
        this.callbacks.onDroppedFrame?.();
      }
      this.pending = { bitmap, timestampMs, frameId, width, height, generationId };
      return;
    }
    this.runFrame({ bitmap, timestampMs, frameId, width, height, generationId });
  }

  private runFrame(frame: PendingFrame): void {
    this.inFlight = true;
    // Defer to next macrotask to mimic async provider and keep UI responsive.
    queueMicrotask(() => {
      if (this.disposed || !this.landmarker) {
        closeBitmap(frame.bitmap);
        this.inFlight = false;
        return;
      }
      try {
        let ts = Math.round(frame.timestampMs);
        if (ts <= this.lastTimestamp) ts = this.lastTimestamp + 1;
        this.lastTimestamp = ts;
        const t0 = performance.now();
        const result = this.landmarker.detectForVideo(frame.bitmap, ts);
        const inferenceMs = performance.now() - t0;
        let landmarks = null;
        if (result.landmarks && result.landmarks.length > 0) {
          landmarks = sanitizeLandmarks(result.landmarks[0]);
        }
        const payload: PoseResultPayload = {
          generationId: frame.generationId,
          frameId: frame.frameId,
          timestampMs: frame.timestampMs,
          landmarks,
          width: frame.width,
          height: frame.height,
          inferenceMs,
          delegate: this.delegate,
          modelVersion: MODEL_VERSION,
        };
        if (payload.generationId === this.currentGeneration && !this.disposed) {
          this.callbacks.onLandmarks(payload);
        }
      } catch (error) {
        this.callbacks.onError({
          code: "inference_failed",
          message: error instanceof Error ? error.message : "inference failed",
          recoverable: false,
        });
      } finally {
        closeBitmap(frame.bitmap);
        this.inFlight = false;
        if (this.pending && !this.disposed) {
          const next = this.pending;
          this.pending = null;
          this.runFrame(next);
        }
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.pending) {
      closeBitmap(this.pending.bitmap);
      this.pending = null;
    }
    try {
      this.landmarker?.close();
    } catch {
      // ignore
    }
    this.landmarker = null;
  }
}
