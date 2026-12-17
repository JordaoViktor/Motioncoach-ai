# ADR 0004 — Personal Trainer ABC integration ownership

## Status
Accepted for MVP/Phase 2 preview. Live writes intentionally not enabled.

## Context
The existing Personal Trainer workflow is described as a Notion daily checklist
with Google Sheets historical records and a daily closure automation. Actual
schemas, database/spreadsheet IDs, field names and automation ownership are not
verified in the specification. Guessing or writing live records would risk
corrupting existing data or creating a competing closure job.

## Decision
- Integration is disabled by default (`INTEGRATIONS_ENABLED=false`,
  `INTEGRATION_APPROVED=false`).
- Define a versioned `WorkoutCompleted` event (event_id, workout_date, timezone,
  workout_id, plan code, exercise stable IDs, confirmed sets/reps, manual load,
  timestamps).
- Adapter interface: `fetch_plan`, `preview`, `dispatch`, `reconcile`.
- Ship `MockIntegrationAdapter` and an allowlisted signed HTTPS `WebhookIntegrationAdapter`;
  no live Notion or Google Sheets adapter until mappings and ownership are supplied
  and approved. Secrets stay server-side; external event ID and serialized writer
  or reconciliation are required before enabling a real destination.
- Dry-run preview validates ownership and mapping but performs zero external
  writes and creates no outbox row. Dispatch requires explicit settings approval
  plus `approved: true` in the request, uses `integration_outbox`, reconciles
  ambiguous timeout results before replay, honors rate limits with `Retry-After`,
  and never claims exactly-once across external APIs.
- Prefer a single handoff to the existing automation; the existing closure job
  remains the sole historical writer unless the owner explicitly changes that.

## Consequences
- Tests cover disabled state, dry-run zero writes, missing mapping, invalid
  credentials, timeout-after-success reconciliation, rate limits, partial failure,
  repeated events, timezone/date boundary and user rejection.
- Live integration remains blocked on schema mapping and explicit user approval.
- No second scheduled closure job is created by this project.
