import {
  syncRequestSchema,
  syncResponseSchema,
  type SyncOperation,
} from "@motioncoach/contracts";
import { apiFetch, ApiError } from "../api/client";
import { nowIso } from "../utils";
import {
  getDb,
  getLocalUserId,
  type OutboxRecord,
  type OutboxStatus,
} from "./db";

export const MAX_SYNC_ATTEMPTS = 8;
export const MAX_BATCH_SIZE = 50;

export function computeBackoffMs(
  attempts: number,
  random: () => number = Math.random,
): number {
  const base = Math.min(5 * 60_000, 1000 * 2 ** Math.min(attempts, 10));
  const jitter = Math.floor(base * 0.25 * random());
  return base + jitter;
}

export interface SyncSummary {
  attempted: number;
  applied: number;
  duplicate: number;
  conflicts: number;
  failed: number;
  skippedOffline: boolean;
  pending: number;
  dead: number;
  message: string | null;
}

let activeSync: Promise<SyncSummary> | null = null;

export async function syncOutbox(options: {
  force?: boolean;
  online?: boolean;
} = {}): Promise<SyncSummary> {
  if (activeSync) return activeSync;
  activeSync = runSync(options).finally(() => {
    activeSync = null;
  });
  return activeSync;
}

async function runSync(options: { force?: boolean; online?: boolean }): Promise<SyncSummary> {
  const online =
    options.online ?? (typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const db = getDb();
  const userId = await getLocalUserId();
  const now = Date.now();
  const all = await db.outbox.where("userId").equals(userId).toArray();
  const due = all
    .filter((op) => {
      if (op.status === "done" || op.status === "in_flight" || op.status === "dead") return false;
      if (op.attempts >= MAX_SYNC_ATTEMPTS) return false;
      if (options.force) return true;
      return op.nextAttemptAt <= now;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, MAX_BATCH_SIZE);

  if (due.length === 0) {
    const counts = countOutbox(all);
    return {
      attempted: 0,
      applied: 0,
      duplicate: 0,
      conflicts: 0,
      failed: 0,
      skippedOffline: !online,
      pending: counts.pending,
      dead: counts.dead,
      message: online ? null : "Offline — operações permanecem na fila local",
    };
  }

  if (!online) {
    const counts = countOutbox(all);
    return {
      attempted: 0,
      applied: 0,
      duplicate: 0,
      conflicts: 0,
      failed: 0,
      skippedOffline: true,
      pending: counts.pending,
      dead: counts.dead,
      message: "Offline — operações permanecem na fila local",
    };
  }

  await db.transaction("rw", db.outbox, async () => {
    for (const op of due) {
      await db.outbox.put({ ...op, status: "in_flight", updatedAt: nowIso() });
    }
  });

  let operations: SyncOperation[];
  try {
    operations = due.map((op) => ({
      operation_id: op.id,
      type: op.type,
      payload: op.payload,
    })) as SyncOperation[];
    syncRequestSchema.parse({ operations });
  } catch (error) {
    // Malformed local operation: never silently discard, mark error.
    for (const op of due) {
      await markFailure(db, op, "invalid_local_operation", null);
    }
    const fresh = await db.outbox.where("userId").equals(userId).toArray();
    const counts = countOutbox(fresh);
    return {
      attempted: due.length,
      applied: 0,
      duplicate: 0,
      conflicts: 0,
      failed: due.length,
      skippedOffline: false,
      pending: counts.pending,
      dead: counts.dead,
      message:
        error instanceof Error ? error.message : "Operação local inválida",
    };
  }

  try {
    const { data, response } = await apiFetch("/api/v1/sync", {
      method: "POST",
      body: { operations },
      schema: syncResponseSchema,
    });
    const retryAfterHeader = response.headers.get("Retry-After");
    void retryAfterHeader;
    const resultsById = new Map(data.results.map((r) => [r.operation_id, r]));
    let applied = 0;
    let duplicate = 0;
    let conflicts = 0;
    let failed = 0;

    await db.transaction(
      "rw",
      [db.outbox, db.sets, db.sessions],
      async () => {
        for (const op of due) {
          const result = resultsById.get(op.id);
          if (!result) {
            failed += 1;
            await markFailureInTx(db, op, "missing_sync_result", null);
            continue;
          }
          if (result.status === "applied" || result.status === "duplicate") {
            if (result.status === "applied") applied += 1;
            else duplicate += 1;
            await db.outbox.put({
              ...op,
              status: "done",
              updatedAt: nowIso(),
              lastAttemptAt: now,
              lastError: null,
            });
            await applyEntitySuccess(db, op, userId);
          } else {
            const code = result.error?.code ?? "sync_error";
            if (result.status === "conflict") conflicts += 1;
            else failed += 1;
            await markFailureInTx(
              db,
              op,
              `${code}: ${result.error?.message ?? "operação rejeitada"}`,
              null,
            );
            if (op.type === "set.upsert") {
              await db.sets.update(op.entityId, { syncState: "error" });
            } else if (op.type === "session.upsert") {
              const pendingSame = await db.outbox
                .where("entityId")
                .equals(op.entityId)
                .filter((o) => o.id !== op.id && o.status !== "done" && o.status !== "dead")
                .count();
              if (pendingSame === 0) {
                await db.sessions.update(op.entityId, { syncState: "error" });
              }
            }
          }
        }
      },
    );

    const fresh = await db.outbox.where("userId").equals(userId).toArray();
    const counts = countOutbox(fresh);
    return {
      attempted: due.length,
      applied,
      duplicate,
      conflicts,
      failed,
      skippedOffline: false,
      pending: counts.pending,
      dead: counts.dead,
      message: conflicts > 0 ? "Conflito de revisão — dados locais preservados" : null,
    };
  } catch (error) {
    let message = "Falha de sincronização";
    let retryAfterMs: number | null = null;
    if (error instanceof ApiError) {
      message = error.message;
      retryAfterMs = error.retryAfterMs;
      if (error.status === 400 || error.status === 422) {
        for (const op of due) {
          await markFailure(db, op, `validation_error: ${error.message}`, null, true);
        }
      } else {
        for (const op of due) {
          await markFailure(db, op, message, retryAfterMs);
        }
      }
    } else {
      for (const op of due) {
        await markFailure(db, op, error instanceof Error ? error.message : message, null);
      }
    }
    const fresh = await db.outbox.where("userId").equals(userId).toArray();
    const counts = countOutbox(fresh);
    return {
      attempted: due.length,
      applied: 0,
      duplicate: 0,
      conflicts: 0,
      failed: due.length,
      skippedOffline: false,
      pending: counts.pending,
      dead: counts.dead,
      message,
    };
  }
}

async function applyEntitySuccess(
  db: ReturnType<typeof getDb>,
  op: OutboxRecord,
  userId: string,
): Promise<void> {
  if (op.type === "set.upsert") {
    await db.sets.update(op.entityId, { syncState: "synced" });
  } else if (op.type === "session.upsert") {
    const remaining = await db.outbox
      .where("entityId")
      .equals(op.entityId)
      .filter((o) => o.id !== op.id && o.status !== "done" && o.status !== "dead")
      .count();
    await db.sessions.update(op.entityId, {
      syncState: remaining === 0 ? "synced" : "pending",
    });
  } else if (op.type === "session.delete") {
    const clientId = op.entityId;
    const sets = await db.sets.where("sessionId").equals(clientId).toArray();
    for (const set of sets) {
      await db.sets.delete(set.clientSetId);
    }
    const remaining = await db.outbox
      .where("entityId")
      .equals(clientId)
      .filter((o) => o.id !== op.id && o.status !== "done" && o.status !== "dead")
      .count();
    if (remaining === 0) {
      await db.sessions.delete(clientId);
    }
    void userId;
  }
}

async function markFailure(
  db: ReturnType<typeof getDb>,
  op: OutboxRecord,
  message: string,
  retryAfterMs: number | null,
  permanent = false,
): Promise<void> {
  await db.transaction("rw", [db.outbox, db.sets, db.sessions], async () => {
    await markFailureInTx(db, op, message, retryAfterMs, permanent);
  });
}

async function markFailureInTx(
  db: ReturnType<typeof getDb>,
  op: OutboxRecord,
  message: string,
  retryAfterMs: number | null,
  permanent = false,
): Promise<void> {
  const attempts = op.attempts + 1;
  const dead = permanent || attempts >= MAX_SYNC_ATTEMPTS;
  const status: OutboxStatus = dead ? "dead" : "error";
  const delay = retryAfterMs ?? computeBackoffMs(attempts);
  await db.outbox.put({
    ...op,
    status,
    attempts,
    nextAttemptAt: Date.now() + delay,
    lastError: message,
    lastAttemptAt: Date.now(),
    updatedAt: nowIso(),
  });
  if (op.type === "set.upsert") {
    await db.sets.update(op.entityId, { syncState: "error" });
  } else if (op.type === "session.upsert") {
    await db.sessions.update(op.entityId, { syncState: "error" });
  }
}

function countOutbox(ops: OutboxRecord[]): {
  pending: number;
  error: number;
  dead: number;
  done: number;
} {
  let pending = 0;
  let error = 0;
  let dead = 0;
  let done = 0;
  for (const op of ops) {
    if (op.status === "done") done += 1;
    else if (op.status === "dead") dead += 1;
    else if (op.status === "error") {
      error += 1;
      pending += 1;
    } else pending += 1;
  }
  return { pending, error, dead, done };
}

export interface OutboxSummary {
  pending: number;
  error: number;
  dead: number;
  done: number;
  items: OutboxRecord[];
}

export async function getOutboxSummary(): Promise<OutboxSummary> {
  const db = getDb();
  const userId = await getLocalUserId();
  const items = await db.outbox.where("userId").equals(userId).toArray();
  const counts = countOutbox(items);
  return { ...counts, items: items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

export async function retryOutboxNow(): Promise<SyncSummary> {
  const db = getDb();
  const userId = await getLocalUserId();
  const ops = await db.outbox.where("userId").equals(userId).toArray();
  await db.transaction("rw", db.outbox, async () => {
    for (const op of ops) {
      if (op.status === "error" || op.status === "pending") {
        await db.outbox.put({ ...op, nextAttemptAt: 0, updatedAt: nowIso() });
      }
    }
  });
  return syncOutbox({ force: true });
}

export async function resetDeadLettersForRetry(): Promise<void> {
  const db = getDb();
  const userId = await getLocalUserId();
  const ops = await db.outbox.where("userId").equals(userId).toArray();
  await db.transaction("rw", db.outbox, async () => {
    for (const op of ops) {
      if (op.status === "dead") {
        await db.outbox.put({
          ...op,
          status: "pending",
          attempts: 0,
          nextAttemptAt: 0,
          lastError: null,
          updatedAt: nowIso(),
        });
      }
    }
  });
}
