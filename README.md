# MotionCoach AI

A standalone, mobile-first, offline-first exercise tracking PWA with real on-device
camera pose estimation (MediaPipe Pose Landmarker Lite in a Web Worker), a pure
TypeScript motion engine, local IndexedDB persistence, and a secure FastAPI +
PostgreSQL sync backend. Portuguese (pt-BR) is the default UI language; English is
available in Settings.

**No camera footage, frames or raw landmarks leave the device.** Only confirmed
aggregates (reps, manual weight, duration, metadata) sync when the backend is used.
No medical or injury-prevention claims; no automatic Notion/Google Sheets writes.

![Today](docs/screenshots/today.png)

## Feature matrix

| Area | Status |
| --- | --- |
| Installable PWA (manifest, icons, service worker, offline cache) | Implemented; offline reload verified in Chromium |
| DEMO ABC plan + editable workout plans (reorder, sets/reps/rest/load) | Implemented; seeding never overwrites edits |
| Camera permission UI, front/rear switch, mirror option, cleanup | Implemented; error paths tested |
| On-device MediaPipe pose overlay (worker, bounded pipeline, adaptive FPS) | Implemented; real model validated locally |
| Calibration (comfortable start/end, rejection, saved opt-in, skip defaults) | Implemented |
| Counters: biceps curl, bodyweight squat, push-up, lateral raise | Implemented with full-cycle state machines |
| Lateral raise bilateral synchronized default + unilateral option | Implemented |
| Pause/resume, manual correction, manual mode, synthetic demo mode | Implemented |
| Set review, optional load kg/basis, RPE, notes, rest timer | Implemented |
| Optional speech synthesis (pt-BR/en fallback, no microphone) | Implemented; audible output not device-verified |
| Persistent offline history, filters, chart, export JSON/CSV, deletion | Implemented |
| FastAPI sync with idempotency, revisions, tombstones, export | Implemented; 29 API tests pass |
| Integration preview (mock/dry-run, opt-in dispatch) | Implemented; live Notion/Sheets intentionally not connected |
| Phase 3: local Python offline video evaluation tooling | Implemented (optional extra, no uploads) |
| Phase 3: optional read-only MCP server (`tools/mcp-server`) | Implemented; read-only tools only, no raw video |
| Observability: optional aggregate Prometheus `/metrics` (disabled by default) | Implemented; no user labels/PII |
| Production hardening: OIDC/session migration decision (ADR 0007) | Documented; implementation pending deployment |
| Native React Native exploration | Documented (ADR 0006); no native code claimed |
| Physical iPhone/Android device tests | **Not yet run** — see `docs/DEVICE_TEST_CHECKLIST.md` |
| Bench press, pulldown, leg press, row, auto exercise recognition | Not delivered; additional exercises remain gated on consented real-clip validation (plan in `docs/ADDITIONAL_EXERCISES_VALIDATION.md`) |

## Architecture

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

More detail: `docs/ARCHITECTURE.md` and ADRs in `docs/adr/`.

## Repository layout

```text
apps/web/          Next.js PWA (app routes, src features/lib, worker, public assets, tests)
apps/api/          FastAPI backend (app core/domain/api/services/integrations, alembic, tests)
packages/motion-engine/  Pure TS geometry, smoothing, counters, calibration, fixtures generator
packages/contracts/      Zod schemas + generated OpenAPI JSON/TS types
tools/pose-eval/         Optional local Python evaluation tooling
tools/setup-assets.mjs   Checksum-verified model/WASM setup
fixtures/                Deterministic synthetic landmark fixtures + manifest
infra/                   Caddy TLS proxy config
docs/                    ADRs, API, privacy, calibration, HTTPS, evaluation, status
```

## Quickstart (native local development)

Requirements: Node 20+ (verified Node 24), pnpm (verified 12.29, lockfile
included), Python 3.12 via `uv`, and either PostgreSQL binaries or Docker for the
API/database. Physical phone testing also needs trusted HTTPS (`docs/LOCAL_HTTPS.md`).

