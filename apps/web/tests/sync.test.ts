import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MotionCoachDB,
  createSession,
  listAllSets,
  saveConfirmedSet,
  setDbForTests,
  type PlanRecord,
} from "@/lib/offline/db";
import {
  computeBackoffMs,
  getOutboxSummary,
  retryOutboxNow,
  syncOutbox,
} from "@/lib/offline/sync";

let db: MotionCoachDB;

beforeEach(async () => {
  db = new MotionCoachDB(`mc-sync-${Math.random().toString(36).slice(2)}`);
  await db.open();
  setDbForTests(db);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  setDbForTests(null);
  db.close();
  await db.delete().catch(() => {});
});

async function setupPendingSet() {
  const now = new Date().toISOString();
  const plan: PlanRecord = {
    id: "plan-sync",
    userId: "local-demo",
    name: "Sync",
    code: "S",
    description: "",
    isDemo: false,
    exercises: [
      {
        id: "e1",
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
  await db.plans.put(plan);
  const session = await createSession(plan);
  const result = await saveConfirmedSet({
    session,
    exerciseId: "biceps-curl",
    exerciseName: "Rosca",
    setIndex: 0,
    targetReps: 12,
    detectedReps: 12,
    confirmedReps: 12,
    source: "camera_confirmed",
    loadKg: 10,
    loadBasis: "per_dumbbell",
    durationMs: 30000,
    modelVersion: "model",
    ruleVersion: "curl-v1",
  });
  return { session, ...result };
}

describe("sync outbox", () => {
  it("computes bounded exponential backoff with jitter", () => {
    expect(computeBackoffMs(0, () => 0)).toBe(1000);
    expect(computeBackoffMs(0, () => 1)).toBe(1250);
    expect(computeBackoffMs(3, () => 0)).toBe(8000);
    expect(computeBackoffMs(3, () => 1)).toBe(10000);
    expect(computeBackoffMs(20, () => 0)).toBe(5 * 60_000);
    expect(computeBackoffMs(20, () => 1)).toBe(5 * 60_000 + 75_000);
  });

  it("skips network when offline and preserves queue", async () => {
    await setupPendingSet();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await syncOutbox({ online: false });
    expect(result.skippedOffline).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.pending).toBe(1);
    const summary = await getOutboxSummary();
    expect(summary.pending).toBe(1);
  });

  it("pushes set operation and marks set synced", async () => {
    const { set, operationId } = await setupPendingSet();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.operations).toHaveLength(1);
      expect(body.operations[0].operation_id).toBe(operationId);
      expect(body.operations[0].type).toBe("set.upsert");
      expect(body.operations[0].payload.confirmed_reps).toBe(12);
      expect(body.operations[0].payload.landmarks).toBeUndefined();
      return new Response(
        JSON.stringify({
          results: [{ operation_id: operationId, status: "applied", data: {} }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await syncOutbox({ online: true });
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    const sets = await listAllSets();
    expect(sets.find((s) => s.clientSetId === set.clientSetId)?.syncState).toBe("synced");
    const summary = await getOutboxSummary();
    expect(summary.done).toBe(1);
    expect(summary.pending).toBe(0);
  });

  it("keeps failed operations with backoff and retries later", async () => {
    await setupPendingSet();
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit): Promise<Response> => {
        throw new TypeError("network unreachable");
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await syncOutbox({ online: true });
    expect(result.failed).toBe(1);
    const summary = await getOutboxSummary();
    expect(summary.error).toBe(1);
    expect(summary.items[0]!.attempts).toBe(1);
    expect(summary.items[0]!.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(summary.items[0]!.lastError).toContain("network unreachable");
    const sets = await listAllSets();
    expect(sets[0]!.syncState).toBe("error");

    fetchMock.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          results: [{ operation_id: body.operations[0].operation_id, status: "applied" }],
        }),
        { status: 200 },
      );
    });
    const retry = await retryOutboxNow();
    expect(retry.applied).toBe(1);
    expect((await getOutboxSummary()).pending).toBe(0);
  });

  it("honors Retry-After on rate limit responses", async () => {
    await setupPendingSet();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: "rate_limited", message: "slow down" } }),
          {
            status: 429,
            headers: { "Retry-After": "120", "Content-Type": "application/json" },
          },
        ),
      ),
    );
    const before = Date.now();
    await syncOutbox({ online: true });
    const summary = await getOutboxSummary();
    expect(summary.items[0]!.attempts).toBe(1);
    expect(summary.items[0]!.nextAttemptAt).toBeGreaterThanOrEqual(before + 118_000);
  });

  it("surfaces per-operation conflicts without dropping local data", async () => {
    const { set, operationId } = await setupPendingSet();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                operation_id: operationId,
                status: "conflict",
                error: { code: "revision_conflict", message: "stale revision" },
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const result = await syncOutbox({ online: true });
    expect(result.conflicts).toBe(1);
    const summary = await getOutboxSummary();
    expect(summary.items[0]!.status).toBe("error");
    expect(summary.items[0]!.lastError).toContain("revision_conflict");
    const sets = await listAllSets();
    expect(sets.find((s) => s.clientSetId === set.clientSetId)).toBeTruthy();
    expect(sets[0]!.syncState).toBe("error");
  });

  it("marks duplicate results as completed", async () => {
    const { operationId } = await setupPendingSet();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [{ operation_id: operationId, status: "duplicate" }],
          }),
          { status: 200 },
        ),
      ),
    );
    const result = await syncOutbox({ online: true });
    expect(result.duplicate).toBe(1);
    expect((await getOutboxSummary()).done).toBe(1);
  });
});
