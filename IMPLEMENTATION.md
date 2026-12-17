# MotionCoach AI — Implementation Specification

> Instructions for Claude Code. Build a working, mobile-first, local-first exercise tracking PWA, not a mock dashboard. Implement incrementally, test each milestone, and document actual results. Do not provision paid services or modify existing Personal Trainer data without explicit authorization.

## 1. Product goal

MotionCoach AI is a standalone PWA that can later act as the camera-assisted module of Personal Trainer ABC. The user opens the app on an iPhone or Android phone, selects a workout and exercise, grants camera access, positions the phone, and performs a set. The app detects body landmarks, counts complete repetitions, displays a live skeleton and estimated joint angles, provides optional spoken feedback, and starts a rest timer. The user confirms or edits the count and manually enters weight before saving. Confirmed workout data can be handed to the existing Personal Trainer workflow.

Core principles: privacy by default; on-device inference; useful even with no external credentials; manual tracking always available; no medical or injury-prevention claims; no automatic writes to existing Notion or Google Sheets until mapping and ownership are approved.

## 2. Scope and release boundaries

MVP: installable PWA; demo ABC workout; editable workout plans; front/rear camera selection; live pose overlay; calibration; four exercise-specific counters (biceps curl, bodyweight squat, push-up, lateral raise); pause/resume; manual correction; rest timer; optional speech; persistent offline history; FastAPI synchronization; tests and documentation.

Phase 2: integration preview and opt-in Notion/Google Sheets handoff, configurable exercise rules, plank timer, tempo and range summaries, analytics and data export. Phase 3: Python-based offline video evaluation, additional exercises (bench press, pulldown, leg press, row) after validation, optional read-only MCP server and native React Native exploration. Automatic exercise recognition, Apple Watch, multiplayer tracking, training recommendations and injury assessment are not MVP requirements. Do not pretend unsupported exercises are supported.

## 3. Architecture and technology stack

| Area | Technology | Purpose |
| --- | --- | --- |
| Web | Next.js App Router, React, TypeScript strict | Mobile-first PWA |
| UI | Tailwind CSS, shadcn/ui, Lucide | Accessible workout interface |
| Pose | @mediapipe/tasks-vision, Pose Landmarker Lite | On-device 33 body landmarks |
| Capture | getUserMedia, HTMLVideoElement, Canvas | Live preview and overlay |
| Performance | Web Worker, ImageBitmap, requestVideoFrameCallback where available | Bounded inference pipeline |
| Motion | TypeScript pure functions, state machines | Angles, smoothing, counting |
| Feedback | Web Speech API, visual cues | Optional spoken counts |
| State | Zustand, TanStack Query, Zod | Runtime state, API cache, validation |
| Offline | IndexedDB (Dexie), service worker, web app manifest | Durable local sessions and offline UI |
| API | Python 3.12 or supported compatible version, FastAPI, Pydantic | History, plans, sync |
| Storage | PostgreSQL, SQLAlchemy 2, Psycopg 3, Alembic | Durable server history |
| Offline evaluation | MediaPipe Python, OpenCV, NumPy, SciPy (optional) | Reproducible evaluation; no live video uploads |
| Integrations | Notion API, Google Sheets API, httpx | Explicitly enabled adapters |
| Observability | Structured logs, optional Prometheus/Grafana | Service reliability without personal data |
| Testing | Vitest, Testing Library, Playwright, Pytest, Testcontainers | Unit, integration, E2E |
| Quality | ESLint, Prettier, Ruff, Mypy | Static checks |
| Delivery | Docker Compose, GitHub Actions, Makefile | Repeatable local development and CI |

Select mutually compatible stable versions at implementation time and commit pnpm and Python lockfiles; use uv for Python dependencies. Document licenses for code, models and demo data. Do not assume all model assets share the same license as the application. Prefer CPU/WASM as baseline; GPU delegate is an optional, measured optimization. No Redis, Celery, WebRTC, LLM API or server GPU is needed for the MVP.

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
  H --> J[Optional integration adapter]
  J --> K[Existing Personal Trainer workflow]
