"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { PoseObservation } from "@motioncoach/motion-engine";
import {
  INITIAL_TARGET_FPS,
  MIN_TARGET_FPS,
  MODEL_VERSION,
  percentile,
  type PoseMetricsPayload,
  type PoseResultPayload,
} from "./constants";
import {
  PoseWorkerClient,
  type PoseProvider,
  type PoseProviderReady,
} from "./poseWorkerClient";
import { PoseMainThreadProvider } from "./poseMainThreadProvider";
import { usePoseFrameStore } from "./poseStore";

export interface LiveMetrics {
  inferenceFps: number;
  meanInferenceMs: number;
  p95InferenceMs: number;
  droppedFrames: number;
  framesProcessed: number;
  trackingCoverage: number;
  targetFps: number;
}

export const EMPTY_METRICS: LiveMetrics = {
  inferenceFps: 0,
  meanInferenceMs: 0,
  p95InferenceMs: 0,
  droppedFrames: 0,
  framesProcessed: 0,
  trackingCoverage: 0,
  targetFps: INITIAL_TARGET_FPS,
};

export interface PoseTrackingState {
  status: "idle" | "initializing" | "ready" | "error";
  error: { code: string; message: string; recoverable: boolean } | null;
  delegate: string | null;
  modelVersion: string | null;
  providerKind: "worker" | "main_thread" | null;
  metrics: LiveMetrics;
}

export interface UsePoseTrackingOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  active: boolean;
  paused?: boolean;
  generationId: string | number;
  onObservation: (observation: PoseObservation) => void;
  onProviderError?: (error: { code: string; message: string; recoverable: boolean }) => void;
}

