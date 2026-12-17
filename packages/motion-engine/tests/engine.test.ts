import { describe, expect, it } from "vitest";
import {
  buildSyntheticLandmarks,
  createTracker,
  generateSyntheticSequence,
  getExerciseConfig,
  updateMotion,
  type ExerciseId,
  type Landmark,
  type MotionEvent,
  type MotionState,
  type PoseObservation,
  type Side,
} from "../src";

function runSequence(
  exerciseId: ExerciseId,
  sequenceFrames: PoseObservation[],
  options?: Parameters<typeof getExerciseConfig>[1],
) {
  const config = getExerciseConfig(exerciseId, options);
  let state = createTracker(config, sequenceFrames[0]?.generationId ?? "gen-1");
  const allEvents: MotionEvent[] = [];
  for (const frame of sequenceFrames) {
    const result = updateMotion(state, frame, config);
    state = result.state;
    allEvents.push(...result.events);
  }
  return { state, events: allEvents, config };
}

function sequenceToObservations(
  sequence: ReturnType<typeof generateSyntheticSequence>,
): PoseObservation[] {
  return sequence.frames.map((f) => ({
    timestampMs: f.timestampMs,
    generationId: f.generationId,
    landmarks: f.landmarks,
    width: f.width,
    height: f.height,
  }));
}

function makeAngleFrames(
  exerciseId: ExerciseId,
  side: Side,
  angles: number[],
  opts: { startMs?: number; stepMs?: number; generationId?: string | number } = {},
): PoseObservation[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 33;
  return angles.map((angle, i) => ({
    timestampMs: startMs + i * stepMs,
    generationId: opts.generationId ?? "gen-1",
    width: 640,
    height: 480,
    landmarks: buildSyntheticLandmarks(exerciseId, side, angle),
  }));
}

function hideLandmarks(landmarks: readonly Landmark[], ids: number[], visibility = 0.1): Landmark[] {
  return landmarks.map((lm, i) =>
    ids.includes(i) ? { ...lm, visibility } : { ...lm },
  );
}

describe("motion engine full cycles", () => {
  for (const exercise of [
    "biceps-curl",
    "bodyweight-squat",
    "push-up",
    "lateral-raise",
  ] as ExerciseId[]) {
    it(`counts exact full cycles for ${exercise}`, () => {
      const sequence = generateSyntheticSequence(exercise, { reps: 3 });
      const { state, events } = runSequence(exercise, sequenceToObservations(sequence));
      expect(state.reps).toBe(3);
      expect(events.filter((e) => e.type === "rep")).toHaveLength(3);
      expect(state.tracking).toBe("ok");
      // Final state returns to the start-side hold.
      expect(state.observedMinAngle).not.toBeNull();
      expect(state.observedMaxAngle).not.toBeNull();
      expect(state.observedMinAngle!).toBeLessThan(state.observedMaxAngle!);
    });
  }

  it("emits unique rep indices and estimated tempo", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 2 });
    const { events } = runSequence("biceps-curl", sequenceToObservations(sequence));
    const reps = events.filter((e) => e.type === "rep");
    expect(reps.map((r) => (r.type === "rep" ? r.repIndex : 0))).toEqual([1, 2]);
    const first = reps[0];
    if (first?.type !== "rep") throw new Error("expected rep");
    expect(first.tempo.totalMs).toBeGreaterThanOrEqual(400);
    expect(first.tempo.startToEndMs).toBeGreaterThan(0);
    expect(first.tempo.returnMs).toBeGreaterThan(0);
  });

  it("fires targetReached exactly once and keeps counting extra valid reps", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 4 });
    const { state, events } = runSequence(
      "biceps-curl",
      sequenceToObservations(sequence),
      { targetReps: 2 },
    );
    expect(state.reps).toBe(4);
    const targetEvents = events.filter((e) => e.type === "targetReached");
    expect(targetEvents).toHaveLength(1);
    expect(targetEvents[0]).toMatchObject({ targetReps: 2, count: 2 });
    expect(state.targetReached).toBe(true);
  });
});

