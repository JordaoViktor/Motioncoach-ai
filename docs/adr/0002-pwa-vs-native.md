# ADR 0002 — PWA vs native

## Status
Accepted for MVP; native exploration deferred to Phase 3.

## Context
Primary target is iPhone/Android camera use with offline persistence, installability
and fast iteration. Native apps offer stronger background/wake-lock guarantees but
increase delivery and store overhead.

## Decision
Deliver an installable offline-first PWA (Next.js App Router, manifest with
192/512 + maskable icons, standalone display, versioned service worker caching
app shell and model/WASM, IndexedDB history). Document iOS Add to Home Screen steps
and the secure-context requirement for camera (trusted HTTPS on LAN or localhost on
the same device).

## Consequences
- Camera requires a secure context; a phone opening `http://192.168.x.x:3000` is
  not a secure context. Documented trusted local HTTPS via mkcert/Caddy.
- Background camera/speech while the phone is locked is not promised; visibility
  changes stop camera tracks and require user action to resume.
- Screen Wake Lock is feature-detected and only acquired during an active set.
- iOS/Android installed PWA behavior must be verified on physical devices with the
  checklist in `docs/DEVICE_TEST_CHECKLIST.md`.
