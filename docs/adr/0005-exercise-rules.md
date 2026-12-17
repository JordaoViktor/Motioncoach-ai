# ADR 0005 — Exercise rules and motion state machine

## Status
Accepted for MVP.

## Context
Counting must be deterministic, testable in synthetic time, resistant to false
counts on noise/occlusion, and must not imply medical or technique judgment.

## Decision
- Pure `updateMotion(state, observation, config) -> {state, events}` with monotonic
  input timestamps; no DOM, network or implicit wall clock.
- Config per exercise: id, rule version, camera view, joint-angle feature triplets,
  start/end directions and thresholds, hysteresis (5°), dwell (150ms), minimum cycle
  duration (400ms), missing-frame timeout (500ms), visibility gate (0.6), frame
  boundary margin, side mode and side selection, bilateral sync window (600ms),
  timestamp-aware EMA smoothing (τ=100ms) plus median pre-filter.
- Phases: `IDLE → SEEK_START → START_STABLE → MOVING_TO_END → END_STABLE → RETURNING → START_STABLE`.
  A rep increments only after end stability and a validated return to stable start;
  target reached fires once while additional reps continue counting.
- Reversals, duplicate/out-of-order frames, stale generations, tracking loss and
  pauses cannot bridge gaps or double count. Partial cycles are informational only;
  stale partials are discarded after the missing-frame timeout.
- Squat adds a hip displacement sanity check; push-up requires body landmark
  visibility; lateral raise defaults to synchronized bilateral counting (both arms
  within sync window, one cycle = one rep) with optional unilateral side selection.
- Prototype thresholds are illustrative starting points, not prescriptions or safe
  technique targets. Calibration gathers comfortable start/end demonstrations and
  rejects unstable/insufficient separation; skipping uses clearly labeled
  experimental defaults. No injury detection, form score or load inference.

## Consequences
- Motion engine has extensive Vitest coverage for angles, smoothing, noisy
  oscillation, full/partial cycles, bilateral semantics, low visibility, ordering,
  target completion, stale generation and squat/push-up guards.
- Rule version is stored with each confirmed set; backend seeds exercise definitions
  with versions/config metadata.
- Thresholds may need per-user calibration and real-world tuning; reported metrics
  remain engineering measurements, not medical validation.
