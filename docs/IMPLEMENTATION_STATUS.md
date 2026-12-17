# Implementation status

Date: 2026-12-17. Build environment: macOS 27.2.1 arm64 (Apple M4 Pro), Node
24.22.2, pnpm 12.29.0, uv 0.13.16, Python 3.12.16, local PostgreSQL binaries
(PostgreSQL 14) for API tests; Docker daemon was unavailable.

Every milestone below was implemented as a vertical slice, exercised with automated
checks, and documented with actual observed results. Nothing was replaced with a
placeholder dashboard; live camera pipeline, motion engine, offline persistence,
sync, API, migrations and PWA offline flow are functional.

## Milestone 1 — Foundation

Acceptance: repository, lockfiles, compose, migrations, seeded demo, responsive shell, CI; fresh clone runs documented commands.

- [x] Monorepo: `apps/web` (Next.js 15 App Router, React 19, TypeScript strict,
      Tailwind, Lucide, Zustand, TanStack Query, Dexie, Zod), `apps/api` (FastAPI,
      SQLAlchemy 2 async, Psycopg 3, Alembic, Pydantic v2), `packages/motion-engine`,
      `packages/contracts`, `tools/pose-eval`, `fixtures`, `infra`, `docs`.
- [x] Lockfiles: `pnpm-lock.yaml`, `apps/api/uv.lock`.
- [x] `compose.yaml` (PostgreSQL, API, Web, optional Caddy TLS profile),
      multi-stage non-root Dockerfiles, `.env.example` with no real secrets.
- [x] Alembic initial migration `cf8159ca9163_initial_schema.py`; `alembic check`
      reports no new upgrade operations.
- [x] Seed script inserts 4 exercise definitions and clearly labeled DEMO ABC plans
      without overwriting existing plans (`apps/api/app/services/seed.py`).
- [x] Responsive shell with pt-BR default/en option, safe-area insets, accessible
      nav, Today/Workouts/History/Settings routes.
- [x] Makefile targets (`setup`, `dev`, `infra-up`, `migrate`, `seed`, `test`,
      `lint`, `typecheck`, `e2e`, `doctor`, `down`, `assets`, `fixtures`, `eval`,
      `openapi`, `openapi-check`, `build`) and CI workflow.
- Verification:
  - `bash scripts/doctor.sh` → ok for node/pnpm/uv/local PG/assets/lockfiles; warning
    that Docker daemon was unavailable.
  - API tests run migrations from scratch against PostgreSQL and pass.
  - `pnpm build` → production build success (routes `/`, `/history`, `/session/[id]`,
    `/settings`, `/workouts`).
- Deviation/blocker: Docker images/compose were not built or run because Docker
  daemon is unavailable in this environment; Dockerfiles and compose are provided
  and should be verified where Docker is available.

## Milestone 2 — Camera and pose

Acceptance: permission UI, real on-device pose overlay, bounded inference, fallback, track cleanup; physical phone if available.

- [x] User-gesture-only `getUserMedia` video-only request, `playsInline` muted video,
      ideal 640×480, front default/rear switch, device enumeration after permission.
- [x] Error mapping and UI for denied/missing/in-use/insecure/constraints/unsupported,
      retry and manual fallback; secure-context check rejects insecure LAN HTTP.
- [x] Stop tracks on finish, route exit, camera switch, explicit stop and
      `visibilitychange` hidden; interruption requires user action to resume.
- [x] MediaPipe Tasks Vision 0.10.35 self-hosted WASM + Pose Landmarker Lite model
      downloaded with pinned SHA-256 by `tools/setup-assets.mjs` (no CDN/latest).
- [x] Dedicated Web Worker contract `init/frame/reset/dispose` →
      `ready/landmarks/error/metrics`, with `generationId`, `frameId`, monotonic
      timestamps, sanitized 33-landmark arrays, `ImageBitmap` close in `finally`,
      at most one in-flight + one latest pending frame, stale frame drop, duplicate
      media frame skip, `requestVideoFrameCallback` with rAF fallback, 12→6 adaptive
      inference FPS, main-thread CPU/WASM fallback, manual mode.
