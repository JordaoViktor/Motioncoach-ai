# ADR 0006 — React Native exploration

## Status
Deferred / not started. Exploration recorded; PWA remains the delivered client.

## Context
The spec lists native React Native exploration as optional Phase 3 work. The current
delivery shares a pure TypeScript motion engine, Zod contracts and feature modules
inside a Next.js PWA. Native offers stronger background/wake-lock guarantees,
first-party camera APIs and store distribution, but doubles platform surface and
requires native pose bindings and app-store release cycles.

## Analysis

- **Reusable without change**: `packages/motion-engine` (pure TS, no DOM), 
  `packages/contracts` (Zod/OpenAPI types), API and offline sync semantics, 
  calibration/exercise rules and analytics calculations.
- **Needs RN-specific implementations**: camera capture and lifecycle
  (`react-native-vision-camera` or `expo-camera`), frame → landmark inference
  (MediaPipe Tasks native/React Native wrapper, TensorFlow Lite, or a platform
  bridge), canvas-equivalent overlay (Skia/Reanimated), speech
  (`react-native-tts`), wake lock (`expo-keep-awake`), storage (SQLite/MMKV instead
  of IndexedDB), service-worker-free asset caching, install/distribution and
  permissions flows.
- **Risks**: native pose model licensing/binary size, device performance variance,
  background camera still restricted by OS, duplicated UI, and the need to
  re-validate counting on physical devices. No native benchmark exists today.
- **Decision**: keep the PWA as source of truth until a concrete product need
  (background tracking, deep OS integration, or performance) justifies the cost.
  If pursued, extract a headless `motioncoach-core` package (motion engine +
  contracts + sync client) and build a thin RN host around it; keep the backend and
  privacy rules unchanged (no frame uploads, no raw landmark storage).

## Consequences
- No native code is added now; no claim of native support.
- The pure packages already avoid React/DOM so extraction remains low-risk.
- Re-evaluate after real-device PWA benchmarks are collected.
