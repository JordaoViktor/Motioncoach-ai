import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MotionCoachDB,
  createSession,
  deleteSession,
  exportBackup,
  listAllSets,
  listPlans,
  listSetsForSession,
  nextPlannedSlot,
  saveConfirmedSet,
  savePlan,
  seedDemoPlans,
  setDbForTests,
  setsToCsvRows,
  type PlanRecord,
} from "@/lib/offline/db";
import { sanitizeCsvCell, toCsv } from "@/lib/utils";

let db: MotionCoachDB;

beforeEach(async () => {
  db = new MotionCoachDB(`mc-test-${Math.random().toString(36).slice(2)}`);
  await db.open();
  setDbForTests(db);
});

afterEach(async () => {
  setDbForTests(null);
  db.close();
  await db.delete().catch(() => {});
});

async function makePlan(): Promise<PlanRecord> {
  const now = new Date().toISOString();
  const plan: PlanRecord = {
    id: "plan-test",
    userId: "local-demo",
    name: "Plano teste",
    code: "T",
    description: "",
    isDemo: false,
    exercises: [
      {
        id: "ex-curl",
        exerciseId: "biceps-curl",
        plannedSets: 2,
        plannedReps: 12,
        restSeconds: 45,
        targetLoadKg: null,
        loadBasis: "per_dumbbell",
        order: 0,
        notes: "",
      },
      {
        id: "ex-push",
        exerciseId: "push-up",
        plannedSets: 1,
        plannedReps: 10,
        restSeconds: 60,
        targetLoadKg: null,
        loadBasis: "bodyweight",
        order: 1,
        notes: "",
      },
    ],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.plans.put(plan);
  return plan;
}

describe("offline db", () => {
  it("seeds demo plans once and never overwrites edits", async () => {
    await seedDemoPlans();
    const initial = await listPlans();
    expect(initial.map((p) => p.code).sort()).toEqual(["A", "B", "C"]);
    expect(initial.every((p) => p.isDemo)).toBe(true);

    const planA = initial.find((p) => p.code === "A")!;
    const edited = await savePlan({ ...planA, name: "Meu plano editado" });
    expect(edited.revision).toBe(1);

    await seedDemoPlans();
    const after = await listPlans();
    expect(after).toHaveLength(3);
    expect(after.find((p) => p.code === "A")?.name).toBe("Meu plano editado");
  });

  it("atomically saves confirmed set and outbox operation", async () => {
    const plan = await makePlan();
    const session = await createSession(plan);
    const { set, operationId } = await saveConfirmedSet({
      session,
      exerciseId: "biceps-curl",
      exerciseName: "Rosca bíceps",
      setIndex: 0,
      targetReps: 12,
      detectedReps: 11,
      confirmedReps: 12,
      source: "camera_corrected",
      loadKg: 10,
      loadBasis: "per_dumbbell",
      durationMs: 34000,
      modelVersion: "model-v1",
      ruleVersion: "curl-v1",
      notes: "ok",
      rpe: 7,
    });
    expect(set.confirmedReps).toBe(12);
    expect(set.detectedReps).toBe(11);
    expect(set.syncState).toBe("pending");
    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.id).toBe(operationId);
    expect(outbox[0]!.type).toBe("set.upsert");
    expect((outbox[0]!.payload as { operation_id: string }).operation_id).toBe(operationId);
    expect((outbox[0]!.payload as { detected_reps: number }).detected_reps).toBe(11);
  });

  it("rolls back set write if outbox write fails", async () => {
    const plan = await makePlan();
    const session = await createSession(plan);
    const spy = vi.spyOn(db.outbox, "put").mockRejectedValueOnce(new Error("disk full"));
    await expect(
      saveConfirmedSet({
        session,
        exerciseId: "biceps-curl",
        exerciseName: "Rosca bíceps",
        setIndex: 0,
        targetReps: 12,
        detectedReps: null,
        confirmedReps: 12,
        source: "manual",
        loadKg: null,
        loadBasis: null,
        durationMs: 1000,
        modelVersion: null,
        ruleVersion: "curl-v1",
      }),
    ).rejects.toThrow("disk full");
    spy.mockRestore();
    const sets = await listAllSets();
    expect(sets).toHaveLength(0);
  });

  it("stores manual sets with null detected_reps", async () => {
    const plan = await makePlan();
    const session = await createSession(plan);
    const { set } = await saveConfirmedSet({
      session,
      exerciseId: "push-up",
      exerciseName: "Flexão",
      setIndex: 0,
      targetReps: 10,
      detectedReps: 8,
      confirmedReps: 9,
      source: "manual",
      loadKg: null,
      loadBasis: null,
      durationMs: 0,
      modelVersion: null,
      ruleVersion: "pushup-v1",
    });
    expect(set.detectedReps).toBeNull();
    expect(set.source).toBe("manual");
  });

  it("deletes session with tombstone, cancels pending set ops and adds delete op", async () => {
    const plan = await makePlan();
    const session = await createSession(plan);
    await saveConfirmedSet({
      session,
      exerciseId: "biceps-curl",
      exerciseName: "Rosca bíceps",
      setIndex: 0,
      targetReps: 12,
      detectedReps: 12,
      confirmedReps: 12,
      source: "camera_confirmed",
      loadKg: null,
      loadBasis: null,
      durationMs: 20000,
      modelVersion: "m",
      ruleVersion: "curl-v1",
    });
    await deleteSession(session.id);
    const stored = await db.sessions.get(session.id);
    expect(stored?.deletedAt).toBeTruthy();
    const sets = await db.sets.where("sessionId").equals(session.id).toArray();
    expect(sets[0]!.deletedAt).toBeTruthy();
    const ops = await db.outbox.toArray();
    const deleteOp = ops.find((o) => o.type === "session.delete");
    expect(deleteOp).toBeTruthy();
    expect(deleteOp?.payload).toMatchObject({ client_id: session.id });
    const setOp = ops.find((o) => o.type === "set.upsert");
    expect(setOp?.status).toBe("done");
    const backup = await exportBackup();
    expect(backup.sessions).toHaveLength(0);
    expect(backup.sets).toHaveLength(0);
  });

  it("tracks planned slots across exercises", async () => {
    const plan = await makePlan();
    const session = await createSession(plan);
    let sets = await listSetsForSession(session.id);
    let next = await nextPlannedSlot(session, sets);
    expect(next).toMatchObject({ done: false, exerciseId: "biceps-curl", setIndex: 0 });

    const save = async (exerciseId: "biceps-curl" | "push-up", setIndex: number) =>
      saveConfirmedSet({
        session,
        exerciseId,
        exerciseName: exerciseId,
        setIndex,
        targetReps: 10,
        detectedReps: null,
        confirmedReps: 10,
        source: "manual",
        loadKg: null,
        loadBasis: null,
        durationMs: 0,
        modelVersion: null,
        ruleVersion: "rule-v1",
      });
    await save("biceps-curl", 0);
    sets = await listSetsForSession(session.id);
    next = await nextPlannedSlot(session, sets);
    expect(next).toMatchObject({ exerciseId: "biceps-curl", setIndex: 1 });

    await save("biceps-curl", 1);
    sets = await listSetsForSession(session.id);
    next = await nextPlannedSlot(session, sets);
    expect(next).toMatchObject({ exerciseId: "push-up", setIndex: 0 });

    await save("push-up", 0);
    sets = await listSetsForSession(session.id);
    next = await nextPlannedSlot(session, sets);
    expect(next.done).toBe(true);
  });

  it("exports CSV with sanitized formula-leading cells", async () => {
    expect(sanitizeCsvCell("=HYPERLINK(\"http://evil\")")).toBe("\"'=HYPERLINK(\"\"http://evil\"\")\"");
    expect(sanitizeCsvCell("+1")).toBe("\"'+1\"");
    expect(sanitizeCsvCell("-1")).toBe("\"'-1\"");
    expect(sanitizeCsvCell("@cmd")).toBe("\"'@cmd\"");
    expect(sanitizeCsvCell("normal")).toBe("\"normal\"");
    const csv = toCsv([{ a: "=1+1", b: "ok" }], ["a", "b"]);
    expect(csv).toContain("\"'=1+1\"");
    expect(csv).toContain("\"ok\"");
    const plan = await makePlan();
    const session = await createSession(plan);
    await saveConfirmedSet({
      session,
      exerciseId: "biceps-curl",
      exerciseName: "Rosca",
      setIndex: 0,
      targetReps: 12,
      detectedReps: null,
      confirmedReps: 12,
      source: "manual",
      loadKg: 8,
      loadBasis: "per_dumbbell",
      durationMs: 0,
      modelVersion: null,
      ruleVersion: "curl-v1",
      notes: "=SUM(A1)",
    });
    const rows = setsToCsvRows(await listAllSets(), { [session.id]: session });
    const csv2 = toCsv(rows);
    expect(csv2).toContain("'=SUM(A1)");
  });
});
