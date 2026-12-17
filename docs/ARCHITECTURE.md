# MotionCoach AI — Architecture

## Overview

MotionCoach AI is a standalone, offline-first, mobile-first PWA that uses on-device
MediaPipe Pose Landmarker (Lite, WASM/CPU) to count repetitions for four validated
exercises (biceps curl, bodyweight squat, push-up, lateral raise). A FastAPI +
PostgreSQL backend persists only confirmed aggregates and plans.

```mermaid
flowchart TD
  A[Phone camera] --> B[Video preview + bounded frame capture]
  B --> C[MediaPipe worker on phone]
  C --> D[Landmark quality + motion engine]
  D --> E[Overlay + rep counter + speech]
  E --> F[User confirmation and manual load]
  F --> G[IndexedDB local history and outbox]
  G -->|Confirmed summaries only| H[FastAPI]
  H --> I[PostgreSQL]
  H --> J[Optional integration adapter / dry-run]
  J --> K[Existing Personal Trainer workflow]
```

## Boundaries

- **Web (`apps/web`)**: Next.js App Router, React, TypeScript strict, Tailwind,
  Lucide, shadcn-style accessible primitives. Feature modules:
  `features/camera/`, `features/workout/` (session UI in `app/session/[id]`),
  `features/history/`, `features/settings/`, `features/pwa/`, `lib/offline/`,
  `lib/api/`, `lib/i18n/`, `workers/pose.worker.ts`.
- **Pure motion engine (`packages/motion-engine`)**: no DOM, React, network or
  database. Geometry, timestamp-aware smoothing, exercise configs, full-cycle state
  machine, calibration, synthetic landmark generator.
- **Contracts (`packages/contracts`)**: Zod schemas and generated OpenAPI types
  (`openapi.json`, `src/api-generated.ts`).
- **API (`apps/api`)**: FastAPI async, SQLAlchemy 2 async, Psycopg 3, Pydantic v2,
  Alembic migrations. Layered as `core/` (config, db, auth, middleware, errors),
  `domain/` (models, schemas), `services/` (sync, workouts, seed),
  `integrations/` (base, mock, webhook, service), `api/v1/` routes.
- **Assets**: self-hosted model and WASM in `apps/web/public/models` and
  `apps/web/public/wasm`, fetched by `tools/setup-assets.mjs` with a pinned SHA-256.
- **Tooling**: `tools/pose-eval/` optional local Python evaluation, `fixtures/`
  deterministic synthetic landmarks, `docs/` ADRs and reports.

## Live pipeline

1. Camera access is requested only on explicit user action (`getUserMedia`, video
   only, `audio:false`, `playsInline`, muted). Camera tracks are stopped on finish,
   route exit, camera switch, explicit stop and when the page becomes hidden.
2. Main thread captures bounded frames (bounded pipeline: at most one in-flight
   frame plus one latest pending frame; stale pending frames are dropped/closed).
   Inference starts at 12 inference FPS (target 6–15) and adapts down if inference
   time approaches the frame budget. `requestVideoFrameCallback` is preferred with
   `requestAnimationFrame` fallback; duplicate media frames are skipped.
3. A dedicated Web Worker runs MediaPipe Pose Landmarker in `VIDEO` mode
   (`numPoses=1`, Lite model, CPU/WASM delegate by default). Falls back to a
   throttled main-thread CPU/WASM provider if Workers are unavailable/fail, or to
   manual mode if the model cannot load.
4. Only structured, validated 33-landmark arrays and metadata cross the worker
   boundary. A versioned message contract carries `generationId`, `frameId` and
   monotonic timestamps so late/stale results cannot affect a new set.
5. The pure motion engine smooths angles with timestamp-aware EMA (τ=100ms) and a
   median pre-filter, applies visibility/frame gating, runs the full-cycle state
   machine per side, and emits unique rep/target/tracking events.
6. The session UI shows the video, optional mirrored preview, canvas skeleton
   overlay in constant `object-fit: contain` coordinates, large rep count, tracking
   status (icon + text), estimated angle/tempo, optional speech and diagnostics.
   No "perfect form" score, medical claim or automatic load inference is produced.
7. After a set the user reviews the camera-detected count, edits confirmed reps,
   optionally enters load (kg, per-dumbbell/total/bodyweight), RPE and notes. Saving
   atomically writes a confirmed set and an outbox operation in one IndexedDB
   transaction. Rest timer uses deadline timestamps.

## Backend and sync

- All records are scoped by user. The API stores only aggregates (no frames,
  landmarks or recordings).
- `POST /api/v1/sync` processes bounded batches of explicit operations:
  `session.upsert`, `set.upsert`, `session.delete`. Each operation has an
  `operation_id`; `sync_operations` stores the request hash and prior response.
  Same key/same body returns the prior result (duplicate); same key/different body
  is a conflict. Per-operation savepoints keep unrelated operations intact.
- Optimistic revisions: sets upsert with a higher revision updates, equal/lower
  surfaces a conflict; sessions require a strictly higher revision and surface
  conflicts instead of overwriting.
- Deletions are tombstones (`deleted_at`, `status=abandoned`) with cascading
  soft-delete of sets and a `session.delete` sync operation.
- Foreground sync runs on app start, connectivity change, after set save and on
  explicit retry; exponential backoff with jitter, max retry budget (8 attempts),
  `Retry-After` honored; failed records remain visible and exportable.
- Integration handoff is disabled by default; dry-run preview returns zero external
  writes. See ADR 0004.

## Privacy and security

- Default single-user local demo binds to `127.0.0.1` for API/web dev; no
  credentials are required for local demo mode.
- Production requires `APP_ENV=production` with `AUTH_MODE=bearer` and configured
  server-side `AUTH_TOKENS` (local_demo rejected in production). This bearer-token
  layer is an MVP safeguard, not a final OIDC/session implementation; see
  `docs/IMPLEMENTATION_STATUS.md` and `docs/PRIVACY.md`.
- Same-origin Next.js rewrite proxies `/api` to FastAPI; CSP allows self, blob/WASM
  worker only as needed; `Permissions-Policy: camera=(self), microphone=()`;
  no third-party analytics, CDNs or video uploads.
- Structured request logs contain method, path, status, duration and request id
  only — never bodies, workout payloads or camera data.
- Optional `/metrics` (disabled by default, aggregate only) exposes service timings,
  errors, in-flight requests, uptime and integration outbox backlog; no user labels,
  no pose data.
