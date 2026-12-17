import { describe, expect, it } from "vitest";
import {
  buildSyntheticLandmarks,
  createHoldTracker,
  generateSyntheticHoldSequence,
  getExerciseConfig,
  holdElapsedSeconds,
  updateHold,
  type PoseObservation,
} from "../src";

function framesFromAngles(
  angles: number[],
  options: { startMs?: number; stepMs?: number; generationId?: string | number; hidden?: boolean } = {},
): PoseObservation[] {
  const startMs = options.startMs ?? 0;
  const stepMs = options.stepMs ?? 33;
  return angles.map((angle, i) => {
    const landmarks = buildSyntheticLandmarks("plank", "right", angle);
    if (options.hidden) {
      for (const idx of [11, 12, 21, 22, 23, 24]) {
        landmarks[idx] = { ...landmarks[idx]!, visibility: 0.1 };
      }
    }
    return {
      timestampMs: startMs + i * stepMs,
      generationId: options.generationId ?? "plank-gen",
      width: 640,
      height: 480,
      landmarks,
    };
  });
}

function runHold(observations: PoseObservation[], targetReps?: number) {
  const config = getExerciseConfig("plank", { targetReps });
  let state = createHoldTracker(config, observations[0]?.generationId ?? "plank-gen");
  const events = [];
  for (const obs of observations) {
    const result = updateHold(state, obs, config);
    state = result.state;
    events.push(...result.events);
  }
  return { state, events, config };
}

describe("plank isometric hold", () => {
  it("accumulates hold time only and fires target once", () => {
    const sequence = generateSyntheticHoldSequence("plank", { durationMs: 6500, fps: 30 });
    const observations: PoseObservation[] = sequence.frames.map((f) => ({
      timestampMs: f.timestampMs,
      generationId: f.generationId,
      landmarks: f.landmarks,
      width: f.width,
      height: f.height,
    }));
    const { state, events } = runHold(observations, 5);
    expect(holdElapsedSeconds(state)).toBe(sequence.expectedSeconds);
    expect(state.interruptions).toBe(0);
    expect(state.tracking).toBe("ok");
    expect(events.filter((e) => e.type === "holdStarted")).toHaveLength(1);
    expect(events.filter((e) => e.type === "targetReached")).toHaveLength(1);
    expect(state.targetReached).toBe(true);
    expect(state.observedMinAngle).not.toBeNull();
    expect(state.observedMaxAngle).not.toBeNull();
  });

  it("reports tracking interruptions separately and resumes after dwell", () => {
    const good1 = framesFromAngles(Array(60).fill(175), { startMs: 0 });
    const hidden = framesFromAngles(Array(25).fill(175), {
      startMs: 60 * 33,
      hidden: true,
    });
    const good2 = framesFromAngles(Array(60).fill(175), { startMs: 60 * 33 + 25 * 33 });
    const { state, events } = runHold([...good1, ...hidden, ...good2]);
    expect(state.interruptions).toBe(1);
    expect(events.some((e) => e.type === "holdInterrupted" && e.reason === "tracking_lost")).toBe(
      true,
    );
    expect(events.some((e) => e.type === "trackingLost")).toBe(true);
    expect(events.some((e) => e.type === "trackingRestored")).toBe(true);
    expect(
      events.filter((e) => e.type === "holdStarted" && e.resumed).length,
    ).toBe(1);
    // Elapsed time is less than total wall time because the hidden gap is excluded.
    const wallMs = good2[good2.length - 1]!.timestampMs;
    expect(state.elapsedMs).toBeLessThan(wallMs - 500);
    expect(state.elapsedMs).toBeGreaterThan(1500);
  });

  it("reports position loss interruptions and excludes broken time", () => {
    const good = Array(60).fill(175);
    const broken = Array(25).fill(90);
    const observations = [
      ...framesFromAngles(good, { startMs: 0 }),
      ...framesFromAngles(broken, { startMs: 60 * 33 }),
      ...framesFromAngles(Array(60).fill(175), { startMs: 85 * 33 }),
    ];
    const { state, events } = runHold(observations);
    expect(state.interruptions).toBe(1);
    expect(events.some((e) => e.type === "holdInterrupted" && e.reason === "position_lost")).toBe(
      true,
    );
    expect(state.elapsedMs).toBeGreaterThan(3000);
    expect(state.elapsedMs).toBeLessThan(4000);
  });

  it("does not count time when visibility is insufficient from the start", () => {
    const observations = framesFromAngles(Array(90).fill(175), { hidden: true });
    const { state, events } = runHold(observations);
    expect(state.elapsedMs).toBe(0);
    expect(state.holding).toBe(false);
    expect(events.some((e) => e.type === "holdStarted")).toBe(false);
  });

  it("ignores duplicate/out-of-order timestamps and stale generations", () => {
    const config = getExerciseConfig("plank");
    const sequence = generateSyntheticHoldSequence("plank", { durationMs: 2000, fps: 30 });
    const observations: PoseObservation[] = sequence.frames.map((f) => ({
      timestampMs: f.timestampMs,
      generationId: f.generationId,
      landmarks: f.landmarks,
      width: f.width,
      height: f.height,
    }));
    let state = createHoldTracker(config, sequence.frames[0]!.generationId);
    for (const obs of observations) {
      const result = updateHold(state, obs, config);
      state = result.state;
      // duplicate
      state = updateHold(state, obs, config).state;
      // older
      state = updateHold(state, { ...obs, timestampMs: obs.timestampMs - 5 }, config).state;
      // stale generation
      state = updateHold(state, { ...obs, generationId: "other-gen" }, config).state;
    }
    expect(state.staleUpdates).toBeGreaterThan(0);
    expect(holdElapsedSeconds(state)).toBe(sequence.expectedSeconds);
  });
});
