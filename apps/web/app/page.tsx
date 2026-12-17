"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowRight, BarChart3, CloudOff, Download, Dumbbell, Play, SquarePen, Wifi } from "lucide-react";
import { EXERCISE_METADATA, type ExerciseId } from "@motioncoach/motion-engine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createSession,
  getPlan,
  listAllSessions,
  listAllSets,
  listPlans,
  queueSessionUpsert,
  type PlanRecord,
  type SetRecord,
  type SessionRecord,
} from "@/lib/offline/db";
import { getOutboxSummary, syncOutbox } from "@/lib/offline/sync";
import { useI18n } from "@/lib/i18n";
import { formatDuration, localDateKey } from "@/lib/utils";
import { usePwaStore } from "@/features/pwa/pwaStore";

function exerciseNames(exerciseId: string): string {
  return EXERCISE_METADATA[exerciseId as ExerciseId]?.namePt ?? exerciseId;
}

export default function TodayPage() {
  const router = useRouter();
  const { t, language } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const pwa = usePwaStore();

  const plans = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return [];
    try {
      return await listPlans();
    } catch {
      return [];
    }
  }, []) as PlanRecord[] | undefined;

  const activeSessions = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return [];
    try {
      const sessions = await listAllSessions();
      return sessions.filter((s) =>
        ["draft", "active", "paused", "review", "resting"].includes(s.status),
      );
    } catch {
      return [];
    }
  }, []) as SessionRecord[] | undefined;

  const recentSets = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return [];
    try {
      return (await listAllSets()).slice(0, 4);
    } catch {
      return [];
    }
  }, []) as SetRecord[] | undefined;

  const outbox = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return null;
    try {
      const summary = await getOutboxSummary();
      return { pending: summary.pending, error: summary.error, dead: summary.dead };
    } catch {
      return null;
    }
  }, []);

  const planList = useMemo(() => plans ?? [], [plans]);
  const selectedPlan = useMemo(
    () => planList.find((p) => p.id === selectedId) ?? planList[0],
    [planList, selectedId],
  );
  const activeSession = activeSessions?.[0] ?? null;

  const todayLabel = new Intl.DateTimeFormat(language === "en" ? "en-US" : "pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  async function startWorkout(manual: boolean) {
    if (!selectedPlan || busy) return;
    setBusy(true);
    try {
      const plan = (await getPlan(selectedPlan.id)) ?? selectedPlan;
      const session = await createSession(plan);
      await queueSessionUpsert(session);
      router.push(
        manual ? `/session/${session.id}?manual=1` : `/session/${session.id}`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function resume(session: SessionRecord) {
    router.push(`/session/${session.id}`);
  }

  async function runSync() {
    setSyncMessage(t("loading"));
    const result = await syncOutbox({ force: true });
    setSyncMessage(
      result.message ??
        (result.attempted === 0
          ? t("syncNone")
          : t("syncApplied", { applied: result.applied, duplicate: result.duplicate })),
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold">{t("todayTitle")}</h1>
          <Badge variant="outline">{t("localBadge")}</Badge>
        </div>
        <p className="text-sm capitalize text-muted-foreground">{todayLabel}</p>
        <p className="text-sm text-muted-foreground">{t("todaySubtitle")}</p>
      </section>

      <Card className="border-primary/30">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Wifi aria-hidden="true" className="h-4 w-4" />
            <span>
              {outbox && outbox.pending > 0
                ? t("pendingSync", { n: outbox.pending })
                : t("synced")}
            </span>
          </div>
          <div className="flex gap-2">
            {!pwa.offlineReady ? (
              <Badge variant="warning">
                <CloudOff aria-hidden="true" className="h-3 w-3" />
                {t("offlineNotReady")}
              </Badge>
            ) : (
              <Badge variant="success">
                <Download aria-hidden="true" className="h-3 w-3" />
                {t("offlineReady")}
              </Badge>
            )}
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t("privacyShort")}</p>
        {(outbox?.pending ?? 0) > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void runSync()}>
              {t("syncNow")}
            </Button>
            {syncMessage ? (
              <span className="text-xs text-muted-foreground" role="status">
                {syncMessage}
              </span>
            ) : null}
          </div>
        ) : null}
      </Card>

      {activeSession ? (
        <Card className="border-primary">
          <CardHeader>
            <Badge variant="accent" className="w-fit">
              {activeSession.planSnapshot.isDemo ? t("demoBadge") : null}{" "}
              {activeSession.planSnapshot.name}
            </Badge>
            <CardTitle>{t("resumeWorkout")}</CardTitle>
            <CardDescription>
              {t("setLabel", { current: 1, total: activeSession.planSnapshot.exercises[0]?.plannedSets ?? 1 })} ·{" "}
              {activeSession.status}
            </CardDescription>
          </CardHeader>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void resume(activeSession)}>
              <Play aria-hidden="true" className="h-4 w-4" />
              {t("resumeWorkout")}
            </Button>
            <Link href="/history">
              <Button variant="outline">{t("viewHistory")}</Button>
            </Link>
          </div>
        </Card>
      ) : null}

      <section aria-labelledby="plans-heading" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 id="plans-heading" className="text-lg font-semibold">
            {t("navWorkouts")}
          </h2>
          <Link
            href="/workouts"
            className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <SquarePen aria-hidden="true" className="h-4 w-4" />
            {t("editPlans")}
          </Link>
        </div>
        {planList.length === 0 ? (
          <Card>
            <CardDescription>{t("loading")}</CardDescription>
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {planList.map((plan) => {
              const selected = selectedPlan?.id === plan.id;
              return (
                <button
                  key={plan.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedId(plan.id)}
                  className={`rounded-2xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    selected
                      ? "border-primary bg-primary/10"
                      : "border-border bg-card hover:bg-muted/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-semibold">{plan.name}</span>
                    {plan.isDemo ? <Badge variant="accent">{t("demoBadge")}</Badge> : null}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{plan.description}</p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {plan.exercises
                      .slice()
                      .sort((a, b) => a.order - b.order)
                      .map((ex) => (
                        <li key={ex.id} className="flex items-center gap-1.5">
                          <Dumbbell aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                          <span>
                            {language === "en"
                              ? EXERCISE_METADATA[ex.exerciseId]?.nameEn ?? ex.exerciseId
                              : exerciseNames(ex.exerciseId)}
                          </span>
                          <span className="text-muted-foreground">
                            · {ex.plannedSets}×{ex.plannedReps}
                          </span>
                        </li>
                      ))}
                  </ul>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="grid gap-2 sm:grid-cols-2">
        <Button
          size="lg"
          onClick={() => void startWorkout(false)}
          disabled={!selectedPlan || busy}
        >
          <Play aria-hidden="true" className="h-5 w-5" />
          {t("startWorkout")}
        </Button>
        <Button
          size="lg"
          variant="outline"
          onClick={() => void startWorkout(true)}
          disabled={!selectedPlan || busy}
        >
          {t("startManual")}
          <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>

      <section aria-labelledby="recent-heading" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id="recent-heading" className="text-lg font-semibold">
            {t("recentActivity")}
          </h2>
          <div className="flex items-center gap-1">
            <Link
              href="/analytics"
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <BarChart3 aria-hidden="true" className="h-4 w-4" />
              {t("analyticsOpen")}
            </Link>
            <Link
              href="/history"
              className="inline-flex min-h-[44px] items-center rounded-lg px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {t("viewHistory")}
            </Link>
          </div>
        </div>
        {(recentSets ?? []).length === 0 ? (
          <Card>
            <CardDescription>{t("noRecent")}</CardDescription>
          </Card>
        ) : (
          <ul className="flex flex-col gap-2">
            {(recentSets ?? []).map((set) => (
              <li key={set.clientSetId}>
                <Card className="flex items-center justify-between gap-2 p-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {exerciseNames(set.exerciseId)} · {set.confirmedReps} reps
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {localDateKey(set.createdAt)} · {formatDuration(set.durationMs)}
                      {set.loadKg !== null ? ` · ${set.loadKg} kg` : ""}
                    </p>
                  </div>
                  <Badge variant={set.syncState === "synced" ? "success" : "warning"}>
                    {set.syncState}
                  </Badge>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
