import { jointAngle, type Vec2 } from "./geometry";
import { createSmootherState, stepSmoother, type SmootherState } from "./smoothing";
import type {
  ExerciseConfig,
  Landmark,
  MotionEvent,
  MotionState,
  PendingCycle,
  Phase,
  PoseObservation,
  Side,
  SideState,
  TempoSummary,
  TrackingStatus,
} from "./types";

const PHASE_PRIORITY: Record<Phase, number> = {
  IDLE: 0,
  SEEK_START: 1,
  START_STABLE: 2,
  MOVING_TO_END: 3,
  RETURNING: 4,
  END_STABLE: 5,
};

function initialSideState(): SideState {
  return {
    phase: "IDLE",
    phaseStartedAt: null,
    cycleStartMs: null,
    endStableAt: null,
    completedEnd: false,
    departedStart: false,
    cycleMinAngle: null,
    cycleMaxAngle: null,
    startBaselineHipY: null,
    lastValue: null,
  };
}

export interface TrackerInitOptions {
  reps?: number;
  partialReps?: number;
  observedMinAngle?: number | null;
  observedMaxAngle?: number | null;
  lastRepAtMs?: number | null;
  lastTempo?: TempoSummary | null;
}

export function createTracker(
  config: ExerciseConfig,
  generationId: string | number | null = null,
  options: TrackerInitOptions = {},
): MotionState {
  const activeSides: Side[] =
    config.sideMode === "bilateral" ? ["left", "right"] : [config.side ?? "right"];
  const sides: Partial<Record<Side, SideState>> = {};
  const smoothers: Partial<Record<Side, SmootherState>> = {};
  for (const side of activeSides) {
    sides[side] = initialSideState();
    smoothers[side] = createSmootherState();
  }
  const reps = options.reps ?? 0;
  const targetReps = config.targetReps ?? null;
  return {
    configId: config.id,
    ruleVersion: config.ruleVersion,
    generationId,
    activeSides,
    sides,
    smoothers,
    rawAngles: {},
    smoothedAngles: {},
    angle: null,
    phase: "IDLE",
    tracking: "idle",
    reps,
    partialReps: options.partialReps ?? 0,
    targetReps,
    targetReached: targetReps !== null && reps >= targetReps,
    observedMinAngle: options.observedMinAngle ?? null,
    observedMaxAngle: options.observedMaxAngle ?? null,
    lastTimestampMs: null,
    lastValidTimestampMs: null,
    invalidSinceMs: null,
    lastRepAtMs: options.lastRepAtMs ?? null,
    lastTempo: options.lastTempo ?? null,
    pendingBilateral: {},
    quality: 0,
    staleUpdates: 0,
  };
}

export interface SideMeasurement {
  angle: number | null;
  quality: number;
  valid: boolean;
  hipY: number | null;
}

/**
 * Measures raw joint angles for calibration and diagnostics without mutating tracker state.
 */
export function measureObservation(
  observation: PoseObservation,
  config: ExerciseConfig,
): { sides: Partial<Record<Side, SideMeasurement>>; allValid: boolean; minQuality: number } {
  const sides: Partial<Record<Side, SideMeasurement>> = {};
  let allValid = true;
  let minQuality = 1;
  for (const side of config.sideMode === "bilateral"
    ? (["left", "right"] as const)
    : ([config.side ?? "right"] as const)) {
    const feature = extractSideFeature(observation, side, config);
    sides[side] = {
      angle: feature.angle,
      quality: feature.quality,
      valid: feature.valid,
      hipY: feature.hipY,
    };
    minQuality = Math.min(minQuality, feature.quality);
    if (!feature.valid) allValid = false;
  }
  return { sides, allValid, minQuality };
}

export function resetTracker(
  state: MotionState,
  config: ExerciseConfig,
  generationId: string | number,
): MotionState {
  return createTracker(config, generationId);
}

