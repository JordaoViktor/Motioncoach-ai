import { describe, expect, it } from "vitest";
import { evaluateCalibration, getExerciseConfig } from "../src";

describe("calibration", () => {
  const curlConfig = getExerciseConfig("biceps-curl");

  it("derives individualized thresholds with separation", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [165, 168, 170, 166, 169],
      endSamples: [50, 55, 52, 48, 53],
    });
    expect(result.ok).toBe(true);
    expect(result.startAngle).toBeGreaterThan(160);
    expect(result.endAngle).toBeLessThan(60);
    expect(result.startThreshold!).toBeGreaterThan(result.endThreshold!);
    expect(result.startThreshold!).toBeGreaterThan(result.endAngle!);
    expect(result.startThreshold!).toBeLessThan(result.startAngle!);
    expect(result.endThreshold!).toBeGreaterThanOrEqual(result.endAngle!);
    expect(result.startThreshold!).toBeLessThanOrEqual(180);
    expect(result.endThreshold!).toBeGreaterThanOrEqual(0);
  });

  it("derives increasing thresholds for lateral raise", () => {
    const result = evaluateCalibration({
      config: getExerciseConfig("lateral-raise"),
      startSamples: [12, 15, 14, 16, 13],
      endSamples: [85, 88, 90, 86, 89],
    });
    expect(result.ok).toBe(true);
    expect(result.startThreshold!).toBeLessThan(result.endThreshold!);
    expect(result.startThreshold!).toBeGreaterThan(result.startAngle!);
    expect(result.endThreshold!).toBeLessThan(result.endAngle!);
  });

  it("rejects insufficient samples", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [160, 162],
      endSamples: [50],
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("insufficient_start_samples");
    expect(result.reasons).toContain("insufficient_end_samples");
  });

  it("rejects insufficient separation", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [100, 101, 99, 100, 100],
      endSamples: [90, 91, 89, 90, 90],
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("insufficient_separation");
  });

  it("rejects unstable demonstrations", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [120, 170, 110, 175, 130],
      endSamples: [30, 90, 40, 85, 35],
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("unstable_start");
    expect(result.reasons).toContain("unstable_end");
  });

  it("rejects wrong orientation separation", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [50, 52, 51, 49, 50],
      endSamples: [160, 162, 161, 159, 160],
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("insufficient_separation");
  });

  it("ignores non-finite samples", () => {
    const result = evaluateCalibration({
      config: curlConfig,
      startSamples: [165, Number.NaN, 170, 168, 167, Number.POSITIVE_INFINITY, 166],
      endSamples: [50, 55, 52, 48, 53],
    });
    expect(result.ok).toBe(true);
  });
});