- [x] Canvas overlay with `object-fit: contain` coordinate mapping and optional
      mirrored front preview (labels/count semantics never mirrored).
- Verification:
  - Real model + worker + overlay validated locally in Chromium 160.0.8195.19
    headless with fake camera fed from public-domain/CC0 still images through the
    real production UI: tracking coverage 100%, 10.0 inference FPS, p95 inference
    17.4–18.2 ms, 0 dropped frames, delegate CPU/worker, overlay pixels 3174/2660,
    angles 178°/23° (`docs/eval/real-pose-validation.json`, screenshots in
    `docs/screenshots/`).
  - Synthetic demo mode E2E counts 3 reps with no camera.
  - E2E camera-denial test shows clear error + manual fallback.
- Not verified / blocker: no physical iPhone or Android phone available. Real
  device camera behavior, installed PWA, background/lock lifecycle and phone
  performance remain untested; checklist in `docs/DEVICE_TEST_CHECKLIST.md`.

## Milestone 3 — Motion engine

Acceptance: four calibrated exercise modes, manual mode, full-cycle state machine, tests for false counts and tracking loss; live counter works without backend.

- [x] Pure `updateMotion(state, observation, config)` with monotonic timestamps,
      no DOM/network/wall clock.
- [x] Geometry (`jointAngle` with degenerate/NaN guards, source pixel dimensions),
      timestamp-aware EMA smoothing + median pre-filter, visibility/frame gating.
- [x] Full-cycle state machine (`IDLE→SEEK_START→START_STABLE→MOVING_TO_END→END_STABLE→RETURNING→START_STABLE`),
      hysteresis 5°, dwell 150ms, min cycle 400ms, missing timeout 500ms, target
      fires once, extra reps counted, partials informational only.
- [x] Exercise definitions: biceps curl, bodyweight squat (+ hip displacement
      sanity check), push-up (+ body visibility), lateral raise (bilateral
      synchronized default + unilateral side option).
- [x] Calibration evaluation (comfortable start/end samples, min separation/samples,
      stability rejection, margin thresholds), skip-defaults labeled experimental,
      opt-in device persistence, explicit side fixed per set.
- [x] Manual mode always available; manual sets store `detected_reps=null`, source
      `manual`; edits map to `camera_corrected`, do not mutate raw detector count.
- Verification:
  - `pnpm --filter @motioncoach/motion-engine test` → **41 passed**.
  - `pnpm --filter @motioncoach/motion-engine eval:fixtures` → 5/5 exact counts,
    mean abs error 0, 0 false positives, 100% synthetic tracking coverage
    (`docs/eval/synthetic-results.json`).
  - Manual mode unit/component test and E2E passed without backend/camera.

## Milestone 4 — Workout lifecycle

Acceptance: set review, manual load, rest timer, speech, history, offline recovery, PWA install instructions; data survives refresh; camera never auto-starts.

- [x] Session flow: exercise select → setup/permission → calibration → active →
      paused → review → resting → ready/next/complete; persisted recoverable drafts;
      active vs paused vs rest time separated; app restart shows recovery/rest/review
      without auto-starting camera.
- [x] Active screen: live skeleton, exercise/set, large actual/target count, tracking
      status icon+text, angle/tempo, camera switch, pause/finish, optional speech
      toggle, diagnostics; no form score or medical claims.
- [x] Review form: distinct camera-detected vs user-confirmed values, editable reps,
      duration, optional load kg + per-dumbbell/total/bodyweight, RPE, notes,
      save/discard; atomic Dexie set + outbox write.
- [x] Rest timer deadline-based, skip and +15s, recalculated on visibility, speaks
      completion; speech queue bounded, cancel on pause/exit, primed in user gesture,
      fallback silence; wake lock feature-detected.
- [x] History with filters, charts, actual vs planned, loads, notes, sync status,
      JSON/CSV export (formula-injection sanitized), session deletion with confirm.
- [x] Settings: language, speech/voice, camera default/mirror, diagnostics,
      calibration persistence, theme, privacy, sync status/retry, offline readiness,
      install instructions, integration dry-run preview, local data reset.