function startEnter(v: number, config: ExerciseConfig): boolean {
  return config.startDirection === "gte" ? v >= config.startThreshold : v <= config.startThreshold;
}

function startStay(v: number, config: ExerciseConfig): boolean {
  return config.startDirection === "gte"
    ? v >= config.startThreshold - config.hysteresis
    : v <= config.startThreshold + config.hysteresis;
}

function endEnter(v: number, config: ExerciseConfig): boolean {
  return config.endDirection === "lte" ? v <= config.endThreshold : v >= config.endThreshold;
}

function endStay(v: number, config: ExerciseConfig): boolean {
  return config.endDirection === "lte"
    ? v <= config.endThreshold + config.hysteresis
    : v >= config.endThreshold - config.hysteresis;
}

interface SideFeatureResult {
  angle: number | null;
  hipY: number | null;
  quality: number;
  valid: boolean;
}

function landmarkUsable(
  landmarks: readonly Landmark[],
  id: number,
  config: ExerciseConfig,
): { ok: boolean; visibility: number; point: Vec2 | null; normalizedY: number | null } {
  const lm = landmarks[id];
  if (!lm) return { ok: false, visibility: 0, point: null, normalizedY: null };
  if (!Number.isFinite(lm.x) || !Number.isFinite(lm.y)) {
    return { ok: false, visibility: 0, point: null, normalizedY: null };
  }
  const visibility = typeof lm.visibility === "number" && Number.isFinite(lm.visibility) ? lm.visibility : 0;
  const margin = config.frameMargin;
  const inFrame =
    lm.x >= -margin && lm.x <= 1 + margin && lm.y >= -margin && lm.y <= 1 + margin;
  const ok = visibility >= config.minVisibility && inFrame;
  return {
    ok,
    visibility,
    point: ok ? { x: lm.x * 1, y: lm.y * 1 } : null,
    normalizedY: lm.y,
  };
}

function extractSideFeature(
  observation: PoseObservation,
  side: Side,
  config: ExerciseConfig,
): SideFeatureResult {
  const landmarks = observation.landmarks;
  if (!landmarks || landmarks.length < 33) {
    return { angle: null, hipY: null, quality: 0, valid: false };
  }
  if (
    !Number.isFinite(observation.width) ||
    !Number.isFinite(observation.height) ||
    observation.width <= 0 ||
    observation.height <= 0
  ) {
    return { angle: null, hipY: null, quality: 0, valid: false };
  }

  const triplet = config.feature.triplets[side];
  if (!triplet) return { angle: null, hipY: null, quality: 0, valid: false };

  const ids = new Set<number>([...triplet]);
  for (const id of config.feature.extraRequiredIds ?? []) ids.add(id);
  for (const id of config.feature.requireBodyIds ?? []) ids.add(id);

  let minVisibility = 1;
  let allOk = true;
  const pixelPoints = new Map<number, Vec2>();
  for (const id of ids) {
    const res = landmarkUsable(landmarks, id, config);
    minVisibility = Math.min(minVisibility, res.visibility);
    if (!res.ok || !res.point) {
      allOk = false;
    } else {
      pixelPoints.set(id, {
        x: res.point.x * observation.width,
        y: res.point.y * observation.height,
      });
    }
  }

  if (!allOk) {
    return { angle: null, hipY: null, quality: minVisibility, valid: false };
  }

  const a = pixelPoints.get(triplet[0]);
  const b = pixelPoints.get(triplet[1]);
  const c = pixelPoints.get(triplet[2]);
  if (!a || !b || !c) return { angle: null, hipY: null, quality: minVisibility, valid: false };
  const angle = jointAngle(a, b, c);
  if (angle === null || !Number.isFinite(angle)) {
    return { angle: null, hipY: null, quality: minVisibility, valid: false };
  }

  let hipY: number | null = null;
  const hipDrop = config.feature.hipDrop;
  if (hipDrop) {
    const hipId = resolveHipId(hipDrop.hipId, side);
    const hipLm = landmarks[hipId];
    if (!hipLm || !Number.isFinite(hipLm.y)) {
      return { angle: null, hipY: null, quality: minVisibility, valid: false };
    }
    hipY = hipLm.y;
  }

  return { angle, hipY, quality: minVisibility, valid: true };
}

