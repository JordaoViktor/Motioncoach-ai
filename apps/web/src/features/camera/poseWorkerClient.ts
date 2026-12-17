import {
  MODEL_PATH,
  MODEL_VERSION,
  WASM_ROOT,
  type PoseMetricsPayload,
  type PoseResultPayload,
} from "./constants";

export interface PoseProviderCallbacks {
  onLandmarks: (payload: PoseResultPayload) => void;
  onMetrics?: (metrics: PoseMetricsPayload) => void;
  onError: (error: { code: string; message: string; recoverable: boolean }) => void;
  onDroppedFrame?: () => void;
}

export interface PoseProviderReady {
  modelVersion: string;
  delegate: string;
  initMs: number;
}

export interface PoseProvider {
  readonly kind: "worker" | "main_thread";
  init(generationId: string | number): Promise<PoseProviderReady>;
  reset(generationId: string | number): void;
  sendFrame(
    bitmap: ImageBitmap,
    timestampMs: number,
    frameId: number,
    width: number,
    height: number,
    generationId: string | number,
  ): void;
  dispose(): void;
}

interface PendingFrame {
  bitmap: ImageBitmap;
  timestampMs: number;
  frameId: number;
  width: number;
  height: number;
  generationId: string | number;
}

export class PoseWorkerClient implements PoseProvider {
  readonly kind = "worker" as const;
  private worker: Worker | null = null;
  private currentGeneration: string | number = 0;
  private inFlightFrameId: number | null = null;
  private pending: PendingFrame | null = null;
  private disposed = false;
  private initResolve: ((value: PoseProviderReady) => void) | null = null;
  private initReject: ((reason: Error) => void) | null = null;
  private ready = false;

  constructor(private readonly callbacks: PoseProviderCallbacks) {}

  init(generationId: string | number): Promise<PoseProviderReady> {
    this.currentGeneration = generationId;
    return new Promise<PoseProviderReady>((resolve, reject) => {
      this.initResolve = resolve;
      this.initReject = reject;
      try {
        this.worker = new Worker(new URL("../../workers/pose.worker.ts", import.meta.url), {
          type: "module",
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Worker unsupported"));
        return;
      }
      this.worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
      this.worker.onerror = (event) => {
        const message = event.message || "Worker error";
        this.failInit("worker_error", message, true);
      };
      this.worker.postMessage({
        type: "init",
        generationId,
        wasmRoot: WASM_ROOT,
        modelUrl: MODEL_PATH,
        delegate: "CPU",
      });
      // Init timeout so the UI never hangs forever.
      setTimeout(() => {
        if (!this.ready && this.initReject) {
          this.failInit("init_timeout", "Pose model initialization timed out", true);
        }
      }, 30_000);
    });
  }

  private failInit(code: string, message: string, recoverable: boolean): void {
    if (this.initReject) {
      this.initReject(new Error(message));
      this.initReject = null;
      this.initResolve = null;
    }
    this.callbacks.onError({ code, message, recoverable });
  }

  private handleMessage(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const msg = message as Record<string, unknown>;
    const type = msg.type;
    if (type === "ready") {
      this.ready = true;
      const info: PoseProviderReady = {
        modelVersion: typeof msg.modelVersion === "string" ? msg.modelVersion : MODEL_VERSION,
        delegate: typeof msg.delegate === "string" ? msg.delegate : "CPU",
        initMs: typeof msg.initMs === "number" ? msg.initMs : 0,
      };
      this.initResolve?.(info);
      this.initResolve = null;
      this.initReject = null;
      return;
    }
    if (type === "landmarks") {
      const frameId = typeof msg.frameId === "number" ? msg.frameId : -1;
      if (frameId === this.inFlightFrameId) {
        this.inFlightFrameId = null;
      }
      const payload = msg as unknown as PoseResultPayload;
      if (payload.generationId === this.currentGeneration && !this.disposed) {
        this.callbacks.onLandmarks(payload);
      }
      this.flushPending();
      return;
    }
    if (type === "metrics") {
      const metrics = msg as unknown as PoseMetricsPayload;
      if (metrics.generationId === this.currentGeneration && !this.disposed) {
        this.callbacks.onMetrics?.(metrics);
      }
      return;
    }
    if (type === "error") {
      const code = typeof msg.code === "string" ? msg.code : "pose_error";
      const text = typeof msg.message === "string" ? msg.message : "Pose error";
      const recoverable = msg.recoverable === true;
      if (!this.ready) {
        this.failInit(code, text, recoverable);
      } else {
        this.inFlightFrameId = null;
        this.callbacks.onError({ code, message: text, recoverable });
        this.flushPending();
      }
    }
  }

  reset(generationId: string | number): void {
    this.currentGeneration = generationId;
    this.worker?.postMessage({ type: "reset", generationId });
  }

  sendFrame(
    bitmap: ImageBitmap,
    timestampMs: number,
    frameId: number,
    width: number,
    height: number,
    generationId: string | number,
  ): void {
    if (this.disposed || !this.worker || !this.ready) {
      this.callbacks.onDroppedFrame?.();
      closeBitmap(bitmap);
      return;
    }
    if (this.inFlightFrameId !== null) {
      // Bounded pipeline: keep at most one in-flight and one latest pending frame.
      if (this.pending) {
        closeBitmap(this.pending.bitmap);
        this.callbacks.onDroppedFrame?.();
      }
      this.pending = { bitmap, timestampMs, frameId, width, height, generationId };
      return;
    }
    this.postFrame({ bitmap, timestampMs, frameId, width, height, generationId });
  }

  private postFrame(frame: PendingFrame): void {
    if (!this.worker) {
      closeBitmap(frame.bitmap);
      return;
    }
    this.inFlightFrameId = frame.frameId;
    this.worker.postMessage(
      {
        type: "frame",
        generationId: frame.generationId,
        frameId: frame.frameId,
        timestampMs: frame.timestampMs,
        bitmap: frame.bitmap,
        width: frame.width,
        height: frame.height,
      },
      [frame.bitmap],
    );
  }

  private flushPending(): void {
    if (this.inFlightFrameId !== null || !this.pending || this.disposed) return;
    const next = this.pending;
    this.pending = null;
    this.postFrame(next);
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    if (this.pending) {
      closeBitmap(this.pending.bitmap);
      this.pending = null;
    }
    if (this.inFlightFrameId !== null) {
      // Frame bitmap was transferred to the worker; worker closes it.
      this.inFlightFrameId = null;
    }
    try {
      this.worker?.postMessage({ type: "dispose" });
    } catch {
      // ignore
    }
    try {
      this.worker?.terminate();
    } catch {
      // ignore
    }
    this.worker = null;
    if (this.initReject) {
      this.initReject(new Error("Provider disposed"));
      this.initReject = null;
      this.initResolve = null;
    }
  }
}

export function closeBitmap(bitmap: ImageBitmap | null | undefined): void {
  if (!bitmap) return;
  try {
    bitmap.close();
  } catch {
    // ignore
  }
}
