"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type CameraErrorCode =
  | "insecure"
  | "denied"
  | "missing"
  | "in_use"
  | "constraints"
  | "unsupported"
  | "unknown"
  | null;

export type CameraFacing = "user" | "environment";

export function mapCameraError(error: unknown): CameraErrorCode {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "PermissionDeniedError":
      case "SecurityError":
        return "denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "missing";
      case "NotReadableError":
      case "TrackStartError":
      case "AbortError":
        return "in_use";
      case "OverconstrainedError":
      case "ConstraintNotSatisfiedError":
        return "constraints";
      case "TypeError":
        return "constraints";
      default:
        return "unknown";
    }
  }
  if (error && typeof error === "object" && "name" in error) {
    const name = String((error as { name: unknown }).name);
    if (name === "NotAllowedError" || name === "SecurityError") return "denied";
    if (name === "NotFoundError") return "missing";
    if (name === "NotReadableError") return "in_use";
    if (name === "OverconstrainedError") return "constraints";
  }
  return "unknown";
}

export function isCameraEnvironmentSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    return false;
  }
  if (typeof window.isSecureContext === "boolean" && !window.isSecureContext) {
    return false;
  }
  // Extra protection for insecure LAN origins where isSecureContext might be polyfilled.
  const { protocol, hostname } = window.location;
  const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  if (protocol === "http:" && !isLocalhost) return false;
  return true;
}

export interface UseCameraResult {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  starting: boolean;
  interrupted: boolean;
  facing: CameraFacing;
  error: CameraErrorCode;
  devices: MediaDeviceInfo[];
  start: (facingOverride?: CameraFacing) => Promise<boolean>;
  stop: () => void;
  switchCamera: () => Promise<boolean>;
  reattach: () => void;
}

export function useCamera(initialFacing: CameraFacing = "user"): UseCameraResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeRef = useRef(false);
  const [facing, setFacing] = useState<CameraFacing>(initialFacing);
  const facingRef = useRef<CameraFacing>(initialFacing);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [error, setError] = useState<CameraErrorCode>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);

  const stopInternal = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    streamRef.current = null;
    const video = videoRef.current;
    if (video) {
      try {
        video.srcObject = null;
      } catch {
        // ignore
      }
    }
    activeRef.current = false;
    setActive(false);
    setStarting(false);
  }, []);

  const stop = useCallback(() => {
    setInterrupted(false);
    stopInternal();
  }, [stopInternal]);

  const reattach = useCallback(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => {});
  }, []);

  const start = useCallback(
    async (facingOverride?: CameraFacing): Promise<boolean> => {
      const chosen = facingOverride ?? facingRef.current;
      facingRef.current = chosen;
      setFacing(chosen);
      setError(null);
      setInterrupted(false);

      if (!isCameraEnvironmentSupported()) {
        setError(
          typeof navigator !== "undefined" && navigator.mediaDevices
            ? "insecure"
            : "unsupported",
        );
        return false;
      }

      setStarting(true);
      stopInternal();
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: chosen },
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 30 },
          },
        });
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.muted = true;
          video.playsInline = true;
          try {
            await video.play();
          } catch {
            // Autoplay can still settle; wait for metadata instead of failing hard.
            if (video.readyState < 1) {
              await new Promise<void>((resolve) => {
                const onLoaded = () => resolve();
                video.addEventListener("loadedmetadata", onLoaded, { once: true });
                setTimeout(resolve, 3000);
              });
            }
          }
        }
        for (const track of stream.getVideoTracks()) {
          track.addEventListener("ended", () => {
            if (streamRef.current === stream) {
              stopInternal();
              setInterrupted(true);
            }
          });
        }
        activeRef.current = true;
        setActive(true);
        setStarting(false);
        try {
          const list = await navigator.mediaDevices.enumerateDevices();
          setDevices(list.filter((d) => d.kind === "videoinput"));
        } catch {
          // enumerateDevices is optional after permission.
        }
        return true;
      } catch (err) {
        if (stream) {
          for (const track of stream.getTracks()) track.stop();
        }
        streamRef.current = null;
        activeRef.current = false;
        setActive(false);
        setStarting(false);
        setError(mapCameraError(err));
        return false;
      }
    },
    [stopInternal],
  );

  const switchCamera = useCallback(async (): Promise<boolean> => {
    const next: CameraFacing = facingRef.current === "user" ? "environment" : "user";
    facingRef.current = next;
    setFacing(next);
    return start(next);
  }, [start]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && activeRef.current) {
        stopInternal();
        setInterrupted(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", stopInternal);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", stopInternal);
      stopInternal();
    };
  }, [stopInternal]);

  return {
    videoRef,
    active,
    starting,
    interrupted,
    facing,
    error,
    devices,
    start,
    stop,
    switchCamera,
    reattach,
  };
}