function resolveHipId(configured: number, side: Side): number {
  // 23 = left hip, 24 = right hip in the official MediaPipe landmark map.
  if (configured === 23) return side === "left" ? 23 : 24;
  if (configured === 24) return side === "right" ? 24 : 23;
  return configured;
}

interface StepResult {
  state: SideState;
  completed: PendingCycle | null;
  rejected: boolean;
}

function stepSide(
  state: SideState,
  value: number,
  hipY: number | null,
  timestampMs: number,
  config: ExerciseConfig,
): StepResult {
  let s: SideState = { ...state, lastValue: value };
  const updateRange = () => {
    s.cycleMinAngle = s.cycleMinAngle === null ? value : Math.min(s.cycleMinAngle, value);
    s.cycleMaxAngle = s.cycleMaxAngle === null ? value : Math.max(s.cycleMaxAngle, value);
  };

  if (s.phase === "IDLE") {
    s = { ...s, phase: "SEEK_START", phaseStartedAt: timestampMs };
  }

  switch (s.phase) {
    case "SEEK_START": {
      if (startEnter(value, config)) {
        s = {
          ...s,
          phase: "START_STABLE",
          phaseStartedAt: timestampMs,
          completedEnd: false,
          departedStart: false,
          cycleStartMs: null,
          endStableAt: null,
          cycleMinAngle: value,
          cycleMaxAngle: value,
          startBaselineHipY: hipY,
        };
      }
      return { state: s, completed: null, rejected: false };
    }

    case "START_STABLE": {
      updateRange();
      if (!startStay(value, config)) {
        return {
          state: {
            ...s,
            phase: "SEEK_START",
            phaseStartedAt: timestampMs,
            completedEnd: false,
            departedStart: false,
            cycleStartMs: null,
            endStableAt: null,
            cycleMinAngle: null,
            cycleMaxAngle: null,
            startBaselineHipY: null,
          },
          completed: null,
          rejected: false,
        };
      }
      if (s.phaseStartedAt === null || timestampMs - s.phaseStartedAt < config.dwellMs) {
        return { state: s, completed: null, rejected: false };
      }

      if (s.completedEnd && s.cycleStartMs !== null && s.endStableAt !== null) {
        const totalMs = timestampMs - s.cycleStartMs;
        const tempo: TempoSummary = {
          startToEndMs: s.endStableAt - s.cycleStartMs,
          returnMs: timestampMs - s.endStableAt,
          totalMs,
        };
        const completed: PendingCycle | null =
          totalMs >= config.minCycleMs
            ? {
                cycleStartMs: s.cycleStartMs,
                endStableAt: s.endStableAt,
                completedAt: timestampMs,
                minAngle: s.cycleMinAngle ?? value,
                maxAngle: s.cycleMaxAngle ?? value,
                tempo,
              }
            : null;
        const rejected = totalMs < config.minCycleMs;
        return {
          state: {
            ...s,
            phase: "MOVING_TO_END",
            phaseStartedAt: timestampMs,
            cycleStartMs: timestampMs,
            endStableAt: null,
            completedEnd: false,
            departedStart: false,
            cycleMinAngle: value,
            cycleMaxAngle: value,
            startBaselineHipY: hipY,
          },
          completed,
          rejected,
        };
      }

      return {
        state: {
          ...s,
          phase: "MOVING_TO_END",
          phaseStartedAt: timestampMs,
          cycleStartMs: timestampMs,
          endStableAt: null,
          completedEnd: false,
          departedStart: false,
          startBaselineHipY: hipY ?? s.startBaselineHipY,
        },
        completed: null,
        rejected: false,
      };
    }

    case "MOVING_TO_END": {
      updateRange();
      const hipDrop = config.feature.hipDrop;
      let hipOk = true;
      if (hipDrop) {
        if (s.startBaselineHipY === null || hipY === null) {
          hipOk = false;
        } else {
          hipOk = hipY - s.startBaselineHipY >= hipDrop.minNormalizedDrop;
        }
      }

      if (endEnter(value, config) && hipOk) {
        return {
          state: { ...s, phase: "END_STABLE", phaseStartedAt: timestampMs },
          completed: null,
          rejected: false,
        };
      }
      if (startStay(value, config)) {
        if (!s.departedStart) {
          // Still within the start zone while beginning the movement: keep moving.
          return { state: s, completed: null, rejected: false };
        }
        return {
          state: {
            ...s,
            phase: "START_STABLE",
            phaseStartedAt: timestampMs,
            completedEnd: false,
            departedStart: false,
            cycleStartMs: null,
            endStableAt: null,
            cycleMinAngle: value,
            cycleMaxAngle: value,
            startBaselineHipY: hipY,
          },
          completed: null,
          rejected: false,
        };
      }
      // Left the start hysteresis band; any later return to start is a reversal.
      return { state: { ...s, departedStart: true }, completed: null, rejected: false };
    }

    case "END_STABLE": {
      updateRange();
      if (!endStay(value, config)) {
        return {
          state: { ...s, phase: "RETURNING", phaseStartedAt: timestampMs },
          completed: null,
          rejected: false,
        };
      }
      if (s.phaseStartedAt !== null && timestampMs - s.phaseStartedAt >= config.dwellMs) {
        return {
          state: {
            ...s,
            phase: "RETURNING",
            phaseStartedAt: timestampMs,
            completedEnd: true,
            endStableAt: timestampMs,
          },
          completed: null,
          rejected: false,
        };
      }
      return { state: s, completed: null, rejected: false };
    }

    case "RETURNING": {
      updateRange();
      if (startEnter(value, config)) {
        return {
          state: {
            ...s,
            phase: "START_STABLE",
            phaseStartedAt: timestampMs,
            departedStart: false,
          },
          completed: null,
          rejected: false,
        };
      }
      return { state: s, completed: null, rejected: false };
    }
    default:
      return { state: s, completed: null, rejected: false };
  }
}

