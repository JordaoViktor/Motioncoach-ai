import { describe, expect, it } from "vitest";
import {
  createSmootherState,
  stepSmoother,
  TimestampedSmoother,
} from "../src/smoothing";

describe("smoothing", () => {
  it("uses timestamp-aware exponential smoothing", () => {
    let state = createSmootherState();
    const first = stepSmoother(state, 100, 0, 100, 1);
    state = first.state;
    expect(first.value).toBe(100);
    const second = stepSmoother(state, 200, 100, 100, 1);
    // alpha = 1 - exp(-1) ~= 0.6321
    expect(second.value).toBeCloseTo(163.212, 2);
  });

  it("reacts faster with larger time gaps without bridging", () => {
    let state = createSmootherState();
    state = stepSmoother(state, 0, 0, 100, 1).state;
    const afterSmall = stepSmoother(state, 100, 50, 100, 1).value;
    const afterLarge = stepSmoother(state, 100, 1000, 100, 1).value;
    expect(afterLarge).toBeGreaterThan(afterSmall);
    expect(afterLarge).toBeCloseTo(100, 2);
  });

  it("resets cleanly", () => {
    const smoother = new TimestampedSmoother(100, 1);
    expect(smoother.update(10, 0)).toBe(10);
    smoother.reset();
    expect(smoother.update(90, 1000)).toBe(90);
  });

  it("median filter rejects a single outlier spike", () => {
    let state = createSmootherState();
    let last = 0;
    for (const [i, value] of [40, 40, 170, 40, 40].entries()) {
      const res = stepSmoother(state, value, i * 33, 0, 3);
      state = res.state;
      last = res.value;
    }
    expect(last).toBe(40);
  });

  it("ignores duplicate timestamps gracefully", () => {
    let state = createSmootherState();
    state = stepSmoother(state, 100, 100, 100, 1).state;
    const dup = stepSmoother(state, 200, 100, 100, 1);
    expect(dup.value).toBe(200);
  });
});
