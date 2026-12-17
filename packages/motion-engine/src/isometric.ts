import { measureObservation } from "./engine";
import type {
  ExerciseConfig,
  PoseObservation,
  TrackingStatus,
} from "./types";

export interface HoldState {
  configId: ExerciseConfig["id"];
  ruleVersion: string;
  generationId: string | number | null;
  tracking: TrackingStatus;
  holding: boolean;
  stableSinceMs: number | null;
  holdStartedAtMs: number | null;
  holdLastValidMs: number | null;
  accumulatedMs: number;
  /** Live accumulated hold time (includes current holding segment). */
  elapsedMs: number;
  interruptions: number;
  targetReps: number | null;
  targetReached: boolean;
  observedMinAngle: number | null;
  observedMaxAngle: number | null;
  angle: number | null;
  quality: number;
  lastTimestampMs: number | null;
  lastValidTimestampMs: number | null;
  invalidSinceMs: number | null;
  staleUpdates: number;
}

export type HoldEvent =
  | {
      type: "holdStarted";
      timestampMs: number;
      resumed: boolean;
      elapsedMs: number;
    }
  | {
      type: "holdInterrupted";
      timestampMs: number;
      reason: "position_lost" | "tracking_lost";
      elapsedMs: number;
      interruptions: number;
    }
  | { type: "targetReached"; timestampMs: number; targetSeconds: number; elapsedMs: number }
  | { type: "trackingLost"; timestampMs: number }
  | { type: "trackingRestored"; timestampMs: number };

export interface HoldInitOptions {
  elapsedMs?: number;
  interruptions?: number;
  observedMinAngle?: number | null;
  observedMaxAngle?: number | null;
}

export function createHoldTracker(
  config: ExerciseConfig,
  generationId: string | number | null = null,
  options: HoldInitOptions = {},
): HoldState {
  const targetReps = config.targetReps ?? null;
  const elapsedMs = options.elapsedMs ?? 0;
  return {
    configId: config.id,
    ruleVersion: config.ruleVersion,
    generationId,
    tracking: "idle",
    holding: false,
    stableSinceMs: null,
    holdStartedAtMs: null,
    holdLastValidMs: null,
    accumulatedMs: elapsedMs,
    elapsedMs,
    interruptions: options.interruptions ?? 0,
    targetReps,
    targetReached: targetReps !== null && elapsedMs >= targetReps * 1000,
    observedMinAngle: options.observedMinAngle ?? null,
    observedMaxAngle: options.observedMaxAngle ?? null,
    angle: null,
    quality: 0,
    lastTimestampMs: null,
    lastValidTimestampMs: null,
    invalidSinceMs: null,
    staleUpdates: 0,
  };
}

/**
 * Pure isometric hold timer for plank-like exercises (Phase 2).
 * Counts elapsed time only while tracking is valid and the configured position
 * condition holds; interruptions are reported separately from hold time.
 * No medical form assessment is performed.
 */
