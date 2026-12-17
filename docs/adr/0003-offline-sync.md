# ADR 0003 — Offline persistence and synchronization

## Status
Accepted.

## Context
Gyms often have poor connectivity. Confirmed workout sets must survive refreshes
and retries without creating duplicates or silently overwriting confirmed reps.
The server must never receive camera frames or raw landmarks.

## Decision
- IndexedDB via Dexie with tables `plans`, `sessions`, `sets`, `outbox`,
  `settings`, `schemaVersion`; per-user partition field (`local-demo` today).
- Confirmed set and its outbox operation are written in one Dexie read-write
  transaction. Manual edits do not mutate raw detector counts.
- Outbox operations (`session.upsert`, `set.upsert`, `session.delete`) carry a
  client-generated UUID `operation_id` and explicit payload. Server deduplicates by
  unique `(user_id, operation_id)` and `(user_id, client_set_id)`; request hash
  catches same-key/different-body reuse. Per-op savepoints keep the batch bounded
  and preserve unrelated operations.
- Optimistic revisions (`revision`) surface conflicts rather than silently
  overwriting confirmed reps. Deletion uses server and client tombstones until
  sync completes.
- Foreground sync on app start, connectivity change, save and explicit retry.
  Exponential backoff with jitter, max retry budget, honors `Retry-After`; failed
  operations remain in IndexedDB and are shown in UI. Dead-letter records can be
  retried explicitly. No background sync assumption on iOS.
- Export JSON/CSV is local and available offline; CSV sanitizes formula-leading
  cells. Local deletion warns about unsynced data.
- Draft review data and session state are persisted locally; app restart never
  auto-starts the camera.

## Consequences
- Duplicate sync retries are safe and idempotent.
- Conflicts require user awareness; UI shows error/pending states.
- Tombstones and outbox grow until synced/deleted; local reset clears data after
  explicit confirmation.
- No camera frames or landmarks are ever stored or synchronized.