```bash
make setup        # pnpm install, uv sync, icons, pinned model/WASM download (checksum)
make doctor       # toolchain/assets check

# Terminal 1: database (Docker) — or use an existing local PostgreSQL
make infra-up
make migrate
make seed

# Terminal 2: run API + web
make dev          # API 127.0.0.1:8000, web http://localhost:3000
```

Open `http://localhost:3000` on this computer. Camera works on localhost. For a
phone on the LAN use trusted HTTPS (`docs/LOCAL_HTTPS.md`); `http://192.168.x.x:3000`
is not a secure context and camera access will be rejected.

Without Docker, API tests start a temporary local PostgreSQL cluster automatically
if `TEST_DATABASE_URL` is not set (verified with local PostgreSQL binaries). With
Docker, `make infra-up` and `TEST_DATABASE_URL=...` work the same way. Compose also
builds API/web containers; Docker builds were not executed in the build environment
(Docker daemon unavailable) and must be verified where Docker runs.

### Useful commands

```bash
make test         # motion-engine + web Vitest + API Pytest
make lint         # ESLint + Ruff
make typecheck    # tsc + Mypy
make e2e          # Playwright mobile Chromium (demo, manual, camera-denial, PWA/offline)
make fixtures     # regenerate synthetic landmark fixtures
make eval         # synthetic motion-engine evaluation report
make openapi      # regenerate OpenAPI JSON + TypeScript types
make openapi-check
make build
make down
```

## Using the app

1. **Today**: select DEMO plan A/B/C or edit plans in **Workouts**; start a workout
   or choose manual mode.
2. **Session**: choose an exercise, position the phone (side view for curl/squat/
   push-up, front for lateral raise), allow camera on user action.
3. **Calibration**: demonstrate comfortable start and end positions for ~1s each;
   the app derives individualized thresholds or lets you skip to clearly labeled
   experimental defaults. Never force range or push through pain.
4. **Active set**: watch the live skeleton, estimated angle, tracking status and
   actual/target count. Pause stops the camera; resume requires a tap. Finish set
   stops the camera and shows the review form.
5. **Review**: camera-detected count is distinct from your confirmed count; edit if
   needed, optionally enter load (per-dumbbell/total/bodyweight), RPE and notes.
   Saving writes set + outbox atomically and starts the rest timer (skip/+15s).
6. **History**: filter, compare actual vs planned, export JSON/CSV (formula-safe),
   delete with confirmation. **Analytics**: `/analytics` shows confirmed sets,
   reps/plank seconds, duration, adherence, 14-day consistency and daily charts.
   **Settings**: language, voice, camera, diagnostics, configurable exercise rules,
   sync retry, offline preparation, install steps, integration dry-run preview,
   local data reset.

“Modo demonstração (sintético)” is clearly labeled and plays synthetic landmarks
without a camera for flow testing; it is not a real performance result. Phase 2
adds the **Prancha/Plank** isometric timer (seconds instead of reps; interruptions
reported separately) and per-exercise configurable heuristics in Settings (session
calibration still wins on thresholds).

## Sync and API

- Same-origin Next rewrite `/api/*` → FastAPI (`API_ORIGIN`, default
  `http://localhost:8000`). No credentials in `NEXT_PUBLIC_*`.
- Default backend `AUTH_MODE=local_demo` is for localhost development only and is
  rejected when `APP_ENV=production`. Non-local/production uses `AUTH_MODE=bearer`
  with server-side `AUTH_TOKENS`. Replace with a vetted OIDC/session layer before
  public deployment.
- Idempotency: unique `(user_id, operation_id)` + request hash + unique
  `(user_id, client_set_id)`. Same key/body returns prior result; same key/different
  body conflicts; repeated sync never duplicates sets.
- Revisions surface conflicts; never silently overwrite confirmed reps. Deletions
  use tombstones. Export/delete available locally and via API. Endpoints and
  examples: `docs/API.md`.

## Phase 3 tooling (optional, local/read-only)

- `tools/pose-eval/`: local-only Python fixture geometry + optional MediaPipe video
  tracking/latency/angle-range evaluation (`uv sync --extra video`, no uploads).
- `tools/mcp-server/`: read-only MCP tools `list_workouts`, `get_session`,
  `summarize_progress` over the authenticated API; no write tools, no raw video.
