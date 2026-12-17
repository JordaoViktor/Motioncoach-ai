import {
  workoutCompletedEventSchema,
  type WorkoutCompletedEvent,
} from "@motioncoach/contracts";
import type { SessionRecord, SetRecord } from "@/lib/offline/db";
import { localDateKey, newUuid } from "@/lib/utils";

export function buildWorkoutCompletedEvent(
  session: SessionRecord,
  sets: SetRecord[],
): WorkoutCompletedEvent {
  const sessionSets = sets
    .filter((s) => s.sessionId === session.id && !s.deletedAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const exerciseMap = new Map<string, SetRecord[]>();
  for (const set of sessionSets) {
    const list = exerciseMap.get(set.exerciseId) ?? [];
    list.push(set);
    exerciseMap.set(set.exerciseId, list);
  }
  const endedAt = session.endedAt ?? sessionSets[sessionSets.length - 1]?.createdAt ?? session.updatedAt;
  const event = {
    event_type: "WorkoutCompleted" as const,
    schema_version: "1" as const,
    event_id: newUuid(),
    workout_date: localDateKey(session.startedAt, session.timezone),
    timezone: session.timezone,
    workout_id: session.id,
    plan_code: session.planSnapshot.code,
    exercises: Array.from(exerciseMap.entries()).map(([exerciseId, list]) => ({
      exercise_id: exerciseId,
      sets: list.map((set) => ({
        set_index: set.setIndex,
        confirmed_reps: set.confirmedReps,
        load_kg: set.loadKg,
        load_basis: set.loadBasis,
        source: set.source,
        completed_at: set.createdAt,
      })),
    })),
    started_at: session.startedAt,
    ended_at: endedAt,
  };
  return workoutCompletedEventSchema.parse(event);
}
