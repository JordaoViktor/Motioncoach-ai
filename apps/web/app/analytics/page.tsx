"use client";

import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Activity,
  BarChart3,
  Clock,
  Dumbbell,
  FileJson,
  FileSpreadsheet,
  History,
  Timer,
} from "lucide-react";
import { EXERCISE_METADATA, type ExerciseId } from "@motioncoach/motion-engine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getTimezone, listAllSets } from "@/lib/offline/db";
import { computeAnalytics } from "@/lib/analytics";
import { downloadBackupJson, downloadHistoryCsv } from "@/lib/export";
import { useI18n } from "@/lib/i18n";
import { formatDuration, localDateKey } from "@/lib/utils";

function exerciseName(id: string, language: "pt-BR" | "en"): string {
  const meta = EXERCISE_METADATA[id as ExerciseId];
  if (!meta) return id;
  return language === "en" ? meta.nameEn : meta.namePt;
}

export default function AnalyticsPage() {
  const { t, language } = useI18n();
  const data = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return { sets: [], timezone: "America/Sao_Paulo" };
    try {
      const [sets, timezone] = await Promise.all([listAllSets(), getTimezone()]);
      return { sets, timezone };
    } catch {
      return { sets: [], timezone: "America/Sao_Paulo" };
    }
  }, []);
  const summary = computeAnalytics(data?.sets ?? [], {
    timezone: data?.timezone ?? "America/Sao_Paulo",
  });

  const maxDailyReps = Math.max(1, ...summary.daily.map((d) => d.reps));
  const maxDailySeconds = Math.max(1, ...summary.daily.map((d) => d.seconds));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">{t("analyticsTitle")}</h1>
          <p className="text-sm text-muted-foreground">{t("analyticsSubtitle")}</p>
        </div>
        <Link
          href="/history"
          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <History aria-hidden="true" className="h-4 w-4" />
          {t("navHistory")}
        </Link>
      </div>

      {!summary.hasData ? (
        <Card>
          <CardDescription>{t("analyticsNoData")}</CardDescription>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Card>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Dumbbell aria-hidden="true" className="h-4 w-4 text-primary" />
                {t("analyticsTotalSets")}
              </div>
              <p className="mt-1 text-3xl font-bold tabular-nums">{summary.totalSets}</p>
            </Card>
            <Card>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Activity aria-hidden="true" className="h-4 w-4 text-primary" />
                {t("analyticsTotalReps")}
              </div>
              <p className="mt-1 text-3xl font-bold tabular-nums">{summary.totalReps}</p>
            </Card>
            <Card>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Timer aria-hidden="true" className="h-4 w-4 text-primary" />
                {t("analyticsTotalHold")}
              </div>
              <p className="mt-1 text-3xl font-bold tabular-nums">
                {summary.totalHoldSeconds}
                {t("secondsShort")}
              </p>
            </Card>
            <Card>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Clock aria-hidden="true" className="h-4 w-4 text-primary" />
                {t("analyticsTotalDuration")}
              </div>
              <p className="mt-1 text-2xl font-bold tabular-nums">
                {formatDuration(summary.totalDurationMs)}
              </p>
            </Card>
            <Card>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <BarChart3 aria-hidden="true" className="h-4 w-4 text-primary" />
                {t("analyticsConsistency")}
              </div>
              <p className="mt-1 text-3xl font-bold tabular-nums">{summary.activeDays14}/14</p>
            </Card>
            <Card>
              <p className="text-xs text-muted-foreground">{t("syncTitle")}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                <Badge variant={summary.syncSynced > 0 ? "success" : "outline"}>
                  synced {summary.syncSynced}
                </Badge>
                {summary.syncPending > 0 ? (
                  <Badge variant="warning">pending {summary.syncPending}</Badge>
                ) : null}
                {summary.syncError > 0 ? (
                  <Badge variant="danger">error {summary.syncError}</Badge>
                ) : null}
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{t("analyticsExercise")}</CardTitle>
              <CardDescription>{t("analyticsRepsOrSeconds")}</CardDescription>
            </CardHeader>
            <ul className="flex flex-col gap-3">
              {summary.byExercise.map((row) => {
                const max = Math.max(row.targetValue, row.confirmedValue, 1);
                const unitLabel =
                  row.unit === "seconds" ? t("secondsShort") : language === "en" ? "reps" : "reps";
                return (
                  <li key={row.exerciseId} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{exerciseName(row.exerciseId, language)}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {row.confirmedValue} / {row.targetValue} {unitLabel} · {row.sets} sets
                        {row.adherence !== null
                          ? ` · ${Math.round(row.adherence * 100)}%`
                          : ""}
                      </span>
                    </div>
                    <div
                      className="relative h-3 w-full overflow-hidden rounded-full bg-muted"
                      role="img"
                      aria-label={`${exerciseName(row.exerciseId, language)}: ${row.confirmedValue} of ${row.targetValue} ${unitLabel}`}
                    >
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-muted-foreground/35"
                        style={{ width: `${Math.round((row.targetValue / max) * 100)}%` }}
                      />
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-primary/80"
                        style={{ width: `${Math.round((row.confirmedValue / max) * 100)}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t("durationLabel")}: {formatDuration(row.durationMs)}
                      {row.averageValue !== null ? ` · avg ${row.averageValue} ${unitLabel}` : ""}
                    </p>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("analyticsDaily")}</CardTitle>
              <CardDescription>{t("analyticsDailyReps")}</CardDescription>
            </CardHeader>
            <div className="flex h-36 items-end gap-1" role="img" aria-label={t("analyticsDailyReps")}>
              {summary.daily.map((day) => {
                const height = Math.round((day.reps / maxDailyReps) * 100);
                return (
                  <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
                    <div className="flex h-28 w-full items-end">
                      <div
                        className="w-full rounded-t bg-primary/80"
                        style={{ height: `${Math.max(day.reps > 0 ? 6 : 1, height)}%` }}
                        title={`${day.date}: ${day.reps} reps`}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground">
                      {day.date.slice(8, 10)}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>

          {summary.totalHoldSeconds > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>{t("analyticsDailySeconds")}</CardTitle>
              </CardHeader>
              <div className="flex h-36 items-end gap-1" role="img" aria-label={t("analyticsDailySeconds")}>
                {summary.daily.map((day) => {
                  const height = Math.round((day.seconds / maxDailySeconds) * 100);
                  return (
                    <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
                      <div className="flex h-28 w-full items-end">
                        <div
                          className="w-full rounded-t bg-success/80"
                          style={{ height: `${Math.max(day.seconds > 0 ? 6 : 1, height)}%` }}
                          title={`${day.date}: ${day.seconds}s`}
                        />
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {day.date.slice(8, 10)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
          ) : null}

          {summary.lastWorkoutDate ? (
            <p className="text-xs text-muted-foreground">
              Último treino: {summary.lastWorkoutDate} ·{" "}
              {localDateKey(new Date().toISOString(), data?.timezone)}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void downloadBackupJson()}>
              <FileJson aria-hidden="true" className="h-4 w-4" />
              {t("exportJson")}
            </Button>
            <Button variant="outline" onClick={() => void downloadHistoryCsv()}>
              <FileSpreadsheet aria-hidden="true" className="h-4 w-4" />
              {t("exportCsv")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
