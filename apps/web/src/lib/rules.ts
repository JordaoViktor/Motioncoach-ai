import {
  EXERCISE_METADATA,
  getExerciseConfig,
  type ExerciseConfig,
  type ExerciseConfigOptions,
  type ExerciseId,
  type Side,
  type SideMode,
} from "@motioncoach/motion-engine";

export interface RuleOverrides {
  startThreshold?: number;
  endThreshold?: number;
  hysteresis?: number;
  dwellMs?: number;
  minCycleMs?: number;
  missingFrameTimeoutMs?: number;
  minVisibility?: number;
  syncWindowMs?: number;
}

export interface RuleFieldDef {
  key: keyof RuleOverrides;
  min: number;
  max: number;
  step: number;
  unit: string;
  labelPt: string;
  labelEn: string;
  hintPt: string;
  hintEn: string;
  modes: Array<"reps" | "timer">;
}

export const RULE_FIELD_DEFS: RuleFieldDef[] = [
  {
    key: "startThreshold",
    min: 0,
    max: 180,
    step: 1,
    unit: "°",
    labelPt: "Limiar principal",
    labelEn: "Primary threshold",
    hintPt: "Início (repetições) ou condição de posição (prancha). Heurística de engenharia, não prescrição.",
    hintEn: "Start (reps) or position condition (plank). Engineering heuristic, not a prescription.",
    modes: ["reps", "timer"],
  },
  {
    key: "endThreshold",
    min: 0,
    max: 180,
    step: 1,
    unit: "°",
    labelPt: "Limiar de fim",
    labelEn: "End threshold",
    hintPt: "Ângulo de fim do ciclo; deve ficar separado do início.",
    hintEn: "Cycle end angle; keep separated from start.",
    modes: ["reps"],
  },
  {
    key: "hysteresis",
    min: 0,
    max: 30,
    step: 1,
    unit: "°",
    labelPt: "Histerese",
    labelEn: "Hysteresis",
    hintPt: "Margem para evitar oscilação no limiar.",
    hintEn: "Margin to avoid threshold oscillation.",
    modes: ["reps", "timer"],
  },
  {
    key: "dwellMs",
    min: 50,
    max: 1000,
    step: 10,
    unit: "ms",
    labelPt: "Estabilidade (dwell)",
    labelEn: "Dwell",
    hintPt: "Tempo mínimo estável para aceitar início/fim.",
    hintEn: "Minimum stable time to accept start/end.",
    modes: ["reps", "timer"],
  },
  {
    key: "minCycleMs",
    min: 200,
    max: 5000,
    step: 50,
    unit: "ms",
    labelPt: "Duração mínima do ciclo",
    labelEn: "Minimum cycle duration",
    hintPt: "Rejeita ciclos rápidos demais.",
    hintEn: "Rejects implausibly fast cycles.",
    modes: ["reps"],
  },
  {
    key: "missingFrameTimeoutMs",
    min: 200,
    max: 3000,
    step: 50,
    unit: "ms",
    labelPt: "Timeout sem frame válido",
    labelEn: "Missing frame timeout",
    hintPt: "Descarta ciclo parcial após perda prolongada.",
    hintEn: "Discards stale partial cycles after tracking loss.",
    modes: ["reps", "timer"],
  },
  {
    key: "minVisibility",
    min: 0.1,
    max: 0.95,
    step: 0.05,
    unit: "",
    labelPt: "Visibilidade mínima",
    labelEn: "Minimum visibility",
    hintPt: "Todos os landmarks exigidos precisam estar visíveis.",
    hintEn: "All required landmarks must be visible.",
    modes: ["reps", "timer"],
  },
  {
    key: "syncWindowMs",
    min: 100,
    max: 2000,
    step: 50,
    unit: "ms",
    labelPt: "Janela bilateral",
    labelEn: "Bilateral window",
    hintPt: "Só se aplica à elevação lateral em modo bilateral.",
    hintEn: "Only applies to bilateral lateral raise.",
    modes: ["reps"],
  },
];

export function sanitizeRuleOverrides(
  exerciseId: ExerciseId,
  input: unknown,
): RuleOverrides {
  if (!input || typeof input !== "object") return {};
  const meta = EXERCISE_METADATA[exerciseId];
  const out: RuleOverrides = {};
  for (const field of RULE_FIELD_DEFS) {
    if (!field.modes.includes(meta.mode)) continue;
    if (field.key === "syncWindowMs" && meta.id !== "lateral-raise") continue;
    if (field.key === "endThreshold" && meta.mode === "timer") continue;
    const raw = (input as Record<string, unknown>)[field.key];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) continue;
    const clamped = Math.min(field.max, Math.max(field.min, value));
    out[field.key] = field.step >= 1 ? Math.round(clamped) : Math.round(clamped * 100) / 100;
  }
  return out;
}

export function activeRuleFields(exerciseId: ExerciseId): RuleFieldDef[] {
  const meta = EXERCISE_METADATA[exerciseId];
  return RULE_FIELD_DEFS.filter((field) => {
    if (!field.modes.includes(meta.mode)) return false;
    if (field.key === "syncWindowMs" && meta.id !== "lateral-raise") return false;
    if (field.key === "endThreshold" && meta.mode === "timer") return false;
    return true;
  });
}

export function effectiveRuleValue(
  exerciseId: ExerciseId,
  overrides: RuleOverrides | undefined,
  key: keyof RuleOverrides,
): number {
  const clean = sanitizeRuleOverrides(exerciseId, overrides ?? {});
  if (clean[key] !== undefined) return clean[key]!;
  const config = getExerciseConfig(exerciseId);
  switch (key) {
    case "startThreshold":
      return config.startThreshold;
    case "endThreshold":
      return config.endThreshold;
    case "hysteresis":
      return config.hysteresis;
    case "dwellMs":
      return config.dwellMs;
    case "minCycleMs":
      return config.minCycleMs;
    case "missingFrameTimeoutMs":
      return config.missingFrameTimeoutMs;
    case "minVisibility":
      return config.minVisibility;
    case "syncWindowMs":
      return config.syncWindowMs;
  }
}

export interface ConfiguredConfigParams {
  side: Side;
  sideMode: SideMode;
  targetReps?: number;
  thresholds?: {
    startThreshold: number;
    endThreshold: number;
    hysteresis: number;
  };
  overrides?: RuleOverrides;
}

export function configuredExerciseConfig(
  exerciseId: ExerciseId,
  params: ConfiguredConfigParams,
): ExerciseConfig {
  const clean = sanitizeRuleOverrides(exerciseId, params.overrides ?? {});
  const options: ExerciseConfigOptions = {
    ...clean,
    side: params.sideMode === "bilateral" ? "right" : params.side,
    sideMode: params.sideMode,
    targetReps: params.targetReps,
  };
  if (params.thresholds) {
    options.startThreshold = params.thresholds.startThreshold;
    options.endThreshold = params.thresholds.endThreshold;
    options.hysteresis = params.thresholds.hysteresis;
  }
  if (params.targetReps === undefined) {
    delete options.targetReps;
  }
  return getExerciseConfig(exerciseId, options);
}
