import { EXERCISE_METADATA, type ExerciseId } from "@motioncoach/motion-engine";
import type { SetRecord } from "./offline/db";
import { localDateKey } from "./utils";

export interface ExerciseAnalytics {
  exerciseId: ExerciseId;
  unit: "reps" | "seconds";
  sets: number;
  confirmedValue: number;
  targetValue: number;
  adherence: number | null;
  durationMs: number;
  averageValue: number | null;
}

export interface DailyAnalytics {
  date: string;
  reps: number;
  seconds: number;
  sets: number;
}

export interface AnalyticsSummary {
  totalSets: number;
  totalReps: number;
  totalHoldSeconds: number;
  totalDurationMs: number;
  activeDays14: number;
  syncPending: number;
  syncError: number;
  syncSynced: number;
  byExercise: ExerciseAnalytics[];
  daily: DailyAnalytics[];
  lastWorkoutDate: string | null;
  hasData: boolean;
}

function isTimerExercise(exerciseId: string): boolean {
  return EXERCISE_METADATA[exerciseId as ExerciseId]?.mode === "timer";
}

export function computeAnalytics(
  sets: SetRecord[],
  options: { timezone?: string; now?: Date } = {},
): AnalyticsSummary {
  const timezone = options.timezone ?? "America/Sao_Paulo";
  const now = options.now ?? new Date();
  const activeSets = sets.filter((s) => !s.deletedAt);

  const dailyMap = new Map<string, DailyAnalytics>();
  for (let i = 13; i >= 0; i -= 1) {
    const date = localDateKey(new Date(now.getTime() - i * 86_400_000).toISOString(), timezone);
    dailyMap.set(date, { date, reps: 0, seconds: 0, sets: 0 });
  }

  let totalReps = 0;
  let totalHoldSeconds = 0;
  let totalDurationMs = 0;
  let syncPending = 0;
  let syncError = 0;
  let syncSynced = 0;
  let lastWorkoutDate: string | null = null;
  const exerciseMap = new Map<string, ExerciseAnalytics>();

  for (const set of activeSets) {
    const timer = isTimerExercise(set.exerciseId);
    const duration = set.durationMs ?? 0;
    totalDurationMs += duration;
    if (timer) totalHoldSeconds += set.confirmedReps;
    else totalReps += set.confirmedReps;
    if (set.syncState === "synced") syncSynced += 1;
    else if (set.syncState === "error") syncError += 1;
    else syncPending += 1;

    const dateKey = localDateKey(set.createdAt, timezone);
    if (!lastWorkoutDate || dateKey > lastWorkoutDate) lastWorkoutDate = dateKey;
    const day = dailyMap.get(dateKey);
    if (day) {
      day.sets += 1;
      if (timer) day.seconds += set.confirmedReps;
      else day.reps += set.confirmedReps;
    }

    const entry =
      exerciseMap.get(set.exerciseId) ??
      ({
        exerciseId: set.exerciseId as ExerciseId,
        unit: timer ? "seconds" : "reps",
        sets: 0,
        confirmedValue: 0,
        targetValue: 0,
        adherence: null,
        durationMs: 0,
        averageValue: null,
      } satisfies ExerciseAnalytics);
    entry.sets += 1;
    entry.confirmedValue += set.confirmedReps;
    entry.targetValue += set.targetReps ?? 0;
    entry.durationMs += duration;
    entry.averageValue = Math.round((entry.confirmedValue / entry.sets) * 10) / 10;
    entry.adherence =
      entry.targetValue > 0
        ? Math.round((entry.confirmedValue / entry.targetValue) * 1000) / 1000
        : null;
    exerciseMap.set(set.exerciseId, entry);
  }

  const daily = Array.from(dailyMap.values());
  const byExercise = Array.from(exerciseMap.values()).sort((a, b) => b.sets - a.sets);
  return {
    totalSets: activeSets.length,
    totalReps,
    totalHoldSeconds,
    totalDurationMs,
    activeDays14: daily.filter((d) => d.sets > 0).length,
    syncPending,
    syncError,
    syncSynced,
    byExercise,
    daily,
    lastWorkoutDate,
    hasData: activeSets.length > 0,
  };
}