- [x] PWA: manifest with 192/512 + maskable + apple touch icons; versioned service
      worker caches app shell and model/WASM, never `/api`; explicit prepare-offline
      with storage status; iOS/Android instructions; no auto-camera after restore.
- Verification:
  - `pnpm --filter @motioncoach/web test` (Vitest) → **21 passed** (offline atomic
    writes, rollback, tombstones, outbox sync/backoff/Retry-After/conflicts, camera
    error mapping, formatting, manual review flow/rest/skip/no auto camera).
  - `pnpm --filter @motioncoach/web exec playwright test` → **5 passed** (synthetic
    demo 3-rep flow + review/rest/history, manual mode, camera denial/fallback, PWA
    assets + no external requests, offline cache preparation + offline reload).
  - `pnpm --filter @motioncoach/web lint` → clean; `tsc --noEmit` clean.
- Not verified: actual spoken audio output on a device with pt-BR voices
  (headless environment has no audio verification); physical installed PWA behavior.

## Milestone 5 — Backend sync

Acceptance: FastAPI, PostgreSQL, idempotency, export/delete, auth for non-local usage, integration tests; repeated sync does not duplicate sets.

- [x] Tables: users, exercise_definitions, workout_plans, plan_exercises,
      workout_sessions, workout_sets, sync_operations, integration_outbox with FKs,
      unique `(user_id, client_set_id)`, unique `(user_id, operation_id)`, bounds
      check constraints, indexes.
- [x] Endpoints: healthz/readyz, exercises, plans GET/POST/PATCH, sessions
      GET/POST/GET/PATCH/DELETE, idempotent PUT set, `POST /sync`, history cursor
      pagination, export JSON/CSV, integration status/preview/dispatch.
- [x] Idempotency key + request hash, same key/body duplicate, same key/different body
      conflict; optimistic revisions surface conflicts; transactional savepoints;
      tombstones; structured errors with request id; timezone-aware UTC timestamps
      and IANA timezone validation; no camera/landmark fields (extra rejected).
- [x] Auth: local demo for localhost dev (rejected in production); bearer token map
      for non-local usage; user-scoped queries/cross-user denial; CORS exact origin;
      CSP/Permissions-Policy on web; bounded request size/batch, rate limiting,
      structured privacy-safe request logs.
- Verification:
  - `cd apps/api && uv run pytest` → **29 passed** against PostgreSQL, including
    migrations, CRUD, validation bounds, ownership/cross-user denial, idempotent PUT
    and sync duplicates, revision conflicts, tombstones/deletion, export CSV
    sanitization, sync rollback/isolation, integration contract scenarios,
    OpenAPI-no-camera-fields check.
  - `uv run ruff check app tests` → clean; `uv run mypy app` → clean.
  - `uv run alembic check` → no new upgrade operations.
  - `make openapi` regenerated `packages/contracts/openapi.json` and
    `src/api-generated.ts`.
- Deviation/blocker: test fixture uses `TEST_DATABASE_URL` when set (CI Postgres
  service) and otherwise starts a temporary local PostgreSQL cluster with
  initdb/pg_ctl because Docker/Testcontainers were unavailable here; PyTest +
  PostgreSQL behavior is identical. Production auth is a server-side bearer-token
  layer, not a full OIDC/HttpOnly-cookie session library; replace/upgrade before
  public multi-user deployment.

## Milestone 6 — Integration preview

Acceptance: mock adapter, event schema, approved mapping process, dry-run, no live writes; existing closure flow preserved; live integration requires approval/credentials.

- [x] Versioned `WorkoutCompleted` schema (Zod/contracts + Pydantic) with event_id,
      workout_date, IANA timezone, workout_id, plan code, stable exercise IDs,
      confirmed sets/reps, manual load, timestamps.
- [x] Adapter interface `fetch_plan/preview/dispatch/reconcile`; mock adapter and
      allowlisted signed HTTPS webhook adapter (no Notion/Sheets secrets).
- [x] Integration disabled by default; status endpoint; ownership-checked dry-run
      preview with zero external writes/no outbox row; dispatch requires enabled +
      approved settings + explicit user `approved:true`.
