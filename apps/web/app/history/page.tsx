"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { BarChart3, FileJson, FileSpreadsheet, Trash2 } from "lucide-react";
import type { ExerciseId } from "@motioncoach/motion-engine";
import { EXERCISE_METADATA } from "@motioncoach/motion-engine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import {
  deleteSession,
  listAllSessions,
  listAllSets,
  type SessionRecord,
  type SetRecord,
} from "@/lib/offline/db";
import { downloadBackupJson, downloadHistoryCsv } from "@/lib/export";
import { useI18n } from "@/lib/i18n";
import { formatDuration, localDateKey, toCsv } from "@/lib/utils";

function exerciseName(id: string, language: "pt-BR" | "en"): string {
  const meta = EXERCISE_METADATA[id as ExerciseId];
  if (!meta) return id;
  return language === "en" ? meta.nameEn : meta.namePt;
}

function sourceLabel(source: SetRecord["source"], t: ReturnType<typeof useI18n>["t"]): string {
  if (source === "camera_confirmed") return t("sourceCameraConfirmed");
  if (source === "camera_corrected") return t("sourceCameraCorrected");
  return t("sourceManual");
}

function basisLabel(
  basis: SetRecord["loadBasis"],
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (basis === "per_dumbbell") return t("perDumbbell");
  if (basis === "total") return t("totalLoad");
  if (basis === "bodyweight") return t("bodyweight");
  return "";
}

