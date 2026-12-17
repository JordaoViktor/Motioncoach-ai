# ADR 0001 — Client-side pose inference

## Status
Accepted.

## Context
The app must work on phones without sending camera footage to a server, without paid
inference APIs, and offline after first asset cache. Server GPU/LLM APIs are out of
scope for the MVP.

## Decision
Run MediaPipe Tasks Vision Pose Landmarker (Lite, pinned 0.10.35 with self-hosted
WASM and checksum-verified model) inside a Web Worker on the device. Main thread
captures bounded frames, prefers `requestVideoFrameCallback`, sends transferable
`ImageBitmap`s, and enforces one in-flight frame plus one latest pending frame. A
throttled main-thread CPU/WASM provider is the fallback; manual mode is always
available. Only structured landmark arrays return to the UI; frames never cross the
API boundary or enter IndexedDB, logs or telemetry.

## Consequences
- Privacy by default and no per-inference cost.
- Inference performance depends on device browser/WASM/CPU; we measure and report
  actual metrics rather than inventing benchmarks.
- Security policy must allow worker/WASM (`worker-src 'self' blob:`,
  `wasm-unsafe-eval`).
- Model asset license must be tracked separately from the application license.