- [x] `integration_outbox` with attempts/last_error/external_ref; duplicate events
      return existing result; timeout-after-success is marked ambiguous and
      reconciled before replay; rate limit honors Retry-After; partial failure,
      invalid credentials, missing mapping, timezone/date boundary and user rejection
      covered by contract tests.
- [x] Existing closure automation remains sole historical writer; no scheduler job
      created; no live writes or schema guessing performed.
- Verification: integration tests in `apps/api/tests/test_integration.py` pass
  (disabled state, preview dry-run/zero rows, ownership, approval, duplicate,
  timeout reconcile without replay, rate limit, partial failure, auth failure,
  mapping missing, timezone/date boundary, mock contract).
- Pending user decision: live Notion/Google Sheets handoff requires verified schema
  mapping, destination/spreadsheet IDs, field names, ownership of closure automation
  and explicit write authorization. Not requested/performed here.

## Milestone 7 — Polish and validation

Acceptance: mobile benchmarks if devices available, accessibility, security checks, documented limitations, screenshots, optional evaluation tooling; no fake performance numbers.

- [x] Accessibility: large touch targets, visible focus rings, aria-current/roles,
      status icon+text (not color-only), `aria-live` count, reduced-motion CSS,
      safe-area insets, keyboard/screen-reader-friendly labels; no unlabeled controls.
- [x] Security: CSP, Permissions-Policy camera self/microphone none, no-referrer,
      nosniff, exact CORS, request size/rate limits, ORM parameterization, secret-free
      env example, `pnpm audit --prod --audit-level high` → no known vulnerabilities
      after upgrading Zod 4.6.7 and overriding PostCSS 8.5.35.
- [x] Documentation: README, architecture, API, privacy, calibration, local HTTPS,
      device checklist, ADRs, licenses, evaluation report, status, model license.
- [x] Evaluation tooling: synthetic TS fixture evaluator, Python fixture geometry
      analyzer, optional local video tooling, browser validation script.
- [x] Screenshots captured from working UI (`docs/screenshots/`).
- [x] `node apps/web/scripts/validate-pose.mjs` real model pipeline benchmark on
      static fake-camera public-domain/CC0 images (see `docs/EVALUATION.md`).
- Not done / limitations:
  - No physical iOS/Android device tests or phone performance benchmarks.
  - No annotated consented real exercise clips; real-world exact-count rate not
    measured (target ≥90% remains aspirational).
  - Docker builds/compose and Caddy TLS profile not executed (no Docker daemon).
  - Speech synthesis output not audibly verified.
  - Prometheus/Grafana optional observability not implemented; structured logs only.
  - Phase 2 configurable rules/plank/analytics and Phase 3 features (Python offline
    video full eval, extra exercises, read-only MCP, native React Native) are not
    part of this MVP delivery; unsupported exercises are not claimed.
  - Public multi-user deployment still requires OIDC/session cookie auth, CSRF,
    TLS/reverse proxy, backup/retention policy and LGPD review.


## Phase 2 — post-MVP increment (implemented 2026-12-17)

- [x] **Configurable exercise rules**: per-exercise engineering overrides persisted
      locally (`ruleOverrides`), Settings UI with clamping/reset, applied to motion
      and isometric configs while session calibration still takes priority on
      thresholds. Tests: `apps/web/tests/rules.test.ts`.
- [x] **Plank timer**: new `plank` exercise (`plank-v1`, mode `timer`, unit seconds)
      with pure isometric hold engine (`packages/motion-engine/src/isometric.ts`),
      synthetic hold fixture (6.5s → 6s), UI active/paused/review/history seconds
      labels, manual mode, synthetic demo mode, backend/contracts support, seeded
      exercise definition. Hold time counts only while visible and position condition
      holds; tracking/position interruptions reported separately. Tests:
      `isometric.test.ts` (5 tests), fixture eval, planner/manual component test,
      Playwright plank demo + analytics E2E.