```

The live video never crosses the API boundary. The browser is responsible for inference and counting; Python manages persistence, integration, reports and optional local evaluation. Do not duplicate the live state machine on the server unless a shared versioned fixture suite proves parity.

## 4. Repository structure

```text
motioncoach-ai/
  apps/web/
    app/                       # routes, manifest, app shell
    src/features/workout/
    src/features/camera/
    src/features/history/
    src/lib/api/
    src/lib/offline/
    src/workers/pose.worker.ts
    public/models/             # pinned assets or fetched by setup script
    public/wasm/
    tests/
  apps/api/
    app/main.py
    app/core/
    app/domain/
    app/api/v1/
    app/services/
    app/repositories/
    app/integrations/
    alembic/
    tests/
  packages/motion-engine/      # pure TypeScript, exercise state machines
  packages/contracts/          # generated API types + schemas
  tools/pose-eval/              # optional Python offline tooling
  fixtures/                    # synthetic landmarks, consented test assets only
  infra/                       # compose, reverse proxy, optional monitoring
  docs/                        # ADRs, API, privacy, calibration, eval report
  .github/workflows/ci.yml
  compose.yaml
  Makefile
  .env.example
  README.md
  IMPLEMENTATION.md
```

Keep domain logic independent of React, browser APIs and databases. Use feature-based modules and typed boundaries. Avoid unnecessary microservices. Use dependency inversion for pose provider, storage, speech and integration adapters.

## 5. User experience and routes

Design a mobile-first dark/light interface, Portuguese (pt-BR) by default and English optional. Use large touch targets, strong contrast, dynamic type, visible keyboard focus, safe-area insets, reduced motion, no color-only statuses. Main navigation: Today, History, Settings.

- `/`: today's ABC plan, current exercise, start/resume workout, manual mode, demo indicator.
- `/workouts`: plan list/editor; exercise, planned sets, repetitions, rest duration, optional load target; reorder exercises.
- `/session/[id]`: exercise selection, instructions, camera permission, calibration, live counter, pause, finish set, rest, next set.
- `/history`: confirmed workouts, filters, actual vs planned reps, manually entered weight, charts, export and deletion.
- `/settings`: camera, speech, language, privacy, sync status, integration preview and sign-out when enabled.

Live screen: camera preview with optional overlay; exercise name; set index; large actual/target rep count; tracking status; optional angle/tempo; camera switch; pause/finish; no unverified 'perfect form' score. In landscape preserve controls; support portrait first. Keep video aspect ratio correct using object-fit contain or consistent coordinate transforms. Use front camera by default for convenient placement, rear camera optional. Display mirrored preview if selected but never mirror anatomical labels or counter semantics.

After set: show detected reps, editable confirmed reps, set duration, optional load in kg (explicit per-dumbbell vs total convention), perceived exertion optional, notes, save/discard. Clearly distinguish camera-derived, user-confirmed and manual values. Start rest timer on explicit set finish (or configurable target completion with user confirmation before persistence); allow skip/add 15 seconds. Do not auto-save or auto-increase weight.

## 6. PWA, camera permission and mobile lifecycle

Use an installable manifest with icons (192/512, maskable), start URL, standalone display and theme colors. Implement service worker with versioned app-shell and model caches; do not cache authenticated API responses in shared Cache Storage. Use explicit cache update behavior and allow refresh between workouts. Provide iOS Add to Home Screen instructions and install prompt where supported; installability differs across browsers. Offline readiness only after assets are cached successfully; show status and handle storage eviction gracefully.

Camera requires a secure context: HTTPS on the phone or localhost on that same device. A phone accessing `http://192.168.x.x:3000` is not localhost. For LAN testing, document trusted local HTTPS using mkcert or another properly trusted certificate; restrict to local network and explain certificate trust. A self-signed untrusted certificate is insufficient. Optional hosted HTTPS is separate and not automatically free. No public tunneling of private services by default.

Only call getUserMedia after a user action, request video only (audio false), use playsInline and muted video. Request ideal 640x480 or 720p, no mandatory device assumptions. Enumerate devices after permission when needed. Handle denied permission, missing camera, camera in use, insecure context, constraints failure and browser incompatibility. Show manual mode and retry button. Stop all tracks on finish, route exit, camera switch and explicit stop; pause/stop when hidden, require user action when resuming. Clean up worker, callbacks, bitmaps and speech queue. Feature-detect Screen Wake Lock; acquire only in an active session and release on exit; show fallback. Never promise background camera or speech on locked phones.

