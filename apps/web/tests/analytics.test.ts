import { describe, expect, it } from "vitest";
import { computeAnalytics } from "@/lib/analytics";
import type { SetRecord } from "@/lib/offline/db";

function makeSet(overrides: Partial<SetRecord>): SetRecord {
  return {
    clientSetId: Math.random().toString(36).slice(2),
    userId: "local-demo",
    sessionId: "session-1",
    exerciseId: "biceps-curl",
    exerciseName: "Rosca",
    setIndex: 0,
    targetReps: 12,
    detectedReps: 12,
    confirmedReps: 12,
    source: "camera_confirmed",
    loadKg: null,
    loadBasis: null,
    durationMs: 30_000,
    modelVersion: "m",
    ruleVersion: "curl-v1",
    notes: null,
    rpe: null,
    qualitySummary: null,
    revision: 0,
    syncState: "synced",
    serverRevision: null,
    createdAt: "2026-12-16T12:00:00Z",
    updatedAt: "2026-12-16T12:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

describe("analytics computation", () => {
  it("returns empty summary for no sets", () => {
    const summary = computeAnalytics([], { now: new Date("2026-12-17T12:00:00Z") });
    expect(summary.hasData).toBe(false);
    expect(summary.totalSets).toBe(0);
    expect(summary.daily).toHaveLength(14);
    expect(summary.activeDays14).toBe(0);
  });

  it("separates reps and plank seconds and computes adherence", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const sets = [
      makeSet({ exerciseId: "biceps-curl", confirmedReps: 10, targetReps: 12 }),
      makeSet({
        exerciseId: "biceps-curl",
        confirmedReps: 12,
        targetReps: 12,
        syncState: "pending",
        createdAt: "2026-12-17T12:00:00Z",
      }),
      makeSet({
        exerciseId: "plank",
        confirmedReps: 30,
        targetReps: 45,
        durationMs: 30_000,
        syncState: "error",
        createdAt: "2026-12-17T12:00:00Z",
      }),
    ];
    const summary = computeAnalytics(sets, { timezone: "America/Sao_Paulo", now });
    expect(summary.totalSets).toBe(3);
    expect(summary.totalReps).toBe(22);
    expect(summary.totalHoldSeconds).toBe(30);
    expect(summary.totalDurationMs).toBe(90_000);
    expect(summary.syncSynced).toBe(1);
    expect(summary.syncPending).toBe(1);
    expect(summary.syncError).toBe(1);
    expect(summary.activeDays14).toBe(2);
    const curl = summary.byExercise.find((e) => e.exerciseId === "biceps-curl")!;
    expect(curl.unit).toBe("reps");
    expect(curl.sets).toBe(2);
    expect(curl.confirmedValue).toBe(22);
    expect(curl.targetValue).toBe(24);
    expect(curl.adherence).toBeCloseTo(22 / 24, 3);
    const plank = summary.byExercise.find((e) => e.exerciseId === "plank")!;
    expect(plank.unit).toBe("seconds");
    expect(plank.confirmedValue).toBe(30);
    expect(plank.targetValue).toBe(45);
    const day = summary.daily.find((d) => d.date === "2026-12-17")!;
    expect(day.reps).toBe(12);
    expect(day.seconds).toBe(30);
    expect(day.sets).toBe(2);
  });

  it("respects timezone when bucketing dates", () => {
    const sets = [
      makeSet({ createdAt: "2026-12-17T01:30:00Z", confirmedReps: 5, targetReps: 5 }),
    ];
    const summary = computeAnalytics(sets, {
      timezone: "America/Sao_Paulo",
      now: new Date("2026-12-17T12:00:00Z"),
    });
    // 01:30 UTC on Dec 17 is 22:30 Dec 16 in São Paulo.
    expect(summary.lastWorkoutDate).toBe("2026-12-16");
    const day = summary.daily.find((d) => d.date === "2026-12-16")!;
    expect(day.reps).toBe(5);
  });
});
