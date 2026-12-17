"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from "lucide-react";
import {
  EXERCISE_IDS,
  EXERCISE_METADATA,
  type ExerciseId,
} from "@motioncoach/motion-engine";
import type { LoadBasis, PlanExercise } from "@motioncoach/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import {
  createBlankPlan,
  listPlans,
  savePlan,
  type PlanRecord,
} from "@/lib/offline/db";
import { useI18n } from "@/lib/i18n";
import { newUuid } from "@/lib/utils";

export default function WorkoutsPage() {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const plans = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return [];
    try {
      return await listPlans();
    } catch {
      return [];
    }
  }, []) as PlanRecord[] | undefined;

  const planList = plans ?? [];
  const selected = planList.find((p) => p.id === selectedId) ?? planList[0];

  async function handleCreate() {
    if (creating) return;
    setCreating(true);
    try {
      const codes = new Set(planList.map((p) => p.code));
      let code = "D";
      for (const candidate of ["D", "E", "F", "G", "H"]) {
        if (!codes.has(candidate)) {
          code = candidate;
          break;
        }
      }
      if (codes.has(code)) code = `T${planList.length + 1}`;
      const plan = await createBlankPlan(code);
      setSelectedId(plan.id);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{t("plansTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("plansSubtitle")}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {planList.map((plan) => (
          <Button
            key={plan.id}
            variant={selected?.id === plan.id ? "default" : "outline"}
            size="sm"
            onClick={() => setSelectedId(plan.id)}
          >
            {plan.code} · {plan.name}
          </Button>
        ))}
        <Button variant="outline" size="sm" onClick={() => void handleCreate()} disabled={creating}>
          <Plus aria-hidden="true" className="h-4 w-4" />
          {t("newPlan")}
        </Button>
      </div>

      {selected ? <PlanEditor key={selected.id} plan={selected} /> : <Card>{t("loading")}</Card>}
    </div>
  );
}