## 7. Pose provider and frame scheduling

Use MediaPipe Tasks Vision Pose Landmarker in VIDEO mode, numPoses=1, disable segmentation unless needed; start with Lite model. Self-host pinned WASM and model files (or fetch from verified URLs during setup with checksum validation). Do not load mutable CDN latest assets or send frames to third-party services. Track provider/model/version in session metadata. Confirm exact SDK signatures for the pinned package.

Initialize worker once per active camera session. Main thread sends transferable ImageBitmap where supported; worker calls detectForVideo with strictly increasing monotonic timestamp in milliseconds. Close bitmaps in finally. Allow at most one in-flight frame plus optionally latest pending frame, never accumulate a queue. Drop stale frames. Use feature detection for requestVideoFrameCallback and fallback to requestAnimationFrame, avoid processing the same video frame twice. Start at 10–15 inference FPS with adaptive reduction; preview may run independently at camera FPS. Measure inference time and dropped frames without logging images. If worker/GPU unsupported on target browser, fall back to throttled main-thread CPU/WASM or manual mode. Test actual iOS Safari and Android Chrome; desktop emulation is insufficient. Do not claim real-time performance without measurements.

Worker contract (versioned): init, frame, reset, dispose; ready, landmarks, error, metrics. Include session generation ID, frame ID and timestamp so late results cannot affect a new set. Return only structured landmark arrays and metadata to UI. Validate array lengths and finite coordinates. No pose frames in IndexedDB, API, console or telemetry by default.

## 8. Landmark geometry and tracking quality

MediaPipe outputs normalized image landmarks and estimated world landmarks. For 2D angles convert x/y into consistent pixel coordinates using actual source dimensions (not CSS viewport); use world coordinates only after validating reliability for selected exercise. Avoid mixing dimensions or measuring real-world distance from uncalibrated monocular data.

For A-B-C calculate angle at B with vectors A-B and C-B:

```ts
function jointAngle(a: Vec, b: Vec, c: Vec): number | null {
  const u = subtract(a, b), v = subtract(c, b);
  const denom = norm(u) * norm(v);
  if (!Number.isFinite(denom) || denom < 1e-8) return null;
  const cos = Math.max(-1, Math.min(1, dot(u, v) / denom));
  return Math.acos(cos) * 180 / Math.PI;
}
```

Implement visibility gating for all required landmarks (initial heuristic 0.6, adjustable), finite values, frame boundaries and stable subject framing. Do not equate visibility with probability of correct posture. If tracking confidence is insufficient or landmarks are missing, freeze counter, mark uncertainty and discard stale partial cycles after a configurable gap (initial 500 ms). Do not bridge long gaps or count on re-entry. Use timestamp-aware exponential smoothing (e.g. tau 100 ms), optional median filter and hysteresis; reset filters on session/camera changes. Include diagnostics toggle without persistent raw landmark logging. Use landmark IDs from official SDK, not magic numbers in UI.

Calibration: explain required camera view; preview body framing; ask user to demonstrate comfortable start and end positions; gather stable samples; derive individualized thresholds with min separation and defaults; allow skip with clearly labeled experimental defaults. Never ask users to push through pain or chase a prescribed angle. Reject poor calibration and offer manual mode. Use session-local calibration unless user chooses to persist settings. Track selected side explicitly; do not switch sides halfway through a rep.

## 9. Motion engine and state machines

Define a pure `update(state, observation, config) -> {state, events}` with monotonic timestamps; no DOM, network, or implicit wall clock. Exercise config includes id, version, required joints, camera view, feature extractor, start/end thresholds, hysteresis, dwell ms, min cycle duration, missing-frame timeout, side selection and counting policy.

