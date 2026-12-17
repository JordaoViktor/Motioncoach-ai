import { z } from "zod";

export type { paths as ApiPaths, components as ApiComponents } from "./api-generated";

export const EXERCISE_IDS = [
  "biceps-curl",
  "bodyweight-squat",
  "push-up",
  "lateral-raise",
  "plank",
] as const;
export const exerciseIdSchema = z.enum(EXERCISE_IDS);
export type ExerciseId = (typeof EXERCISE_IDS)[number];

export const setSourceSchema = z.enum(["camera_confirmed", "camera_corrected", "manual"]);
export const loadBasisSchema = z.enum(["per_dumbbell", "total", "bodyweight"]);
export const sessionStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "review",
  "resting",
  "completed",
  "abandoned",
]);

export const qualitySummarySchema = z.object({
  mode: z.enum(["camera", "manual", "synthetic_demo"]),
  inferenceFps: z.number().nonnegative().optional(),
  meanInferenceMs: z.number().nonnegative().optional(),
  p95InferenceMs: z.number().nonnegative().optional(),
  droppedFrames: z.number().int().nonnegative().optional(),
  framesProcessed: z.number().int().nonnegative().optional(),
  trackingCoverage: z.number().min(0).max(1).optional(),
  partialReps: z.number().int().nonnegative().optional(),
  modelDelegate: z.string().optional(),
  calibrated: z.boolean().optional(),
  observedMinAngleDeg: z.number().min(0).max(180).optional(),
  observedMaxAngleDeg: z.number().min(0).max(180).optional(),
  lastCycleTotalMs: z.number().int().nonnegative().optional(),
  lastCycleStartToEndMs: z.number().int().nonnegative().optional(),
  lastCycleReturnMs: z.number().int().nonnegative().optional(),
  holdInterruptions: z.number().int().nonnegative().optional(),
});

export const planExerciseSchema = z.object({
  id: z.string().min(1),
  exerciseId: exerciseIdSchema,
  plannedSets: z.number().int().min(1).max(20),
  plannedReps: z.number().int().min(1).max(200),
  restSeconds: z.number().int().min(0).max(600),
  targetLoadKg: z.number().min(0).max(1000).nullable(),
  loadBasis: loadBasisSchema,
  order: z.number().int().min(0),
  notes: z.string().max(500).optional().default(""),
});

export const planSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  code: z.string().min(1).max(16),
  description: z.string().max(500).optional().default(""),
  isDemo: z.boolean().default(false),
  exercises: z.array(planExerciseSchema).min(1),
});

export const confirmedSetPayloadSchema = z
  .object({
    operation_id: z.string().uuid(),
    client_set_id: z.string().uuid(),
    session_client_id: z.string().uuid().optional(),
    exercise_id: exerciseIdSchema,
    set_index: z.number().int().min(0).max(100),
    target_reps: z.number().int().min(0).max(1000).nullable(),
    detected_reps: z.number().int().min(0).max(1000).nullable(),
    confirmed_reps: z.number().int().min(0).max(1000),
    source: setSourceSchema,
    load_kg: z.number().min(0).max(1000).nullable(),
    load_basis: loadBasisSchema.nullable(),
    duration_ms: z.number().int().min(0).max(24 * 60 * 60 * 1000),
    model_version: z.string().max(120).nullable(),
    rule_version: z.string().max(80),
    revision: z.number().int().min(0),
    notes: z.string().max(1000).nullable().optional(),
    rpe: z.number().min(1).max(10).nullable().optional(),
    quality_summary: qualitySummarySchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.source === "manual" && value.detected_reps !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["detected_reps"],
        message: "manual sets must have detected_reps = null",
      });
    }
    if ((value.load_kg === null) !== (value.load_basis === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["load_basis"],
        message: "load_kg and load_basis must both be set or both be null",
      });
    }
    if (value.confirmed_reps > 1000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "count out of bounds" });
    }
  });

export const sessionUpsertPayloadSchema = z.object({
  client_id: z.string().uuid(),
  plan_id: z.string().min(1).max(120),
  plan_snapshot: z.record(z.string(), z.unknown()),
  started_at: z.string().datetime(),
  ended_at: z.string().datetime().nullable(),
  timezone: z.string().min(1).max(80),
  status: sessionStatusSchema,
  revision: z.number().int().min(0),
});

export const sessionDeletePayloadSchema = z.object({
  client_id: z.string().uuid(),
  revision: z.number().int().min(0),
});

export const syncOperationSchema = z.discriminatedUnion("type", [
  z.object({
    operation_id: z.string().uuid(),
    type: z.literal("set.upsert"),
    payload: confirmedSetPayloadSchema,
  }),
  z.object({
    operation_id: z.string().uuid(),
    type: z.literal("session.upsert"),
    payload: sessionUpsertPayloadSchema,
  }),
  z.object({
    operation_id: z.string().uuid(),
    type: z.literal("session.delete"),
    payload: sessionDeletePayloadSchema,
  }),
]);

export const syncRequestSchema = z.object({
  operations: z.array(syncOperationSchema).min(1).max(50),
});

export const syncOperationResultSchema = z.object({
  operation_id: z.string().uuid(),
  status: z.enum(["applied", "duplicate", "conflict", "error"]),
  error: z
    .object({ code: z.string(), message: z.string(), current: z.unknown().optional() })
    .optional(),
});

export const syncResponseSchema = z.object({
  results: z.array(syncOperationResultSchema),
});

export const workoutCompletedEventSchema = z.object({
  event_type: z.literal("WorkoutCompleted"),
  schema_version: z.literal("1"),
  event_id: z.string().uuid(),
  workout_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1),
  workout_id: z.string().min(1),
  plan_code: z.string().min(1),
  exercises: z.array(
    z.object({
      exercise_id: exerciseIdSchema,
      sets: z.array(
        z.object({
          set_index: z.number().int().min(0),
          confirmed_reps: z.number().int().min(0),
          load_kg: z.number().min(0).nullable(),
          load_basis: loadBasisSchema.nullable(),
          source: setSourceSchema,
          completed_at: z.string().datetime(),
        }),
      ),
    }),
  ),
  started_at: z.string().datetime(),
  ended_at: z.string().datetime(),
});

export type ConfirmedSetPayload = z.infer<typeof confirmedSetPayloadSchema>;
export type SyncOperation = z.infer<typeof syncOperationSchema>;
export type SyncRequest = z.infer<typeof syncRequestSchema>;
export type SyncResponse = z.infer<typeof syncResponseSchema>;
export type WorkoutCompletedEvent = z.infer<typeof workoutCompletedEventSchema>;
export type PlanSnapshot = z.infer<typeof planSnapshotSchema>;
export type PlanExercise = z.infer<typeof planExerciseSchema>;
export type QualitySummary = z.infer<typeof qualitySummarySchema>;
export type SetSource = z.infer<typeof setSourceSchema>;
export type LoadBasis = z.infer<typeof loadBasisSchema>;
