"use client";

import { create } from "zustand";
import { MODEL_ASSET_URLS, MODEL_PATH } from "@/features/camera/constants";

const CACHE_VERSION = "v1";
const SHELL_CACHE = `motioncoach-shell-${CACHE_VERSION}`;
const MODEL_CACHE = `motioncoach-models-${CACHE_VERSION}`;

export const REQUIRED_OFFLINE_URLS = [
  "/",
  "/manifest.webmanifest",
  MODEL_PATH,
  "/wasm/vision_wasm_internal.js",
  "/wasm/vision_wasm_internal.wasm",
];

export const ALL_CACHE_URLS = [
  "/",
  "/workouts",
  "/history",
  "/settings",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-192.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
  ...MODEL_ASSET_URLS,
];

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface PwaState {
  initialized: boolean;
  registered: boolean;
  registrationError: string | null;
  offlineReady: boolean;
  missing: string[];
  checking: boolean;
  preparing: boolean;
  canInstall: boolean;
  installEvent: BeforeInstallPromptEvent | null;
  isStandalone: boolean;
  isIos: boolean;
  initPwa: () => Promise<void>;
  checkOffline: () => Promise<void>;
  prepareOffline: () => Promise<boolean>;
  promptInstall: () => Promise<void>;
}

let initStarted = false;

function detectIos(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const isIosDevice = /iphone|ipad|ipod/i.test(ua);
  if (!isIosDevice) return false;
  return !detectStandalone();
}

function detectStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const media = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return media || iosStandalone;
}

async function computeMissing(): Promise<string[]> {
  if (typeof caches === "undefined") return REQUIRED_OFFLINE_URLS;
  const missing: string[] = [];
  for (const url of REQUIRED_OFFLINE_URLS) {
    try {
      const match = await caches.match(url);
      if (!match) missing.push(url);
    } catch {
      missing.push(url);
    }
  }
  return missing;
}

export const usePwaStore = create<PwaState>((set, get) => ({
  initialized: false,
  registered: false,
  registrationError: null,
  offlineReady: false,
  missing: REQUIRED_OFFLINE_URLS,
  checking: false,
  preparing: false,
  canInstall: false,
  installEvent: null,
  isStandalone: false,
  isIos: false,

  initPwa: async () => {
    if (initStarted) return;
    initStarted = true;
    set({ initialized: true, isStandalone: detectStandalone(), isIos: detectIos() });

    if (typeof window !== "undefined") {
      window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        set({ canInstall: true, installEvent: event as BeforeInstallPromptEvent });
      });
      window.addEventListener("appinstalled", () => {
        set({ canInstall: false, installEvent: null, isStandalone: true });
      });
    }

    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        set({ registered: true });
        void navigator.serviceWorker.ready.then(() => {
          void get().checkOffline();
        });
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          installing?.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              installing.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });
      } catch (error) {
        set({
          registered: false,
          registrationError: error instanceof Error ? error.message : "Service worker failed",
        });
      }
    }
    await get().checkOffline();
  },

  checkOffline: async () => {
    set({ checking: true });
    const missing = await computeMissing();
    set({ missing, offlineReady: missing.length === 0, checking: false });
  },

  prepareOffline: async () => {
    set({ preparing: true });
    try {
      if (typeof caches === "undefined") return false;
      for (const url of ALL_CACHE_URLS) {
        const existing = await caches.match(url);
        if (existing) continue;
        try {
          const response = await fetch(url, { cache: "reload" });
          if (!response.ok) continue;
          const cacheName =
            url.startsWith("/models/") || url.startsWith("/wasm/") ? MODEL_CACHE : SHELL_CACHE;
          const cache = await caches.open(cacheName);
          await cache.put(url, response.clone());
        } catch {
          // Individual asset failures are reflected in readiness check below.
        }
      }
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.ready;
        registration.active?.postMessage({ type: "WARM_CACHE", urls: ALL_CACHE_URLS });
      }
    } finally {
      const missing = await computeMissing();
      set({ missing, offlineReady: missing.length === 0, preparing: false });
    }
    return get().offlineReady;
  },

  promptInstall: async () => {
    const event = get().installEvent;
    if (!event) return;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === "accepted") {
        set({ canInstall: false, installEvent: null });
      }
    } catch {
      // ignore
    }
  },
}));