State sequence: IDLE -> SEEK_START -> START_STABLE -> MOVING_TO_END -> END_STABLE -> RETURNING -> START_STABLE. Increment only after a validated full cycle returning to stable start; emit a unique rep event exactly once. Require start and end stable for roughly 120–200 ms and plausible minimum cycle duration (initial 400 ms), configurable; these are engineering heuristics, not exercise prescriptions. Handle reversals, pauses, duplicate timestamps, out-of-order frames, confidence loss, camera interruption and reset without false increments. A set starts at zero, separate state per set. Partial repetitions may be shown as informational only, not automatically counted. Target reached fires once; additional valid reps can be counted until user finishes. Manual edits do not mutate raw detector count. Use synthetic time in tests.

### Initial exercise definitions (illustrative thresholds, calibrate and validate)

| Exercise | View | Features | Start / end examples |
| --- | --- | --- | --- |
| Biceps curl | Side, one arm visible | Shoulder-elbow-wrist angle | extended >=150°, flexed <=65° |
| Bodyweight squat | Side, full body | Hip-knee-ankle angle; hip displacement sanity check | standing >=155°, flexed <=105° |
| Push-up | Side, full body | Shoulder-elbow-wrist; body landmark visibility | extended >=150°, lowered <=100° |
| Lateral raise | Front, shoulders and arms visible | Hip-shoulder-elbow angle per side | lowered <=25°, raised >=65° |

Thresholds are prototypes only, not targets for safe or correct technique. For curl select left/right arm or explicitly configure synchronized bilateral mode; one cycle counts one rep, not two. For lateral raise default to bilateral synchronized count: both arms meet calibrated start/end within a configurable time window, no duplicate counts. For unilateral mode select side. For squat and push-up use the visible side and contextual signals to reject clearly unrelated movement, not to judge safety. Provide user-adjustable range and manual fallback. No automatic injury detection, load inference or absolute form rating. Track tempo (phase durations) and observed min/max angle as estimates only, suppress when tracking quality is low. Plank phase 2: elapsed time while visibility and configured position conditions hold; report interruptions separately, not a medical form assessment.

## 10. Feedback and workout flow

State machine at session level: draft -> calibration -> ready -> active -> paused -> review -> resting -> ready/complete. Persist recoverable drafts locally; never auto-resume camera after app restart. Timer based on deadline timestamps, recalculate after visibility changes; no reliance on background setInterval. Keep elapsed active time separate from rest and paused time. Visual feedback always available. Speech synthesis optional, pt-BR voice if installed, fallback to default or silence; unlock using explicit user gesture where required. Say count/target completion, tracking lost, rest complete; debounce repeated warnings, cap speech queue and cancel on pause/exit. Do not require speech recognition or microphone. Optional vibration when available, not a required feature.

## 11. Offline persistence and synchronization

Use IndexedDB tables: plans, sessions, sets, outbox, settings, schemaVersion. Each entity has client UUID, revision, timestamps, state. Atomic transaction writes confirmed set and corresponding outbox operation. Offline sessions remain usable after model cache warm-up; show pending/synced/error states. Manual mode works even when model download unavailable. Use foreground sync on app start, connectivity change and explicit retry; background sync is optional and not assumed on iOS. Exponential backoff with jitter, maximum retry budget, honor Retry-After. Do not silently discard failed records. Export backup JSON/CSV and provide clear deletion flow (including unsynced data). Persist no camera frames. Use per-user local partition when accounts enabled; sign-out clears local sensitive data after warning about pending records.

Server deduplication: unique `(user_id, client_set_id)` and unique `(user_id, operation_id)`. Use idempotency key and request hash; same key/body returns previous result, same key/different body returns 409. Use transactional writes and optimistic revisions; conflicts surface for user choice, never silently overwrite confirmed reps. Deletions use tombstones until sync completes. Do not use client wall time as sole ordering authority. Store UTC timestamps and IANA timezone for workout date (default America/Sao_Paulo, configurable).

## 12. Backend API and data model

FastAPI async endpoints with SQLAlchemy AsyncSession, PostgreSQL and Alembic; Pydantic validation; generated OpenAPI TypeScript client. Scope queries by user. Run migrations as explicit setup step. Use health/readiness checks, DB connection pooling, bounded request sizes and timeouts. Return structured errors (code, message, requestId). Version API `/api/v1`.

