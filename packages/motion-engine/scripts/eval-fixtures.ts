import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHoldTracker,
  createTracker,
  getExerciseConfig,
  holdElapsedSeconds,
  updateHold,
  updateMotion,
  type ExerciseId,
  type MotionEvent,
  type PoseObservation,
} from "../src";

interface ManifestEntry {
  file: string;
  exercise_id: string;
  label: string;
  expected_reps: number;
  expected_seconds?: number;
  kind?: "reps" | "timer_hold";
  rule_version: string;
}

interface FixtureFile {
  frames: Array<{
    timestampMs: number;
    generationId: string | number;
    landmarks: Array<{ x: number; y: number; z?: number; visibility?: number }>;
    width: number;
    height: number;
  }>;
  width: number;
  height: number;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const manifest = JSON.parse(
  readFileSync(resolve(repoRoot, "fixtures/manifest.json"), "utf8"),
) as { datasets: ManifestEntry[] };

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function holdSeconds(state: NonNullable<ReturnType<typeof createHoldTracker>>): number {
  return holdElapsedSeconds(state);
}

const results = [];
let exactCount = 0;
let falseRepDatasets = 0;
let totalAbsoluteError = 0;
let totalFrames = 0;
let coveredFrames = 0;
const allLatencies: number[] = [];

for (const entry of manifest.datasets) {
  const fixture = JSON.parse(
    readFileSync(resolve(repoRoot, "fixtures", entry.file), "utf8"),
  ) as FixtureFile;
  const config = getExerciseConfig(entry.exercise_id as ExerciseId);
  const isTimer = config.mode === "timer";
  const generation = fixture.frames[0]?.generationId ?? "fixture";
  let motionState = isTimer ? null : createTracker(config, generation);
  let holdState = isTimer ? createHoldTracker(config, generation) : null;
  const events: MotionEvent[] = [];
  const latencies: number[] = [];
  let covered = 0;
  for (const frame of fixture.frames) {
    const observation: PoseObservation = {
      timestampMs: frame.timestampMs,
      generationId: frame.generationId,
      landmarks: frame.landmarks,
      width: frame.width,
      height: frame.height,
    };
    const t0 = performance.now();
    if (isTimer && holdState) {
      const result = updateHold(holdState, observation, config);
      latencies.push(performance.now() - t0);
      holdState = result.state;
      if (holdState.tracking === "ok") covered += 1;
    } else if (motionState) {
      const result = updateMotion(motionState, observation, config);
      latencies.push(performance.now() - t0);
      motionState = result.state;
      events.push(...result.events);
      if (motionState.tracking === "ok") covered += 1;
    }
  }
  const expected = entry.expected_reps;
  const actual = motionState ? motionState.reps : holdElapsedSeconds(holdState!);
  const expectedValue = entry.kind === "timer_hold" ? (entry.expected_seconds ?? 0) : expected;
  const actualValue = entry.kind === "timer_hold" ? actual : motionState?.reps ?? 0;
  const absoluteError = Math.abs(actualValue - expectedValue);
  if (absoluteError === 0) exactCount += 1;
  if (expectedValue === 0 && actualValue > 0) falseRepDatasets += 1;
  totalAbsoluteError += absoluteError;
  totalFrames += fixture.frames.length;
  coveredFrames += covered;
  allLatencies.push(...latencies);
  results.push({
    file: entry.file,
    exercise_id: entry.exercise_id,
    kind: entry.kind ?? "reps",
    label: entry.label,
    expected_reps: expected,
    detected_reps: motionState?.reps ?? 0,
    expected_seconds: entry.expected_seconds,
    detected_seconds: isTimer ? holdSeconds(holdState!) : undefined,
    absolute_error: absoluteError,
    exact_count: absoluteError === 0,
    false_reps_when_expected_zero: expectedValue === 0 ? actualValue : 0,
    partial_reps: motionState?.partialReps ?? 0,
    hold_interruptions: holdState?.interruptions ?? 0,
    tracking_coverage: covered / fixture.frames.length,
    frames: fixture.frames.length,
    engine_latency_ms: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    },
  });
}

const summary = {
  generated_at: new Date().toISOString(),
  kind: "synthetic_landmarks",
  note:
    "Deterministic synthetic landmarks validate the pure motion engine only. This is NOT a real-video or model accuracy benchmark.",
  datasets: results.length,
  exact_count_rate: exactCount / results.length,
  false_positive_datasets: falseRepDatasets,
  mean_absolute_error: totalAbsoluteError / results.length,
  tracking_coverage: totalFrames > 0 ? coveredFrames / totalFrames : 0,
  engine_latency_ms: {
    p50: percentile(allLatencies, 50),
    p95: percentile(allLatencies, 95),
  },
  results,
};

const outDir = resolve(repoRoot, "docs/eval");
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, "synthetic-results.json");
writeFileSync(outFile, JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
