import type { SmootherState } from "./smoothing";

export type Side = "left" | "right";

export type ExerciseId =
  | "biceps-curl"
  | "bodyweight-squat"
  | "push-up"
  | "lateral-raise"
  | "plank";

export type SideMode = "unilateral" | "bilateral";
export type ExerciseMode = "reps" | "timer";
export type ValueUnit = "reps" | "seconds";

/**
 * Official MediaPipe Pose landmark indices (33 landmarks).
 * UI code must reference these names, never raw numbers.
 */
export const LANDMARK = {
  nose: 0,
  leftEyeInner: 1,
  leftEye: 2,
  leftEyeOuter: 3,
  rightEyeInner: 4,
  rightEye: 5,
  rightEyeOuter: 6,
  leftEar: 7,
  rightEar: 8,
  mouthLeft: 9,
  mouthRight: 10,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftPinky: 17,
  rightPinky: 18,
  leftIndex: 19,
  rightIndex: 20,
  leftThumb: 21,
  rightThumb: 22,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
  leftHeel: 29,
  rightHeel: 30,
  leftFootIndex: 31,
  rightFootIndex: 32,
} as const;

export type LandmarkName = keyof typeof LANDMARK;
export const LANDMARK_COUNT = 33;

export interface Landmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
  presence?: number;
}

export interface PoseObservation {
  /** Monotonic timestamp in milliseconds supplied by the caller. */
  timestampMs: number;
  /** Session/set generation. Results from an older generation are rejected. */
  generationId: string | number;
  landmarks: readonly Landmark[] | null;
  /** Actual source pixel dimensions (not CSS viewport). */
  width: number;
  height: number;
  frameId?: number;
}

export interface JointAngleFeature {
  kind: "joint-angle";
  /** Landmark triplets [A, B, C] per side. Angle is measured at B. */
  triplets: { left?: readonly [number, number, number]; right?: readonly [number, number, number] };
  /** Additional landmarks that must be visible for tracking quality. */
  extraRequiredIds?: readonly number[];
  /** Optional displacement sanity check (used by squat). */
  hipDrop?: {
    hipId: number;
    /** Minimum normalized y displacement (downward) from start baseline. */
    minNormalizedDrop: number;
  };
  /** Optional check that body landmarks are visible (used by push-up). */
  requireBodyIds?: readonly number[];
}

export type Phase =
  | "IDLE"
  | "SEEK_START"
  | "START_STABLE"
  | "MOVING_TO_END"
  | "END_STABLE"
  | "RETURNING";

export interface ExerciseConfig {
  id: ExerciseId;
  ruleVersion: string;
  mode: ExerciseMode;
  valueUnit: ValueUnit;
  view: "side" | "front";
  feature: JointAngleFeature;
  startDirection: "gte" | "lte";
  endDirection: "gte" | "lte";
  startThreshold: number;
  endThreshold: number;
  hysteresis: number;
  dwellMs: number;
  minCycleMs: number;
  missingFrameTimeoutMs: number;
  minVisibility: number;
  frameMargin: number;
  sideMode: SideMode;
  side?: Side;
  syncWindowMs: number;
  smoothingTauMs: number;
  medianWindow: number;
  targetReps?: number;
}

export interface ExerciseMetadata {
  id: ExerciseId;
  namePt: string;
  nameEn: string;
  view: "side" | "front";
  mode: ExerciseMode;
  valueUnit: ValueUnit;
  sideMode: SideMode;
  instructionPt: string;
  instructionEn: string;
  defaultStartThreshold: number;
  defaultEndThreshold: number;
  startDirection: "gte" | "lte";
  endDirection: "gte" | "lte";
  defaultSide: Side;
  ruleVersion: string;
}

export type TrackingStatus = "idle" | "ok" | "uncertain" | "lost";

export interface TempoSummary {
  /** Start-stable completion to end-stable completion. */
  startToEndMs: number;
  /** End-stable completion to return-start-stable completion. */
  returnMs: number;
  totalMs: number;
}

export interface PendingCycle {
  cycleStartMs: number;
  endStableAt: number;
  completedAt: number;
  minAngle: number;
  maxAngle: number;
  tempo: TempoSummary;
}

export interface SideState {
  phase: Phase;
  phaseStartedAt: number | null;
  cycleStartMs: number | null;
  endStableAt: number | null;
  completedEnd: boolean;
  /** True after leaving the start zone toward the end position. */
  departedStart: boolean;
  cycleMinAngle: number | null;
  cycleMaxAngle: number | null;
  startBaselineHipY: number | null;
  lastValue: number | null;
}

export interface MotionState {
  configId: ExerciseId;
  ruleVersion: string;
  generationId: string | number | null;
  activeSides: Side[];
  sides: Partial<Record<Side, SideState>>;
  smoothers: Partial<Record<Side, SmootherState>>;
  rawAngles: Partial<Record<Side, number>>;
  smoothedAngles: Partial<Record<Side, number>>;
  /** Primary smoothed angle for UI (unilateral side or mean of bilateral sides). */
  angle: number | null;
  phase: Phase;
  tracking: TrackingStatus;
  reps: number;
  partialReps: number;
  targetReps: number | null;
  targetReached: boolean;
  observedMinAngle: number | null;
  observedMaxAngle: number | null;
  lastTimestampMs: number | null;
  lastValidTimestampMs: number | null;
  invalidSinceMs: number | null;
  lastRepAtMs: number | null;
  lastTempo: TempoSummary | null;
  pendingBilateral: Partial<Record<Side, PendingCycle>>;
  quality: number;
  staleUpdates: number;
}

export type MotionEvent =
  | {
      type: "rep";
      repIndex: number;
      count: number;
      timestampMs: number;
      side: Side | "both";
      minAngle: number;
      maxAngle: number;
      tempo: TempoSummary;
    }
  | { type: "targetReached"; timestampMs: number; targetReps: number; count: number }
  | { type: "trackingLost"; timestampMs: number }
  | { type: "trackingRestored"; timestampMs: number }
  | {
      type: "partialDiscarded";
      timestampMs: number;
      side: Side | "both";
      reason: "tracking_lost" | "bilateral_unsynchronized";
      partialReps: number;
    }
  | { type: "cycleRejected"; timestampMs: number; side: Side; reason: "too_fast" };