Tables: users; exercise_definitions (version, config JSONB); workout_plans; plan_exercises (order, target sets/reps/rest); workout_sessions (client_id, plan snapshot, started_at, ended_at, timezone, status, revision); workout_sets (exercise snapshot, set index, detected_reps nullable, confirmed_reps, source, load_kg nullable, load_basis, duration_ms, quality_summary nullable, model_version nullable, rule_version, revision); sync_operations (key, hash, response, status); integration_outbox (destination, event_id, state, attempts, last_error, external_ref). Foreign keys, ownership constraints, nonnegative bounds, unique set IDs and indexes by user/date. Store only aggregates, not raw landmarks or recordings. Define deletion and retention behavior. Use decimal/numeric for loads or documented integer grams.

Endpoints:
- GET /healthz, GET /readyz
- GET /api/v1/exercises; GET/POST/PATCH /api/v1/plans
- GET/POST /api/v1/sessions; GET/PATCH /api/v1/sessions/{id}
- PUT /api/v1/sessions/{id}/sets/{client_set_id} (idempotent)
- POST /api/v1/sync (bounded batch of explicit operations, per-op results)
- GET /api/v1/history?cursor=...; GET /api/v1/export
- DELETE /api/v1/sessions/{id}
- GET /api/v1/integrations/status; POST /api/v1/integrations/preview; POST /api/v1/integrations/dispatch (phase 2, authorized and explicitly approved)

Example confirmed set payload:

```json
{
  "operation_id": "9b355594-52b2-454e-822b-cd19b9e18666",
  "client_set_id": "c0905c29-5214-4b80-9af4-5dc1e2aa9089",
  "exercise_id": "biceps-curl",
  "set_index": 2,
  "target_reps": 12,
  "detected_reps": 11,
  "confirmed_reps": 12,
  "source": "camera_corrected",
  "load_kg": 10,
  "load_basis": "per_dumbbell",
  "duration_ms": 34000,
  "model_version": "configured-pinned-model",
  "rule_version": "curl-v1",
  "revision": 0
}
```

Validate count and load bounds, enum values, session ownership, supported version and timestamps. Source enum: camera_confirmed, camera_corrected, manual. Never present detector confidence as medically validated accuracy. For manual sets detected_reps is null.

## 13. Personal Trainer ABC integration (opt-in, phase 2)

Existing workflow is described as a Notion daily checklist with Google Sheets historical records and a daily closure automation. Actual schemas, database/spreadsheet IDs, current field names and automation ownership are not verified in this specification. Do not guess or modify existing records. Keep a mock adapter and contract tests until user supplies mappings and authorizes writes.

Create a versioned `WorkoutCompleted` event with event_id, workout_date, timezone, workout_id, plan code (A/B/C), exercise stable IDs, confirmed sets/reps, manual weight and timestamps. Prefer a single handoff to the existing automation rather than writing directly to both systems. Default integration mode disabled; enable dry-run preview with explicit user confirmation, then one approved destination. Existing closure automation should remain the sole historical writer if that is how it operates. Never create a second scheduled closure job by default.

Define adapter interface: fetch_plan (optional read-only), preview(event), dispatch(event), reconcile(event). Implement fixture/mock adapter, generic webhook adapter with allowlisted configured HTTPS destination and signed payload; optionally Notion and Google Sheets adapters after mapping. Secrets server-side only. Map exercise IDs to existing names explicitly. Honor rate limits and Retry-After; bounded retries and dead-letter state. Use an external event ID column/property where approved; reconcile before replay after timeout or ambiguous result. Sheets append is not inherently idempotent: use stable ID lookup and serialized writer or prefer updating known row; ambiguous results require reconciliation, not blind append. Do not claim exactly-once across external APIs. Avoid logging workout details or integration credentials. Use RAW value input or safe escaping to prevent spreadsheet formula injection; CSV export also sanitize formula-leading user strings.

Integration contract tests: repeated event, timeout after external success, partial failure, missing mapping, invalid credentials, rate limits, disabled state, dry-run with zero external writes, timezone/date boundary, user rejection. Never use live Notion/Sheets in CI. Optional phase 3 MCP tools read-only: list_workouts, get_session, summarize_progress with authorization, no raw video and no write tools by default.

## 14. Privacy, security and accessibility