- Additional exercises (bench press, pulldown, leg press, row) and React Native
  exploration remain gated on consented real-clip validation and are not claimed.

## Integrations (opt-in preview only)

Integration is disabled by default. `POST /api/v1/integrations/preview` performs an
ownership-checked dry-run with zero external writes. Dispatch requires
`INTEGRATIONS_ENABLED=true`, `INTEGRATION_APPROVED=true`, and explicit
`approved:true`, and currently supports mock/allowlisted signed webhook adapters.
Live Notion/Google Sheets writes are **not** connected: they require verified schema
mapping, destination IDs, field names, closure-automation ownership and explicit
user approval. Existing Personal Trainer records are untouched and no second closure
job is created. See ADR 0004.

## Privacy and security

Local-first; on-device inference; no video/frame upload, no raw landmark storage,
no third-party analytics. Web CSP/Permissions-Policy (`camera=(self), microphone=()`),
API origin allowlist, size/batch/rate limits, privacy-safe structured logs. Export
and deletion controls, unsynced-data warnings, no medical claims. Full detail:
`docs/PRIVACY.md`.

## Testing and actual results (2026-12-17)

| Check | Result |
| --- | --- |
| Motion engine Vitest (incl. plank hold) | 46 passed |
| Web Vitest (DB/outbox/sync/UI/rules/analytics) | 30 passed |
| API Pytest (PostgreSQL) | 32 passed |
| Playwright mobile Chromium E2E | 6 passed (demo, manual, camera denial, PWA/offline, plank timer + analytics) |
| MCP server Pytest | 2 passed |
| Lint / typecheck | clean (ESLint, tsc, Ruff, Mypy) |
| Production build | success |
| Synthetic fixture eval | 6/6 exact (5 rep sequences + plank hold 6s), 0 false, 100% coverage |
| Real model pipeline (static fake-camera photos, M4 Pro headless Chromium CPU/worker) | 10.0 FPS, p95 17.4–18.2 ms, 0 dropped, 100% tracking coverage, overlay + angles drawn |
| `pnpm audit --prod --audit-level high` | no known vulnerabilities |
| Phase 3 MCP tests | `cd tools/mcp-server && uv run pytest` → 2 passed |

Details, commands and limitations: `docs/IMPLEMENTATION_STATUS.md` and
`docs/EVALUATION.md`.

### Measured real-pose validation screenshot

![Real pose validation](docs/screenshots/real-pose-ranger-publicdomain.png)

Public-domain still image looped through Chromium fake camera (attribution in
`docs/MODEL_LICENSES.md`). This validates model loading, worker scheduling, overlay
mapping and measured latency/coverage on a static image — **not** live rep accuracy
or phone performance. No physical phone was available; the iPhone/Android checklist
in `docs/DEVICE_TEST_CHECKLIST.md` must be completed before claiming compatibility.

## Licenses

Application code: MIT (root `LICENSE`). MediaPipe Tasks Vision 0.10.35: Apache-2.0.
Pose Landmarker Lite model is licensed separately from the app; it is downloaded
with pinned SHA-256 by `tools/setup-assets.mjs` and not committed. Validation image
attribution and full notice: `docs/MODEL_LICENSES.md`.

## Troubleshooting

- **Camera fails with insecure context**: use `http://localhost:3000` on the same
  machine or trusted local HTTPS (`docs/LOCAL_HTTPS.md`); an untrusted self-signed
  cert is insufficient.
- **Model fails to load**: run `node tools/setup-assets.mjs`; verify checksum/network;
  manual mode always works.
- **`next build` CSS missing / unstyled**: ensure `apps/web/postcss.config.mjs` has
  `plugins: { tailwindcss: {}, autoprefixer: {} }` and delete stale `.next` if the
  build cache predates config changes.
- **API tests**: if Docker is unavailable and PostgreSQL binaries are missing, set
  `TEST_DATABASE_URL` to a running Postgres database.
- **Phone cannot reach API**: use `docs/LOCAL_HTTPS.md`; do not expose an
  unauthenticated local-demo backend publicly.
- **Offline readiness not complete**: open Settings → “Preparar uso offline” once
  while online; browser storage eviction may require preparing again.