describe("false positive protection", () => {
  it("counts zero on a static start hold", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    const staticFrames = sequence.frames.filter((f) => f.timestampMs < 350);
    // Repeat to exceed any timeout without changing pose.
    const repeated: PoseObservation[] = [];
    for (let i = 0; i < 60; i += 1) {
      repeated.push({
        timestampMs: 1000 + i * 33,
        generationId: "gen-1",
        width: 640,
        height: 480,
        landmarks: staticFrames[0]!.landmarks,
      });
    }
    const { state } = runSequence("biceps-curl", repeated);
    expect(state.reps).toBe(0);
  });

  it("does not count oscillation around thresholds without stable dwell", () => {
    // Hold start, then bounce around the flexed threshold without holding it.
    const angles = [
      ...Array(14).fill(165), // start stable
      ...Array.from({ length: 80 }, (_, i) => (i % 2 === 0 ? 60 : 72)),
    ];
    const frames = makeAngleFrames("biceps-curl", "right", angles);
    const { state } = runSequence("biceps-curl", frames);
    expect(state.reps).toBe(0);
  });

  it("does not count a partial cycle", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    const partialFrames = sequence.frames.filter((f) => f.timestampMs <= 1250);
    const { state, events } = runSequence(
      "biceps-curl",
      partialFrames.map((f) => ({ ...f, generationId: "gen-1" })),
    );
    expect(state.reps).toBe(0);
    expect(events.filter((e) => e.type === "rep")).toHaveLength(0);
  });

  it("handles reversal before reaching end without incrementing", () => {
    const angles = [
      ...Array(14).fill(165),
      ...Array.from({ length: 10 }, (_, i) => 165 - i * 5), // move toward end
      ...Array.from({ length: 14 }, () => 165), // return to start
      ...Array.from({ length: 10 }, (_, i) => 165 - i * 5),
      ...Array.from({ length: 14 }, () => 165),
    ];
    const frames = makeAngleFrames("biceps-curl", "right", angles);
    const { state } = runSequence("biceps-curl", frames);
    expect(state.reps).toBe(0);
  });

  it("rejects too-fast cycles below minCycleMs", () => {
    const config = getExerciseConfig("biceps-curl", { minCycleMs: 4000, dwellMs: 50 });
    // Fast up/down cycle (~600ms total), below configured minimum.
    const angles: number[] = [];
    for (let i = 0; i < 12; i += 1) angles.push(165);
    for (let i = 0; i < 7; i += 1) angles.push(165 - (i + 1) * 18); // to ~39
    for (let i = 0; i < 8; i += 1) angles.push(39);
    for (let i = 0; i < 7; i += 1) angles.push(39 + (i + 1) * 18);
    for (let i = 0; i < 14; i += 1) angles.push(165);
    const frames = makeAngleFrames("biceps-curl", "right", angles, { stepMs: 33 });
    const { state, events } = runSequence("biceps-curl", frames, { minCycleMs: 4000, dwellMs: 50 });
    expect(state.reps).toBe(0);
    expect(events.some((e) => e.type === "cycleRejected")).toBe(true);
    expect(config.minCycleMs).toBe(4000);
  });

  it("rejects squat end when hip does not displace", () => {
    const sequence = generateSyntheticSequence("bodyweight-squat", {
      reps: 2,
      config: { side: "right" },
    });
    // Keep the right hip fixed at the standing baseline while the knee angle changes.
    const hipBaselineY = sequence.frames[0]!.landmarks[24]!.y;
    const frames: PoseObservation[] = sequence.frames.map((f) => {
      const landmarks = f.landmarks.map((lm, idx) =>
        idx === 24 ? { ...lm, y: hipBaselineY } : lm,
      );
      return {
        timestampMs: f.timestampMs,
        generationId: "gen-1",
        width: f.width,
        height: f.height,
        landmarks,
      };
    });
    const { state } = runSequence("bodyweight-squat", frames, { side: "right" });
    expect(state.reps).toBe(0);
  });

  it("requires body landmarks for push-up", () => {
    const sequence = generateSyntheticSequence("push-up", { reps: 1 });
    const frames: PoseObservation[] = sequence.frames.map((f) => ({
      timestampMs: f.timestampMs,
      generationId: "gen-1",
      width: f.width,
      height: f.height,
      landmarks: hideLandmarks(f.landmarks, [28], 0.2), // right ankle hidden
    }));
    const { state } = runSequence("push-up", frames);
    expect(state.reps).toBe(0);
    expect(state.tracking).not.toBe("ok");
  });
});

