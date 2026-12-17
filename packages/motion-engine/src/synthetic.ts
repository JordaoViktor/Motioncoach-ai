import { EXERCISE_METADATA, getExerciseConfig, type ExerciseConfigOptions } from "./exercises";
import {
  LANDMARK,
  LANDMARK_COUNT,
  type ExerciseId,
  type Landmark,
  type Side,
} from "./types";

export interface SyntheticOptions {
  reps?: number;
  fps?: number;
  width?: number;
  height?: number;
  initialHoldMs?: number;
  startHoldMs?: number;
  moveMs?: number;
  endHoldMs?: number;
  returnMs?: number;
  rightDelayMs?: number;
  side?: Side;
  config?: ExerciseConfigOptions;
  generationId?: string | number;
  startTimeMs?: number;
}

export interface SyntheticFrame {
  timestampMs: number;
  generationId: string | number;
  width: number;
  height: number;
  landmarks: Landmark[];
}

export interface SyntheticSequence {
  exerciseId: ExerciseId;
  label: "synthetic";
  ruleVersion: string;
  expectedReps: number;
  frames: SyntheticFrame[];
  width: number;
  height: number;
  fps: number;
}

interface TimelineOptions {
  initialHoldMs: number;
  startHoldMs: number;
  moveMs: number;
  endHoldMs: number;
  returnMs: number;
  reps: number;
  startAngle: number;
  endAngle: number;
}

function easeInOut(p: number): number {
  const clamped = Math.max(0, Math.min(1, p));
  return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

export function syntheticAngleAt(tMs: number, opts: TimelineOptions): { angle: number; phase: string } {
  const { initialHoldMs, startHoldMs, moveMs, endHoldMs, returnMs, reps, startAngle, endAngle } = opts;
  if (tMs <= initialHoldMs) {
    return { angle: startAngle, phase: "initial_hold" };
  }
  let local = tMs - initialHoldMs;
  const repMs = startHoldMs + moveMs + endHoldMs + returnMs;
  const repIndex = Math.min(reps - 1, Math.floor(local / repMs));
  local -= repIndex * repMs;

  if (local < moveMs) {
    const p = easeInOut(local / moveMs);
    return { angle: startAngle + (endAngle - startAngle) * p, phase: "move_to_end" };
  }
  local -= moveMs;
  if (local < endHoldMs) {
    return { angle: endAngle, phase: "end_hold" };
  }
  local -= endHoldMs;
  if (local < returnMs) {
    const p = easeInOut(local / returnMs);
    return { angle: endAngle + (startAngle - endAngle) * p, phase: "returning" };
  }
  local -= returnMs;
  if (local < startHoldMs || repIndex === reps - 1) {
    return { angle: startAngle, phase: "start_hold" };
  }
  return { angle: startAngle, phase: "start_hold" };
}

function rotate(vx: number, vy: number, degrees: number): { x: number; y: number } {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: vx * cos - vy * sin, y: vx * sin + vy * cos };
}

function baseLandmarks(): Landmark[] {
  const out: Landmark[] = [];
  for (let i = 0; i < LANDMARK_COUNT; i += 1) {
    out.push({ x: 0.5, y: 0.5, z: 0, visibility: 0.95, presence: 0.95 });
  }
  return out;
}

function setLm(landmarks: Landmark[], id: number, xPx: number, yPx: number, width: number, height: number): void {
  landmarks[id] = {
    x: xPx / width,
    y: yPx / height,
    z: 0,
    visibility: 0.95,
    presence: 0.95,
  };
}

export function buildSyntheticLandmarks(
  exerciseId: ExerciseId,
  side: Side,
  angleDeg: number,
  width = 640,
  height = 480,
): Landmark[] {
  return buildLandmarks(exerciseId, side, angleDeg, width, height);
}

