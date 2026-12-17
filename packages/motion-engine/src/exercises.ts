import { LANDMARK, type ExerciseConfig, type ExerciseId, type ExerciseMetadata, type Side } from "./types";

const BODY_IDS = [
  LANDMARK.leftShoulder,
  LANDMARK.rightShoulder,
  LANDMARK.leftElbow,
  LANDMARK.rightElbow,
  LANDMARK.leftWrist,
  LANDMARK.rightWrist,
  LANDMARK.leftHip,
  LANDMARK.rightHip,
  LANDMARK.leftKnee,
  LANDMARK.rightKnee,
  LANDMARK.leftAnkle,
  LANDMARK.rightAnkle,
] as const;

export const EXERCISE_METADATA: Record<ExerciseId, ExerciseMetadata> = {
  "biceps-curl": {
    id: "biceps-curl",
    namePt: "Rosca bíceps",
    nameEn: "Biceps curl",
    view: "side",
    mode: "reps",
    valueUnit: "reps",
    sideMode: "unilateral",
    instructionPt:
      "Fique de lado para a câmera, com o braço e o punho visíveis. O app mede o ângulo do cotovelo.",
    instructionEn:
      "Stand side-on to the camera with one arm and wrist visible. The app measures the elbow angle.",
    defaultStartThreshold: 150,
    defaultEndThreshold: 65,
    startDirection: "gte",
    endDirection: "lte",
    defaultSide: "right",
    ruleVersion: "curl-v1",
  },
  "bodyweight-squat": {
    id: "bodyweight-squat",
    namePt: "Agachamento livre",
    nameEn: "Bodyweight squat",
    view: "side",
    mode: "reps",
    valueUnit: "reps",
    sideMode: "unilateral",
    instructionPt:
      "Fique de lado com o corpo inteiro visível. O app acompanha o ângulo do joelho e o deslocamento do quadril.",
    instructionEn:
      "Stand side-on with your full body visible. The app tracks knee angle and hip displacement.",
    defaultStartThreshold: 155,
    defaultEndThreshold: 105,
    startDirection: "gte",
    endDirection: "lte",
    defaultSide: "right",
    ruleVersion: "squat-v1",
  },
  "push-up": {
    id: "push-up",
    namePt: "Flexão de braço",
    nameEn: "Push-up",
    view: "side",
    mode: "reps",
    valueUnit: "reps",
    sideMode: "unilateral",
    instructionPt:
      "Fique de lado com corpo, ombro, cotovelo, punho, quadril e tornozelo visíveis.",
    instructionEn:
      "Position side-on with body, shoulder, elbow, wrist, hip and ankle visible.",
    defaultStartThreshold: 150,
    defaultEndThreshold: 100,
    startDirection: "gte",
    endDirection: "lte",
    defaultSide: "right",
    ruleVersion: "pushup-v1",
  },
  "lateral-raise": {
    id: "lateral-raise",
    namePt: "Elevação lateral",
    nameEn: "Lateral raise",
    view: "front",
    mode: "reps",
    valueUnit: "reps",
    sideMode: "bilateral",
    instructionPt:
      "Fique de frente para a câmera com ombros e braços visíveis. O padrão sincroniza os dois lados e conta um ciclo como uma repetição.",
    instructionEn:
      "Face the camera with shoulders and arms visible. Default mode synchronizes both sides and counts one cycle as one rep.",
    defaultStartThreshold: 25,
    defaultEndThreshold: 65,
    startDirection: "lte",
    endDirection: "gte",
    defaultSide: "right",
    ruleVersion: "lateral-raise-v1",
  },
  plank: {
    id: "plank",
    namePt: "Prancha",
    nameEn: "Plank",
    view: "side",
    mode: "timer",
    valueUnit: "seconds",
    sideMode: "unilateral",
    instructionPt:
      "Fique de lado com ombros, quadril, joelhos, tornozelos, cotovelos e punhos visíveis. O app acumula o tempo sustentado e registra interrupções separadamente.",
    instructionEn:
      "Position side-on with shoulders, hips, knees, ankles, elbows and wrists visible. The app accumulates hold time and reports interruptions separately.",
    defaultStartThreshold: 155,
    defaultEndThreshold: 155,
    startDirection: "gte",
    endDirection: "lte",
    defaultSide: "right",
    ruleVersion: "plank-v1",
  },
};