- [x] **Tempo/range summaries**: aggregate estimates persisted in set
      `quality_summary` (`observedMinAngleDeg`, `observedMaxAngleDeg`,
      `lastCycleTotalMs`, `lastCycleStartToEndMs`, `lastCycleReturnMs`,
      `holdInterruptions`), displayed in review and history as estimates only.
      Backend schema accepts them; API test added.
- [x] **Analytics & data export**: `/analytics` route with confirmed sets, reps,
      plank hold seconds, duration, per-exercise adherence, 14-day active days and
      daily charts; export JSON/CSV available in history and analytics; CSV formula
      sanitization retained. Tests: `apps/web/tests/analytics.test.ts`.
- Notes/limits: plank has no start/end calibration screen (uses rules/defaults,
  labeled uncalibrated); all exercise rules are engineering heuristics, not medical
  or technique prescriptions; analytics are local confirmed aggregates only.

## Phase 3 — optional increments (partially implemented 2026-12-17)

- [x] **Local Python offline video evaluation tooling**: `tools/pose-eval` now
      supports single clip or manifest batch (`evaluate_video.py`) with tracking/
      visibility coverage, inference latency p50/p95 and observed joint-angle range;
      local-only, no uploads, optional extra dependencies; fixture geometry analyzer
      updated for plank. Requires consented/licensed local clips for real evaluation.
- [x] **Read-only MCP server** (`tools/mcp-server`): tools `list_workouts`,
      `get_session`, `summarize_progress` over the authenticated API; no write tools,
      no raw video/landmarks, no Notion/Sheets access; tests pass (2).
- [ ] **Additional exercises (bench press, pulldown, leg press, row)**: intentionally
      not promoted. They remain gated on consented real-clip validation; adding them
      without that evidence would violate "do not pretend unsupported exercises are
      supported." Motion engine extension points are ready.
- [ ] **Native React Native exploration**: not started; PWA remains the delivered
      client. No native code or claims added.
- [x] **Observability hardening**: optional Prometheus `/metrics` (disabled by
      default) with aggregate request timings/errors, in-flight, uptime and
      integration outbox backlog; tests assert no user labels/PII and disabled
      behavior. Contains zero workout/pose data.
- [x] **Native React Native exploration**: documented analysis and extraction plan
      (`docs/adr/0006-native-react-native-exploration.md`); no native code claimed.
- [x] **Additional exercises validation plan**: candidate rules, required consented
      clips, metrics and promotion checklist (`docs/ADDITIONAL_EXERCISES_VALIDATION.md`);
      exercises remain outside the product catalog until validated.
- [x] **Production auth migration decision**: ADR 0007 documents the OIDC/session,
      HttpOnly cookie and CSRF steps; no auth implementation was hand-rolled.
- [ ] Physical device validation, phone performance measurement, Docker/Compose
      execution, OIDC/cookie+CSRF production auth implementation, audible speech
      verification and live Notion/Sheets mapping/approval remain as listed in
      Milestone 7.

## Final check summary

| Check | Command | Result |
| --- | --- | --- |
| Doctor | `bash scripts/doctor.sh` | ok (Docker daemon warning) |
| Motion engine tests | `pnpm --filter @motioncoach/motion-engine test` | 46 passed |
| Web unit tests | `pnpm --filter @motioncoach/web test` | 30 passed |
| API tests | `cd apps/api && uv run pytest` | 32 passed |
| E2E | `pnpm --filter @motioncoach/web exec playwright test` | 6 passed |
| MCP tests | `cd tools/mcp-server && uv run pytest` | 2 passed |
| Lint | `pnpm lint` + `uv run ruff check app tests` | clean |
| Typecheck | `pnpm typecheck` + `uv run mypy app` | clean |
| Build | `pnpm build` | success |
| Synthetic eval | `pnpm --filter @motioncoach/motion-engine eval:fixtures` | 6/6 exact (incl. plank hold), 0 false |
| Pose model validation | `node apps/web/scripts/validate-pose.mjs` | 10 FPS, p95 17.4–18.2 ms, 0 dropped, 100% coverage |
| Audit | `pnpm audit --prod --audit-level high` | no known vulnerabilities |