function buildLandmarks(
  exerciseId: ExerciseId,
  side: Side,
  angleDeg: number,
  width: number,
  height: number,
): Landmark[] {
  const lm = baseLandmarks();
  const cx = width / 2;
  const cy = height / 2;

  if (exerciseId === "biceps-curl") {
    const elbow = { x: cx, y: cy + 20 };
    const upperLen = height * 0.27;
    const foreLen = height * 0.25;
    const shoulder = { x: elbow.x, y: elbow.y - upperLen };
    const rotated = rotate(0, -foreLen, -angleDeg);
    const wrist = { x: elbow.x + rotated.x, y: elbow.y + rotated.y };

    const s = side === "left" ? "left" : "right";
    setLm(lm, LANDMARK[`${s}Shoulder`], shoulder.x, shoulder.y, width, height);
    setLm(lm, LANDMARK[`${s}Elbow`], elbow.x, elbow.y, width, height);
    setLm(lm, LANDMARK[`${s}Wrist`], wrist.x, wrist.y, width, height);
    // Keep the opposite arm roughly symmetric and visible for front-camera demos.
    const other: Side = side === "left" ? "right" : "left";
    setLm(lm, LANDMARK[`${other}Shoulder`], shoulder.x + 60, shoulder.y, width, height);
    setLm(lm, LANDMARK[`${other}Elbow`], elbow.x + 60, elbow.y, width, height);
    setLm(lm, LANDMARK[`${other}Wrist`], wrist.x + 60, wrist.y, width, height);
    setLm(lm, LANDMARK.leftHip, cx - 30, cy + 120, width, height);
    setLm(lm, LANDMARK.rightHip, cx + 30, cy + 120, width, height);
    setLm(lm, LANDMARK.leftAnkle, cx - 30, cy + 200, width, height);
    setLm(lm, LANDMARK.rightAnkle, cx + 30, cy + 200, width, height);
    setLm(lm, LANDMARK.leftKnee, cx - 30, cy + 160, width, height);
    setLm(lm, LANDMARK.rightKnee, cx + 30, cy + 160, width, height);
    return lm;
  }

  if (exerciseId === "bodyweight-squat") {
    const knee = { x: cx, y: height * 0.68 };
    const ankle = { x: knee.x, y: height * 0.86 };
    const vLen = height * 0.18;
    const hipDir = rotate(0, vLen, angleDeg);
    const hip = { x: knee.x + hipDir.x, y: knee.y + hipDir.y };

    const s = side === "left" ? "left" : "right";
    setLm(lm, LANDMARK[`${s}Hip`], hip.x, hip.y, width, height);
    setLm(lm, LANDMARK[`${s}Knee`], knee.x, knee.y, width, height);
    setLm(lm, LANDMARK[`${s}Ankle`], ankle.x, ankle.y, width, height);
    const other: Side = side === "left" ? "right" : "left";
    setLm(lm, LANDMARK[`${other}Hip`], hip.x + 50, hip.y, width, height);
    setLm(lm, LANDMARK[`${other}Knee`], knee.x + 50, knee.y, width, height);
    setLm(lm, LANDMARK[`${other}Ankle`], ankle.x + 50, ankle.y, width, height);
    setLm(lm, LANDMARK[`${s}Shoulder`], hip.x, hip.y - height * 0.22, width, height);
    setLm(lm, LANDMARK[`${s}Elbow`], hip.x, hip.y - height * 0.1, width, height);
    setLm(lm, LANDMARK[`${s}Wrist`], hip.x, hip.y + height * 0.02, width, height);
    return lm;
  }

  if (exerciseId === "push-up") {
    const elbow = { x: cx, y: height * 0.62 };
    const upperLen = width * 0.2;
    const foreLen = width * 0.2;
    const shoulder = { x: elbow.x - upperLen, y: elbow.y };
    const rotated = rotate(-upperLen, 0, angleDeg);
    const wrist = { x: elbow.x + rotated.x, y: elbow.y + rotated.y };

    const s = side === "left" ? "left" : "right";
    const other: Side = side === "left" ? "right" : "left";
    setLm(lm, LANDMARK[`${s}Shoulder`], shoulder.x, shoulder.y, width, height);
    setLm(lm, LANDMARK[`${s}Elbow`], elbow.x, elbow.y, width, height);
    setLm(lm, LANDMARK[`${s}Wrist`], wrist.x, wrist.y, width, height);
    setLm(lm, LANDMARK[`${other}Shoulder`], shoulder.x, shoulder.y + 12, width, height);
    setLm(lm, LANDMARK[`${other}Elbow`], elbow.x, elbow.y + 12, width, height);
    setLm(lm, LANDMARK[`${other}Wrist`], wrist.x, wrist.y + 12, width, height);
    const hipX = cx + width * 0.16;
    const kneeX = cx + width * 0.24;
    const ankleX = cx + width * 0.31;
    setLm(lm, LANDMARK.leftHip, hipX, height * 0.62, width, height);
    setLm(lm, LANDMARK.rightHip, hipX, height * 0.65, width, height);
    setLm(lm, LANDMARK.leftKnee, kneeX, height * 0.64, width, height);
    setLm(lm, LANDMARK.rightKnee, kneeX, height * 0.66, width, height);
    setLm(lm, LANDMARK.leftAnkle, ankleX, height * 0.66, width, height);
    setLm(lm, LANDMARK.rightAnkle, ankleX, height * 0.68, width, height);
    return lm;
  }

  if (exerciseId === "plank") {
    const hip = { x: cx + width * 0.02, y: height * 0.62 };
    const segLen = width * 0.28;
    const shoulder = { x: hip.x - segLen, y: hip.y };
    const rotatedAnkle = rotate(-segLen, 0, angleDeg);
    const ankle = { x: hip.x + rotatedAnkle.x, y: hip.y + rotatedAnkle.y };
    const knee = {
      x: hip.x + rotatedAnkle.x * 0.5,
      y: hip.y + rotatedAnkle.y * 0.5,
    };
    const elbow = { x: shoulder.x, y: shoulder.y + height * 0.16 };
    const wrist = { x: shoulder.x + width * 0.03, y: shoulder.y + height * 0.27 };

    const ids = {
      lShoulder: LANDMARK.leftShoulder,
      rShoulder: LANDMARK.rightShoulder,
      lElbow: LANDMARK.leftElbow,
      rElbow: LANDMARK.rightElbow,
      lWrist: LANDMARK.leftWrist,
      rWrist: LANDMARK.rightWrist,
      lHip: LANDMARK.leftHip,
      rHip: LANDMARK.rightHip,
      lKnee: LANDMARK.leftKnee,
      rKnee: LANDMARK.rightKnee,
      lAnkle: LANDMARK.leftAnkle,
      rAnkle: LANDMARK.rightAnkle,
    };
    setLm(lm, ids.lShoulder, shoulder.x, shoulder.y, width, height);
    setLm(lm, ids.rShoulder, shoulder.x, shoulder.y + 10, width, height);
    setLm(lm, ids.lElbow, elbow.x, elbow.y, width, height);
    setLm(lm, ids.rElbow, elbow.x, elbow.y + 10, width, height);
    setLm(lm, ids.lWrist, wrist.x, wrist.y, width, height);
    setLm(lm, ids.rWrist, wrist.x, wrist.y + 10, width, height);
    setLm(lm, ids.lHip, hip.x, hip.y, width, height);
    setLm(lm, ids.rHip, hip.x, hip.y + 10, width, height);
    setLm(lm, ids.lKnee, knee.x, knee.y, width, height);
    setLm(lm, ids.rKnee, knee.x, knee.y + 10, width, height);
    setLm(lm, ids.lAnkle, ankle.x, ankle.y, width, height);
    setLm(lm, ids.rAnkle, ankle.x, ankle.y + 10, width, height);
    void side;
    return lm;
  }

  // lateral-raise
  const isLeft = side === "left";
  const shoulderX = cx + (isLeft ? -width * 0.12 : width * 0.12);
  const shoulderY = height * 0.38;
  const hipY = height * 0.72;
  const armLen = height * 0.3;
  const rotated = rotate(0, armLen, isLeft ? angleDeg : -angleDeg);
  const elbow = { x: shoulderX + rotated.x, y: shoulderY + rotated.y };

  setLm(
    lm,
    isLeft ? LANDMARK.leftShoulder : LANDMARK.rightShoulder,
    shoulderX,
    shoulderY,
    width,
    height,
  );
  setLm(lm, isLeft ? LANDMARK.leftHip : LANDMARK.rightHip, shoulderX, hipY, width, height);
  setLm(lm, isLeft ? LANDMARK.leftElbow : LANDMARK.rightElbow, elbow.x, elbow.y, width, height);
  setLm(
    lm,
    isLeft ? LANDMARK.leftWrist : LANDMARK.rightWrist,
    elbow.x + rotated.x * 0.6,
    elbow.y + rotated.y * 0.6,
    width,
    height,
  );

  // Mirror fill for the other side if not explicitly provided.
  const other = isLeft ? "right" : "left";
  const otherX = cx + (isLeft ? width * 0.12 : -width * 0.12);
  setLm(lm, LANDMARK[`${other}Shoulder`], otherX, shoulderY, width, height);
  setLm(lm, LANDMARK[`${other}Hip`], otherX, hipY, width, height);
  setLm(lm, LANDMARK[`${other}Elbow`], otherX, shoulderY + armLen, width, height);
  setLm(lm, LANDMARK[`${other}Wrist`], otherX, shoulderY + armLen * 1.3, width, height);
  return lm;
}