function PlanEditor({ plan }: { plan: PlanRecord }) {
  const { t, language } = useI18n();
  const [name, setName] = useState(plan.name);
  const [code, setCode] = useState(plan.code);
  const [description, setDescription] = useState(plan.description);
  const [exercises, setExercises] = useState<PlanExercise[]>(
    plan.exercises.slice().sort((a, b) => a.order - b.order),
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  function updateExercise(index: number, changes: Partial<PlanExercise>) {
    setSaved(false);
    setExercises((prev) =>
      prev.map((ex, i) => (i === index ? { ...ex, ...changes } : ex)),
    );
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= exercises.length) return;
    setSaved(false);
    setExercises((prev) => {
      const next = [...prev];
      const item = next[index];
      const other = next[target];
      if (!item || !other) return prev;
      next[index] = other;
      next[target] = item;
      return next.map((ex, order) => ({ ...ex, order }));
    });
  }

  function remove(index: number) {
    setSaved(false);
    setExercises((prev) => {
      const next = prev.filter((_, i) => i !== index);
      return next.map((ex, order) => ({ ...ex, order }));
    });
  }

  function addExercise() {
    setSaved(false);
    setExercises((prev) => {
      const used = new Set(prev.map((e) => e.exerciseId));
      const nextId = EXERCISE_IDS.find((id) => !used.has(id)) ?? EXERCISE_IDS[0]!;
      const meta = EXERCISE_METADATA[nextId];
      return [
        ...prev,
        {
          id: newUuid(),
          exerciseId: nextId,
          plannedSets: 3,
          plannedReps: 12,
          restSeconds: 60,
          targetLoadKg: null,
          loadBasis: meta.view === "front" || nextId !== "biceps-curl" ? "bodyweight" : "per_dumbbell",
          order: prev.length,
          notes: "",
        },
      ];
    });
  }

  async function onSave() {
    if (exercises.length === 0 || saving) return;
    setSaving(true);
    setSaved(false);
    try {
      await savePlan({
        ...plan,
        name: name.trim() || plan.name,
        code: code.trim() || plan.code,
        description: description.slice(0, 500),
        exercises: exercises.map((ex, order) => ({
          ...ex,
          plannedSets: Math.max(1, Math.min(20, Math.round(ex.plannedSets || 1))),
          plannedReps: Math.max(1, Math.min(200, Math.round(ex.plannedReps || 1))),
          restSeconds: Math.max(0, Math.min(600, Math.round(ex.restSeconds || 0))),
          targetLoadKg:
            ex.targetLoadKg === null || Number.isNaN(ex.targetLoadKg)
              ? null
              : Math.max(0, Math.min(1000, ex.targetLoadKg)),
          notes: (ex.notes ?? "").slice(0, 500),
          order,
        })),
      });
      setSaved(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle>{t("planName")}</CardTitle>
            {plan.isDemo ? <Badge variant="accent">{t("demoBadge")}</Badge> : null}
          </div>
          <CardDescription>{t("plansSubtitle")}</CardDescription>
        </CardHeader>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field label={t("planName")} htmlFor="plan-name">
            <Input
              id="plan-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSaved(false);
              }}
              maxLength={120}
            />
          </Field>
          <Field label={t("planCode")} htmlFor="plan-code">
            <Input
              id="plan-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setSaved(false);
              }}
              maxLength={16}
            />
          </Field>
        </div>
        <Field label="Descrição" htmlFor="plan-desc" className="mt-3">
          <Textarea
            id="plan-desc"
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setSaved(false);
            }}
            maxLength={500}
            rows={2}
          />
        </Field>
      </Card>

      {exercises.map((ex, index) => {
        const meta = EXERCISE_METADATA[ex.exerciseId];
        return (
          <Card key={ex.id}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold">
                {index + 1}. {language === "en" ? meta.nameEn : meta.namePt}
              </h3>
              <div className="flex gap-1">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("moveUp")}
                  onClick={() => move(index, -1)}
                  disabled={index === 0}
                >
                  <ArrowUp aria-hidden="true" className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("moveDown")}
                  onClick={() => move(index, 1)}
                  disabled={index === exercises.length - 1}
                >
                  <ArrowDown aria-hidden="true" className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("removeExercise")}
                  onClick={() => remove(index)}
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Exercício" htmlFor={`ex-${ex.id}`}>
                <Select
                  id={`ex-${ex.id}`}
                  value={ex.exerciseId}
                  onChange={(e) => {
                    const exerciseId = e.target.value as ExerciseId;
                    const nextMeta = EXERCISE_METADATA[exerciseId];
                    updateExercise(index, {
                      exerciseId,
                      loadBasis:
                        exerciseId === "biceps-curl" || exerciseId === "lateral-raise"
                          ? "per_dumbbell"
                          : "bodyweight",
                      notes: ex.notes ?? "",
                      targetLoadKg: exerciseId === "biceps-curl" || exerciseId === "lateral-raise" ? ex.targetLoadKg : null,
                    });
                    void nextMeta;
                  }}
                >
                  {EXERCISE_IDS.map((id) => (
                    <option key={id} value={id}>
                      {language === "en"
                        ? EXERCISE_METADATA[id].nameEn
                        : EXERCISE_METADATA[id].namePt}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("loadBasis")} htmlFor={`basis-${ex.id}`}>
                <Select
                  id={`basis-${ex.id}`}
                  value={ex.loadBasis}
                  onChange={(e) =>
                    updateExercise(index, { loadBasis: e.target.value as LoadBasis })
                  }
                >
                  <option value="per_dumbbell">{t("perDumbbell")}</option>
                  <option value="total">{t("totalLoad")}</option>
                  <option value="bodyweight">{t("bodyweight")}</option>
                </Select>
              </Field>
              <Field label={t("plannedSets")} htmlFor={`sets-${ex.id}`}>
                <Input
                  id={`sets-${ex.id}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={20}
                  value={ex.plannedSets}
                  onChange={(e) =>
                    updateExercise(index, { plannedSets: Number(e.target.value) })
                  }
                />
              </Field>
              <Field
                label={meta.mode === "timer" ? t("plannedSeconds") : t("plannedReps")}
                htmlFor={`reps-${ex.id}`}
              >
                <Input
                  id={`reps-${ex.id}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={200}
                  value={ex.plannedReps}
                  onChange={(e) =>
                    updateExercise(index, { plannedReps: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label={t("restSeconds")} htmlFor={`rest-${ex.id}`}>
                <Input
                  id={`rest-${ex.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={600}
                  value={ex.restSeconds}
                  onChange={(e) =>
                    updateExercise(index, { restSeconds: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label={t("targetLoad")} htmlFor={`load-${ex.id}`}>
                <Input
                  id={`load-${ex.id}`}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={1000}
                  step="0.5"
                  value={ex.targetLoadKg ?? ""}
                  placeholder={t("reviewLoadPlaceholder")}
                  onChange={(e) =>
                    updateExercise(index, {
                      targetLoadKg: e.target.value === "" ? null : Number(e.target.value),
                    })
                  }
                />
              </Field>
            </div>
            <Field label={t("reviewNotes")} htmlFor={`notes-${ex.id}`} className="mt-3">
              <Input
                id={`notes-${ex.id}`}
                value={ex.notes ?? ""}
                maxLength={500}
                onChange={(e) => updateExercise(index, { notes: e.target.value })}
              />
            </Field>
          </Card>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={addExercise}>
          <Plus aria-hidden="true" className="h-4 w-4" />
          {t("addExercise")}
        </Button>
        <Button onClick={() => void onSave()} disabled={saving || exercises.length === 0}>
          <Save aria-hidden="true" className="h-4 w-4" />
          {t("savePlan")}
        </Button>
        {saved ? (
          <span role="status" className="text-sm font-medium text-success">
            {t("savedPlan")}
          </span>
        ) : null}
      </div>
    </div>
  );
}
