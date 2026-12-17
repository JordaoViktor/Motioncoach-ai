"use client";

import { useEffect, useState } from "react";
import { RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import {
  EXERCISE_IDS,
  EXERCISE_METADATA,
  type ExerciseId,
} from "@motioncoach/motion-engine";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { useSettingsStore } from "@/lib/settings";
import { useI18n } from "@/lib/i18n";
import {
  activeRuleFields,
  effectiveRuleValue,
  sanitizeRuleOverrides,
} from "@/lib/rules";

export function RulesSection() {
  const { t, language } = useI18n();
  const prefs = useSettingsStore();
  const [exerciseId, setExerciseId] = useState<ExerciseId>("biceps-curl");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  const fields = activeRuleFields(exerciseId);
  const overrides = prefs.ruleOverrides[exerciseId];

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const field of activeRuleFields(exerciseId)) {
      next[field.key] = String(effectiveRuleValue(exerciseId, prefs.ruleOverrides[exerciseId], field.key));
    }
    setDraft(next);
    setSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exerciseId, prefs.ruleOverrides]);

  async function onSave() {
    const parsed: Record<string, number> = {};
    for (const field of activeRuleFields(exerciseId)) {
      const value = Number(draft[field.key]);
      if (Number.isFinite(value)) parsed[field.key] = value;
    }
    const sanitized = sanitizeRuleOverrides(exerciseId, parsed);
    await prefs.update({
      ruleOverrides: { ...prefs.ruleOverrides, [exerciseId]: sanitized },
    });
    setSaved(true);
  }

  async function onReset() {
    const nextOverrides = { ...prefs.ruleOverrides };
    delete nextOverrides[exerciseId];
    await prefs.update({ ruleOverrides: nextOverrides });
    setSaved(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <SlidersHorizontal aria-hidden="true" className="h-5 w-5 text-primary" />
          {t("rulesTitle")}
        </CardTitle>
        <CardDescription>{t("rulesHint")}</CardDescription>
      </CardHeader>
      <Field label={t("rulesExercise")} htmlFor="rules-exercise">
        <Select
          id="rules-exercise"
          value={exerciseId}
          onChange={(e) => setExerciseId(e.target.value as ExerciseId)}
        >
          {EXERCISE_IDS.map((id) => (
            <option key={id} value={id}>
              {language === "en" ? EXERCISE_METADATA[id].nameEn : EXERCISE_METADATA[id].namePt}
            </option>
          ))}
        </Select>
      </Field>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <Field
            key={field.key}
            label={`${language === "en" ? field.labelEn : field.labelPt}${
              field.unit ? ` (${field.unit})` : ""
            }`}
            htmlFor={`rule-${field.key}`}
            hint={language === "en" ? field.hintEn : field.hintPt}
          >
            <Input
              id={`rule-${field.key}`}
              type="number"
              inputMode="decimal"
              min={field.min}
              max={field.max}
              step={field.step}
              value={draft[field.key] ?? ""}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                setSaved(false);
              }}
            />
          </Field>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {t("rulesExperimental")}
        {overrides && Object.keys(overrides).length > 0
          ? ` · ${t("rulesCustomized")}`
          : ""}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button onClick={() => void onSave()}>
          <Save aria-hidden="true" className="h-4 w-4" />
          {t("savePlan")}
        </Button>
        <Button variant="outline" onClick={() => void onReset()}>
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          {t("rulesReset")}
        </Button>
        {saved ? (
          <span role="status" className="text-sm font-medium text-success">
            {t("rulesSaved")}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
