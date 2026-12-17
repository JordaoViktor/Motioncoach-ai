import {
  exportBackup,
  listAllSessions,
  listAllSets,
  setsToCsvRows,
} from "./offline/db";
import { toCsv } from "./utils";

export function downloadFile(name: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadBackupJson(): Promise<void> {
  const backup = await exportBackup();
  downloadFile(
    `motioncoach-backup-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(backup, null, 2),
    "application/json",
  );
}

export async function downloadHistoryCsv(): Promise<void> {
  const [sets, sessions] = await Promise.all([listAllSets(), listAllSessions()]);
  const sessionsById = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const rows = setsToCsvRows(sets, sessionsById);
  const csv = toCsv(rows, [
    "date",
    "session_id",
    "exercise_id",
    "exercise_name",
    "set_index",
    "target_reps",
    "detected_reps",
    "confirmed_reps",
    "source",
    "load_kg",
    "load_basis",
    "duration_ms",
    "model_version",
    "rule_version",
    "sync_state",
    "notes",
    "created_at",
  ]);
  downloadFile(
    `motioncoach-history-${new Date().toISOString().slice(0, 10)}.csv`,
    csv,
    "text/csv;charset=utf-8",
  );
}
