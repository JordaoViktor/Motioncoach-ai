"use client";

import { useEffect, useState } from "react";

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
};

export function useWakeLock(active: boolean): { supported: boolean } {
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const supportedNow = "wakeLock" in navigator && !!(navigator as NavigatorWithWakeLock).wakeLock;
    setSupported(supportedNow);
    if (!active || !supportedNow) return;

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = async () => {
      if (document.hidden || cancelled) return;
      try {
        const nav = navigator as NavigatorWithWakeLock;
        sentinel = (await nav.wakeLock?.request("screen")) ?? null;
        if (sentinel?.addEventListener) {
          sentinel.addEventListener("release", () => {
            sentinel = null;
          });
        }
      } catch {
        // Permission denied or unsupported; UI shows fallback hint.
        setSupported(false);
      }
    };

    const onVisibility = () => {
      if (!document.hidden && !sentinel && !cancelled) {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (sentinel) {
        sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [active]);

  return { supported };
}
