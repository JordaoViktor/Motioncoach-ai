/* MotionCoach AI service worker: versioned app-shell + model caches.
 * Never caches /api responses or any camera frame (frames never touch network anyway).
 */
const VERSION = "v1";
const SHELL_CACHE = `motioncoach-shell-${VERSION}`;
const RUNTIME_CACHE = `motioncoach-runtime-${VERSION}`;
const MODEL_CACHE = `motioncoach-models-${VERSION}`;

const CORE_ASSETS = [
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
];

const MODEL_ASSETS = [
  "/models/pose_landmarker_lite.task",
  "/wasm/vision_wasm_internal.js",
  "/wasm/vision_wasm_internal.wasm",
  "/wasm/vision_wasm_nosimd_internal.js",
  "/wasm/vision_wasm_nosimd_internal.wasm",
  "/wasm/vision_wasm_module_internal.js",
  "/wasm/vision_wasm_module_internal.wasm",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      // Cache core routes; tolerate failures for routes that redirect.
      await Promise.allSettled(CORE_ASSETS.map((url) => shell.add(new Request(url, { cache: "reload" }))));
      const model = await caches.open(MODEL_CACHE);
      await Promise.allSettled(MODEL_ASSETS.map((url) => model.add(new Request(url, { cache: "reload" }))));
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, RUNTIME_CACHE, MODEL_CACHE]);
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("motioncoach-") && !keep.has(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "WARM_CACHE") {
    event.waitUntil(
      (async () => {
        const urls = Array.isArray(data.urls) ? data.urls : [...CORE_ASSETS, ...MODEL_ASSETS];
        const shell = await caches.open(SHELL_CACHE);
        const model = await caches.open(MODEL_CACHE);
        await Promise.allSettled(
          urls.map(async (url) => {
            const target = url.startsWith("/models/") || url.startsWith("/wasm/") ? model : shell;
            const existing = await target.match(url);
            if (!existing) {
              const response = await fetch(url, { cache: "reload" });
              if (response.ok) await target.put(url, response.clone());
            }
          }),
        );
      })(),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache authenticated API traffic.
  if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return;

  if (url.pathname.startsWith("/models/") || url.pathname.startsWith("/wasm/")) {
    event.respondWith(cacheFirst(request, MODEL_CACHE));
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request, RUNTIME_CACHE));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  event.respondWith(cacheFirst(request, RUNTIME_CACHE));
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const fallback = await caches.match(request);
    if (fallback) return fallback;
    throw error;
  }
}

async function networkFirstNavigation(request) {
  const shell = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      shell.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    const cached = (await shell.match(request)) || (await caches.match(request));
    if (cached) return cached;
    const root = await shell.match("/");
    if (root) return root;
    return new Response(
      "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>MotionCoach AI</title><body><main><h1>MotionCoach AI</h1><p>Sem conexão e app shell não está em cache. Conecte-se uma vez para preparar o uso offline.</p></main></body></html>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }
}