export default function HistoryPage() {
  const { t, language } = useI18n();
  const [exerciseFilter, setExerciseFilter] = useState<string>("all");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const data = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return { sets: [], sessions: [] };
    try {
      const [sets, sessions] = await Promise.all([listAllSets(), listAllSessions()]);
      return { sets, sessions };
    } catch {
      return { sets: [], sessions: [] };
    }
  }, []) as { sets: SetRecord[]; sessions: SessionRecord[] } | undefined;

  const sets = useMemo(() => data?.sets ?? [], [data]);
  const sessions = useMemo(() => data?.sessions ?? [], [data]);

  const sessionsById = useMemo(() => {
    const map: Record<string, SessionRecord> = {};
    for (const session of sessions) map[session.id] = session;
    return map;
  }, [sessions]);

  const filteredSets = useMemo(
    () =>
      exerciseFilter === "all"
        ? sets
        : sets.filter((s) => s.exerciseId === exerciseFilter),
    [sets, exerciseFilter],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, SetRecord[]>();
    for (const set of filteredSets) {
      const list = map.get(set.sessionId) ?? [];
      list.push(set);
      map.set(set.sessionId, list);
    }
    return Array.from(map.entries())
      .map(([sessionId, list]) => ({
        sessionId,
        session: sessionsById[sessionId],
        sets: list.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      }))
      .sort((a, b) => {
        const ta = a.session?.startedAt ?? a.sets[0]?.createdAt ?? "";
        const tb = b.session?.startedAt ?? b.sets[0]?.createdAt ?? "";
        return tb.localeCompare(ta);
      });
  }, [filteredSets, sessionsById]);

  const chartData = useMemo(() => {
    const totals = new Map<string, { planned: number; confirmed: number }>();
    for (const set of filteredSets) {
      const entry = totals.get(set.exerciseId) ?? { planned: 0, confirmed: 0 };
      entry.planned += set.targetReps ?? 0;
      entry.confirmed += set.confirmedReps;
      totals.set(set.exerciseId, entry);
    }
    return Array.from(totals.entries()).map(([exerciseId, totalsValue]) => ({
      exerciseId,
      ...totalsValue,
    }));
  }, [filteredSets]);

  async function onConfirmDelete(sessionId: string) {
    await deleteSession(sessionId);
    setConfirmingId(null);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{t("historyTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("historySubtitle")}</p>
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label={t("filterExercise")} htmlFor="filter-exercise">
            <Select
              id="filter-exercise"
              value={exerciseFilter}
              onChange={(e) => setExerciseFilter(e.target.value)}
            >
              <option value="all">{t("filterAll")}</option>
              {(Object.keys(EXERCISE_METADATA) as ExerciseId[]).map((id) => (
                <option key={id} value={id}>
                  {exerciseName(id, language)}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Link href="/analytics">
              <Button variant="outline">
                <BarChart3 aria-hidden="true" className="h-4 w-4" />
                {t("analyticsOpen")}
              </Button>
            </Link>
            <Button variant="outline" onClick={() => void downloadBackupJson()}>
              <FileJson aria-hidden="true" className="h-4 w-4" />
              {t("exportJson")}
            </Button>
            <Button variant="outline" onClick={() => void downloadHistoryCsv()}>
              <FileSpreadsheet aria-hidden="true" className="h-4 w-4" />
              {t("exportCsv")}
            </Button>
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          CSV safe against formula injection: cells starting with = + - @ are prefixed with &apos;.
        </p>
      </Card>

      {chartData.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("actualVsPlanned")}</CardTitle>
            <CardDescription>Repetições confirmadas vs. planejadas (soma das séries)</CardDescription>
          </CardHeader>
          <ul className="flex flex-col gap-3">
            {chartData.map((row) => {
              const max = Math.max(row.planned, row.confirmed, 1);
              const confirmedWidth = Math.round((row.confirmed / max) * 100);
              const plannedWidth = Math.round((row.planned / max) * 100);
              return (
                <li key={row.exerciseId} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">{exerciseName(row.exerciseId, language)}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {row.confirmed} / {row.planned}
                    </span>
                  </div>
                  <div
                    className="relative h-3 w-full overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={`${exerciseName(row.exerciseId, language)}: ${row.confirmed} confirmed of ${row.planned} planned`}
                  >
                    <div
                      className="absolute inset-y-0 left-0 rounded-full border-r-2 border-background bg-muted-foreground/40"
                      style={{ width: `${plannedWidth}%` }}
                    />
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-primary/80"
                      style={{ width: `${confirmedWidth}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {grouped.length === 0 ? (
        <Card>
          <CardDescription>{t("noHistory")}</CardDescription>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {grouped.map(({ sessionId, session, sets: sessionSets }) => {
            const pendingCount = sessionSets.filter((s) => s.syncState !== "synced").length;
            return (
              <Card key={sessionId}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle>
                        {session?.planSnapshot.name ?? exerciseName(sessionSets[0]?.exerciseId ?? "", language)}
                      </CardTitle>
                      <CardDescription>
                        {localDateKey(session?.startedAt ?? sessionSets[0]?.createdAt ?? "", session?.timezone)} ·{" "}
                        {session?.planSnapshot.isDemo ? t("demoBadge") : null}
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-2">
                      {pendingCount > 0 ? (
                        <Badge variant="warning">{pendingCount} pending</Badge>
                      ) : (
                        <Badge variant="success">synced</Badge>
                      )}
                      {confirmingId === sessionId ? (
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void onConfirmDelete(sessionId)}
                          >
                            {t("confirmDelete")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmingId(null)}
                          >
                            {t("cancel")}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t("deleteSession")}
                          onClick={() => setConfirmingId(sessionId)}
                        >
                          <Trash2 aria-hidden="true" className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                  {confirmingId === sessionId ? (
                    <p role="alert" className="mt-2 rounded-lg border border-danger/50 bg-danger/10 p-2 text-xs">
                      {t("deleteConfirm")}
                    </p>
                  ) : null}
                </CardHeader>
                <ul className="flex flex-col divide-y divide-border">
                  {sessionSets.map((set) => (
                    <li key={set.clientSetId} className="flex flex-col gap-1 py-2 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {t("setNumber", { n: set.setIndex + 1 })} · {exerciseName(set.exerciseId, language)}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {set.qualitySummary?.mode === "synthetic_demo" ? (
                            <Badge variant="warning">{t("syntheticBadge")}</Badge>
                          ) : null}
                          <Badge
                            variant={
                              set.source === "camera_confirmed"
                                ? "success"
                                : set.source === "camera_corrected"
                                  ? "accent"
                                  : "outline"
                            }
                          >
                            {sourceLabel(set.source, t)}
                          </Badge>
                          <Badge variant={set.syncState === "synced" ? "success" : "warning"}>
                            {set.syncState}
                          </Badge>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="tabular-nums">
                          {EXERCISE_METADATA[set.exerciseId]?.mode === "timer"
                            ? `${t("holdLabel")}: `
                            : `${t("confirmedLabel")}: `}
                          <strong className="text-foreground">
                            {set.confirmedReps}
                            {EXERCISE_METADATA[set.exerciseId]?.valueUnit === "seconds"
                              ? ` ${t("secondsShort")}`
                              : ""}
                          </strong>
                          {set.targetReps !== null
                            ? ` / ${set.targetReps}${
                                EXERCISE_METADATA[set.exerciseId]?.valueUnit === "seconds"
                                  ? ` ${t("secondsShort")}`
                                  : ""
                              }`
                            : ""}
                        </span>
                        {set.detectedReps !== null ? (
                          <span className="tabular-nums">
                            {t("detectedLabel")}: {set.detectedReps}
                            {EXERCISE_METADATA[set.exerciseId]?.valueUnit === "seconds"
                              ? ` ${t("secondsShort")}`
                              : ""}
                          </span>
                        ) : null}
                        <span>
                          {t("durationLabel")}: {formatDuration(set.durationMs)}
                        </span>
                        {set.loadKg !== null ? (
                          <span>
                            {t("weightLabel")}: {set.loadKg} kg ({basisLabel(set.loadBasis, t)})
                          </span>
                        ) : null}
                        {set.rpe !== null ? <span>RPE {set.rpe}</span> : null}
                      </div>
                      {set.qualitySummary &&
                      (set.qualitySummary.observedMinAngleDeg !== undefined ||
                        set.qualitySummary.lastCycleTotalMs !== undefined ||
                        (set.qualitySummary.holdInterruptions ?? 0) > 0) ? (
                        <p className="text-xs text-muted-foreground">
                          {t("summaryEstimate")}:{" "}
                          {set.qualitySummary.observedMinAngleDeg !== undefined &&
                          set.qualitySummary.observedMaxAngleDeg !== undefined
                            ? `${t("rangeLabel")} ${Math.round(
                                set.qualitySummary.observedMinAngleDeg,
                              )}°–${Math.round(set.qualitySummary.observedMaxAngleDeg)}°`
                            : ""}
                          {set.qualitySummary.lastCycleTotalMs !== undefined
                            ? ` · ${t("cycleLabel")} ${formatDuration(
                                set.qualitySummary.lastCycleTotalMs,
                              )}`
                            : ""}
                          {(set.qualitySummary.holdInterruptions ?? 0) > 0
                            ? ` · ${t("interruptionsLabel")}: ${set.qualitySummary.holdInterruptions}`
                            : ""}
                        </p>
                      ) : null}
                      {set.notes ? <p className="text-xs">{set.notes}</p> : null}
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