interface ScheduledVideoFrame {
  requestVideoFrameCallback?: (
    cb: (now: number, metadata: { mediaTime: number; presentedFrames?: number }) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

export function usePoseTracking(options: UsePoseTrackingOptions): PoseTrackingState {
  const { videoRef, active, paused = false, generationId, onObservation } = options;
  const onObservationRef = useRef(onObservation);
  const onProviderErrorRef = useRef(options.onProviderError);
  onObservationRef.current = onObservation;
  onProviderErrorRef.current = options.onProviderError;

  const [status, setStatus] = useState<PoseTrackingState["status"]>("idle");
  const [error, setError] = useState<PoseTrackingState["error"]>(null);
  const [delegate, setDelegate] = useState<string | null>(null);
  const [modelVersion, setModelVersion] = useState<string | null>(null);
  const [providerKind, setProviderKind] = useState<"worker" | "main_thread" | null>(null);
  const [metrics, setMetrics] = useState<LiveMetrics>(EMPTY_METRICS);

  const generationRef = useRef(generationId);
  const providerRef = useRef<PoseProvider | null>(null);
  const runningRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastSentTimestampRef = useRef(0);
  const frameIdRef = useRef(0);
  const mediaFrameRef = useRef<{ time: number; has: boolean }>({ time: -1, has: false });
  const lastInferenceAtRef = useRef(0);
  const lastSentAtRef = useRef(0);
  const targetFpsRef = useRef(INITIAL_TARGET_FPS);
  const statsRef = useRef({
    framesProcessed: 0,
    framesWithPose: 0,
    droppedFrames: 0,
    inferenceTimes: [] as number[],
    startedAt: 0,
  });

  // Respond to generation changes while active: reset tracker pipeline without re-init.
  useEffect(() => {
    generationRef.current = generationId;
    const provider = providerRef.current;
    if (provider) {
      provider.reset(generationId);
    }
    resetStats();
    lastInferenceAtRef.current = 0;
    targetFpsRef.current = INITIAL_TARGET_FPS;
    setMetrics(EMPTY_METRICS);
    usePoseFrameStore.getState().clear();
  }, [generationId]);

  function resetStats(): void {
    statsRef.current = {
      framesProcessed: 0,
      framesWithPose: 0,
      droppedFrames: 0,
      inferenceTimes: [],
      startedAt: performance.now(),
    };
  }

  useEffect(() => {
    let cancelled = false;

    const handleReady = (info: PoseProviderReady, kind: "worker" | "main_thread") => {
      if (cancelled) return;
      setDelegate(info.delegate);
      setModelVersion(info.modelVersion || MODEL_VERSION);
      setProviderKind(kind);
      setStatus("ready");
      if (kind === "main_thread") {
        targetFpsRef.current = 8;
      }
    };

    const handleProviderError = (err: {
      code: string;
      message: string;
      recoverable: boolean;
    }) => {
      if (cancelled) return;
      setError(err);
      setStatus("error");
      onProviderErrorRef.current?.(err);
    };

    const handleObservation = (payload: PoseResultPayload) => {
      if (cancelled || payload.generationId !== generationRef.current) return;
      const stats = statsRef.current;
      stats.framesProcessed += 1;
      if (payload.landmarks) stats.framesWithPose += 1;
      stats.inferenceTimes.push(payload.inferenceMs);
      if (stats.inferenceTimes.length > 120) stats.inferenceTimes.shift();

      // Adaptive inference FPS reduction when inference approaches the frame budget.
      const interval = 1000 / targetFpsRef.current;
      const recent = stats.inferenceTimes.slice(-8);
      const recentMean =
        recent.reduce((sum, v) => sum + v, 0) / Math.max(1, recent.length);
      if (recent.length >= 6 && recentMean > interval * 0.8) {
        targetFpsRef.current = Math.max(MIN_TARGET_FPS, targetFpsRef.current - 2);
      }

      usePoseFrameStore.getState().setFrame({
        landmarks: payload.landmarks,
        width: payload.width,
        height: payload.height,
        frameId: payload.frameId,
      });

      onObservationRef.current({
        timestampMs: payload.timestampMs,
        generationId: payload.generationId,
        frameId: payload.frameId,
        landmarks: payload.landmarks,
        width: payload.width,
        height: payload.height,
      });

      const now = performance.now();
      if (now - lastInferenceAtRef.current > 500) {
        lastInferenceAtRef.current = now;
        const elapsed = Math.max(1, now - stats.startedAt);
        const sorted = [...stats.inferenceTimes].sort((a, b) => a - b);
        const mean =
          sorted.reduce((sum, v) => sum + v, 0) / Math.max(1, sorted.length);
        setMetrics({
          inferenceFps:
            Math.round((stats.framesProcessed / elapsed) * 1000 * 10) / 10,
          meanInferenceMs: Math.round(mean * 100) / 100,
          p95InferenceMs: Math.round(percentile(sorted, 95) * 100) / 100,
          droppedFrames: stats.droppedFrames,
          framesProcessed: stats.framesProcessed,
          trackingCoverage:
            stats.framesProcessed > 0
              ? Math.round((stats.framesWithPose / stats.framesProcessed) * 100) / 100
              : 0,
          targetFps: targetFpsRef.current,
        });
      }
    };

    const callbacks = {
      onLandmarks: handleObservation,
      onMetrics: (m: PoseMetricsPayload) => {
        // Worker periodic metrics are supplementary; client-side metrics drive the UI.
        void m;
      },
      onError: handleProviderError,
      onDroppedFrame: () => {
        statsRef.current.droppedFrames += 1;
      },
    };

    async function initialize(): Promise<void> {
      if (!active || paused) {
        setStatus("idle");
        return;
      }
      setStatus("initializing");
      setError(null);
      resetStats();
      usePoseFrameStore.getState().clear();

      const tryWorker =
        typeof Worker !== "undefined" &&
        typeof createImageBitmap !== "undefined";

      let provider: PoseProvider | null = null;
      let readyInfo: PoseProviderReady | null = null;
      let kind: "worker" | "main_thread" = "main_thread";

      if (tryWorker) {
        const workerProvider = new PoseWorkerClient(callbacks);
        try {
          readyInfo = await workerProvider.init(generationRef.current);
          provider = workerProvider;
          kind = "worker";
        } catch {
          workerProvider.dispose();
          if (cancelled) return;
        }
      }

      if (!provider && !cancelled) {
        // Fallback to throttled main-thread CPU/WASM.
        const mainProvider = new PoseMainThreadProvider(callbacks);
        try {
          readyInfo = await mainProvider.init(generationRef.current);
          provider = mainProvider;
          kind = "main_thread";
        } catch {
          mainProvider.dispose();
          if (!cancelled) {
            setStatus("error");
          }
          return;
        }
      }

      if (cancelled || !provider || !readyInfo) {
        provider?.dispose();
        return;
      }

      providerRef.current = provider;
      handleReady(readyInfo, kind);
      startScheduling(provider, () => cancelled);
    }

    async function captureFrame(video: HTMLVideoElement): Promise<ImageBitmap | null> {
      if (typeof createImageBitmap === "function") {
        try {
          return await createImageBitmap(video);
        } catch {
          // fall through to canvas capture
        }
      }
      try {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (typeof OffscreenCanvas !== "undefined") {
          const off = new OffscreenCanvas(canvas.width, canvas.height);
          const octx = off.getContext("2d");
          if (octx) {
            octx.drawImage(canvas, 0, 0);
            if (typeof off.transferToImageBitmap === "function") {
              return off.transferToImageBitmap() as unknown as ImageBitmap;
            }
          }
        }
        if (typeof createImageBitmap === "function") {
          return await createImageBitmap(canvas);
        }
      } catch {
        // ignore capture failure
      }
      return null;
    }

    async function maybeSend(
      provider: PoseProvider,
      isCancelled: () => boolean,
    ): Promise<void> {
      const video = videoRef.current;
      if (!video) return;
      if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;
      const now = performance.now();
      const interval = 1000 / targetFpsRef.current;
      if (now - lastSentAtRef.current < interval) return;
      lastSentAtRef.current = now;

      const width = video.videoWidth;
      const height = video.videoHeight;
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await captureFrame(video);
      } catch {
        bitmap = null;
      }
      if (!bitmap) return;
      if (isCancelled() || !providerRef.current) {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
        return;
      }
      const ts = Math.max(lastSentTimestampRef.current + 1, Math.round(performance.now()));
      lastSentTimestampRef.current = ts;
      frameIdRef.current += 1;
      provider.sendFrame(
        bitmap,
        ts,
        frameIdRef.current,
        width,
        height,
        generationRef.current,
      );
    }

    function startScheduling(provider: PoseProvider, isCancelled: () => boolean): void {
      const video = videoRef.current;
      if (!video) return;
      runningRef.current = true;
      let rvfcHandle: number | null = null;
      let rafHandle: number | null = null;
      let stopped = false;

      const scheduleVideoCallback = () => {
        const sched = video as unknown as ScheduledVideoFrame;
        if (typeof sched.requestVideoFrameCallback === "function") {
          rvfcHandle = sched.requestVideoFrameCallback((_now, metadata) => {
            if (stopped || isCancelled()) return;
            if (!mediaFrameRef.current.has || metadata.mediaTime !== mediaFrameRef.current.time) {
              mediaFrameRef.current = { time: metadata.mediaTime, has: true };
              void maybeSend(provider, isCancelled);
            }
            scheduleVideoCallback();
          });
        } else {
          const loop = () => {
            if (stopped || isCancelled()) return;
            const currentTime = video.currentTime;
            if (!mediaFrameRef.current.has || currentTime !== mediaFrameRef.current.time) {
              mediaFrameRef.current = { time: currentTime, has: true };
              void maybeSend(provider, isCancelled);
            }
            rafHandle = requestAnimationFrame(loop);
          };
          rafHandle = requestAnimationFrame(loop);
        }
      };
      scheduleVideoCallback();

      cleanupRef.current = () => {
        stopped = true;
        runningRef.current = false;
        const sched = video as unknown as ScheduledVideoFrame;
        if (rvfcHandle !== null && typeof sched.cancelVideoFrameCallback === "function") {
          try {
            sched.cancelVideoFrameCallback(rvfcHandle);
          } catch {
            // ignore
          }
        }
        if (rafHandle !== null) cancelAnimationFrame(rafHandle);
      };
    }

    void initialize();

    return () => {
      cancelled = true;
      cleanupRef.current?.();
      cleanupRef.current = null;
      runningRef.current = false;
      const provider = providerRef.current;
      providerRef.current = null;
      provider?.dispose();
      usePoseFrameStore.getState().clear();
      setStatus("idle");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, paused, videoRef]);

  return {
    status,
    error,
    delegate,
    modelVersion,
    providerKind,
    metrics,
  };
}