export interface SyntheticHoldOptions {
  durationMs?: number;
  fps?: number;
  width?: number;
  height?: number;
  angleDeg?: number;
  side?: Side;
  generationId?: string | number;
  startTimeMs?: number;
}

export interface SyntheticHoldSequence {
  exerciseId: ExerciseId;
  label: "synthetic";
  ruleVersion: string;
  expectedSeconds: number;
  durationMs: number;
  frames: SyntheticFrame[];
  width: number;
  height: number;
  fps: number;
}

export function generateSyntheticHoldSequence(
  exerciseId: ExerciseId = "plank",
  options: SyntheticHoldOptions = {},
): SyntheticHoldSequence {
  const meta = EXERCISE_METADATA[exerciseId];
  const config = getExerciseConfig(exerciseId);
  const fps = options.fps ?? 30;
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const durationMs = options.durationMs ?? 6500;
  const angleDeg = options.angleDeg ?? Math.min(178, meta.defaultStartThreshold + 20);
  const startTimeMs = options.startTimeMs ?? 0;
  const generationId = options.generationId ?? "synthetic-hold-1";
  const side: Side = options.side ?? (config.side ?? "right");
  const stepMs = 1000 / fps;
  const frames: SyntheticFrame[] = [];
  for (let t = 0; t <= durationMs; t += stepMs) {
    let timestampMs = startTimeMs + Math.round(t);
    if (frames.length > 0 && timestampMs <= frames[frames.length - 1]!.timestampMs) {
      timestampMs = frames[frames.length - 1]!.timestampMs + 1;
    }
    frames.push({
      timestampMs,
      generationId,
      width,
      height,
      landmarks: buildLandmarks(exerciseId, side, angleDeg, width, height),
    });
  }
  const expectedSeconds = Math.max(0, Math.round((durationMs - config.dwellMs) / 1000));
  return {
    exerciseId,
    label: "synthetic",
    ruleVersion: config.ruleVersion,
    expectedSeconds,
    durationMs,
    frames,
    width,
    height,
    fps,
  };
}