function combinedPhase(state: MotionState): Phase {
  let phase: Phase = "IDLE";
  for (const side of state.activeSides) {
    const p = state.sides[side]?.phase ?? "IDLE";
    if (PHASE_PRIORITY[p] > PHASE_PRIORITY[phase]) phase = p;
  }
  return phase;
}

function combineAngles(state: MotionState): number | null {
  const values = state.activeSides
    .map((s) => state.smoothedAngles[s])
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (values.length === 0) return null;
  if (values.length === 1) return values[0]!;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function completeRep(state: MotionState, timestampMs: number, side: Side | "both", pending: PendingCycle): MotionEvent[] {
  const events: MotionEvent[] = [];
  state.reps += 1;
  state.lastRepAtMs = timestampMs;
  state.lastTempo = pending.tempo;
  events.push({
    type: "rep",
    repIndex: state.reps,
    count: state.reps,
    timestampMs,
    side,
    minAngle: pending.minAngle,
    maxAngle: pending.maxAngle,
    tempo: pending.tempo,
  });
  if (state.targetReps !== null && !state.targetReached && state.reps >= state.targetReps) {
    state.targetReached = true;
    events.push({
      type: "targetReached",
      timestampMs,
      targetReps: state.targetReps,
      count: state.reps,
    });
  }
  return events;
}

function interruptDwellTimers(state: MotionState, timestampMs: number): void {
  for (const side of state.activeSides) {
    const s = state.sides[side];
    if (!s) continue;
    if (s.phase === "START_STABLE" || s.phase === "END_STABLE") {
      state.sides[side] = { ...s, phaseStartedAt: timestampMs };
    }
  }
}

function resetSides(state: MotionState): void {
  for (const side of state.activeSides) {
    state.sides[side] = initialSideState();
  }
}

function hasCompletedEnd(state: MotionState): boolean {
  return state.activeSides.some((side) => state.sides[side]?.completedEnd === true);
}

/**
 * Pure motion update. No DOM, network or wall clock access.
 * Returns a new state object and any events emitted for this observation.
 */
export function updateMotion(
  previous: MotionState,
  observation: PoseObservation,
  config: ExerciseConfig,
): { state: MotionState; events: MotionEvent[] } {
  // Reject stale results from a previous set/session generation.
  if (previous.generationId !== null && observation.generationId !== previous.generationId) {
    return {
      state: { ...previous, staleUpdates: previous.staleUpdates + 1 },
      events: [],
    };
  }

  // Reject duplicate or out-of-order timestamps.
  if (previous.lastTimestampMs !== null && observation.timestampMs <= previous.lastTimestampMs) {
    return {
      state: { ...previous, staleUpdates: previous.staleUpdates + 1 },
      events: [],
    };
  }

  const state: MotionState = {
    ...previous,
    generationId: previous.generationId ?? observation.generationId,
    sides: { ...previous.sides },
    smoothers: { ...previous.smoothers },
    rawAngles: { ...previous.rawAngles },
    smoothedAngles: { ...previous.smoothedAngles },
    pendingBilateral: { ...previous.pendingBilateral },
    lastTimestampMs: observation.timestampMs,
  };
  const events: MotionEvent[] = [];

  // Extract features and assess tracking quality for every active side.
  const features: Partial<Record<Side, SideFeatureResult>> = {};
  let allValid = true;
  let minQuality = 1;
  for (const side of state.activeSides) {
    const feature = extractSideFeature(observation, side, config);
    features[side] = feature;
    minQuality = Math.min(minQuality, feature.quality);
    if (!feature.valid || feature.angle === null) allValid = false;
  }

  if (!allValid) {
    const ts = observation.timestampMs;
    if (state.invalidSinceMs === null) {
      state.invalidSinceMs = ts;
    }
    const wasLost = state.tracking === "lost";
    state.tracking = wasLost ? "lost" : "uncertain";
    state.quality = minQuality;

    if (ts - state.invalidSinceMs > config.missingFrameTimeoutMs) {
      if (!wasLost) {
        if (hasCompletedEnd(state)) {
          state.partialReps += 1;
          events.push({
            type: "partialDiscarded",
            timestampMs: ts,
            side: config.sideMode === "bilateral" ? "both" : state.activeSides[0] ?? "right",
            reason: "tracking_lost",
            partialReps: state.partialReps,
          });
        }
        events.push({ type: "trackingLost", timestampMs: ts });
      }
      resetSides(state);
      state.pendingBilateral = {};
      state.smoothers = {};
      for (const side of state.activeSides) {
        state.smoothers[side] = createSmootherState();
      }
      state.tracking = "lost";
    }
    state.phase = combinedPhase(state);
    return { state, events };
  }

  // Valid observation.
  const ts = observation.timestampMs;
  const wasLost = state.tracking === "lost";
  const hadGap = state.invalidSinceMs !== null;
  if (hadGap) {
    const gapMs = state.lastValidTimestampMs === null ? 0 : ts - state.lastValidTimestampMs;
    if (gapMs <= config.missingFrameTimeoutMs) {
      // Do not bridge a visibility gap as continuous dwell time.
      interruptDwellTimers(state, ts);
    }
    state.invalidSinceMs = null;
    if (wasLost) {
      events.push({ type: "trackingRestored", timestampMs: ts });
    }
  }
  state.tracking = "ok";
  state.quality = minQuality;
  state.lastValidTimestampMs = ts;

  const repTemps = new Map<Side, PendingCycle>();

  for (const side of state.activeSides) {
    const feature = features[side]!;
    const raw = feature.angle!;
    state.rawAngles[side] = raw;

    let smoother = state.smoothers[side] ?? createSmootherState();
    const smoothedResult = stepSmoother(
      smoother,
      raw,
      ts,
      config.smoothingTauMs,
      config.medianWindow,
    );
    smoother = smoothedResult.state;
    state.smoothers[side] = smoother;
    const smoothed = smoothedResult.value;
    state.smoothedAngles[side] = smoothed;

    state.observedMinAngle =
      state.observedMinAngle === null ? smoothed : Math.min(state.observedMinAngle, smoothed);
    state.observedMaxAngle =
      state.observedMaxAngle === null ? smoothed : Math.max(state.observedMaxAngle, smoothed);

    const sideState = state.sides[side] ?? initialSideState();
    const result = stepSide(sideState, smoothed, feature.hipY, ts, config);
    state.sides[side] = result.state;

    if (result.rejected) {
      events.push({
        type: "cycleRejected",
        timestampMs: ts,
        side,
        reason: "too_fast",
      });
    }
    if (result.completed) {
      if (config.sideMode === "unilateral") {
        const repEvents = completeRep(state, ts, side, result.completed);
        events.push(...repEvents);
      } else {
        repTemps.set(side, result.completed);
        state.pendingBilateral[side] = result.completed;
      }
    }
  }

  if (config.sideMode === "bilateral") {
    const left = state.pendingBilateral.left;
    const right = state.pendingBilateral.right;
    if (left && right) {
      const startDiff = Math.abs(left.cycleStartMs - right.cycleStartMs);
      const endDiff = Math.abs(left.endStableAt - right.endStableAt);
      if (startDiff <= config.syncWindowMs && endDiff <= config.syncWindowMs) {
        const merged: PendingCycle = {
          cycleStartMs: Math.min(left.cycleStartMs, right.cycleStartMs),
          endStableAt: Math.max(left.endStableAt, right.endStableAt),
          completedAt: Math.max(left.completedAt, right.completedAt),
          minAngle: Math.min(left.minAngle, right.minAngle),
          maxAngle: Math.max(left.maxAngle, right.maxAngle),
          tempo: {
            startToEndMs: Math.max(left.tempo.startToEndMs, right.tempo.startToEndMs),
            returnMs: Math.max(left.tempo.returnMs, right.tempo.returnMs),
            totalMs: Math.max(left.tempo.totalMs, right.tempo.totalMs),
          },
        };
        state.pendingBilateral = {};
        events.push(...completeRep(state, ts, "both", merged));
      } else {
        // Too far apart: discard the unpaired side and report informational partial.
        const keep: Side = left.completedAt >= right.completedAt ? "left" : "right";
        const discard: Side = keep === "left" ? "right" : "left";
        state.pendingBilateral = { [keep]: state.pendingBilateral[keep] };
        if (Math.abs(left.completedAt - right.completedAt) > config.syncWindowMs) {
          state.partialReps += 1;
          events.push({
            type: "partialDiscarded",
            timestampMs: ts,
            side: discard,
            reason: "bilateral_unsynchronized",
            partialReps: state.partialReps,
          });
          state.pendingBilateral = { [keep]: state.pendingBilateral[keep] };
        }
      }
    }
    // Expire an unpaired pending cycle after the sync window.
    for (const side of ["left", "right"] as const) {
      const pending = state.pendingBilateral[side];
      if (pending && ts - pending.completedAt > config.syncWindowMs) {
        delete state.pendingBilateral[side];
        state.partialReps += 1;
        events.push({
          type: "partialDiscarded",
          timestampMs: ts,
          side,
          reason: "bilateral_unsynchronized",
          partialReps: state.partialReps,
        });
      }
    }
  }

  state.phase = combinedPhase(state);
  state.angle = combineAngles(state);
  return { state, events };
}

export type { TrackingStatus };
