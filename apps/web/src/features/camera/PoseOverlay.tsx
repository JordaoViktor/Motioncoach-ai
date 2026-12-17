"use client";

import { useEffect, useRef, type RefObject } from "react";
import { LANDMARK } from "@motioncoach/motion-engine";
import { usePoseFrameStore } from "./poseStore";

const LIMB_CONNECTIONS: Array<[number, number]> = [
  [LANDMARK.leftShoulder, LANDMARK.rightShoulder],
  [LANDMARK.leftHip, LANDMARK.rightHip],
  [LANDMARK.leftShoulder, LANDMARK.leftElbow],
  [LANDMARK.leftElbow, LANDMARK.leftWrist],
  [LANDMARK.rightShoulder, LANDMARK.rightElbow],
  [LANDMARK.rightElbow, LANDMARK.rightWrist],
  [LANDMARK.leftShoulder, LANDMARK.leftHip],
  [LANDMARK.rightShoulder, LANDMARK.rightHip],
  [LANDMARK.leftHip, LANDMARK.leftKnee],
  [LANDMARK.leftKnee, LANDMARK.leftAnkle],
  [LANDMARK.rightHip, LANDMARK.rightKnee],
  [LANDMARK.rightKnee, LANDMARK.rightAnkle],
  [LANDMARK.leftWrist, LANDMARK.leftIndex],
  [LANDMARK.rightWrist, LANDMARK.rightIndex],
  [LANDMARK.leftAnkle, LANDMARK.leftFootIndex],
  [LANDMARK.rightAnkle, LANDMARK.rightFootIndex],
];

export interface PoseOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  mirrored: boolean;
}

export function PoseOverlay({ videoRef, mirrored }: PoseOverlayProps) {
  const landmarks = usePoseFrameStore((s) => s.landmarks);
  const sourceWidth = usePoseFrameStore((s) => s.width);
  const sourceHeight = usePoseFrameStore((s) => s.height);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastDrawRef = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const container = canvas.parentElement;
      const video = videoRef.current;
      if (!container) return;
      const cssWidth = container.clientWidth;
      const cssHeight = container.clientHeight;
      if (cssWidth === 0 || cssHeight === 0) return;
      const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
      const targetWidth = Math.round(cssWidth * dpr);
      const targetHeight = Math.round(cssHeight * dpr);
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!landmarks || landmarks.length !== 33) return;

      const vw = video?.videoWidth || sourceWidth || 640;
      const vh = video?.videoHeight || sourceHeight || 480;
      if (vw <= 0 || vh <= 0) return;
      // object-fit: contain mapping from normalized video space to overlay CSS space.
      const scale = Math.min(cssWidth / vw, cssHeight / vh);
      const displayW = vw * scale;
      const displayH = vh * scale;
      const offsetX = (cssWidth - displayW) / 2;
      const offsetY = (cssHeight - displayH) / 2;

      const toCanvas = (lm: { x: number; y: number }): { x: number; y: number } => {
        const nx = mirrored ? 1 - lm.x : lm.x;
        return {
          x: (offsetX + nx * displayW) * dpr,
          y: (offsetY + lm.y * displayH) * dpr,
        };
      };

      ctx.lineWidth = Math.max(2, 3 * dpr);
      ctx.lineCap = "round";
      for (const [aId, bId] of LIMB_CONNECTIONS) {
        const a = landmarks[aId];
        const b = landmarks[bId];
        if (!a || !b) continue;
        const visA = a.visibility ?? 1;
        const visB = b.visibility ?? 1;
        if (visA < 0.3 || visB < 0.3) continue;
        const pa = toCanvas(a);
        const pb = toCanvas(b);
        ctx.strokeStyle = "rgba(34, 211, 238, 0.9)";
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      for (let i = 0; i < landmarks.length; i += 1) {
        const lm = landmarks[i];
        if (!lm) continue;
        const vis = lm.visibility ?? 1;
        if (vis < 0.3) continue;
        const p = toCanvas(lm);
        ctx.fillStyle = vis >= 0.6 ? "#fb923c" : "rgba(251, 146, 60, 0.55)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(2.5, 4 * dpr), 0, Math.PI * 2);
        ctx.fill();
      }
    };
    lastDrawRef.current = draw;
    draw();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && canvas.parentElement) {
      observer = new ResizeObserver(() => lastDrawRef.current());
      observer.observe(canvas.parentElement);
    }
    return () => observer?.disconnect();
  }, [landmarks, sourceWidth, sourceHeight, mirrored, videoRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="pose-overlay"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