Default single-user local demo with no external connections. For actual deployment require authentication (e.g. a vetted OIDC provider or established session library), secure HttpOnly SameSite cookies, CSRF protection for state-changing cookie-authenticated calls, exact origin allowlist, TLS, server-side authorization. No hardcoded tokens or secret exposure through NEXT_PUBLIC variables. Local demo binds to localhost by default; for trusted LAN phone testing require authentication or a documented short-lived pairing flow and TLS, not an exposed unauthenticated backend. Use same-origin reverse proxy for web/API where feasible. Apply CSP compatible with worker/WASM only as narrowly needed, Permissions-Policy camera=(self), microphone=(), no third-party analytics or frame uploads. Rate limit API, validate input and use ORM parameterization. Dependency scanning and secret scanning in CI. No direct external API calls from browser with credentials.

Collect minimal data; no facial identification, biometric identity templates, camera recordings or raw pose streams. Explicit camera indicator and stop control. Explain estimated movement metrics, retention and sync behavior. Workout records may be sensitive; export/delete controls, avoid logging them, least privilege, protect backups. If deployed for other users, evaluate LGPD obligations, lawful basis and data subject rights before launch. Do not treat pose analysis as medical advice, professional coaching or a guarantee of correct execution. Support manual entry for users with different mobility and camera conditions.

## 15. Local development and deployment

Provide `make setup`, `make dev`, `make infra-up`, `make migrate`, `make seed`, `make test`, `make lint`, `make typecheck`, `make e2e`, `make doctor`, `make down`. Compose services: PostgreSQL, API, web or dev proxy; optional observability profile. Native development supported for Next.js and FastAPI. Use healthchecks, named DB volume, non-root images where feasible, multi-stage builds, pinned base versions and no secrets baked into images. Setup script fetches model assets with checksum and license notice; allow offline run after initial download. `.env.example`: DATABASE_URL, APP_ENV, APP_ORIGIN, AUTH_MODE, INTEGRATIONS_ENABLED=false, NOTION_TOKEN (empty), SHEETS credentials path (empty), MODEL_ASSET_VERSION, LOG_LEVEL. No real tokens. Use local TLS profile for phone testing with trusted cert setup; document iOS Safari certificate trust and Android differences. No cloud infrastructure or paid AI API is required for local use; hosted availability, domain and electricity may have costs.

Seed a clearly labeled DEMO ABC plan, not the user's actual workout; e.g. A curl/lateral raise, B push-up, C squat with editable target sets/reps. Never overwrite existing plan. Provide a demo fixture mode with prerecorded synthetic landmark sequences and no camera, clearly labeled in UI and excluded from real performance claims. Include demo screenshots only after UI actually works.

## 16. Testing strategy and evaluation

Vitest pure motion-engine tests for angles (0/90/180, degenerate vectors, NaN, aspect ratio), smoothing, noisy threshold oscillation, full/partial cycles, bilateral/unilateral semantics, low visibility, dropped/out-of-order frames, pauses, multiple sets, target completion once, stale session ID. Use timestamped synthetic fixture JSON and deterministic fake clock. Test integration of worker adapter with fake provider; real model smoke test with licensed/consented fixture where practical. UI tests camera denial, manual fallback, save/edit reps, rest deadline, cleanup, offline queue and duplicate retries. Playwright desktop and mobile viewport tests with synthetic provider; Chromium fake camera optional, WebKit smoke where possible; real iOS Safari installed PWA and Android Chrome manual test checklist required before claiming compatibility.

Pytest + Testcontainers PostgreSQL: migrations, CRUD, validation, ownership, cross-user denial, idempotency, revision conflict, deletion, sync rollback, external mock adapter. Test no camera data in network requests, logs, IndexedDB or API schema. Test speech fallback and accessibility with keyboard and screen reader checks. Run tests from clean clone; do not disable failing tests to pass CI.

