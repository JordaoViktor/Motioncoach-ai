import type { ExerciseConfig } from "./types";

export interface CalibrationInput {
  config: ExerciseConfig;
  startSamples: readonly number[];
  endSamples: readonly number[];
  minSamples?: number;
  minSeparationDeg?: number;
  maxStdDevDeg?: number;
}

export interface CalibrationResult {
  ok: boolean;
  reasons: string[];
  startAngle: number | null;
  endAngle: number | null;
  separation: number | null;
  startThreshold: number | null;
  endThreshold: number | null;
  hysteresis: number;
  sampleCounts: { start: number; end: number };
}

function finiteValues(values: readonly number[]): number[] {
  return values.filter((v) => typeof v === "number" && Number.isFinite(v));
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdDev(values: number[], avg: number): number {
  if (values.length < 2) return 0;
  const variance =
    values.reduce((sum, v) => sum + (v - avg) * (v - avg), 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function roundTo(value: number, decimals = 1): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/**
 * Derives individualized thresholds from comfortable start/end demonstrations.
 * Engineering heuristic only: never asks users to chase a prescribed angle.
 */
export function evaluateCalibration(input: CalibrationInput): CalibrationResult {
  const minSamples = input.minSamples ?? 5;
  const minSeparationDeg = input.minSeparationDeg ?? 20;
  const maxStdDevDeg = input.maxStdDevDeg ?? 18;
  const start = finiteValues(input.startSamples);
  const end = finiteValues(input.endSamples);
  const reasons: string[] = [];

  const result: CalibrationResult = {
    ok: false,
    reasons,
    startAngle: null,
    endAngle: null,
    separation: null,
    startThreshold: null,
    endThreshold: null,
    hysteresis: input.config.hysteresis,
    sampleCounts: { start: start.length, end: end.length },
  };

  if (start.length < minSamples) reasons.push("insufficient_start_samples");
  if (end.length < minSamples) reasons.push("insufficient_end_samples");
  if (reasons.length > 0) return result;

  const startAngle = mean(start);
  const endAngle = mean(end);
  const startSd = stdDev(start, startAngle);
  const endSd = stdDev(end, endAngle);
  result.startAngle = roundTo(startAngle);
  result.endAngle = roundTo(endAngle);

  if (startSd > maxStdDevDeg) reasons.push("unstable_start");
  if (endSd > maxStdDevDeg) reasons.push("unstable_end");

  const decrease = input.config.startDirection === "gte" && input.config.endDirection === "lte";
  const increase = input.config.startDirection === "lte" && input.config.endDirection === "gte";
  let separation = endAngle - startAngle;
  if (decrease) separation = startAngle - endAngle;
  if (!decrease && !increase) {
    // Mixed directions (e.g. start gte/end gte) are not supported by the linear threshold model.
    separation = Math.max(Math.abs(endAngle - startAngle), 0);
  }
  result.separation = roundTo(separation);

  if (separation < minSeparationDeg) {
    reasons.push("insufficient_separation");
  }
  if (startAngle < 0 || startAngle > 180 || endAngle < 0 || endAngle > 180) {
    reasons.push("angle_out_of_range");
  }

  if (reasons.length > 0) return result;

  const range = Math.abs(startAngle - endAngle);
  const margin = Math.max(5, range * 0.15);
  const startThreshold =
    input.config.startDirection === "gte" ? startAngle - margin : startAngle + margin;
  const endThreshold =
    input.config.endDirection === "lte" ? endAngle + margin : endAngle - margin;

  result.startThreshold = roundTo(Math.max(0, Math.min(180, startThreshold)));
  result.endThreshold = roundTo(Math.max(0, Math.min(180, endThreshold)));
  result.ok = true;
  return result;
}
