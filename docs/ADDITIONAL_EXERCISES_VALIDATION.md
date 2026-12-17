# Additional exercises — validation plan (Phase 3 gate)

Status: **not implemented in the product catalog**. Bench press, lat pulldown, leg
press and seated row remain blocked until consented real-clip validation is done.
This plan defines the candidate rules and the evidence required to promote them.
Until then the app must not present them as supported exercises.

## Candidate prototype rules (illustrative, not prescriptions)

| Exercise | View | Required landmarks | Primary feature | Prototype start / end |
| --- | --- | --- | --- | --- |
| Bench press | side | shoulder, elbow, wrist, hip, (bench context) | shoulder–elbow–wrist angle + wrist vertical displacement | extended ≥150°, lowered ≤95° |
| Lat pulldown | front/side | shoulder, elbow, wrist, hip | shoulder–elbow–wrist angle (elbow flexion) | extended ≥150°, flexed ≤70° |
| Leg press | side | hip, knee, ankle, foot index | hip–knee–ankle angle + hip/knee displacement sanity | extended ≥155°, flexed ≤100° |
| Seated row | side | shoulder, elbow, wrist, hip | shoulder–elbow–wrist angle (pull) | extended ≥150°, flexed ≤70° |

Engineering rules mirror the existing engine: visibility gate, hysteresis, dwell,
minimum cycle duration, missing-frame timeout, smoothing, full-cycle state machine,
unique rep events; bilateral only where the exercise is inherently bilateral. These
are counting heuristics only — no load estimation, injury detection or form score.

## Required validation before promotion

1. **Clips**: at least 5 consented/licensed clips per exercise covering side/front
   where relevant, different body types/clothing, camera distance and light; include
   both calibration and held-out clips.
2. **Annotations**: expected reps per clip, start/end frames and occlusion notes.
3. **Metrics** (`tools/pose-eval` + shared fixtures): exact-count rate, mean absolute
   error, missed reps, false reps on motionless clips, tracking coverage, inference
   latency p50/p95 on at least one physical phone per platform, manual correction
   rate. Target ≥90% exact sets on the defined validation set before promotion.
4. **Engine tests**: synthetic fixtures per exercise (full cycles, partial cycles,
   reversals, occlusion/gap, duplicate/out-of-order frames, wrong-side noise) with
   deterministic fake clock.
5. **Product review**: promote only after the exact exercise IDs, thresholds,
   rule versions and backend `exercise_definitions` are reviewed and the UI shows
   calibrated/experimental status honestly.

## Promotion checklist

- [ ] Consented clips collected and annotated (not committed; local only)
- [ ] Synthetic fixtures + engine tests added and passing
- [ ] Real-device latency/false-positive measurements recorded in `docs/EVALUATION.md`
- [ ] Backend seed and contracts exercise IDs added with `validated` metadata
- [ ] UI labels/instructions reviewed; demo plans not silently changed
- [ ] No medical/technique claims introduced