export function updateHold(
  previous: HoldState,
  observation: PoseObservation,
  config: ExerciseConfig,
): { state: HoldState; events: HoldEvent[] } {
  if (previous.generationId !== null && observation.generationId !== previous.generationId) {
    return {
      state: { ...previous, staleUpdates: previous.staleUpdates + 1 },
      events: [],
    };
  }
  if (previous.lastTimestampMs !== null && observation.timestampMs <= previous.lastTimestampMs) {
    return {
      state: { ...previous, staleUpdates: previous.staleUpdates + 1 },
      events: [],
    };
  }

  const ts = observation.timestampMs;
  const state: HoldState = {
    ...previous,
    generationId: previous.generationId ?? observation.generationId,
    lastTimestampMs: ts,
  };
  const events: HoldEvent[] = [];
  const measured = measureObservation(observation, config);
  const valid = measured.allValid && (measured.sides[config.side ?? "right"]?.angle ?? null) !== null;
  const rawAngle =
    measured.sides[config.side ?? "right"]?.angle ??
    Object.values(measured.sides).find((s) => typeof s.angle === "number")?.angle ??
    null;
  state.quality = measured.minQuality;

  if (!valid || rawAngle === null) {
    if (state.invalidSinceMs === null) state.invalidSinceMs = ts;
    const wasLost = state.tracking === "lost";
    state.tracking = wasLost ? "lost" : "uncertain";

    if (state.holding && state.holdStartedAtMs !== null) {
      const lastGood = state.holdLastValidMs ?? state.holdStartedAtMs;
      state.accumulatedMs += Math.max(0, lastGood - state.holdStartedAtMs);
      state.elapsedMs = state.accumulatedMs;
      state.holding = false;
      state.holdStartedAtMs = null;
      state.holdLastValidMs = null;
      state.stableSinceMs = null;
      state.interruptions += 1;
      events.push({
        type: "holdInterrupted",
        timestampMs: ts,
        reason: "tracking_lost",
        elapsedMs: state.elapsedMs,
        interruptions: state.interruptions,
      });
    } else {
      state.stableSinceMs = null;
    }

    if (ts - state.invalidSinceMs > config.missingFrameTimeoutMs) {
      if (!wasLost) events.push({ type: "trackingLost", timestampMs: ts });
      state.tracking = "lost";
    }
    return { state, events };
  }

  // Valid observation.
  const wasLost = state.tracking === "lost";
  const hadGap = state.invalidSinceMs !== null;
  state.invalidSinceMs = null;
  state.tracking = "ok";
  state.lastValidTimestampMs = ts;
  state.angle = rawAngle;
  state.observedMinAngle =
    state.observedMinAngle === null ? rawAngle : Math.min(state.observedMinAngle, rawAngle);
  state.observedMaxAngle =
    state.observedMaxAngle === null ? rawAngle : Math.max(state.observedMaxAngle, rawAngle);
  if (wasLost) events.push({ type: "trackingRestored", timestampMs: ts });

  const conditionStrong = rawAngle >= config.startThreshold;
  const conditionStay = rawAngle >= config.startThreshold - config.hysteresis;

  if (state.holding && state.holdStartedAtMs !== null) {
    if (conditionStay) {
      state.holdLastValidMs = ts;
      state.elapsedMs = state.accumulatedMs + Math.max(0, ts - state.holdStartedAtMs);
    } else {
      const lastGood = state.holdLastValidMs ?? state.holdStartedAtMs;
      state.accumulatedMs += Math.max(0, lastGood - state.holdStartedAtMs);
      state.elapsedMs = state.accumulatedMs;
      state.holding = false;
      state.holdStartedAtMs = null;
      state.holdLastValidMs = null;
      state.stableSinceMs = null;
      state.interruptions += 1;
      events.push({
        type: "holdInterrupted",
        timestampMs: ts,
        reason: "position_lost",
        elapsedMs: state.elapsedMs,
        interruptions: state.interruptions,
      });
    }
  } else {
    if (hadGap) state.stableSinceMs = null;
    if (conditionStrong) {
      if (state.stableSinceMs === null) state.stableSinceMs = ts;
      if (ts - state.stableSinceMs >= config.dwellMs) {
        state.holding = true;
        state.holdStartedAtMs = ts;
        state.holdLastValidMs = ts;
        state.stableSinceMs = null;
        state.elapsedMs = state.accumulatedMs;
        events.push({
          type: "holdStarted",
          timestampMs: ts,
          resumed: state.interruptions > 0,
          elapsedMs: state.elapsedMs,
        });
      }
    } else {
      state.stableSinceMs = null;
    }
    state.elapsedMs = state.holding
      ? state.accumulatedMs + Math.max(0, ts - (state.holdStartedAtMs ?? ts))
      : state.accumulatedMs;
  }

  if (
    state.targetReps !== null &&
    !state.targetReached &&
    state.elapsedMs >= state.targetReps * 1000
  ) {
    state.targetReached = true;
    events.push({
      type: "targetReached",
      timestampMs: ts,
      targetSeconds: state.targetReps,
      elapsedMs: state.elapsedMs,
    });
  }
  return { state, events };
}

export function holdElapsedSeconds(state: HoldState): number {
  return Math.max(0, Math.round(state.elapsedMs / 1000));
}
