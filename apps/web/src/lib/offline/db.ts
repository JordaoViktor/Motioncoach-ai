import Dexie, { type Table } from "dexie";
import type {
  ConfirmedSetPayload,
  ExerciseId,
  LoadBasis,
  PlanSnapshot,
  QualitySummary,
  SetSource,
  SyncOperation,
} from "@motioncoach/contracts";
import type { Side } from "@motioncoach/motion-engine";
import { newUuid, nowIso } from "../utils";

export const DB_NAME = "motioncoach-ai";
export const LOCAL_USER_ID = "local-demo";
export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
export const SCHEMA_VERSION = 1;

export interface PlanRecord {
  id: string;
  userId: string;
  name: string;
  code: string;
  description: string;
  isDemo: boolean;
  exercises: PlanSnapshot["exercises"];
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type LocalSessionStatus =
  | "draft"
  | "active"
  | "paused"
  | "review"
  | "resting"
  | "completed"
  | "abandoned";

export interface CalibrationSetting {
  sideMode: "unilateral" | "bilateral";
  side: Side;
  startThreshold: number;
  endThreshold: number;
  hysteresis: number;
  calibrated: boolean;
  savedAt: string;
}

export interface DraftReview {
  exerciseId: ExerciseId;
  exerciseName: string;
  setIndex: number;
  plannedSets: number;
  targetReps: number;
  detectedReps: number | null;
  partialReps: number;
  durationMs: number;
  mode: "camera" | "manual" | "synthetic_demo";
  modelVersion: string | null;
  ruleVersion: string;
  sideMode: "unilateral" | "bilateral";
  side: Side;
  qualitySummary: QualitySummary | null;
}

export interface SessionRecord {
  id: string;
  userId: string;
  planId: string;
  planSnapshot: PlanSnapshot;
  startedAt: string;
  endedAt: string | null;
  timezone: string;
  status: LocalSessionStatus;
  revision: number;
  syncState: "pending" | "synced" | "error";
  currentExerciseId: ExerciseId | null;
  activeElapsedMs: number;
  activeStartedAtEpochMs: number | null;
  restEndsAtEpochMs: number | null;
  draftReview: DraftReview | null;
  calibrations: Partial<Record<ExerciseId, CalibrationSetting>>;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SetRecord {
  clientSetId: string;
  userId: string;
  sessionId: string;
  exerciseId: ExerciseId;
  exerciseName: string;
  setIndex: number;
  targetReps: number | null;
  detectedReps: number | null;
  confirmedReps: number;
  source: SetSource;
  loadKg: number | null;
  loadBasis: LoadBasis | null;
  durationMs: number;
  modelVersion: string | null;
  ruleVersion: string;
  notes: string | null;
  rpe: number | null;
  qualitySummary: QualitySummary | null;
  revision: number;
  syncState: "pending" | "synced" | "error";
  serverRevision: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type OutboxStatus = "pending" | "in_flight" | "error" | "dead" | "done";

export interface OutboxRecord {
  /** operation_id / idempotency key */
  id: string;
  userId: string;
  type: SyncOperation["type"];
  payload: Record<string, unknown>;
  entityId: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  lastAttemptAt: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SettingRecord {
  key: string;
  value: unknown;
  updatedAt: string;
}

export interface SchemaVersionRecord {
  id: string;
  version: number;
  updatedAt: string;
}

export class MotionCoachDB extends Dexie {
  plans!: Table<PlanRecord, string>;
  sessions!: Table<SessionRecord, string>;
  sets!: Table<SetRecord, string>;
  outbox!: Table<OutboxRecord, string>;
  settings!: Table<SettingRecord, string>;
  schemaVersion!: Table<SchemaVersionRecord, string>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      plans: "id, userId, code, updatedAt",
      sessions: "id, userId, status, planId, startedAt, updatedAt",
      sets: "clientSetId, userId, sessionId, exerciseId, createdAt, syncState",
      outbox: "id, userId, status, entityId, createdAt, nextAttemptAt",
      settings: "key",
      schemaVersion: "id",
    });
  }
}

let dbInstance: MotionCoachDB | null = null;

export function getDb(): MotionCoachDB {
  if (typeof indexedDB === "undefined") {
    throw new Error("IndexedDB is not available in this environment");
  }
  if (!dbInstance) {
    dbInstance = new MotionCoachDB();
  }
  return dbInstance;
}

export function setDbForTests(db: MotionCoachDB | null): void {
  dbInstance = db;
}

export async function initDatabase(): Promise<{
  userId: string;
  timezone: string;
  firstRun: boolean;
}> {
  const db = getDb();
  await db.open();
  const existingSchema = await db.schemaVersion.get("app");
  const firstRun = !existingSchema;
  if (!existingSchema) {
    await db.schemaVersion.put({
      id: "app",
      version: SCHEMA_VERSION,
      updatedAt: nowIso(),
    });
  }
  const userIdSetting = await db.settings.get("localUserId");
  const userId =
    typeof userIdSetting?.value === "string" ? userIdSetting.value : LOCAL_USER_ID;
  if (!userIdSetting) {
    await db.settings.put({
      key: "localUserId",
      value: userId,
      updatedAt: nowIso(),
    });
  }
  const timezoneSetting = await db.settings.get("timezone");
  const timezone =
    typeof timezoneSetting?.value === "string" ? timezoneSetting.value : DEFAULT_TIMEZONE;
  if (!timezoneSetting) {
    await db.settings.put({
      key: "timezone",
      value: timezone,
      updatedAt: nowIso(),
    });
  }
  return { userId, timezone, firstRun };
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await getDb().settings.get(key);
  return row ? (row.value as T) : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await getDb().settings.put({ key, value, updatedAt: nowIso() });
}

export async function getLocalUserId(): Promise<string> {
  return getSetting<string>("localUserId", LOCAL_USER_ID);
}

export async function getTimezone(): Promise<string> {
  return getSetting<string>("timezone", DEFAULT_TIMEZONE);
}

function demoPlans(): PlanRecord[] {
  const now = nowIso();
  const mk = (
    id: string,
    code: string,
    name: string,
    description: string,
    exercises: PlanRecord["exercises"],
  ): PlanRecord => ({
    id,
    userId: LOCAL_USER_ID,
    code,
    name,
    description,
    isDemo: true,
    exercises: exercises.map((e, order) => ({ ...e, order })),
    revision: 0,
    createdAt: now,
    updatedAt: now,
  });
  return [
    mk("demo-plan-a", "A", "Treino A — DEMO", "Plano demonstrativo ABC. Editável.", [
      {
        id: "demo-a-curl",
        exerciseId: "biceps-curl",
        plannedSets: 3,
        plannedReps: 12,
        restSeconds: 60,
        targetLoadKg: null,
        loadBasis: "per_dumbbell",
        order: 0,
        notes: "Demonstração: rosca bíceps com câmera ou modo manual.",
      },
      {
        id: "demo-a-lateral",
        exerciseId: "lateral-raise",
        plannedSets: 3,
        plannedReps: 12,
        restSeconds: 60,
        targetLoadKg: null,
        loadBasis: "per_dumbbell",
        order: 1,
        notes: "Demonstração: elevação lateral bilateral sincronizada.",
      },
    ]),
    mk("demo-plan-b", "B", "Treino B — DEMO", "Plano demonstrativo ABC. Editável.", [
      {
        id: "demo-b-pushup",
        exerciseId: "push-up",
        plannedSets: 3,
        plannedReps: 10,
        restSeconds: 75,
        targetLoadKg: null,
        loadBasis: "bodyweight",
        order: 0,
        notes: "Demonstração: flexão com corpo visível.",
      },
    ]),
    mk("demo-plan-c", "C", "Treino C — DEMO", "Plano demonstrativo ABC. Editável.", [
      {
        id: "demo-c-squat",
        exerciseId: "bodyweight-squat",
        plannedSets: 3,
        plannedReps: 12,
        restSeconds: 75,
        targetLoadKg: null,
        loadBasis: "bodyweight",
        order: 0,
        notes: "Demonstração: agachamento com quadril e joelhos visíveis.",
      },
    ]),
  ];
}

/**
 * Seeds clearly labelled DEMO plans once. Never overwrites or edits existing plans.
 */
export async function seedDemoPlans(): Promise<void> {
  const db = getDb();
  const seedVersion = await db.settings.get("demoSeedVersion");
  if (seedVersion) return;
  const userId = await getLocalUserId();
  const plans = demoPlans().map((p) => ({ ...p, userId }));
  await db.transaction("rw", db.plans, db.settings, async () => {
    for (const plan of plans) {
      const existing = await db.plans.get(plan.id);
      if (!existing) {
        await db.plans.put(plan);
      }
    }
    await db.settings.put({
      key: "demoSeedVersion",
      value: 1,
      updatedAt: nowIso(),
    });
  });
}

export async function listPlans(): Promise<PlanRecord[]> {
  const userId = await getLocalUserId();
  const plans = await getDb().plans.where("userId").equals(userId).toArray();
  return plans.sort((a, b) => a.code.localeCompare(b.code));
}

export async function getPlan(id: string): Promise<PlanRecord | undefined> {
  return getDb().plans.get(id);
}

export async function savePlan(plan: PlanRecord): Promise<PlanRecord> {
  const next: PlanRecord = {
    ...plan,
    userId: await getLocalUserId(),
    exercises: plan.exercises
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((e, order) => ({ ...e, order })),
    revision: (plan.revision ?? 0) + 1,
    updatedAt: nowIso(),
  };
  await getDb().plans.put(next);
  return next;
}

export async function createBlankPlan(code: string): Promise<PlanRecord> {
  const now = nowIso();
  const plan: PlanRecord = {
    id: newUuid(),
    userId: await getLocalUserId(),
    name: `Treino ${code}`,
    code,
    description: "",
    isDemo: false,
    exercises: [
      {
        id: newUuid(),
        exerciseId: "biceps-curl",
        plannedSets: 3,
        plannedReps: 12,
        restSeconds: 60,
        targetLoadKg: null,
        loadBasis: "per_dumbbell",
        order: 0,
        notes: "",
      },
    ],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
  await getDb().plans.put(plan);
  return plan;
}

export async function createSession(
  plan: PlanRecord,
  options: { timezone?: string; startedAt?: string } = {},
): Promise<SessionRecord> {
  const now = options.startedAt ?? nowIso();
  const userId = await getLocalUserId();
  const timezone = options.timezone ?? (await getTimezone());
  const snapshot: PlanSnapshot = {
    id: plan.id,
    name: plan.name,
    code: plan.code,
    description: plan.description,
    isDemo: plan.isDemo,
    exercises: plan.exercises.map((e) => ({ ...e })),
  };
  const firstExercise = snapshot.exercises[0]?.exerciseId ?? null;
  const session: SessionRecord = {
    id: newUuid(),
    userId,
    planId: plan.id,
    planSnapshot: snapshot,
    startedAt: now,
    endedAt: null,
    timezone,
    status: "draft",
    revision: 0,
    syncState: "pending",
    currentExerciseId: firstExercise,
    activeElapsedMs: 0,
    activeStartedAtEpochMs: null,
    restEndsAtEpochMs: null,
    draftReview: null,
    calibrations: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  await getDb().sessions.put(session);
  return session;
}

export async function getSession(id: string): Promise<SessionRecord | undefined> {
  return getDb().sessions.get(id);
}

export async function updateSession(
  id: string,
  changes: Partial<SessionRecord>,
): Promise<SessionRecord | undefined> {
  const db = getDb();
  return db.transaction("rw", db.sessions, db.outbox, async () => {
    const existing = await db.sessions.get(id);
    if (!existing) return undefined;
    const next: SessionRecord = {
      ...existing,
      ...changes,
      id: existing.id,
      userId: existing.userId,
      startedAt: existing.startedAt,
      planSnapshot: changes.planSnapshot ?? existing.planSnapshot,
      revision: existing.revision + 1,
      syncState: "pending",
      updatedAt: nowIso(),
    };
    await db.sessions.put(next);
    return next;
  });
}

export async function queueSessionUpsert(session: SessionRecord): Promise<void> {
  const payload: Record<string, unknown> = {
    client_id: session.id,
    plan_id: session.planId,
    plan_snapshot: session.planSnapshot,
    started_at: session.startedAt,
    ended_at: session.endedAt,
    timezone: session.timezone,
    status: session.status,
    revision: session.revision,
  };
  await getDb().outbox.put({
    id: newUuid(),
    userId: session.userId,
    type: "session.upsert",
    payload,
    entityId: session.id,
    status: "pending",
    attempts: 0,
    nextAttemptAt: Date.now(),
    lastError: null,
    lastAttemptAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
}

export interface ConfirmedSetInput {
  session: SessionRecord;
  exerciseId: ExerciseId;
  exerciseName: string;
  setIndex: number;
  targetReps: number | null;
  detectedReps: number | null;
  confirmedReps: number;
  source: SetSource;
  loadKg: number | null;
  loadBasis: LoadBasis | null;
  durationMs: number;
  modelVersion: string | null;
  ruleVersion: string;
  notes?: string | null;
  rpe?: number | null;
  qualitySummary?: QualitySummary | null;
}

/**
 * Atomically writes a confirmed set and its outbox operation (idempotent operation_id).
 */
export async function saveConfirmedSet(input: ConfirmedSetInput): Promise<{
  set: SetRecord;
  operationId: string;
}> {
  const db = getDb();
  const now = nowIso();
  const clientSetId = newUuid();
  const operationId = newUuid();

  const set: SetRecord = {
    clientSetId,
    userId: input.session.userId,
    sessionId: input.session.id,
    exerciseId: input.exerciseId,
    exerciseName: input.exerciseName,
    setIndex: input.setIndex,
    targetReps: input.targetReps,
    detectedReps: input.source === "manual" ? null : input.detectedReps,
    confirmedReps: input.confirmedReps,
    source: input.source,
    loadKg: input.loadKg,
    loadBasis: input.loadBasis,
    durationMs: input.durationMs,
    modelVersion: input.modelVersion,
    ruleVersion: input.ruleVersion,
    notes: input.notes ?? null,
    rpe: input.rpe ?? null,
    qualitySummary: input.qualitySummary ?? null,
    revision: 0,
    syncState: "pending",
    serverRevision: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const payload: ConfirmedSetPayload = {
    operation_id: operationId,
    client_set_id: clientSetId,
    session_client_id: input.session.id,
    exercise_id: input.exerciseId,
    set_index: input.setIndex,
    target_reps: input.targetReps,
    detected_reps: input.source === "manual" ? null : input.detectedReps,
    confirmed_reps: input.confirmedReps,
    source: input.source,
    load_kg: input.loadKg,
    load_basis: input.loadBasis,
    duration_ms: Math.max(0, Math.round(input.durationMs)),
    model_version: input.modelVersion,
    rule_version: input.ruleVersion,
    revision: 0,
    notes: input.notes ?? null,
    rpe: input.rpe ?? null,
    quality_summary: input.qualitySummary ?? null,
  };

  await db.transaction("rw", db.sets, db.outbox, async () => {
    await db.sets.put(set);
    await db.outbox.put({
      id: operationId,
      userId: input.session.userId,
      type: "set.upsert",
      payload: payload as unknown as Record<string, unknown>,
      entityId: clientSetId,
      status: "pending",
      attempts: 0,
      nextAttemptAt: Date.now(),
      lastError: null,
      lastAttemptAt: null,
      createdAt: now,
      updatedAt: now,
    });
  });

  return { set, operationId };
}

export async function listSetsForSession(sessionId: string): Promise<SetRecord[]> {
  const rows = await getDb().sets.where("sessionId").equals(sessionId).toArray();
  return rows
    .filter((s) => !s.deletedAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listAllSets(): Promise<SetRecord[]> {
  const userId = await getLocalUserId();
  const rows = await getDb().sets.where("userId").equals(userId).toArray();
  return rows
    .filter((s) => !s.deletedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listAllSessions(): Promise<SessionRecord[]> {
  const userId = await getLocalUserId();
  const rows = await getDb().sessions.where("userId").equals(userId).toArray();
  return rows
    .filter((s) => !s.deletedAt)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function deleteSession(id: string): Promise<void> {
  const db = getDb();
  await db.transaction("rw", db.sessions, db.sets, db.outbox, async () => {
    const session = await db.sessions.get(id);
    if (!session) return;
    const now = nowIso();
    const next: SessionRecord = {
      ...session,
      deletedAt: now,
      status: "abandoned",
      revision: session.revision + 1,
      syncState: "pending",
      updatedAt: now,
    };
    await db.sessions.put(next);
    const sets = await db.sets.where("sessionId").equals(id).toArray();
    for (const set of sets) {
      await db.sets.put({ ...set, deletedAt: now, updatedAt: now });
    }
    // Cancel pending set operations for this session; tombstone handles server deletion.
    const pending = await db.outbox
      .where("userId")
      .equals(session.userId)
      .filter((o) => o.status !== "done" && o.type === "set.upsert")
      .toArray();
    for (const op of pending) {
      const payload = op.payload as { session_client_id?: string };
      if (payload.session_client_id === id) {
        await db.outbox.put({
          ...op,
          status: "done",
          lastError: "superseded by session deletion",
          updatedAt: now,
        });
      }
    }
    await db.outbox.put({
      id: newUuid(),
      userId: session.userId,
      type: "session.delete",
      payload: { client_id: id, revision: next.revision },
      entityId: id,
      status: "pending",
      attempts: 0,
      nextAttemptAt: Date.now(),
      lastError: null,
      lastAttemptAt: null,
      createdAt: now,
      updatedAt: now,
    });
  });
}

export async function deleteSet(clientSetId: string): Promise<void> {
  const db = getDb();
  await db.transaction("rw", db.sets, db.outbox, async () => {
    const set = await db.sets.get(clientSetId);
    if (!set) return;
    const now = nowIso();
    await db.sets.put({ ...set, deletedAt: now, updatedAt: now });
    const ops = await db.outbox.where("entityId").equals(clientSetId).toArray();
    for (const op of ops) {
      if (op.status !== "done") {
        await db.outbox.put({
          ...op,
          status: "done",
          lastError: "superseded by local deletion",
          updatedAt: now,
        });
      }
    }
  });
}

export async function clearLocalData(options: {
  keepPlans?: boolean;
  keepSettings?: boolean;
} = {}): Promise<void> {
  const db = getDb();
  await db.transaction(
    "rw",
    [db.sessions, db.sets, db.outbox, db.plans, db.settings, db.schemaVersion],
    async () => {
      await db.sessions.clear();
      await db.sets.clear();
      await db.outbox.clear();
      if (!options.keepPlans) {
        await db.plans.clear();
      }
      if (!options.keepSettings) {
        await db.settings.clear();
        await db.schemaVersion.clear();
      }
    },
  );
}

export async function exportBackup(): Promise<{
  exportedAt: string;
  schemaVersion: number;
  plans: PlanRecord[];
  sessions: SessionRecord[];
  sets: SetRecord[];
  outbox: OutboxRecord[];
}> {
  const db = getDb();
  const [plans, sessions, sets, outbox] = await Promise.all([
    db.plans.toArray(),
    db.sessions.filter((s) => !s.deletedAt).toArray(),
    db.sets.filter((s) => !s.deletedAt).toArray(),
    db.outbox.toArray(),
  ]);
  return {
    exportedAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    plans,
    sessions,
    sets,
    outbox,
  };
}

export function setsToCsvRows(
  sets: SetRecord[],
  sessionsById: Record<string, SessionRecord>,
): Array<Record<string, unknown>> {
  return sets.map((set) => ({
    date: sessionsById[set.sessionId]?.startedAt ?? set.createdAt,
    session_id: set.sessionId,
    exercise_id: set.exerciseId,
    exercise_name: set.exerciseName,
    set_index: set.setIndex + 1,
    target_reps: set.targetReps ?? "",
    detected_reps: set.detectedReps ?? "",
    confirmed_reps: set.confirmedReps,
    source: set.source,
    load_kg: set.loadKg ?? "",
    load_basis: set.loadBasis ?? "",
    duration_ms: set.durationMs,
    model_version: set.modelVersion ?? "",
    rule_version: set.ruleVersion,
    sync_state: set.syncState,
    notes: set.notes ?? "",
    created_at: set.createdAt,
  }));
}

export async function nextPlannedSlot(
  session: SessionRecord,
  sets: SetRecord[],
): Promise<{
  done: boolean;
  exerciseId: ExerciseId | null;
  exerciseName: string | null;
  setIndex: number;
  plannedSets: number;
  targetReps: number;
  restSeconds: number;
  loadBasis: LoadBasis;
}> {
  const exercises = session.planSnapshot.exercises.slice().sort((a, b) => a.order - b.order);
  const counts = new Map<string, number>();
  for (const set of sets) {
    if (set.sessionId !== session.id) continue;
    counts.set(set.exerciseId, (counts.get(set.exerciseId) ?? 0) + 1);
  }
  for (const ex of exercises) {
    const done = counts.get(ex.exerciseId) ?? 0;
    if (done < ex.plannedSets) {
      const metaName = ex.exerciseId;
      return {
        done: false,
        exerciseId: ex.exerciseId,
        exerciseName: metaName,
        setIndex: done,
        plannedSets: ex.plannedSets,
        targetReps: ex.plannedReps,
        restSeconds: ex.restSeconds,
        loadBasis: ex.loadBasis,
      };
    }
  }
  return {
    done: true,
    exerciseId: null,
    exerciseName: null,
    setIndex: 0,
    plannedSets: 0,
    targetReps: 0,
    restSeconds: 0,
    loadBasis: "total",
  };
}