Evaluation (local only): use manually annotated consented exercise clips or synthetic fixtures. Create manifest with exercise, camera angle, light, expected reps and model/rule version. Evaluate detection count absolute error, exact-count rate, false reps during no motion, missed reps, tracking coverage, latency p50/p95, inference FPS, dropped frames, manual correction rate. Include partial reps, occlusion, different clothing, movement speed, device orientation and camera distance. Separate calibration and held-out clips. Do not use copyrighted or private gym footage without permission. Report dataset size and limitations; distinguish synthetic from real results. Initial engineering target: exact count on deterministic valid synthetic sequences, zero false counts on static/invalid fixtures; real-device target 10 inference FPS on tested hardware and at least 90% exact-count sets on a defined small validation set, aspirational until measured, never a guarantee. Report failures, not invented metrics. Python optional evaluation tooling may use MediaPipe/OpenCV/NumPy/SciPy, with clear installation and local-only file handling; compare behavior via shared fixtures.

## 17. CI/CD and documentation

GitHub Actions on pull requests and main: lockfile install, lint, typecheck, unit tests, build, backend integration tests with Postgres, Playwright demo-mode smoke, migration check, dependency/secret scan. Cache dependencies by lockfile, minimal permissions, avoid untrusted PR secrets, no automatic deploy. Keep test artifacts free of real personal data. README: project overview, architecture diagram, quickstart, mobile HTTPS instructions, feature matrix, screenshots, model license, privacy, evaluation results and limitations. ADRs: client inference, PWA vs native, offline sync, integration ownership, exercise rules. Document actual commands and troubleshooting. Generate OpenAPI from running backend and check generated types are current. Optional Prometheus metrics only aggregate service timings/errors and outbox backlog; no user IDs as labels, no pose data.

## 18. Milestones and acceptance criteria

1. Foundation: repository, lockfiles, compose, database migrations, seeded demo, responsive shell, CI. Fresh clone runs documented commands.
2. Camera and pose: permission UI, real on-device pose overlay, bounded inference, fallback, track cleanup. Demonstrate working camera on at least one physical phone if available; mark untested devices.
3. Motion engine: four calibrated exercise modes, manual mode, full-cycle state machine, tests for false counts and tracking loss. Live counter works without backend.
4. Workout lifecycle: set review, manual load, rest timer, speech, history, offline recovery, PWA install instructions. Data survives refresh; camera never auto-starts.
5. Backend sync: FastAPI, PostgreSQL, idempotency, export/delete, auth for non-local usage, integration tests. Repeated sync does not duplicate sets.
6. Integration preview: mock adapter, event schema, approved mapping process, dry-run, no live writes. Existing closure flow preserved. Live integration requires user approval and credentials.
7. Polish and validation: actual mobile benchmarks if devices available, accessibility, security checks, documented limitations, screenshots and optional evaluation tooling. No fake performance numbers.

For each milestone: state acceptance criteria, implement a vertical slice, run checks, fix defects, record commands/results and remaining blockers in `docs/IMPLEMENTATION_STATUS.md`. Do not proceed by replacing functional components with placeholders. If hardware or credentials are missing, deliver a working demo/manual path and explicitly mark the unverified functionality. Do not provision paid resources, publish to GitHub or alter live Personal Trainer records without user authorization.

## 19. References (official documentation)

- MediaPipe Pose Landmarker web: https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/web_js
- MediaPipe web SDK samples: https://github.com/google-ai-edge/mediapipe-samples
- Camera secure context and permissions: https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia
- Next.js PWA guide: https://nextjs.org/docs/app/guides/progressive-web-apps
- Web Speech API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API
- IndexedDB: https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API
- FastAPI: https://fastapi.tiangolo.com/
- Notion API: https://developers.notion.com/reference/intro
- Sheets append: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append
- Sheets usage limits: https://developers.google.com/workspace/sheets/api/limits

## 20. Final instructions to Claude Code

Read this specification completely and inspect the repository before coding. If empty, create the monorepo. If existing, preserve its architecture where compatible and record deviations. Prioritize a real camera-assisted biceps curl vertical slice before expanding exercises. Work incrementally, use actual tests, and do not stop at scaffolding. Deliver a working local-first PWA, reproducible setup, secure API, documented calibration assumptions, real-device verification checklist and clear integration boundary. Ask for schema mapping and explicit approval only when moving from mocked integration to real external writes. Never upload camera footage, invent benchmarks, imply medical correctness, or claim tests passed when not run.
