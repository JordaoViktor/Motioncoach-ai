import { describe, expect, it } from "vitest";
import { EXERCISE_METADATA } from "@motioncoach/motion-engine";
import {
  activeRuleFields,
  configuredExerciseConfig,
  effectiveRuleValue,
  sanitizeRuleOverrides,
} from "@/lib/rules";

describe("configurable exercise rules", () => {
  it("clamps and sanitizes overrides per exercise", () => {
    const clean = sanitizeRuleOverrides("biceps-curl", {
      startThreshold: 999,
      endThreshold: -50,
      dwellMs: 20,
      minVisibility: 1.5,
      hysteresis: 4.6,
      unknown: 12,
    });
    expect(clean.startThreshold).toBe(180);
    expect(clean.endThreshold).toBe(0);
    expect(clean.dwellMs).toBe(50);
    expect(clean.minVisibility).toBe(0.95);
    expect(clean.hysteresis).toBe(5);
    expect((clean as Record<string, unknown>).unknown).toBeUndefined();
  });

  it("ignores non-finite and non-applicable fields", () => {
    expect(
      sanitizeRuleOverrides("biceps-curl", {
        startThreshold: Number.NaN,
        syncWindowMs: 500,
        hysteresis: "12" as unknown as number,
      }),
    ).toEqual({ hysteresis: 12 });
    expect(sanitizeRuleOverrides("plank", { endThreshold: 90, minCycleMs: 900 })).toEqual(
      {},
    );
    expect(sanitizeRuleOverrides("lateral-raise", { syncWindowMs: 900 })).toEqual({
      syncWindowMs: 900,
    });
  });

  it("exposes only applicable fields per exercise", () => {
    const plankKeys = activeRuleFields("plank").map((f) => f.key);
    expect(plankKeys).not.toContain("endThreshold");
    expect(plankKeys).not.toContain("minCycleMs");
    expect(plankKeys).not.toContain("syncWindowMs");
    expect(plankKeys).toContain("startThreshold");
    expect(plankKeys).toContain("dwellMs");

    const lateralKeys = activeRuleFields("lateral-raise").map((f) => f.key);
    expect(lateralKeys).toContain("syncWindowMs");
    expect(activeRuleFields("biceps-curl").map((f) => f.key)).not.toContain("syncWindowMs");
  });

  it("applies overrides when building motion config", () => {
    const config = configuredExerciseConfig("biceps-curl", {
      side: "left",
      sideMode: "unilateral",
      targetReps: 10,
      thresholds: { startThreshold: 160, endThreshold: 60, hysteresis: 7 },
      overrides: {
        startThreshold: 100,
        endThreshold: 20,
        dwellMs: 300,
        minCycleMs: 1200,
        missingFrameTimeoutMs: 800,
        minVisibility: 0.75,
      },
    });
    expect(config.side).toBe("left");
    expect(config.startThreshold).toBe(160);
    expect(config.endThreshold).toBe(60);
    expect(config.hysteresis).toBe(7);
    expect(config.dwellMs).toBe(300);
    expect(config.minCycleMs).toBe(1200);
    expect(config.missingFrameTimeoutMs).toBe(800);
    expect(config.minVisibility).toBe(0.75);
    expect(config.mode).toBe("reps");
  });

  it("builds plank in timer mode and reports effective defaults", () => {
    const config = configuredExerciseConfig("plank", {
      side: "right",
      sideMode: "unilateral",
      targetReps: 30,
      overrides: { startThreshold: 165 },
    });
    expect(config.mode).toBe("timer");
    expect(config.valueUnit).toBe("seconds");
    expect(config.startThreshold).toBe(165);
    expect(config.targetReps).toBe(30);
    expect(EXERCISE_METADATA.plank.mode).toBe("timer");
    expect(effectiveRuleValue("plank", undefined, "startThreshold")).toBe(155);
    expect(effectiveRuleValue("plank", { startThreshold: 170 }, "startThreshold")).toBe(170);
    expect(effectiveRuleValue("plank", undefined, "hysteresis")).toBe(5);
  });
});