export function generateSyntheticSequence(
  exerciseId: ExerciseId,
  options: SyntheticOptions = {},
): SyntheticSequence {
  const meta = EXERCISE_METADATA[exerciseId];
  const config = getExerciseConfig(exerciseId, options.config);
  const fps = options.fps ?? 30;
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const reps = options.reps ?? 3;
  const initialHoldMs = options.initialHoldMs ?? 400;
  const startHoldMs = options.startHoldMs ?? 350;
  const moveMs = options.moveMs ?? 450;
  const endHoldMs = options.endHoldMs ?? 350;
  const returnMs = options.returnMs ?? 450;
  const startTimeMs = options.startTimeMs ?? 0;
  const generationId = options.generationId ?? "synthetic-1";
  const rightDelayMs = options.rightDelayMs ?? 0;

  const startAngle =
    meta.startDirection === "gte"
      ? Math.min(175, meta.defaultStartThreshold + 15)
      : Math.max(5, meta.defaultStartThreshold - 10);
  const endAngle =
    meta.endDirection === "lte"
      ? Math.max(10, meta.defaultEndThreshold - 20)
      : Math.min(170, meta.defaultEndThreshold + 20);

  const timeline: TimelineOptions = {
    initialHoldMs,
    startHoldMs,
    moveMs,
    endHoldMs,
    returnMs,
    reps,
    startAngle,
    endAngle,
  };

  const repDuration = startHoldMs + moveMs + endHoldMs + returnMs;
  const totalMs = initialHoldMs + reps * repDuration + rightDelayMs + 100;
  const stepMs = 1000 / fps;
  const frames: SyntheticFrame[] = [];

  let firstTime: number | null = null;
  for (let t = 0; t <= totalMs; t += stepMs) {
    let timestampMs = startTimeMs + Math.round(t);
    if (firstTime === null) firstTime = timestampMs;
    if (frames.length > 0) {
      const prev = frames[frames.length - 1]!.timestampMs;
      if (timestampMs <= prev) timestampMs = prev + 1;
    }
    const leftSide: Side = options.side ?? (config.side ?? "right");
    if (config.sideMode === "bilateral") {
      const leftAngle = syntheticAngleAt(t, timeline).angle;
      const rightAngle = syntheticAngleAt(Math.max(0, t - rightDelayMs), timeline).angle;
      const leftLm = buildLandmarks(exerciseId, "left", leftAngle, width, height);
      const rightLm = buildLandmarks(exerciseId, "right", rightAngle, width, height);
      // Merge left/right side landmarks into a single 33-point frame.
      const merged = baseLandmarks();
      const leftIds = [
        LANDMARK.leftShoulder,
        LANDMARK.leftElbow,
        LANDMARK.leftWrist,
        LANDMARK.leftHip,
        LANDMARK.leftKnee,
        LANDMARK.leftAnkle,
      ];
      const rightIds = [
        LANDMARK.rightShoulder,
        LANDMARK.rightElbow,
        LANDMARK.rightWrist,
        LANDMARK.rightHip,
        LANDMARK.rightKnee,
        LANDMARK.rightAnkle,
      ];
      for (const id of leftIds) merged[id] = leftLm[id]!;
      for (const id of rightIds) merged[id] = rightLm[id]!;
      frames.push({
        timestampMs,
        generationId,
        width,
        height,
        landmarks: merged,
      });
    } else {
      const value = syntheticAngleAt(t, timeline).angle;
      frames.push({
        timestampMs,
        generationId,
        width,
        height,
        landmarks: buildLandmarks(exerciseId, leftSide, value, width, height),
      });
    }
  }

  return {
    exerciseId,
    label: "synthetic",
    ruleVersion: config.ruleVersion,
    expectedReps: reps,
    frames,
    width,
    height,
    fps,
  };
}
