# Privacy, security and data handling

## Privacy by default

- All live camera inference runs on the device using the self-hosted MediaPipe
  Pose Landmarker WASM/CPU pipeline. **No video, image frames, raw landmarks or
  recordings are uploaded, saved to IndexedDB, logged or sent to telemetry.**
- The backend accepts only confirmed aggregates: session metadata and confirmed set
  summaries (reps, optional manual load, duration, rule/model versions, aggregate
  quality summary). Schemas reject extra fields such as `landmarks`.
- The default demo uses a single local user and no external connections. The PWA
  works offline after model/shell cache warm-up; manual mode always works.
- No third-party analytics, CDNs or LLM/pose APIs. Model/WASM assets are self-hosted.
- No account, email, face identification or biometric identity templates are used.

## What is stored and where

| Data | Location | Notes |
| --- | --- | --- |
| Plans, sessions, confirmed sets, outbox, preferences, schema version | Device IndexedDB (Dexie) | Per-user partition field; local deletion/export supported |
| Confirmed sets/sessions/plans | PostgreSQL via FastAPI | User-scoped; soft-delete tombstones; no frames |
| Sync idempotency records | PostgreSQL `sync_operations` | Operation key, request hash, prior result |
| Integration preview/outbox | Local preview = zero rows; dispatch disabled by default | Mock/allowlisted adapter only, explicit approval |
| Camera stream | In-memory video element + ImageBitmap | Stopped/closed immediately; never persisted |

## Controls

- Clear camera indicator and stop/pause; tracks stop on finish, route exit, camera
  switch, explicit stop and page hidden; resuming requires user action.
- Export JSON/CSV from History; CSV escapes formula-leading cells.
- Delete a session with confirmation; delete all local data from Settings with
  warning about unsynced data. Server deletion via tombstone.
- Sync status shows pending/error/dead operations; failed records are never silently
  discarded and can be retried.
- Workout history may be sensitive: API request logs omit bodies/workout details;
  deployers must protect backups and limit access.
- Optional `/metrics` (disabled by default) exposes only aggregate service counters
  (request counts by method/status class, duration summary, in-flight, uptime and
  integration outbox backlog). It never labels by user id/email/session and never
  contains workout or pose data; restrict it to the internal network if enabled.

## Security notes and deployment requirements

- Local demo (`AUTH_MODE=local_demo`) is intended for localhost development only and
  is rejected when `APP_ENV=production`. Never expose an unauthenticated local-demo
  backend on a LAN or the internet.
- Production requires authentication: currently server-side bearer tokens
  (`AUTH_MODE=bearer` + `AUTH_TOKENS`). This is an MVP layer. Before public
  deployment, integrate a vetted OIDC/session library with secure HttpOnly SameSite
  cookies and CSRF protection for cookie-authenticated state-changing calls.
- Same-origin reverse proxy (Next rewrite `/api` → FastAPI) avoids browser-held
  third-party credentials. Exact CORS origin allowlist; TLS required outside
  localhost.
- CSP allows self + `wasm-unsafe-eval` + worker/blob as narrowly needed;
  `Permissions-Policy: camera=(self), microphone=()`. Microphone is never requested.
- Inputs are validated by Pydantic and parameterized via SQLAlchemy ORM; request size
  limit, bounded batch, rate limit, structured errors with request id, dependency and
  secret scanning in CI.
- Do not hardcode tokens or expose secrets via `NEXT_PUBLIC_*`. Integration secrets
  remain server-side.

## Retention and rights

- Local data stays until the user deletes it or clears browser storage; export before
  clearing. Server data persists until deleted via API/soft-delete; define a
  deployment retention policy before multi-user launch.
- If deployed to other users in Brazil, evaluate LGPD obligations (lawful basis,
  data subject rights, retention, processor agreements) before launch.
- This app is a movement-counting aid. It is not medical advice, professional
  coaching or a guarantee of correct exercise execution, and provides no injury
  assessment or automatic load recommendations.
