# Calibration and exercise rules

## Calibration flow

1. Choose exercise and side/mode (unilateral left/right; lateral raise supports
   synchronized bilateral default and optional unilateral).
2. Start camera on explicit user action; explain the required view using the
   exercise instructions. Never ask the user to force range or push through pain.
3. Tap **Posição inicial** and hold a comfortable start position for ~1s, then
   **Posição final** and hold a comfortable end position for ~1s. Samples are raw
   measured joint angles from valid, visible landmarks (for bilateral lateral raise
   both sides must be valid; average angle is collected).
4. Evaluate:
   - Requires at least 5 finite samples for start and end.
   - Rejects non-finite/out-of-range angles, unstable samples (std dev > 18° default)
     and insufficient directional separation (< 20° default).
   - Derives individualized thresholds using a margin of max(5°, 15% of observed
     range) from the demonstrated comfortable positions, clamped to 0–180°.
   - Displays approved thresholds and demonstrated angle means; rejects poor
     calibration with reasons and lets the user recapture.
5. **Pular (limiares experimentais padrão)** uses prototype defaults clearly labeled
   as experimental. **Salvar calibração neste dispositivo** opt-in persists per
   exercise/mode/side locally; otherwise calibration is session-local.
6. Side/mode is explicit and fixed per set; the engine never switches sides mid-rep.

## Prototype defaults (engineering heuristics, not prescriptions)

| Exercise | View | Feature | Start | End | Side semantics |
| --- | --- | --- | --- | --- | --- |
| Biceps curl | side | shoulder–elbow–wrist angle | ≥ 150° | ≤ 65° | unilateral left/right |
| Bodyweight squat | side | hip–knee–ankle angle + hip displacement ≥ 0.04 normalized | ≥ 155° | ≤ 105° | visible side |
| Push-up | side | shoulder–elbow–wrist angle + body landmark visibility | ≥ 150° | ≤ 100° | visible side |
| Lateral raise | front | hip–shoulder–elbow angle per side | ≤ 25° | ≥ 65° | bilateral synchronized (600ms window) or unilateral |

Common config: visibility gate 0.6, frame boundary margin 0.05, hysteresis 5°,
dwell 150ms, min cycle 400ms, missing-frame timeout 500ms, smoothing τ 100ms with
median-3 pre-filter, sync window 600ms (bilateral). These are configurable in
`getExerciseConfig` and versioned by `ruleVersion` (`curl-v1`, `squat-v1`,
`pushup-v1`, `lateral-raise-v1`).

## Motion state machine

`IDLE → SEEK_START → START_STABLE → MOVING_TO_END → END_STABLE → RETURNING → START_STABLE`

- Start/end must be stable for dwell (150ms) before transitions. A full cycle must
  return to stable start and respect minimum cycle duration (400ms).
- One unique rep event per validated full cycle; target reached fires once; extra
  reps continue counting until the user finishes.
- Reversals, oscillations around thresholds, duplicate/out-of-order timestamps,
  stale generation ids, tracking gaps and pauses do not create false increments.
- Missing/insufficient visibility freezes counting, marks uncertainty, and discards
  stale partial cycles after the timeout; re-entry requires a new stable start.
- Partial cycles are shown only as informational counts, never auto-counted.
- Lateral raise bilateral: both arms must complete validated cycles with start/end
  times within the sync window; one synchronized cycle counts one rep and unpaired
  sides are discarded as informational partials.
- Squat requires mirrored hip downward displacement from the start baseline at the
  flexed position; push-up requires body landmarks visible.

Thresholds are prototypes only and not targets for safe or correct technique. No
automatic injury detection, load inference, absolute form rating or medical claims.

## Phase 2 — configurable rules and plank timer

- Settings → **Regras dos exercícios (experimental)** exposes per-exercise
  engineering heuristics (primary/end thresholds where applicable, hysteresis,
  dwell, min cycle, missing-frame timeout, visibility, bilateral sync window).
  Values are clamped to safe engineering ranges, stored locally per device, and
  applied to new sets/calibrations. Session calibration still overrides start/end
  thresholds and hysteresis for that session. Reset restores defaults.
- **Plank (Prancha)** uses the isometric timer engine (`mode: "timer"`,
  `ruleVersion: plank-v1`): condition is body landmark visibility plus
  shoulder–hip–ankle angle ≥ configured threshold (default 155°, hysteresis 5°).
  Hold time accumulates only while visible and in position; position/tracking
  losses pause the timer and increment `interruptions` separately. Starting the
  hold requires dwell stability (150 ms default). Target seconds fire once, extra
  hold continues accumulating until the user finishes. Plank has no start/end
  calibration screen; it uses rules/defaults directly (labeled uncalibrated).
  This is a timer, not a medical/technique form assessment.
- Tempo and observed min/max angle are stored as estimates in set
  `quality_summary` (`observedMinAngleDeg`, `observedMaxAngleDeg`,
  `lastCycleTotalMs`, `lastCycleStartToEndMs`, `lastCycleReturnMs`,
  `holdInterruptions`) and shown in review/history as estimates only.