describe("tracking quality and ordering", () => {
  it("freezes counter, marks uncertainty and discards stale partial after timeout", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    // End hold reaches completed end around 1000-1150ms; cut before return.
    const beforeLoss = sequence.frames
      .filter((f) => f.timestampMs <= 1220)
      .map((f) => ({ ...f, generationId: "gen-1" }));
    const badFrame = beforeLoss[beforeLoss.length - 1]!;
    const hidden = hideLandmarks(badFrame.landmarks, [13, 14, 15, 16], 0.1);
    const invalidFrames: PoseObservation[] = [];
    for (let i = 1; i <= 8; i += 1) {
      invalidFrames.push({
        timestampMs: badFrame.timestampMs + i * 100,
        generationId: "gen-1",
        width: 640,
        height: 480,
        landmarks: hidden,
      });
    }
    const { state, events } = runSequence("biceps-curl", [...beforeLoss, ...invalidFrames]);
    expect(state.reps).toBe(0);
    expect(state.tracking).toBe("lost");
    expect(state.partialReps).toBe(1);
    expect(events.some((e) => e.type === "trackingLost")).toBe(true);
    expect(events.some((e) => e.type === "partialDiscarded")).toBe(true);
  });

  it("does not bridge a long tracking gap", () => {
    const firstHalf = makeAngleFrames("biceps-curl", "right", Array(25).fill(165), {
      startMs: 0,
    });
    const hidden = hideLandmarks(firstHalf[0]!.landmarks!, [13, 14, 15], 0.05);
    const gapFrames: PoseObservation[] = [];
    for (let i = 1; i <= 10; i += 1) {
      gapFrames.push({
        timestampMs: 1000 + i * 100,
        generationId: "gen-1",
        width: 640,
        height: 480,
        landmarks: hidden,
      });
    }
    // Re-enter directly at end angle: must not count because start wasn't re-established.
    const endFrames = makeAngleFrames(
      "biceps-curl",
      "right",
      [...Array(20).fill(45), ...Array(20).fill(165)],
      { startMs: 2100 },
    );
    const { state } = runSequence("biceps-curl", [...firstHalf, ...gapFrames, ...endFrames]);
    expect(state.reps).toBe(0);
  });

  it("restores tracking after a gap and emits trackingRestored", () => {
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    const frames = sequenceToObservations(sequence);
    const split = Math.floor(frames.length / 2);
    const hidden = hideLandmarks(frames[split]!.landmarks!, [13, 14, 15], 0.05);
    const gap: PoseObservation[] = [];
    for (let i = 1; i <= 7; i += 1) {
      gap.push({
        timestampMs: frames[split]!.timestampMs + i * 100,
        generationId: frames[split]!.generationId,
        width: 640,
        height: 480,
        landmarks: hidden,
      });
    }
    const shifted = frames.slice(split + 1).map((f, i) => ({
      ...f,
      timestampMs: frames[split]!.timestampMs + 700 + i * 33,
    }));
    const { state, events } = runSequence("biceps-curl", [...frames.slice(0, split), ...gap, ...shifted]);
    expect(state.tracking).toBe("ok");
    expect(events.some((e) => e.type === "trackingRestored")).toBe(true);
    expect(state.reps).toBe(0); // long gap invalidated the cycle
  });

  it("ignores duplicate and out-of-order timestamps", () => {
    const config = getExerciseConfig("biceps-curl");
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    const frames = sequenceToObservations(sequence);
    let state = createTracker(config, frames[0]!.generationId);
    let count = 0;
    for (const frame of frames) {
      const result = updateMotion(state, frame, config);
      state = result.state;
      // Send the same frame a second time with the same timestamp.
      const dup = updateMotion(state, frame, config);
      state = dup.state;
      // And an older timestamp.
      const older = updateMotion(state, { ...frame, timestampMs: frame.timestampMs - 10 }, config);
      state = older.state;
      count += result.events.filter((e) => e.type === "rep").length;
    }
    expect(count).toBe(1);
    expect(state.staleUpdates).toBeGreaterThan(0);
  });

  it("ignores observations from stale generations", () => {
    const config = getExerciseConfig("biceps-curl");
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 2 });
    const frames = sequenceToObservations(sequence);
    let state = createTracker(config, "gen-new");
    for (const frame of frames) {
      const result = updateMotion(state, { ...frame, generationId: "gen-old" }, config);
      state = result.state;
      expect(result.events).toHaveLength(0);
    }
    expect(state.reps).toBe(0);
    expect(state.staleUpdates).toBe(frames.length);
  });

  it("applies smoothing reset when tracker is recreated for a new set", () => {
    const config = getExerciseConfig("biceps-curl");
    const sequence = generateSyntheticSequence("biceps-curl", { reps: 1 });
    const frames = sequenceToObservations(sequence);
    let first = createTracker(config, frames[0]!.generationId);
    for (const frame of frames) {
      first = updateMotion(first, frame, config).state;
    }
    expect(first.reps).toBe(1);
    const second = createTracker(config, "gen-2");
    expect(second.reps).toBe(0);
    expect(second.generationId).toBe("gen-2");
  });
});

describe("bilateral lateral raise semantics", () => {
  it("counts synchronized bilateral cycle as one rep", () => {
    const sequence = generateSyntheticSequence("lateral-raise", { reps: 3 });
    const { state, events } = runSequence("lateral-raise", sequenceToObservations(sequence));
    expect(state.reps).toBe(3);
    expect(events.filter((e) => e.type === "rep").every((e) => e.type === "rep" && e.side === "both")).toBe(true);
  });

  it("does not duplicate counts when sides are slightly asynchronous within window", () => {
    const sequence = generateSyntheticSequence("lateral-raise", {
      reps: 2,
      rightDelayMs: 200,
    });
    const { state } = runSequence("lateral-raise", sequenceToObservations(sequence));
    expect(state.reps).toBe(2);
  });

  it("discards unsynchronized sides outside sync window", () => {
    const sequence = generateSyntheticSequence("lateral-raise", {
      reps: 2,
      rightDelayMs: 900,
    });
    const { state, events } = runSequence("lateral-raise", sequenceToObservations(sequence));
    expect(state.reps).toBe(0);
    expect(state.partialReps).toBeGreaterThanOrEqual(1);
    expect(events.some((e) => e.type === "partialDiscarded")).toBe(true);
  });

  it("supports unilateral mode for lateral raise with explicit side", () => {
    const sequence = generateSyntheticSequence("lateral-raise", {
      reps: 2,
      config: { sideMode: "unilateral", side: "left" },
    });
    const { state } = runSequence("lateral-raise", sequenceToObservations(sequence), {
      sideMode: "unilateral",
      side: "left",
    });
    expect(state.reps).toBe(2);
  });
});
