# API reference (`/api/v1`)

Base URL (local): `http://127.0.0.1:8000`. In the PWA, same-origin `/api/*` is
rewritten to the API (`API_ORIGIN`, default `http://localhost:8000`).

## Authentication

- `AUTH_MODE=local_demo` (default, development/test only): requests map to a local
  demo user. Never allowed when `APP_ENV=production` (settings validation rejects
  it). Bind local demo to localhost only.
- `AUTH_MODE=bearer`: send `Authorization: Bearer <token>`; server maps tokens from
  `AUTH_TOKENS` JSON (or `token:user,` format) to user slugs. Tokens are server-side
  only. Production requires bearer mode with configured tokens. This is an MVP
  server-side auth layer, not a full OIDC/session/CSRF implementation; see
  `docs/IMPLEMENTATION_STATUS.md` before public deployment.

All API queries are scoped by the authenticated user. Cross-user access returns 404.

## Error shape

```json
{"error": {"code": "revision_conflict", "message": "…", "requestId": "…"}}
```

Optional `details` may carry the current server object for conflicts. Every
response includes `X-Request-Id`. Validation errors return 422 with
`code: "validation_error"` (no request body echo).

## Health

- `GET /healthz` → `{"status":"ok"}`
- `GET /readyz` → `{"status":"ready"}` or 503 when DB is unreachable
- `GET /metrics` → optional Prometheus text metrics when `METRICS_ENABLED=true`
  (aggregate request timings/errors, in-flight, uptime and integration outbox
  backlog only; no user ids, no workout/pose data); 404 when disabled

## Exercises and plans

- `GET /api/v1/exercises` — seeded definitions with `exercise_id`, `version`, `name`,
  `config` JSONB. Supported exercise IDs: `biceps-curl`, `bodyweight-squat`,
  `push-up`, `lateral-raise`, `plank` (Phase 2 timer).
- `GET /api/v1/plans`, `POST /api/v1/plans`, `PATCH /api/v1/plans/{plan_id}` —
  plans and ordered exercises (`target_sets`, `target_reps`, `rest_seconds`,
  optional `target_load_kg`, `load_basis`). `PATCH` honors optimistic `revision`
  (409 on conflict). Seeded DEMO ABC plans are never overwritten.

## Sessions and sets

- `GET /api/v1/sessions` — up to 100 non-deleted sessions for the user.
- `POST /api/v1/sessions` — create (`client_id` optional; duplicate client_id → 409).
- `GET /api/v1/sessions/{id}` — lookup by server id or client_id.
- `PATCH /api/v1/sessions/{id}` — update with `revision`; stale revision → 409.
- `DELETE /api/v1/sessions/{id}` — soft-delete tombstone (session + sets), 204.
- `PUT /api/v1/sessions/{id}/sets/{client_set_id}` — idempotent confirmed set upsert;
  body includes `operation_id`. Same operation + same body returns prior result;
  same operation + different body → 409 `idempotency_conflict`; stale revision →
  409 `revision_conflict`; set IDs are unique per user.

Confirmed set constraints: `confirmed_reps` 0–1000, `detected_reps`/`target_reps`
nullable 0–1000, `source` in `camera_confirmed|camera_corrected|manual`,
`manual` requires `detected_reps=null`, `load_kg` 0–1000 and paired with
`load_basis` (`per_dumbbell|total|bodyweight`) or both null, `duration_ms` 0–24h,
`revision >= 0`, notes ≤1000, RPE 1–10 optional. Extra fields such as raw landmarks
are rejected (`extra=forbid`).

Example confirmed set payload:

```json
{
  "operation_id": "9b355594-52b2-454e-822b-cd19b9e18666",
  "client_set_id": "c0905c29-5214-4b80-9af4-5dc1e2aa9089",
  "session_client_id": "7f2f7a75-6a25-4e1e-9b4b-0d2fe6c85e45",
  "exercise_id": "biceps-curl",
  "set_index": 2,
  "target_reps": 12,
  "detected_reps": 11,
  "confirmed_reps": 12,
  "source": "camera_corrected",
  "load_kg": 10,
  "load_basis": "per_dumbbell",
  "duration_ms": 34000,
  "model_version": "pose_landmarker_lite-float16-1",
  "rule_version": "curl-v1",
  "revision": 0
}
```

## Sync

`POST /api/v1/sync` with `{ "operations": [...] }` (1–50 ops). Operation types:

- `session.upsert`: `client_id`, `plan_id`, `plan_snapshot`, `started_at`,
  `ended_at`, `timezone` (valid IANA), `status`, `revision`.
- `set.upsert`: same payload as confirmed set (top-level `operation_id` must match
  payload `operation_id`; `session_client_id` required unless session path used).
- `session.delete`: `{client_id, revision}`; tombstones session and sets.

Response `{results: [{operation_id, status: applied|duplicate|conflict|error,
error?, data?}]}`. Per-op statuses:

- `applied` — write committed.
- `duplicate` — same `operation_id` + same request hash; returns stored data without
  duplicating.
- `conflict` — same key/different body (`idempotency_conflict`), or revision conflict
  (with `current`). Conflicts are returned per op, never silently overwrite local data.
- `error` — e.g. `session_not_found`; transient errors are not cached so retry works.

Each operation runs in a savepoint; an error in one operation does not roll back
unrelated operations. Timestamps must be timezone-aware; timezone must be valid IANA.
Deletion is soft/tombstone and excluded from history/export.

## History and export

- `GET /api/v1/history?cursor=...&limit=20` — non-deleted sessions with sets,
  newest first, opaque cursor pagination (limit 1–100).
- `GET /api/v1/export?format=json|csv` — JSON backup or CSV. CSV prefixes cells
  starting with `=`, `+`, `-`, `@`, tab or CR with `'` to prevent spreadsheet
  formula injection.

## Integration preview (Phase 2)

- `GET /api/v1/integrations/status`
- `POST /api/v1/integrations/preview` `{event: WorkoutCompleted}` — ownership-checked
  dry-run; `external_writes: 0`, no outbox write, mock/webhook preview only.
- `POST /api/v1/integrations/dispatch` `{event, approved: boolean}` — disabled by
  default; requires `INTEGRATIONS_ENABLED=true`, `INTEGRATION_APPROVED=true`, and
  `approved=true`. Mock adapter state is recorded in `integration_outbox`;
  same event returns duplicate without replay; ambiguous timeout results reconcile
  before replay; rate limits return 429 + `Retry-After`; missing mapping → 422;
  invalid credentials / partial failure → 502. No live Notion or Google Sheets
  adapter exists until mapping and explicit approval are provided.

## Operations and limits

- JSON request size limit (`MAX_REQUEST_BYTES`, default 1 MB), bounded batch (50),
  in-memory rate limiting per client with `Retry-After: 60` on 429.
- Exact-origin CORS allowlist (`APP_ORIGIN`), security headers, no third-party
  analytics, no camera/frame endpoints.
- Alembic migrations are an explicit step (`make migrate` / `alembic upgrade head`).