export const EXERCISE_IDS = Object.keys(EXERCISE_METADATA) as ExerciseId[];

export interface ExerciseConfigOptions {
  side?: Side;
  targetReps?: number;
  startThreshold?: number;
  endThreshold?: number;
  hysteresis?: number;
  dwellMs?: number;
  minCycleMs?: number;
  missingFrameTimeoutMs?: number;
  minVisibility?: number;
  sideMode?: "unilateral" | "bilateral";
  syncWindowMs?: number;
  smoothingTauMs?: number;
  medianWindow?: number;
  ruleVersion?: string;
  hipDropMin?: number;
}

export function getExerciseConfig(
  id: ExerciseId,
  options: ExerciseConfigOptions = {},
): ExerciseConfig {
  const meta = EXERCISE_METADATA[id];

  const base = {
    id,
    ruleVersion: options.ruleVersion ?? meta.ruleVersion,
    mode: meta.mode,
    valueUnit: meta.valueUnit,
    view: meta.view,
    startDirection: meta.startDirection,
    endDirection: meta.endDirection,
    startThreshold: options.startThreshold ?? meta.defaultStartThreshold,
    endThreshold: options.endThreshold ?? meta.defaultEndThreshold,
    hysteresis: options.hysteresis ?? 5,
    dwellMs: options.dwellMs ?? 150,
    minCycleMs: options.minCycleMs ?? 400,
    missingFrameTimeoutMs: options.missingFrameTimeoutMs ?? 500,
    minVisibility: options.minVisibility ?? 0.6,
    frameMargin: 0.05,
    sideMode: options.sideMode ?? meta.sideMode,
    side: options.side ?? meta.defaultSide,
    syncWindowMs: options.syncWindowMs ?? 600,
    smoothingTauMs: options.smoothingTauMs ?? 100,
    medianWindow: options.medianWindow ?? 3,
    targetReps: options.targetReps,
  };

  switch (id) {
    case "biceps-curl":
      return {
        ...base,
        feature: {
          kind: "joint-angle",
          triplets: {
            left: [LANDMARK.leftShoulder, LANDMARK.leftElbow, LANDMARK.leftWrist],
            right: [LANDMARK.rightShoulder, LANDMARK.rightElbow, LANDMARK.rightWrist],
          },
        },
      };
    case "bodyweight-squat":
      return {
        ...base,
        feature: {
          kind: "joint-angle",
          triplets: {
            left: [LANDMARK.leftHip, LANDMARK.leftKnee, LANDMARK.leftAnkle],
            right: [LANDMARK.rightHip, LANDMARK.rightKnee, LANDMARK.rightAnkle],
          },
          hipDrop: {
            hipId: options.side === "left" ? LANDMARK.leftHip : LANDMARK.rightHip,
            minNormalizedDrop: options.hipDropMin ?? 0.04,
          },
        },
      };
    case "push-up":
      return {
        ...base,
        feature: {
          kind: "joint-angle",
          triplets: {
            left: [LANDMARK.leftShoulder, LANDMARK.leftElbow, LANDMARK.leftWrist],
            right: [LANDMARK.rightShoulder, LANDMARK.rightElbow, LANDMARK.rightWrist],
          },
          requireBodyIds: BODY_IDS,
        },
      };
    case "lateral-raise":
      return {
        ...base,
        feature: {
          kind: "joint-angle",
          triplets: {
            left: [LANDMARK.leftHip, LANDMARK.leftShoulder, LANDMARK.leftElbow],
            right: [LANDMARK.rightHip, LANDMARK.rightShoulder, LANDMARK.rightElbow],
          },
        },
      };
    case "plank":
      return {
        ...base,
        feature: {
          kind: "joint-angle",
          triplets: {
            left: [LANDMARK.leftShoulder, LANDMARK.leftHip, LANDMARK.leftAnkle],
            right: [LANDMARK.rightShoulder, LANDMARK.rightHip, LANDMARK.rightAnkle],
          },
          requireBodyIds: BODY_IDS,
        },
      };
  }
}
