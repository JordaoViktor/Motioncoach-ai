"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CameraOff,
  CheckCircle2,
  CirclePlay,
  Clock,
  FlaskConical,
  Hand,
  Pause,
  Play,
  Radio,
  RotateCcw,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import {
  EXERCISE_METADATA,
  createHoldTracker,
  createTracker,
  evaluateCalibration,
  generateSyntheticHoldSequence,
  generateSyntheticSequence,
  getExerciseConfig,
  holdElapsedSeconds,
  measureObservation,
  updateHold,
  updateMotion,
  type CalibrationResult,
  type ExerciseConfig,
  type ExerciseId,
  type HoldEvent,
  type HoldState,
  type Landmark,
  type MotionEvent,
  type MotionState,
  type PoseObservation,
  type Side,
} from "@motioncoach/motion-engine";
import type { LoadBasis, QualitySummary } from "@motioncoach/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import {
  getSession,
  getSetting,
  initDatabase,
  listSetsForSession,
  nextPlannedSlot,
  queueSessionUpsert,
  saveConfirmedSet,
  updateSession,
  type CalibrationSetting,
  type DraftReview,
  type SessionRecord,
  type SetRecord,
} from "@/lib/offline/db";
import { syncOutbox } from "@/lib/offline/sync";
import { useSettingsStore } from "@/lib/settings";
import { useI18n } from "@/lib/i18n";
import { formatDuration, formatStopwatch, formatTimer, nowIso } from "@/lib/utils";
import { useCamera, type CameraErrorCode } from "@/features/camera/useCamera";
import { usePoseTracking } from "@/features/camera/usePoseTracking";
import { PoseOverlay } from "@/features/camera/PoseOverlay";
import { useSpeech } from "@/features/camera/useSpeech";
import { useWakeLock } from "@/features/camera/useWakeLock";
import { MODEL_VERSION } from "@/features/camera/constants";
import { configuredExerciseConfig, type RuleOverrides } from "@/lib/rules";

type Stage =
  | "loading"
  | "not_found"
  | "recover"
  | "select"
  | "setup"
  | "calibration"
  | "active"
  | "paused"
  | "review"
  | "resting"
  | "complete";

type RunMode = "camera" | "manual" | "synthetic_demo";

interface SlotInfo {
  exerciseId: ExerciseId;
  exerciseName: string;
  setIndex: number;
  plannedSets: number;
  targetReps: number;
  restSeconds: number;
  loadBasis: LoadBasis;
  targetLoadKg: number | null;
}

interface Thresholds {
  startThreshold: number;
  endThreshold: number;
  hysteresis: number;
  calibrated: boolean;
}

interface UiState {
  reps: number;
  tracking: MotionState["tracking"];
  phase: MotionState["phase"];
  angle: number | null;
  targetReached: boolean;
  partialReps: number;
  targetReps: number;
  tempoMs: number | null;
  holding: boolean;
  holdMs: number;
  interruptions: number;
}

const INITIAL_UI: UiState = {
  reps: 0,
  tracking: "idle",
  phase: "IDLE",
  angle: null,
  targetReached: false,
  partialReps: 0,
  targetReps: 0,
  tempoMs: null,
  holding: false,
  holdMs: 0,
  interruptions: 0,
};

function exerciseDisplayName(id: ExerciseId, language: "pt-BR" | "en"): string {
  const meta = EXERCISE_METADATA[id];
  return language === "en" ? meta.nameEn : meta.namePt;
}

function planExercise(session: SessionRecord, exerciseId: ExerciseId) {
  return session.planSnapshot.exercises.find((e) => e.exerciseId === exerciseId);
}

function slotForExercise(
  session: SessionRecord,
  sets: SetRecord[],
  exerciseId: ExerciseId,
): SlotInfo | null {
  const ex = planExercise(session, exerciseId);
  if (!ex) return null;
  const done = sets.filter((s) => s.sessionId === session.id && s.exerciseId === exerciseId).length;
  if (done >= ex.plannedSets) return null;
  return {
    exerciseId,
    exerciseName: exerciseId,
    setIndex: done,
    plannedSets: ex.plannedSets,
    targetReps: ex.plannedReps,
    restSeconds: ex.restSeconds,
    loadBasis: ex.loadBasis,
    targetLoadKg: ex.targetLoadKg,
  };
}

function resolveNextSlot(
  session: SessionRecord,
  next: Awaited<ReturnType<typeof nextPlannedSlot>>,
): SlotInfo | null {
  if (next.done || !next.exerciseId) return null;
  const ex = planExercise(session, next.exerciseId);
  return {
    exerciseId: next.exerciseId,
    exerciseName: next.exerciseId,
    setIndex: next.setIndex,
    plannedSets: next.plannedSets,
    targetReps: next.targetReps,
    restSeconds: next.restSeconds,
    loadBasis: ex?.loadBasis ?? next.loadBasis,
    targetLoadKg: ex?.targetLoadKg ?? null,
  };
}

function cameraErrorKey(code: CameraErrorCode): string {
  switch (code) {
    case "insecure":
      return "cameraInsecure";
    case "denied":
      return "cameraDenied";
    case "missing":
      return "cameraMissing";
    case "in_use":
      return "cameraInUse";
    case "constraints":
      return "cameraConstraints";
    case "unsupported":
      return "cameraUnsupported";
    default:
      return "cameraConstraints";
  }
}

function buildConfig(
  exerciseId: ExerciseId,
  sideMode: "unilateral" | "bilateral",
  side: Side,
  thresholds: Thresholds,
  targetReps: number,
  overrides?: RuleOverrides,
): ExerciseConfig {
  return configuredExerciseConfig(exerciseId, {
    side,
    sideMode,
    targetReps,
    thresholds: {
      startThreshold: thresholds.startThreshold,
      endThreshold: thresholds.endThreshold,
      hysteresis: thresholds.hysteresis,
    },
    overrides,
  });
}

export function SessionClient({ sessionId }: { sessionId: string }) {
  const searchParams = useSearchParams();
  const manualRequested = searchParams.get("manual") === "1";
  const { t, language } = useI18n();
  const prefs = useSettingsStore();
  const speech = useSpeech();
  const camera = useCamera(prefs.defaultFacing);

  const [stage, setStage] = useState<Stage>("loading");
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [sessionSets, setSessionSets] = useState<SetRecord[]>([]);
  const [selectedExerciseId, setSelectedExerciseId] = useState<ExerciseId | null>(null);
  const [slot, setSlot] = useState<SlotInfo | null>(null);
  const [sideMode, setSideMode] = useState<"unilateral" | "bilateral">("unilateral");
  const [side, setSide] = useState<Side>("right");
  const [chosenFacing, setChosenFacing] = useState<"user" | "environment">(
    prefs.defaultFacing,
  );
  const [calibrationConfig, setCalibrationConfig] = useState<CalibrationSetting | null>(null);
  const [savedCalibration, setSavedCalibration] = useState<CalibrationSetting | null>(null);
  const [calibrationResult, setCalibrationResult] = useState<CalibrationResult | null>(null);
  const [startSamplesUi, setStartSamplesUi] = useState<number[]>([]);
  const [endSamplesUi, setEndSamplesUi] = useState<number[]>([]);
  const [captureUi, setCaptureUi] = useState<{
    target: "start" | "end";
    count: number;
  } | null>(null);
  const [mode, setMode] = useState<RunMode>("camera");
  const [ui, setUi] = useState<UiState>(INITIAL_UI);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [poseGeneration, setPoseGeneration] = useState(`${sessionId}:init`);
  const [reviewDraft, setReviewDraft] = useState<DraftReview | null>(null);
  const [restDeadline, setRestDeadline] = useState<number>(0);
  const [restRemaining, setRestRemaining] = useState<number>(0);
  const [nextSlot, setNextSlot] = useState<SlotInfo | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syntheticFramesUi, setSyntheticFramesUi] = useState(0);

  // Review form fields
  const [confirmedInput, setConfirmedInput] = useState("");
  const [loadInput, setLoadInput] = useState("");
  const [reviewLoadBasis, setReviewLoadBasis] = useState<LoadBasis>("per_dumbbell");
  const [rpeInput, setRpeInput] = useState("");
  const [notesInput, setNotesInput] = useState("");

  // Refs for callbacks / async handlers.
  const sessionRef = useRef<SessionRecord | null>(null);
  const setsRef = useRef<SetRecord[]>([]);
  const stageRef = useRef<Stage>("loading");
  const selectedExerciseRef = useRef<ExerciseId | null>(null);
  const slotRef = useRef<SlotInfo | null>(null);
  const sideRef = useRef<Side>("right");
  const sideModeRef = useRef<"unilateral" | "bilateral">("unilateral");
  const modeRef = useRef<RunMode>("camera");
  const calibrationConfigRef = useRef<CalibrationSetting | null>(null);
  const configRef = useRef<ExerciseConfig | null>(null);
  const trackerRef = useRef<MotionState | null>(null);
  const holdRef = useRef<HoldState | null>(null);
  const generationCounterRef = useRef(0);
  const generationRef = useRef<string>("");
  const activeElapsedMsRef = useRef(0);
  const activeStartedAtRef = useRef<number | null>(null);
  const lastUiUpdateRef = useRef<{ at: number; phase: string; tracking: string; reps: number }>({
    at: 0,
    phase: "",
    tracking: "",
    reps: -1,
  });
  const lastTrackLostSpeechRef = useRef(0);
  const restDoneSpokenRef = useRef(false);
  const prefsRef = useRef(prefs);
  const metricsRef = useRef({
    inferenceFps: 0,
    meanInferenceMs: 0,
    p95InferenceMs: 0,
    droppedFrames: 0,
    framesProcessed: 0,
    trackingCoverage: 0,
    delegate: null as string | null,
    modelVersion: null as string | null,
    targetFps: 0,
  });
  const captureRef = useRef<{
    target: "start" | "end";
    deadline: number;
    samples: number[];
  } | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const calibrationSamplesRef = useRef<{ start: number[]; end: number[] }>({
    start: [],
    end: [],
  });
  const syntheticRef = useRef<{
    timer: number | null;
    frames: Array<{
      timestampMs: number;
      generationId: string | number;
      width: number;
      height: number;
      landmarks: Landmark[];
    }>;
    index: number;
    elapsedOffsetMs: number;
    startedAt: number;
    generationId: string;
    processed: number;
  } | null>(null);
  const syntheticProcessedRef = useRef(0);
  const mountedRef = useRef(true);

  // Mirror state into refs for async/worker callbacks.
  sessionRef.current = session ?? sessionRef.current;
  setsRef.current = sessionSets;
  stageRef.current = stage;
  selectedExerciseRef.current = selectedExerciseId;
  slotRef.current = slot;
  sideRef.current = side;
  sideModeRef.current = sideMode;
  modeRef.current = mode;
  calibrationConfigRef.current = calibrationConfig;
  prefsRef.current = prefs;

  const setStageBoth = useCallback((next: Stage) => {
    stageRef.current = next;
    setStage(next);
  }, []);

  const persistSession = useCallback(
    async (changes: Partial<SessionRecord>, opts: { queue?: boolean } = {}) => {
      const current = sessionRef.current;
      if (!current) return null;
      try {
        const updated = await updateSession(current.id, changes);
        if (updated) {
          sessionRef.current = updated;
          setSession(updated);
          if (opts.queue) {
            await queueSessionUpsert(updated);
            void syncOutbox().catch(() => {});
          }
        }
        return updated;
      } catch {
        return null;
      }
    },
    [],
  );

  function nextGenerationId(prefix: string): string {
    generationCounterRef.current += 1;
    return `${sessionId}:${prefix}:${generationCounterRef.current}`;
  }

  function resetCalibrationUi() {
    captureRef.current = null;
    if (captureTimerRef.current !== null) {
      window.clearTimeout(captureTimerRef.current);
      captureTimerRef.current = null;
    }
    calibrationSamplesRef.current = { start: [], end: [] };
    setCaptureUi(null);
    setStartSamplesUi([]);
    setEndSamplesUi([]);
    setCalibrationResult(null);
  }

  const accumulateElapsed = useCallback((): number => {
    if (activeStartedAtRef.current !== null) {
      activeElapsedMsRef.current += performance.now() - activeStartedAtRef.current;
      activeStartedAtRef.current = null;
    }
    return activeElapsedMsRef.current;
  }, []);

  function stopSyntheticTimer() {
    const syn = syntheticRef.current;
    if (syn?.timer !== null && syn?.timer !== undefined) {
      window.clearInterval(syn.timer);
      syn.timer = null;
    }
  }

  function buildQualitySummary(): QualitySummary | null {
    const m = metricsRef.current;
    const currentMode = modeRef.current;
    if (currentMode === "manual") return null;
    const isTimer = configRef.current?.mode === "timer";
    const hold = holdRef.current;
    const tracker = trackerRef.current;
    const round1 = (v: number | null | undefined) =>
      typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined;
    const base: QualitySummary = {
      mode: currentMode,
      partialReps: isTimer ? 0 : tracker?.partialReps ?? 0,
      calibrated: calibrationConfigRef.current?.calibrated ?? false,
      framesProcessed:
        currentMode === "synthetic_demo" ? syntheticProcessedRef.current : m.framesProcessed,
    };
    if (isTimer) {
      base.holdInterruptions = hold?.interruptions ?? 0;
      const minAngle = round1(hold?.observedMinAngle);
      const maxAngle = round1(hold?.observedMaxAngle);
      if (minAngle !== undefined) base.observedMinAngleDeg = minAngle;
      if (maxAngle !== undefined) base.observedMaxAngleDeg = maxAngle;
    } else if (tracker) {
      const minAngle = round1(tracker.observedMinAngle);
      const maxAngle = round1(tracker.observedMaxAngle);
      if (minAngle !== undefined) base.observedMinAngleDeg = minAngle;
      if (maxAngle !== undefined) base.observedMaxAngleDeg = maxAngle;
      if (tracker.lastTempo) {
        base.lastCycleTotalMs = Math.round(tracker.lastTempo.totalMs);
        base.lastCycleStartToEndMs = Math.round(tracker.lastTempo.startToEndMs);
        base.lastCycleReturnMs = Math.round(tracker.lastTempo.returnMs);
      }
    }
    if (currentMode === "camera") {
      return {
        ...base,
        inferenceFps: m.inferenceFps,
        meanInferenceMs: m.meanInferenceMs,
        p95InferenceMs: m.p95InferenceMs,
        droppedFrames: m.droppedFrames,
        trackingCoverage: m.trackingCoverage,
        modelDelegate: m.delegate ?? undefined,
      };
    }
    return base;
  }

  const updateUiFromState = useCallback((state: MotionState, force: boolean) => {
    const now = performance.now();
    const last = lastUiUpdateRef.current;
    const changed =
      force ||
      last.reps !== state.reps ||
      last.phase !== state.phase ||
      last.tracking !== state.tracking ||
      now - last.at > 180;
    if (!changed) return;
    lastUiUpdateRef.current = {
      at: now,
      phase: state.phase,
      tracking: state.tracking,
      reps: state.reps,
    };
    setUi({
      reps: state.reps,
      tracking: state.tracking,
      phase: state.phase,
      angle: state.angle,
      targetReached: state.targetReached,
      partialReps: state.partialReps,
      targetReps: state.targetReps ?? 0,
      tempoMs: state.lastTempo?.totalMs ?? null,
      holding: false,
      holdMs: 0,
      interruptions: 0,
    });
  }, []);

  const updateUiFromHold = useCallback((state: HoldState, force: boolean) => {
    const now = performance.now();
    const last = lastUiUpdateRef.current;
    const seconds = holdElapsedSeconds(state);
    const changed =
      force ||
      last.reps !== seconds ||
      last.phase !== (state.holding ? "END_STABLE" : "START_STABLE") ||
      last.tracking !== state.tracking ||
      now - last.at > 180;
    if (!changed) return;
    lastUiUpdateRef.current = {
      at: now,
      phase: state.holding ? "END_STABLE" : "START_STABLE",
      tracking: state.tracking,
      reps: seconds,
    };
    setUi({
      reps: seconds,
      tracking: state.tracking,
      phase: state.holding ? "END_STABLE" : "START_STABLE",
      angle: state.angle,
      targetReached: state.targetReached,
      partialReps: 0,
      targetReps: state.targetReps ?? 0,
      tempoMs: null,
      holding: state.holding,
      holdMs: state.elapsedMs,
      interruptions: state.interruptions,
    });
  }, []);

  const handleMotionEvents = useCallback(
    (events: MotionEvent[]) => {
      for (const event of events) {
        if (event.type === "rep") {
          speech.speak(String(event.count));
          if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            try {
              navigator.vibrate?.(25);
            } catch {
              // ignore
            }
          }
        } else if (event.type === "targetReached") {
          speech.speak(
            language === "en" ? "Target reached" : "Meta atingida",
            { interrupt: true },
          );
        } else if (event.type === "trackingLost") {
          const now = Date.now();
          if (now - lastTrackLostSpeechRef.current > 2000) {
            lastTrackLostSpeechRef.current = now;
            speech.speak(
              language === "en" ? "Tracking lost" : "Rastreamento perdido",
            );
          }
        }
      }
    },
    [speech, language],
  );

  const handleHoldEvents = useCallback(
    (events: HoldEvent[]) => {
      for (const event of events) {
        if (event.type === "targetReached") {
          speech.speak(
            language === "en" ? "Target reached" : "Meta atingida",
            { interrupt: true },
          );
        } else if (event.type === "holdInterrupted") {
          const now = Date.now();
          if (now - lastTrackLostSpeechRef.current > 2000) {
            lastTrackLostSpeechRef.current = now;
            speech.speak(
              language === "en" ? "Position interrupted" : "Posição interrompida",
            );
          }
        } else if (event.type === "trackingLost") {
          const now = Date.now();
          if (now - lastTrackLostSpeechRef.current > 2000) {
            lastTrackLostSpeechRef.current = now;
            speech.speak(
              language === "en" ? "Tracking lost" : "Rastreamento perdido",
            );
          }
        }
      }
    },
    [speech, language],
  );

  const feedObservation = useCallback(
    (observation: PoseObservation) => {
      if (stageRef.current === "calibration") {
        handleCalibrationObservation(observation);
        return;
      }
      if (stageRef.current !== "active") return;
      const tracker = trackerRef.current;
      const config = configRef.current;
      if (!config) return;
      if (config.mode === "timer") {
        const hold = holdRef.current;
        if (!hold || observation.generationId !== hold.generationId) return;
        const result = updateHold(hold, observation, config);
        holdRef.current = result.state;
        if (result.events.length > 0) handleHoldEvents(result.events);
        updateUiFromHold(result.state, result.events.length > 0);
        return;
      }
      if (!tracker || observation.generationId !== tracker.generationId) return;
      const result = updateMotion(tracker, observation, config);
      trackerRef.current = result.state;
      if (result.events.length > 0) {
        handleMotionEvents(result.events);
      }
      updateUiFromState(result.state, result.events.length > 0);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleMotionEvents, handleHoldEvents, updateUiFromState, updateUiFromHold],
  );

  function handleCalibrationObservation(observation: PoseObservation): void {
    const capture = captureRef.current;
    if (!capture) return;
    if (performance.now() > capture.deadline) return;
    const exerciseId = selectedExerciseRef.current;
    if (!exerciseId) return;
    const baseConfig = configuredExerciseConfig(exerciseId, {
      side: sideRef.current,
      sideMode: sideModeRef.current,
      overrides: prefsRef.current.ruleOverrides[exerciseId],
    });
    const measured = measureObservation(observation, baseConfig);
    if (!measured.allValid) return;
    const values = Object.values(measured.sides)
      .map((s) => s.angle)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (values.length === 0) return;
    const angle = values.reduce((sum, v) => sum + v, 0) / values.length;
    capture.samples.push(angle);
    if (capture.samples.length % 3 === 0) {
      setCaptureUi({ target: capture.target, count: capture.samples.length });
    }
  }

  const pose = usePoseTracking({
    videoRef: camera.videoRef,
    active: camera.active && (stage === "calibration" || stage === "active"),
    paused: false,
    generationId: poseGeneration,
    onObservation: feedObservation,
  });

  metricsRef.current = {
    inferenceFps: pose.metrics.inferenceFps,
    meanInferenceMs: pose.metrics.meanInferenceMs,
    p95InferenceMs: pose.metrics.p95InferenceMs,
    droppedFrames: pose.metrics.droppedFrames,
    framesProcessed: pose.metrics.framesProcessed,
    trackingCoverage: pose.metrics.trackingCoverage,
    delegate: pose.delegate,
    modelVersion: pose.modelVersion,
    targetFps: pose.metrics.targetFps,
  };
  prefsRef.current = prefs;

  // Wake lock only while a camera set is actively running.
  useWakeLock(stage === "active" && mode === "camera");

  // Re-attach stream when the video element mounts after a stage transition.
  const reattachCamera = camera.reattach;
  useEffect(() => {
    if (camera.active) reattachCamera();
  }, [stage, camera.active, camera.facing, reattachCamera]);

  // Load session on mount.
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        await initDatabase();
        const loaded = await getSession(sessionId);
        if (cancelled) return;
        if (!loaded || loaded.deletedAt) {
          setStageBoth("not_found");
          return;
        }
        setSession(loaded);
        sessionRef.current = loaded;
        const sets = await listSetsForSession(sessionId);
        if (cancelled) return;
        setSessionSets(sets);
        setsRef.current = sets;
        setPoseGeneration(`${sessionId}:init`);

        if (loaded.status === "completed") {
          setStageBoth("complete");
          return;
        }
        if (loaded.draftReview) {
          const draft = loaded.draftReview;
          setReviewDraft(draft);
          setMode(draft.mode);
          setSelectedExerciseId(draft.exerciseId);
          setSlot({
            exerciseId: draft.exerciseId,
            exerciseName: draft.exerciseName,
            setIndex: draft.setIndex,
            plannedSets: draft.plannedSets,
            targetReps: draft.targetReps,
            restSeconds: planExercise(loaded, draft.exerciseId)?.restSeconds ?? 60,
            loadBasis: planExercise(loaded, draft.exerciseId)?.loadBasis ?? "per_dumbbell",
            targetLoadKg: planExercise(loaded, draft.exerciseId)?.targetLoadKg ?? null,
          });
          setSideMode(draft.sideMode);
          setSide(draft.side);
          setStageBoth("review");
          return;
        }
        if (loaded.status === "resting") {
          const next = await nextPlannedSlot(loaded, sets);
          if (cancelled) return;
          const resolved = resolveNextSlot(loaded, next);
          if (!resolved) {
            const updated = await updateSession(loaded.id, {
              status: "completed",
              endedAt: nowIso(),
              restEndsAtEpochMs: null,
              activeElapsedMs: 0,
            });
            if (updated) {
              sessionRef.current = updated;
              setSession(updated);
              await queueSessionUpsert(updated);
            }
            setStageBoth("complete");
            return;
          }
          setNextSlot(resolved);
          setRestDeadline(loaded.restEndsAtEpochMs ?? Date.now());
          setStageBoth("resting");
          return;
        }
        if (loaded.status === "active" || loaded.status === "paused") {
          setStageBoth("recover");
          return;
        }
        if (loaded.status === "draft" || loaded.status === "review") {
          if (manualRequested) {
            const next = await nextPlannedSlot(loaded, sets);
            if (cancelled) return;
            const resolved = resolveNextSlot(loaded, next);
            if (!resolved) {
              setStageBoth("select");
              return;
            }
            const meta = EXERCISE_METADATA[resolved.exerciseId];
            const config = configuredExerciseConfig(resolved.exerciseId, {
              side: meta.defaultSide,
              sideMode: meta.sideMode,
              overrides: prefsRef.current.ruleOverrides[resolved.exerciseId],
            });
            setSelectedExerciseId(resolved.exerciseId);
            setSlot(resolved);
            setSideMode(meta.sideMode);
            setSide(meta.defaultSide);
            const draft: DraftReview = {
              exerciseId: resolved.exerciseId,
              exerciseName: meta.namePt,
              setIndex: resolved.setIndex,
              plannedSets: resolved.plannedSets,
              targetReps: resolved.targetReps,
              detectedReps: null,
              partialReps: 0,
              durationMs: 0,
              mode: "manual",
              modelVersion: null,
              ruleVersion: config.ruleVersion,
              sideMode: meta.sideMode,
              side: meta.defaultSide,
              qualitySummary: null,
            };
            setReviewDraft(draft);
            setMode("manual");
            setStageBoth("review");
            const updated = await updateSession(loaded.id, {
              status: "review",
              draftReview: draft,
              currentExerciseId: resolved.exerciseId,
            });
            if (updated) {
              sessionRef.current = updated;
              setSession(updated);
              await queueSessionUpsert(updated);
            }
            return;
          }
          setStageBoth("select");
          return;
        }
        setStageBoth("select");
      } catch {
        if (!cancelled) setStageBoth("not_found");
      }
    })();
    return () => {
      cancelled = true;
      mountedRef.current = false;
      stopSyntheticTimer();
      if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Sync loaded calibration when preferences allow persistence.
  useEffect(() => {
    let cancelled = false;
    async function loadSaved() {
      if (!selectedExerciseId) {
        setSavedCalibration(null);
        return;
      }
      if (!prefs.saveCalibration) {
        setSavedCalibration(null);
        return;
      }
      try {
        const key = `calibration:${selectedExerciseId}:${sideMode}:${side}`;
        const value = await getSetting<CalibrationSetting | null>(key, null);
        if (cancelled) return;
        if (
          value &&
          typeof value === "object" &&
          typeof value.startThreshold === "number" &&
          typeof value.endThreshold === "number"
        ) {
          setSavedCalibration(value);
        } else {
          setSavedCalibration(null);
        }
      } catch {
        if (!cancelled) setSavedCalibration(null);
      }
    }
    void loadSaved();
    return () => {
      cancelled = true;
    };
  }, [selectedExerciseId, sideMode, side, prefs.saveCalibration]);

  // Active elapsed timer.
  useEffect(() => {
    if (stage !== "active") return;
    const tick = () => {
      const base = activeElapsedMsRef.current;
      const running = activeStartedAtRef.current !== null ? performance.now() - activeStartedAtRef.current : 0;
      setElapsedMs(base + running);
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [stage]);

  // Pause automatically when the camera is interrupted (background/tab change).
  useEffect(() => {
    if (stage === "active" && mode === "camera" && camera.interrupted) {
      accumulateElapsed();
      speech.cancel();
      setStageBoth("paused");
      const elapsed = Math.round(activeElapsedMsRef.current);
      setElapsedMs(elapsed);
      void persistSession({ status: "paused", activeElapsedMs: elapsed }, { queue: false });
    }
  }, [stage, mode, camera.interrupted, accumulateElapsed, speech, persistSession, setStageBoth]);

  // Rest timer based on deadline timestamps.
  useEffect(() => {
    if (stage !== "resting") return;
    restDoneSpokenRef.current = false;
    const tick = () => {
      const remaining = Math.max(0, restDeadline - Date.now());
      setRestRemaining(remaining);
      if (remaining <= 0 && !restDoneSpokenRef.current) {
        restDoneSpokenRef.current = true;
        speech.speak(t("restDone"), { interrupt: true });
      }
    };
    tick();
    const id = window.setInterval(tick, 250);
    const onVis = () => tick();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [stage, restDeadline, speech, t]);

  // Initialize review form whenever draft changes.
  useEffect(() => {
    if (!reviewDraft) return;
    setFormError(null);
    setConfirmedInput(String(reviewDraft.detectedReps ?? reviewDraft.targetReps));
    const ex = sessionRef.current ? planExercise(sessionRef.current, reviewDraft.exerciseId) : undefined;
    setLoadInput(ex?.targetLoadKg !== null && ex?.targetLoadKg !== undefined ? String(ex.targetLoadKg) : "");
    setReviewLoadBasis(ex?.loadBasis ?? "per_dumbbell");
    setRpeInput("");
    setNotesInput("");
  }, [reviewDraft]);

  function prepareExercise(exerciseId: ExerciseId) {
    const current = sessionRef.current;
    if (!current) return;
    const candidate = slotForExercise(current, setsRef.current, exerciseId);
    if (!candidate) return;
    const meta = EXERCISE_METADATA[exerciseId];
    setSelectedExerciseId(exerciseId);
    selectedExerciseRef.current = exerciseId;
    setSlot(candidate);
    slotRef.current = candidate;
    setSideMode(meta.sideMode);
    sideModeRef.current = meta.sideMode;
    setSide(meta.defaultSide);
    sideRef.current = meta.defaultSide;
    const existing = current.calibrations[exerciseId];
    if (
      existing &&
      existing.calibrated &&
      existing.sideMode === meta.sideMode &&
      (meta.sideMode === "bilateral" || existing.side === meta.defaultSide)
    ) {
      setCalibrationConfig(existing);
    } else {
      setCalibrationConfig(null);
    }
    resetCalibrationUi();
    setStageBoth("setup");
  }

  async function refreshSets(): Promise<SetRecord[]> {
    const sets = await listSetsForSession(sessionId);
    setsRef.current = sets;
    setSessionSets(sets);
    return sets;
  }

  function startActiveSet(
    runMode: RunMode,
    thresholds: Thresholds,
    options: {
      slot?: SlotInfo;
      preserve?: {
        reps: number;
        partialReps: number;
        observedMinAngle: number | null;
        observedMaxAngle: number | null;
        lastRepAtMs: number | null;
        lastTempo: MotionState["lastTempo"];
      };
      preserveHold?: {
        elapsedMs?: number;
        interruptions?: number;
        observedMinAngle?: number | null;
        observedMaxAngle?: number | null;
      };
      elapsedMs?: number;
      resumeSynthetic?: boolean;
    } = {},
  ) {
    const current = sessionRef.current;
    const exerciseId = selectedExerciseRef.current;
    if (!current || !exerciseId) return;
    const currentSlot = options.slot ?? slotForExercise(current, setsRef.current, exerciseId);
    if (!currentSlot) return;
    setSlot(currentSlot);
    slotRef.current = currentSlot;
    const config = buildConfig(
      exerciseId,
      sideModeRef.current,
      sideRef.current,
      thresholds,
      currentSlot.targetReps,
      prefsRef.current.ruleOverrides[exerciseId],
    );
    configRef.current = config;
    const gen = nextGenerationId("set");
    generationRef.current = gen;
    setPoseGeneration(gen);
    lastUiUpdateRef.current = { at: 0, phase: "", tracking: "", reps: -1 };
    if (config.mode === "timer") {
      const hold = createHoldTracker(config, gen, options.preserveHold ?? {});
      holdRef.current = hold;
      trackerRef.current = null;
      updateUiFromHold(hold, true);
    } else {
      const tracker = createTracker(config, gen, options.preserve ?? {});
      trackerRef.current = tracker;
      holdRef.current = null;
      updateUiFromState(tracker, true);
    }
    activeElapsedMsRef.current = options.elapsedMs ?? 0;
    activeStartedAtRef.current = performance.now();
    setElapsedMs(activeElapsedMsRef.current);
    setStageBoth("active");
    modeRef.current = runMode;
    setMode(runMode);
    void persistSession(
      {
        status: "active",
        currentExerciseId: exerciseId,
        activeElapsedMs: Math.round(activeElapsedMsRef.current),
      },
      { queue: true },
    );
    if (runMode === "synthetic_demo") {
      if (options.resumeSynthetic && syntheticRef.current) {
        const syn = syntheticRef.current;
        syn.generationId = gen;
        syn.startedAt = performance.now();
        syntheticProcessedRef.current = syn.processed;
        startSyntheticTimer();
      } else if (config.mode === "timer") {
        beginSyntheticHold(exerciseId, gen);
      } else {
        beginSynthetic(exerciseId, config, gen);
      }
    } else {
      speech.prime();
    }
  }

  function beginSynthetic(exerciseId: ExerciseId, config: ExerciseConfig, generation: string) {
    stopSyntheticTimer();
    const seq = generateSyntheticSequence(exerciseId, {
      reps: 3,
      fps: 30,
      config: {
        side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
        sideMode: sideModeRef.current,
        targetReps: config.targetReps,
      },
    });
    syntheticRef.current = {
      timer: null,
      frames: seq.frames.map((f) => ({
        timestampMs: f.timestampMs,
        generationId: generation,
        width: f.width,
        height: f.height,
        landmarks: f.landmarks,
      })),
      index: 0,
      elapsedOffsetMs: 0,
      startedAt: performance.now(),
      generationId: generation,
      processed: 0,
    };
    syntheticProcessedRef.current = 0;
    setSyntheticFramesUi(0);
    startSyntheticTimer();
  }

  function beginSyntheticHold(exerciseId: ExerciseId, generation: string) {
    stopSyntheticTimer();
    const seq = generateSyntheticHoldSequence(exerciseId, {
      durationMs: 6500,
      fps: 30,
      generationId: generation,
    });
    syntheticRef.current = {
      timer: null,
      frames: seq.frames.map((f) => ({
        timestampMs: f.timestampMs,
        generationId: generation,
        width: f.width,
        height: f.height,
        landmarks: f.landmarks,
      })),
      index: 0,
      elapsedOffsetMs: 0,
      startedAt: performance.now(),
      generationId: generation,
      processed: 0,
    };
    syntheticProcessedRef.current = 0;
    setSyntheticFramesUi(0);
    startSyntheticTimer();
  }

  function startSyntheticTimer() {
    const syn = syntheticRef.current;
    if (!syn) return;
    stopSyntheticTimer();
    syn.timer = window.setInterval(() => {
      const current = syntheticRef.current;
      if (!current || stageRef.current !== "active") return;
      const elapsed = current.elapsedOffsetMs + (performance.now() - current.startedAt);
      while (
        current.index < current.frames.length &&
        current.frames[current.index]!.timestampMs <= elapsed
      ) {
        const frame = current.frames[current.index]!;
        current.index += 1;
        current.processed += 1;
        syntheticProcessedRef.current = current.processed;
        feedObservation({
          timestampMs: frame.timestampMs,
          generationId: current.generationId,
          frameId: current.index,
          landmarks: frame.landmarks,
          width: frame.width,
          height: frame.height,
        });
      }
      if (current.processed % 5 === 0) setSyntheticFramesUi(current.processed);
      if (current.index >= current.frames.length) {
        stopSyntheticTimer();
        setSyntheticFramesUi(current.processed);
      }
    }, 30);
  }

  function resetSetState() {
    trackerRef.current = null;
    holdRef.current = null;
    configRef.current = null;
    activeElapsedMsRef.current = 0;
    activeStartedAtRef.current = null;
    setElapsedMs(0);
    setUi(INITIAL_UI);
    setMode("camera");
  }

  async function startCameraFlow() {
    if (!selectedExerciseRef.current) return;
    speech.prime();
    const ok = await camera.start(chosenFacing);
    if (!ok) return;
    const current = sessionRef.current;
    const exerciseId = selectedExerciseRef.current;
    if (!current || !exerciseId) return;
    const meta = EXERCISE_METADATA[exerciseId];
    if (meta.mode === "timer") {
      const defaults = configuredExerciseConfig(exerciseId, {
        side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
        sideMode: sideModeRef.current,
        targetReps: slotRef.current?.targetReps,
        overrides: prefsRef.current.ruleOverrides[exerciseId],
      });
      setCalibrationConfig({
        sideMode: sideModeRef.current,
        side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
        startThreshold: defaults.startThreshold,
        endThreshold: defaults.endThreshold,
        hysteresis: defaults.hysteresis,
        calibrated: false,
        savedAt: nowIso(),
      });
      startActiveSet("camera", {
        startThreshold: defaults.startThreshold,
        endThreshold: defaults.endThreshold,
        hysteresis: defaults.hysteresis,
        calibrated: false,
      });
      return;
    }
    const existing = current.calibrations[exerciseId];
    const compatibleCalibration =
      existing &&
      existing.calibrated &&
      existing.sideMode === sideModeRef.current &&
      (sideModeRef.current === "bilateral" || existing.side === sideRef.current);
    if (compatibleCalibration) {
      setCalibrationConfig(existing);
      startActiveSet("camera", {
        startThreshold: existing.startThreshold,
        endThreshold: existing.endThreshold,
        hysteresis: existing.hysteresis,
        calibrated: true,
      });
      return;
    }
    resetCalibrationUi();
    const gen = nextGenerationId("calibration");
    generationRef.current = gen;
    setPoseGeneration(gen);
    setStageBoth("calibration");
  }

  function startCapture(target: "start" | "end") {
    if (!selectedExerciseRef.current) return;
    if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
    const samples: number[] = [];
    calibrationSamplesRef.current = { ...calibrationSamplesRef.current, [target]: samples };
    captureRef.current = { target, deadline: performance.now() + 1000, samples };
    setCaptureUi({ target, count: 0 });
    if (target === "start") {
      setStartSamplesUi([]);
    } else {
      setEndSamplesUi([]);
    }
    setCalibrationResult(null);
    captureTimerRef.current = window.setTimeout(() => finalizeCapture(target), 1080);
  }

  function finalizeCapture(target: "start" | "end") {
    captureTimerRef.current = null;
    const capture = captureRef.current;
    const samples = capture && capture.target === target ? capture.samples : calibrationSamplesRef.current[target];
    captureRef.current = null;
    setCaptureUi(null);
    calibrationSamplesRef.current = { ...calibrationSamplesRef.current, [target]: samples };
    if (target === "start") setStartSamplesUi(samples);
    else setEndSamplesUi(samples);

    const { start, end } = calibrationSamplesRef.current;
    const exerciseId = selectedExerciseRef.current;
    if (!exerciseId) return;
    if (start.length >= 5 && end.length >= 5) {
      const baseConfig = configuredExerciseConfig(exerciseId, {
        side: sideRef.current,
        sideMode: sideModeRef.current,
        overrides: prefsRef.current.ruleOverrides[exerciseId],
      });
      const result = evaluateCalibration({
        config: baseConfig,
        startSamples: start,
        endSamples: end,
      });
      setCalibrationResult(result);
    }
  }

  async function applyCalibration(
    thresholds: Thresholds,
    persist: boolean,
    saveToDevice: boolean,
  ) {
    const exerciseId = selectedExerciseRef.current;
    const current = sessionRef.current;
    if (!exerciseId || !current) return;
    const setting: CalibrationSetting = {
      sideMode: sideModeRef.current,
      side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
      startThreshold: thresholds.startThreshold,
      endThreshold: thresholds.endThreshold,
      hysteresis: thresholds.hysteresis,
      calibrated: thresholds.calibrated,
      savedAt: nowIso(),
    };
    setCalibrationConfig(setting);
    calibrationConfigRef.current = setting;
    if (persist) {
      const calibrations = { ...current.calibrations, [exerciseId]: setting };
      const updated = await persistSession({ calibrations }, { queue: false });
      void updated;
    }
    if (saveToDevice) {
      try {
        await import("@/lib/offline/db").then(({ setSetting }) =>
          setSetting(
            `calibration:${exerciseId}:${sideModeRef.current}:${setting.side}`,
            setting,
          ),
        );
      } catch {
        // ignore
      }
    }
    startActiveSet("camera", thresholds);
  }

  async function applyCalibrationResult() {
    if (!calibrationResult?.ok) return;
    if (
      calibrationResult.startThreshold === null ||
      calibrationResult.endThreshold === null
    ) {
      return;
    }
    await applyCalibration(
      {
        startThreshold: calibrationResult.startThreshold,
        endThreshold: calibrationResult.endThreshold,
        hysteresis: calibrationResult.hysteresis,
        calibrated: true,
      },
      true,
      prefs.saveCalibration,
    );
  }

  async function skipCalibration() {
    const exerciseId = selectedExerciseRef.current;
    if (!exerciseId) return;
    const defaults = configuredExerciseConfig(exerciseId, {
      side: sideRef.current,
      sideMode: sideModeRef.current,
      overrides: prefsRef.current.ruleOverrides[exerciseId],
    });
    await applyCalibration(
      {
        startThreshold: defaults.startThreshold,
        endThreshold: defaults.endThreshold,
        hysteresis: defaults.hysteresis,
        calibrated: false,
      },
      true,
      false,
    );
  }

  async function startManualSet() {
    const current = sessionRef.current;
    const exerciseId = selectedExerciseRef.current;
    if (!current || !exerciseId) return;
    const candidate = slotForExercise(current, setsRef.current, exerciseId);
    if (!candidate) return;
    const meta = EXERCISE_METADATA[exerciseId];
    const overrides = prefsRef.current.ruleOverrides[exerciseId];
    const config = configuredExerciseConfig(exerciseId, {
      side: sideRef.current,
      sideMode: sideModeRef.current,
      targetReps: candidate.targetReps,
      overrides,
    });
    const draft: DraftReview = {
      exerciseId,
      exerciseName: meta.namePt,
      setIndex: candidate.setIndex,
      plannedSets: candidate.plannedSets,
      targetReps: candidate.targetReps,
      detectedReps: null,
      partialReps: 0,
      durationMs: 0,
      mode: "manual",
      modelVersion: null,
      ruleVersion: config.ruleVersion,
      sideMode: sideModeRef.current,
      side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
      qualitySummary: null,
    };
    setReviewDraft(draft);
    setMode("manual");
    setStageBoth("review");
    await persistSession(
      { status: "review", draftReview: draft, currentExerciseId: exerciseId },
      { queue: true },
    );
  }

  function startDemoSet() {
    const exerciseId = selectedExerciseRef.current;
    if (!exerciseId) return;
    const defaults = configuredExerciseConfig(exerciseId, {
      side: sideRef.current,
      sideMode: sideModeRef.current,
      overrides: prefsRef.current.ruleOverrides[exerciseId],
    });
    startActiveSet("synthetic_demo", {
      startThreshold: defaults.startThreshold,
      endThreshold: defaults.endThreshold,
      hysteresis: defaults.hysteresis,
      calibrated: false,
    });
  }

  async function pauseFromActive() {
    if (stageRef.current !== "active") return;
    accumulateElapsed();
    speech.cancel();
    if (modeRef.current === "camera") {
      camera.stop();
    } else if (modeRef.current === "synthetic_demo") {
      const syn = syntheticRef.current;
      if (syn) {
        syn.elapsedOffsetMs += performance.now() - syn.startedAt;
        stopSyntheticTimer();
      }
    }
    setStageBoth("paused");
    setElapsedMs(activeElapsedMsRef.current);
    await persistSession(
      { status: "paused", activeElapsedMs: Math.round(activeElapsedMsRef.current) },
      { queue: false },
    );
  }

  async function resumeFromPaused() {
    if (stageRef.current !== "paused") return;
    speech.prime();
    const currentMode = modeRef.current;
    const exerciseId = selectedExerciseRef.current;
    if (!currentMode || !exerciseId && currentMode !== "manual") return;
    const previous = trackerRef.current;
    const previousHold = holdRef.current;
    const prevConfig = configRef.current;
    if (!prevConfig) return;
    const preserved = previous
      ? {
          reps: previous.reps,
          partialReps: previous.partialReps,
          observedMinAngle: previous.observedMinAngle,
          observedMaxAngle: previous.observedMaxAngle,
          lastRepAtMs: previous.lastRepAtMs,
          lastTempo: previous.lastTempo,
        }
      : undefined;
    const preservedHold = previousHold
      ? {
          elapsedMs: previousHold.elapsedMs,
          interruptions: previousHold.interruptions,
          observedMinAngle: previousHold.observedMinAngle,
          observedMaxAngle: previousHold.observedMaxAngle,
        }
      : undefined;

    if (currentMode === "camera") {
      const ok = await camera.start(camera.facing);
      if (!ok) return;
      startActiveSet(
        "camera",
        {
          startThreshold: prevConfig.startThreshold,
          endThreshold: prevConfig.endThreshold,
          hysteresis: prevConfig.hysteresis,
          calibrated: calibrationConfigRef.current?.calibrated ?? false,
        },
        {
          preserve: preserved,
          preserveHold: preservedHold,
          elapsedMs: activeElapsedMsRef.current,
        },
      );
    } else if (currentMode === "synthetic_demo") {
      if (syntheticRef.current) {
        startActiveSet(
          "synthetic_demo",
          {
            startThreshold: prevConfig.startThreshold,
            endThreshold: prevConfig.endThreshold,
            hysteresis: prevConfig.hysteresis,
            calibrated: false,
          },
          {
            preserve: preserved,
            preserveHold: preservedHold,
            elapsedMs: activeElapsedMsRef.current,
            resumeSynthetic: true,
          },
        );
      }
    }
  }

  async function switchCameraActive() {
    if (stageRef.current !== "active" || modeRef.current !== "camera") return;
    const previous = trackerRef.current;
    const previousHold = holdRef.current;
    const prevConfig = configRef.current;
    if (!prevConfig) return;
    const ok = await camera.switchCamera();
    if (!ok) {
      // Switch failed: pause safely and show error with resume/retry.
      await pauseFromActive();
      return;
    }
    const preserved = previous
      ? {
          reps: previous.reps,
          partialReps: previous.partialReps,
          observedMinAngle: previous.observedMinAngle,
          observedMaxAngle: previous.observedMaxAngle,
          lastRepAtMs: previous.lastRepAtMs,
          lastTempo: previous.lastTempo,
        }
      : undefined;
    const gen = nextGenerationId("switch");
    generationRef.current = gen;
    setPoseGeneration(gen);
    lastUiUpdateRef.current = { at: 0, phase: "", tracking: "", reps: -1 };
    if (prevConfig.mode === "timer") {
      const hold = createHoldTracker(prevConfig, gen, previousHold
        ? {
            elapsedMs: previousHold.elapsedMs,
            interruptions: previousHold.interruptions,
            observedMinAngle: previousHold.observedMinAngle,
            observedMaxAngle: previousHold.observedMaxAngle,
          }
        : {});
      holdRef.current = hold;
      trackerRef.current = null;
      updateUiFromHold(hold, true);
    } else {
      const tracker = createTracker(prevConfig, gen, preserved ?? {});
      trackerRef.current = tracker;
      holdRef.current = null;
      updateUiFromState(tracker, true);
    }
  }

  async function finishSet() {
    if (stageRef.current !== "active" && stageRef.current !== "paused") return;
    const durationMs = Math.round(accumulateElapsed());
    const currentMode = modeRef.current;
    const exerciseId = selectedExerciseRef.current;
    const current = sessionRef.current;
    const tracker = trackerRef.current;
    const hold = holdRef.current;
    const config = configRef.current;
    const currentSlot = slotRef.current;
    if (!exerciseId || !current || !config || !currentSlot) return;
    if (!config.mode || (config.mode === "timer" ? !hold : !tracker)) return;
    if (currentMode === "camera") camera.stop();
    if (currentMode === "synthetic_demo") {
      stopSyntheticTimer();
    }
    speech.cancel();
    const meta = EXERCISE_METADATA[exerciseId];
    const quality = buildQualitySummary();
    const isTimer = config.mode === "timer";
    const draft: DraftReview = {
      exerciseId,
      exerciseName: meta.namePt,
      setIndex: currentSlot.setIndex,
      plannedSets: currentSlot.plannedSets,
      targetReps: currentSlot.targetReps,
      detectedReps:
        currentMode === "manual"
          ? null
          : isTimer
            ? holdElapsedSeconds(hold!)
            : tracker!.reps,
      partialReps: isTimer ? hold!.interruptions : tracker!.partialReps,
      durationMs,
      mode: currentMode,
      modelVersion:
        currentMode === "camera"
          ? metricsRef.current.modelVersion ?? MODEL_VERSION
          : currentMode === "synthetic_demo"
            ? "synthetic-landmarks"
            : null,
      ruleVersion: config.ruleVersion,
      sideMode: sideModeRef.current,
      side: sideModeRef.current === "bilateral" ? "right" : sideRef.current,
      qualitySummary: quality,
    };
    setReviewDraft(draft);
    setMode(currentMode);
    setStageBoth("review");
    setElapsedMs(durationMs);
    await persistSession(
      {
        status: "review",
        draftReview: draft,
        activeElapsedMs: 0,
        currentExerciseId: exerciseId,
      },
      { queue: true },
    );
  }

  async function discardReview() {
    setReviewDraft(null);
    setFormError(null);
    setStageBoth("select");
    resetSetState();
    await persistSession(
      { status: "draft", draftReview: null, activeElapsedMs: 0 },
      { queue: false },
    );
  }

  async function saveReview() {
    const draft = reviewDraft;
    const current = sessionRef.current;
    if (!draft || !current || saving) return;
    const confirmed = Number(confirmedInput);
    if (!Number.isInteger(confirmed) || confirmed < 0 || confirmed > 1000) {
      setFormError(
        language === "en"
          ? "Enter an integer between 0 and 1000."
          : "Informe um número inteiro entre 0 e 1000.",
      );
      return;
    }
    let loadKg: number | null = null;
    if (loadInput.trim() !== "") {
      const parsed = Number(loadInput);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) {
        setFormError(
          language === "en"
            ? "Load must be between 0 and 1000 kg."
            : "A carga deve estar entre 0 e 1000 kg.",
        );
        return;
      }
      loadKg = parsed;
    }
    let rpe: number | null = null;
    if (rpeInput.trim() !== "") {
      const parsed = Number(rpeInput);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10) {
        setFormError(
          language === "en" ? "RPE must be between 1 and 10." : "O RPE deve estar entre 1 e 10.",
        );
        return;
      }
      rpe = parsed;
    }
    const notes = notesInput.trim() === "" ? null : notesInput.slice(0, 1000);
    const source: "camera_confirmed" | "camera_corrected" | "manual" =
      draft.mode === "manual"
        ? "manual"
        : confirmed === draft.detectedReps
          ? "camera_confirmed"
          : "camera_corrected";

    setSaving(true);
    setFormError(null);
    try {
      await saveConfirmedSet({
        session: current,
        exerciseId: draft.exerciseId,
        exerciseName: draft.exerciseName,
        setIndex: draft.setIndex,
        targetReps: draft.targetReps,
        detectedReps: draft.mode === "manual" ? null : draft.detectedReps,
        confirmedReps: confirmed,
        source,
        loadKg,
        loadBasis: loadKg === null ? null : reviewLoadBasis,
        durationMs: draft.durationMs,
        modelVersion: draft.modelVersion,
        ruleVersion: draft.ruleVersion,
        notes,
        rpe,
        qualitySummary: draft.qualitySummary,
      });
      const freshSets = await refreshSets();
      const next = await nextPlannedSlot(current, freshSets);
      if (next.done) {
        const updated = await persistSession(
          {
            status: "completed",
            endedAt: nowIso(),
            draftReview: null,
            restEndsAtEpochMs: null,
            activeElapsedMs: 0,
            currentExerciseId: null,
          },
          { queue: true },
        );
        void updated;
        setReviewDraft(null);
        setStageBoth("complete");
        speech.speak(t("workoutComplete"), { interrupt: true });
      } else {
        const ex = planExercise(current, draft.exerciseId);
        const restSeconds = ex?.restSeconds ?? next.restSeconds ?? 60;
        const deadline = Date.now() + restSeconds * 1000;
        const resolved = resolveNextSlot(current, next);
        setNextSlot(resolved);
        const updated = await persistSession(
          {
            status: "resting",
            restEndsAtEpochMs: deadline,
            draftReview: null,
            activeElapsedMs: 0,
            currentExerciseId: resolved?.exerciseId ?? null,
          },
          { queue: true },
        );
        void updated;
        setReviewDraft(null);
        setRestDeadline(deadline);
        setRestRemaining(Math.max(0, deadline - Date.now()));
        restDoneSpokenRef.current = false;
        setStageBoth("resting");
      }
      resetSetState();
      void syncOutbox().catch(() => {});
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t("error"));
    } finally {
      setSaving(false);
    }
  }

  async function addRest15() {
    const base = Math.max(Date.now(), restDeadline);
    const next = base + 15_000;
    restDoneSpokenRef.current = false;
    setRestDeadline(next);
    setRestRemaining(Math.max(0, next - Date.now()));
    await persistSession({ restEndsAtEpochMs: next }, { queue: false });
  }

  async function advanceAfterRest() {
    speech.cancel();
    const next = nextSlot;
    await persistSession({ status: "draft", restEndsAtEpochMs: null }, { queue: false });
    if (next) {
      prepareExercise(next.exerciseId);
    } else {
      setStageBoth("select");
    }
  }

  async function endWorkout() {
    speech.cancel();
    camera.stop();
    stopSyntheticTimer();
    accumulateElapsed();
    resetSetState();
    setReviewDraft(null);
    const updated = await persistSession(
      {
        status: "completed",
        endedAt: nowIso(),
        draftReview: null,
        restEndsAtEpochMs: null,
        activeElapsedMs: 0,
        currentExerciseId: null,
      },
      { queue: true },
    );
    void updated;
    setStageBoth("complete");
  }

  const currentPlanExercise = selectedExerciseId && session ? planExercise(session, selectedExerciseId) : undefined;
  const setsDoneByExercise = useMemo(() => {
    const counts = new Map<string, number>();
    for (const set of sessionSets) {
      counts.set(set.exerciseId, (counts.get(set.exerciseId) ?? 0) + 1);
    }
    return counts;
  }, [sessionSets]);

  const cameraErrorText = camera.error
    ? t(cameraErrorKey(camera.error) as Parameters<typeof t>[0])
    : null;
  const poseErrorText =
    pose.error && (pose.error.code === "model_load_failed" || pose.error.code === "wasm_load_failed")
      ? t("cameraModelError")
      : null;

  const mirrored = camera.facing === "user" && prefs.mirrorFront;

  if (stage === "loading") {
    return <Card>{t("loading")}</Card>;
  }
  if (stage === "not_found" || !session) {
    return (
      <Card className="flex flex-col gap-3">
        <CardTitle>Sessão não encontrada</CardTitle>
        <Link href="/">
          <Button variant="outline">{t("backToToday")}</Button>
        </Link>
      </Card>
    );
  }

  if (stage === "recover") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{t("sessionTitle")}</h1>
        <Card>
          <CardHeader>
            <CardTitle>{t("sessionRecovered")}</CardTitle>
            <CardDescription>{session.planSnapshot.name}</CardDescription>
          </CardHeader>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              onClick={async () => {
                await persistSession({ status: "draft", activeElapsedMs: 0 }, { queue: false });
                setStageBoth("select");
              }}
            >
              <Play aria-hidden="true" className="h-4 w-4" />
              {t("resumeWorkout")}
            </Button>
            <Button variant="outline" onClick={() => void endWorkout()}>
              <Square aria-hidden="true" className="h-4 w-4" />
              {t("endWorkout")}
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (stage === "complete") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{t("workoutComplete")}</h1>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-success" />
              {session.planSnapshot.name}
            </CardTitle>
            <CardDescription>{t("workoutCompleteHint")}</CardDescription>
          </CardHeader>
          <p className="text-sm text-muted-foreground">
            {sessionSets.length} série(s) confirmada(s) · {formatDuration(sessionSets.reduce((sum, s) => sum + s.durationMs, 0))}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/">
              <Button>{t("backToToday")}</Button>
            </Link>
            <Link href="/history">
              <Button variant="outline">{t("viewHistory")}</Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (stage === "select") {
    const exercises = session.planSnapshot.exercises.slice().sort((a, b) => a.order - b.order);
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold">{t("chooseExercise")}</h1>
            <p className="text-sm text-muted-foreground">
              {session.planSnapshot.name}{" "}
              {session.planSnapshot.isDemo ? `· ${t("demoBadge")}` : ""}
            </p>
          </div>
          <Link href="/">
            <Button variant="ghost" size="icon" aria-label={t("backToToday")}>
              <ArrowLeft aria-hidden="true" className="h-5 w-5" />
            </Button>
          </Link>
        </div>

        <ul className="flex flex-col gap-3">
          {exercises.map((ex) => {
            const done = setsDoneByExercise.get(ex.exerciseId) ?? 0;
            const meta = EXERCISE_METADATA[ex.exerciseId];
            const complete = done >= ex.plannedSets;
            return (
              <li key={ex.id}>
                <Card className="flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-base font-semibold">
                        {language === "en" ? meta.nameEn : meta.namePt}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {done}/{ex.plannedSets} séries · {ex.plannedReps}{" "}
                        {meta.mode === "timer" ? t("secondsShort") : "reps"} · descanso {ex.restSeconds}s
                      </p>
                    </div>
                    {complete ? (
                      <Badge variant="success">100%</Badge>
                    ) : (
                      <Badge variant="outline">
                        {t("setLabel", { current: done + 1, total: ex.plannedSets })}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{meta.instructionPt}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      onClick={() => prepareExercise(ex.exerciseId)}
                      disabled={complete}
                    >
                      <Camera aria-hidden="true" className="h-4 w-4" />
                      {complete ? t("workoutComplete") : t("startSet")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={complete}
                      onClick={() => {
                        const current = sessionRef.current;
                        if (!current) return;
                        const candidate = slotForExercise(current, setsRef.current, ex.exerciseId);
                        if (!candidate) return;
                        selectedExerciseRef.current = ex.exerciseId;
                        slotRef.current = candidate;
                        sideModeRef.current = meta.sideMode;
                        sideRef.current = meta.defaultSide;
                        setSelectedExerciseId(ex.exerciseId);
                        setSlot(candidate);
                        setSideMode(meta.sideMode);
                        setSide(meta.defaultSide);
                        void startManualSet();
                      }}
                    >
                      <Hand aria-hidden="true" className="h-4 w-4" />
                      {t("startManual")}
                    </Button>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void endWorkout()}>
            <Square aria-hidden="true" className="h-4 w-4" />
            {t("endWorkout")}
          </Button>
        </div>
      </div>
    );
  }

  if (stage === "setup" && selectedExerciseId) {
    const meta = EXERCISE_METADATA[selectedExerciseId];
    const isLateral = selectedExerciseId === "lateral-raise";
    const slotIndex = slot?.setIndex ?? 0;
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold">
              {language === "en" ? meta.nameEn : meta.namePt}
            </h1>
            <p className="text-sm text-muted-foreground">
              {t("setLabel", { current: slotIndex + 1, total: slot?.plannedSets ?? 1 })} ·{" "}
              {slot?.targetReps ?? 0} {meta.mode === "timer" ? t("secondsShort") : "reps"}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("chooseExercise")}
            onClick={() => setStageBoth("select")}
          >
            <ArrowLeft aria-hidden="true" className="h-5 w-5" />
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{t("exerciseInstructions")}</CardTitle>
            <CardDescription>
              {language === "en" ? meta.instructionEn : meta.instructionPt}
            </CardDescription>
          </CardHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            {isLateral ? (
              <Field label={t("sideMode")} htmlFor="side-mode">
                <Select
                  id="side-mode"
                  value={sideMode}
                  onChange={(e) => {
                    const next = e.target.value as "unilateral" | "bilateral";
                    setSideMode(next);
                    sideModeRef.current = next;
                    setCalibrationConfig(null);
                    resetCalibrationUi();
                  }}
                >
                  <option value="bilateral">{t("bilateral")}</option>
                  <option value="unilateral">{t("unilateral")}</option>
                </Select>
              </Field>
            ) : (
              <div className="rounded-xl border border-border bg-muted/40 p-3 text-sm">
                <p className="font-medium">{t("sideMode")}</p>
                <p className="text-muted-foreground">{t("unilateral")}</p>
              </div>
            )}
            <Field label={t("sideLabel")} htmlFor="side-select">
              <Select
                id="side-select"
                value={side}
                disabled={sideMode === "bilateral"}
                onChange={(e) => {
                  const next = e.target.value as Side;
                  setSide(next);
                  sideRef.current = next;
                  setCalibrationConfig(null);
                  resetCalibrationUi();
                }}
              >
                <option value="left">{t("sideLeft")}</option>
                <option value="right">{t("sideRight")}</option>
              </Select>
            </Field>
          </div>
          {sideMode === "bilateral" ? (
            <p className="mt-2 text-xs text-muted-foreground">{t("sideBoth")}</p>
          ) : null}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Camera aria-hidden="true" className="h-5 w-5 text-primary" />
              {t("cameraTitle")}
            </CardTitle>
            <CardDescription>{t("cameraExplain")}</CardDescription>
          </CardHeader>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant={chosenFacing === "user" ? "default" : "outline"}
              size="sm"
              onClick={() => setChosenFacing("user")}
            >
              {t("cameraFront")}
            </Button>
            <Button
              variant={chosenFacing === "environment" ? "default" : "outline"}
              size="sm"
              onClick={() => setChosenFacing("environment")}
            >
              {t("cameraRear")}
            </Button>
          </div>
          {cameraErrorText ? (
            <p role="alert" className="mt-3 rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
              {cameraErrorText}
            </p>
          ) : null}
          {poseErrorText ? (
            <p role="alert" className="mt-3 rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
              {poseErrorText}
            </p>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">{t("cameraPrivacyNote")}</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button onClick={() => void startCameraFlow()} disabled={camera.starting}>
              <Camera aria-hidden="true" className="h-4 w-4" />
              {camera.starting
                ? t("opening")
                : camera.error
                  ? t("cameraRetry")
                  : t("cameraEnable")}
            </Button>
            <Button variant="outline" onClick={() => void startManualSet()}>
              <Hand aria-hidden="true" className="h-4 w-4" />
              {t("noCameraManualFallback")}
            </Button>
          </div>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FlaskConical aria-hidden="true" className="h-5 w-5 text-primary" />
              {t("demoModeTitle")}
            </CardTitle>
            <CardDescription>{t("demoModeExplain")}</CardDescription>
          </CardHeader>
          <Button variant="outline" onClick={startDemoSet}>
            <CirclePlay aria-hidden="true" className="h-4 w-4" />
            {t("demoModeStart")}
          </Button>
        </Card>
      </div>
    );
  }

  if (stage === "calibration" && selectedExerciseId) {
    const meta = EXERCISE_METADATA[selectedExerciseId];
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold">{t("calibrationTitle")}</h1>
            <p className="text-sm text-muted-foreground">
              {language === "en" ? meta.nameEn : meta.namePt} ·{" "}
              {sideMode === "bilateral" ? t("sideBoth") : side === "left" ? t("sideLeft") : t("sideRight")}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("cameraStop")}
            onClick={() => {
              camera.stop();
              speech.cancel();
              resetCalibrationUi();
              setStageBoth("setup");
            }}
          >
            <CameraOff aria-hidden="true" className="h-5 w-5" />
          </Button>
        </div>

        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-border bg-black">
          <video
            ref={camera.videoRef}
            autoPlay
            muted
            playsInline
            aria-label={t("cameraTitle")}
            className="h-full w-full object-contain"
            style={{ transform: mirrored ? "scaleX(-1)" : undefined }}
          />
          <PoseOverlay videoRef={camera.videoRef} mirrored={mirrored} />
          {pose.status === "initializing" ? (
            <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-sm text-white">
              {t("loading")}
            </div>
          ) : null}
        </div>

        {cameraErrorText ? (
          <p role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
            {cameraErrorText}
          </p>
        ) : null}
        {poseErrorText ? (
          <p role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
            {poseErrorText}
          </p>
        ) : null}

        <Card>
          <CardDescription>{t("calibrationExplain")}</CardDescription>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Button
              variant={startSamplesUi.length >= 5 ? "success" : "outline"}
              onClick={() => startCapture("start")}
              disabled={captureUi !== null || !camera.active}
            >
              {captureUi?.target === "start"
                ? `${t("calibrationSaving")} (${captureUi.count})`
                : `${t("calibrationCapture")} · ${t("calibrationStart")}`}
            </Button>
            <Button
              variant={endSamplesUi.length >= 5 ? "success" : "outline"}
              onClick={() => startCapture("end")}
              disabled={captureUi !== null || !camera.active}
            >
              {captureUi?.target === "end"
                ? `${t("calibrationSaving")} (${captureUi.count})`
                : `${t("calibrationCapture")} · ${t("calibrationEnd")}`}
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>
              {t("calibrationStart")}: {startSamplesUi.length} amostras
              {startSamplesUi.length > 0
                ? ` · ${Math.round(startSamplesUi.reduce((a, b) => a + b, 0) / startSamplesUi.length)}°`
                : ""}
            </span>
            <span>
              {t("calibrationEnd")}: {endSamplesUi.length} amostras
              {endSamplesUi.length > 0
                ? ` · ${Math.round(endSamplesUi.reduce((a, b) => a + b, 0) / endSamplesUi.length)}°`
                : ""}
            </span>
          </div>

          {calibrationResult ? (
            <div
              role="status"
              className={`mt-3 rounded-xl border p-3 text-sm ${
                calibrationResult.ok
                  ? "border-success/50 bg-success/10"
                  : "border-warning/50 bg-warning/10"
              }`}
            >
              <p className="font-semibold">
                {calibrationResult.ok ? t("calibrationOkay") : t("calibrationFailed")}
              </p>
              {calibrationResult.ok ? (
                <p className="mt-1 text-xs">
                  {t("thresholdStart")}: {calibrationResult.startThreshold}° ·{" "}
                  {t("thresholdEnd")}: {calibrationResult.endThreshold}° ·{" "}
                  {t("angleLabel")}: {calibrationResult.startAngle}° → {calibrationResult.endAngle}°
                </p>
              ) : (
                <ul className="mt-1 list-inside list-disc text-xs">
                  {calibrationResult.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap gap-2">
            {calibrationResult?.ok ? (
              <Button onClick={() => void applyCalibrationResult()} disabled={!camera.active}>
                {t("calibrationApply")}
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => resetCalibrationUi()}>
              <RotateCcw aria-hidden="true" className="h-4 w-4" />
              {t("calibrationRetry")}
            </Button>
            {savedCalibration ? (
              <Button
                variant="outline"
                onClick={() =>
                  void applyCalibration(
                    {
                      startThreshold: savedCalibration.startThreshold,
                      endThreshold: savedCalibration.endThreshold,
                      hysteresis: savedCalibration.hysteresis,
                      calibrated: true,
                    },
                    true,
                    false,
                  )
                }
                disabled={!camera.active}
              >
                Usar calibração salva
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => void skipCalibration()}>
              {t("calibrationSkip")}
            </Button>
          </div>
          {prefs.saveCalibration ? (
            <p className="mt-2 text-xs text-muted-foreground">{t("calibrationSaved")}</p>
          ) : null}
        </Card>
      </div>
    );
  }

  if (stage === "active" || stage === "paused") {
    const exerciseId = selectedExerciseId;
    if (!exerciseId) return null;
    const meta = EXERCISE_METADATA[exerciseId];
    const isTimerMode = meta.mode === "timer";
    const isPaused = stage === "paused";
    const trackingTone =
      ui.tracking === "ok"
        ? "text-success"
        : ui.tracking === "uncertain"
          ? "text-warning"
          : ui.tracking === "lost"
            ? "text-danger"
            : "text-muted-foreground";
    const TrackingIcon =
      ui.tracking === "ok"
        ? CheckCircle2
        : ui.tracking === "uncertain"
          ? AlertTriangle
          : ui.tracking === "lost"
            ? XCircle
            : Radio;
    const trackingText =
      ui.tracking === "ok"
        ? t("trackingOk")
        : ui.tracking === "uncertain"
          ? t("trackingUncertain")
          : ui.tracking === "lost"
            ? t("trackingLost")
            : t("trackingIdle");
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold">
                {language === "en" ? meta.nameEn : meta.namePt}
              </h1>
              {mode === "synthetic_demo" ? (
                <Badge variant="warning">{t("syntheticBadge")}</Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              {t("setLabel", {
                current: (slot?.setIndex ?? 0) + 1,
                total: slot?.plannedSets ?? 1,
              })}{" "}
              · {sideMode === "bilateral" ? t("sideBoth") : side === "left" ? t("sideLeft") : t("sideRight")}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label={prefs.speechEnabled ? t("speechOn") : t("speechOff")}
              aria-pressed={prefs.speechEnabled}
              onClick={() => void prefs.update({ speechEnabled: !prefs.speechEnabled })}
            >
              {prefs.speechEnabled ? (
                <Volume2 aria-hidden="true" className="h-5 w-5" />
              ) : (
                <VolumeX aria-hidden="true" className="h-5 w-5" />
              )}
            </Button>
            {mode === "camera" && !isPaused ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("cameraSwitch")}
                onClick={() => void switchCameraActive()}
              >
                <RotateCcw aria-hidden="true" className="h-5 w-5" />
              </Button>
            ) : null}
          </div>
        </div>

        {mode === "camera" ? (
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-border bg-black">
            <video
              ref={camera.videoRef}
              autoPlay
              muted
              playsInline
              aria-label={t("cameraTitle")}
              className="h-full w-full object-contain"
              style={{ transform: mirrored ? "scaleX(-1)" : undefined }}
            />
            <PoseOverlay videoRef={camera.videoRef} mirrored={mirrored} />
            <div className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-xs font-medium text-white">
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${camera.active ? "bg-red-500" : "bg-gray-400"}`}
              />
              {camera.active ? "Câmera ativa" : isPaused ? t("pause") : "—"}
            </div>
            {pose.status === "initializing" ? (
              <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-sm text-white">
                {t("loading")}
              </div>
            ) : null}
          </div>
        ) : (
          <Card className="border-warning/50">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FlaskConical aria-hidden="true" className="h-5 w-5 text-warning" />
                {t("demoModeTitle")}
              </CardTitle>
              <CardDescription>{t("demoModeExplain")}</CardDescription>
            </CardHeader>
            <p className="text-xs text-muted-foreground">
              Frames sintéticos processados: {syntheticFramesUi} · reprodução sem câmera
            </p>
          </Card>
        )}

        {cameraErrorText ? (
          <p role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
            {cameraErrorText}
          </p>
        ) : null}
        {poseErrorText ? (
          <p role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm">
            {poseErrorText}
          </p>
        ) : null}
        {isPaused ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Pause aria-hidden="true" className="h-5 w-5" />
                {t("pause")}
              </CardTitle>
              <CardDescription>
                {camera.interrupted ? t("cameraInterrupted") : t("cameraPrivacyNote")}
              </CardDescription>
            </CardHeader>
            <p className="text-sm tabular-nums text-muted-foreground">
              {isTimerMode
                ? `${t("holdLabel")}: ${formatStopwatch(ui.holdMs)}`
                : `${t("repsLabel")}: ${ui.reps}`}{" "}
              · {formatDuration(elapsedMs)}
            </p>
          </Card>
        ) : null}

        <Card>
          <div className="flex flex-col items-center gap-1 py-2 text-center">
            <div
              role="status"
              aria-live="polite"
              data-testid={isTimerMode ? "hold-time" : "rep-count"}
              className="text-6xl font-extrabold tabular-nums"
            >
              {isTimerMode ? formatStopwatch(ui.holdMs) : ui.reps}
            </div>
            <p className="text-sm text-muted-foreground">
              {isTimerMode ? t("holdLabel") : t("repsLabel")}
              {ui.targetReps > 0
                ? isTimerMode
                  ? ` · ${t("targetSecondsLabel", { n: ui.targetReps })}`
                  : ` · ${t("targetLabel", { n: ui.targetReps })}`
                : ""}
            </p>
            {ui.targetReached ? (
              <Badge variant="success" className="mt-1">
                <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                {t("targetReached")}
              </Badge>
            ) : null}
            {isTimerMode ? (
              ui.interruptions > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("interruptionsLabel")}: {ui.interruptions}
                </p>
              ) : null
            ) : ui.partialReps > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("partialInfo", { n: ui.partialReps })}
              </p>
            ) : null}
            <p className={`mt-2 flex items-center gap-1.5 text-sm font-medium ${trackingTone}`}>
              <TrackingIcon aria-hidden="true" className="h-4 w-4" />
              {trackingText}
            </p>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 border-t border-border pt-2 text-center text-xs">
            <div>
              <p className="text-muted-foreground">{t("angleLabel")}</p>
              <p className="text-base font-semibold tabular-nums">
                {ui.angle !== null ? `${Math.round(ui.angle)}°` : "—"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">
                {isTimerMode ? t("interruptionsLabel") : t("tempoLabel")}
              </p>
              <p className="text-base font-semibold tabular-nums">
                {isTimerMode
                  ? ui.interruptions
                  : ui.tempoMs !== null
                    ? formatDuration(ui.tempoMs)
                    : "—"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">{t("reviewDuration")}</p>
              <p className="text-base font-semibold tabular-nums">{formatDuration(elapsedMs)}</p>
            </div>
          </div>
        </Card>

        {prefs.diagnostics ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("diagnostics")}</CardTitle>
            </CardHeader>
            <div className="grid grid-cols-2 gap-1 text-xs text-muted-foreground">
              <span>
                {t("inferenceFps")}: {pose.metrics.inferenceFps}
              </span>
              <span>
                {t("inferenceMs")}: {pose.metrics.p95InferenceMs}
              </span>
              <span>
                {t("droppedFrames")}: {pose.metrics.droppedFrames}
              </span>
              <span>
                {t("trackingCoverage")}:{" "}
                {Math.round(pose.metrics.trackingCoverage * 100)}%
              </span>
              <span>
                {t("modelLabel")}: {pose.modelVersion ?? MODEL_VERSION}
              </span>
              <span>delegate: {pose.delegate ?? "—"}</span>
              <span>provider: {pose.providerKind ?? "—"}</span>
              <span>target fps: {pose.metrics.targetFps}</span>
            </div>
            {mode === "camera" ? (
              <p className="mt-2 text-xs text-muted-foreground">{t("wakeLockHint")}</p>
            ) : null}
          </Card>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          {isPaused ? (
            <Button onClick={() => void resumeFromPaused()} disabled={mode === "camera" && camera.starting}>
              <Play aria-hidden="true" className="h-4 w-4" />
              {t("resume")}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void pauseFromActive()}>
              <Pause aria-hidden="true" className="h-4 w-4" />
              {t("pause")}
            </Button>
          )}
          <Button onClick={() => void finishSet()}>
            <Square aria-hidden="true" className="h-4 w-4" />
            {t("finishSet")}
          </Button>
        </div>
        {isPaused ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void discardReview()}>
              {t("discardSet")}
            </Button>
            <Button variant="outline" onClick={() => void endWorkout()}>
              {t("endWorkout")}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  if (stage === "review" && reviewDraft) {
    const draft = reviewDraft;
    const isManual = draft.mode === "manual";
    const isSynthetic = draft.mode === "synthetic_demo";
    const isTimer = EXERCISE_METADATA[draft.exerciseId].mode === "timer";
    return (
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-bold">{t("reviewTitle")}</h1>
          <p className="text-sm text-muted-foreground">
            {exerciseDisplayName(draft.exerciseId, language)} ·{" "}
            {t("setLabel", { current: draft.setIndex + 1, total: draft.plannedSets })}
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {isSynthetic ? <Badge variant="warning">{t("syntheticBadge")}</Badge> : null}
            {isManual ? <Badge variant="outline">{t("sourceManual")}</Badge> : null}
            {!isManual && !isSynthetic ? <Badge variant="accent">Câmera</Badge> : null}
          </div>
        </div>

        <Card>
          <CardDescription>{t("reviewHint")}</CardDescription>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                {isManual
                  ? isTimer
                    ? t("reviewManualSeconds")
                    : t("reviewManual")
                  : isTimer
                    ? t("reviewDetectedSeconds")
                    : t("reviewDetected")}
              </p>
              <p className="mt-1 text-3xl font-bold tabular-nums">
                {isManual
                  ? "—"
                  : `${draft.detectedReps}${isTimer ? ` ${t("secondsShort")}` : ""}`}
              </p>
              {isTimer
                ? draft.partialReps > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("interruptionsLabel")}: {draft.partialReps}
                    </p>
                  )
                : draft.partialReps > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("partialInfo", { n: draft.partialReps })}
                    </p>
                  )}
              {draft.qualitySummary?.calibrated === false && !isManual ? (
                <p className="mt-1 text-xs text-muted-foreground">limiares padrão experimentais</p>
              ) : null}
            </div>
            <div>
              <Field
                label={isTimer ? t("reviewConfirmedSeconds") : t("reviewConfirmed")}
                htmlFor="confirmed-reps"
              >
                <Input
                  id="confirmed-reps"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={1000}
                  value={confirmedInput}
                  onChange={(e) => setConfirmedInput(e.target.value)}
                  className="text-2xl font-bold"
                />
              </Field>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("reviewDuration")}: {formatDuration(draft.durationMs)}
              </p>
            </div>
          </div>
          {draft.qualitySummary &&
          (draft.qualitySummary.observedMinAngleDeg !== undefined ||
            draft.qualitySummary.lastCycleTotalMs !== undefined ||
            (draft.qualitySummary.holdInterruptions ?? 0) > 0) ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {t("summaryEstimate")}:{" "}
              {draft.qualitySummary.observedMinAngleDeg !== undefined &&
              draft.qualitySummary.observedMaxAngleDeg !== undefined
                ? `${t("rangeLabel")} ${Math.round(
                    draft.qualitySummary.observedMinAngleDeg,
                  )}°–${Math.round(draft.qualitySummary.observedMaxAngleDeg)}°`
                : ""}
              {draft.qualitySummary.lastCycleTotalMs !== undefined
                ? ` · ${t("cycleLabel")} ${formatDuration(
                    draft.qualitySummary.lastCycleTotalMs,
                  )}`
                : ""}
              {(draft.qualitySummary.holdInterruptions ?? 0) > 0
                ? ` · ${t("interruptionsLabel")}: ${draft.qualitySummary.holdInterruptions}`
                : ""}
            </p>
          ) : null}
        </Card>

        <Card>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("reviewLoad")} htmlFor="load-kg">
              <Input
                id="load-kg"
                type="number"
                inputMode="decimal"
                min={0}
                max={1000}
                step="0.5"
                value={loadInput}
                placeholder={t("reviewLoadPlaceholder")}
                onChange={(e) => setLoadInput(e.target.value)}
              />
            </Field>
            <Field label={t("reviewBasis")} htmlFor="load-basis">
              <Select
                id="load-basis"
                value={reviewLoadBasis}
                onChange={(e) => setReviewLoadBasis(e.target.value as LoadBasis)}
                disabled={loadInput.trim() === ""}
              >
                <option value="per_dumbbell">{t("perDumbbell")}</option>
                <option value="total">{t("totalLoad")}</option>
                <option value="bodyweight">{t("bodyweight")}</option>
              </Select>
            </Field>
            <Field label={t("reviewRpe")} htmlFor="rpe">
              <Input
                id="rpe"
                type="number"
                inputMode="numeric"
                min={1}
                max={10}
                value={rpeInput}
                onChange={(e) => setRpeInput(e.target.value)}
                placeholder="1–10"
              />
            </Field>
            <Field label={t("reviewNotes")} htmlFor="notes">
              <Textarea
                id="notes"
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder={t("reviewNotesPlaceholder")}
                maxLength={1000}
                rows={2}
              />
            </Field>
          </div>
          {formError ? (
            <p role="alert" className="mt-3 rounded-xl border border-danger/50 bg-danger/10 p-2 text-sm">
              {formError}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => void saveReview()} disabled={saving}>
              {t("saveSet")}
            </Button>
            <Button variant="outline" onClick={() => void discardReview()} disabled={saving}>
              {t("discardSet")}
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (stage === "resting") {
    const done = restRemaining <= 0;
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{t("restTitle")}</h1>
        <Card className="flex flex-col items-center gap-2 py-4 text-center">
          <Clock aria-hidden="true" className="h-8 w-8 text-primary" />
          <p
            role="timer"
            aria-live="off"
            data-testid="rest-timer"
            className="text-5xl font-extrabold tabular-nums"
          >
            {formatTimer(restRemaining)}
          </p>
          {done ? (
            <p className="text-sm font-medium text-success">{t("restDone")}</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {nextSlot
                ? `${exerciseDisplayName(nextSlot.exerciseId, language)} · ${t("setLabel", {
                    current: nextSlot.setIndex + 1,
                    total: nextSlot.plannedSets,
                  })}`
                : ""}
            </p>
          )}
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => void addRest15()}>
              {t("restAdd15")}
            </Button>
            <Button variant="outline" onClick={() => void advanceAfterRest()}>
              <SkipForward aria-hidden="true" className="h-4 w-4" />
              {t("restSkip")}
            </Button>
            <Button onClick={() => void advanceAfterRest()}>
              <Play aria-hidden="true" className="h-4 w-4" />
              {t("nextSet")}
            </Button>
          </div>
        </Card>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void endWorkout()}>
            <Square aria-hidden="true" className="h-4 w-4" />
            {t("endWorkout")}
          </Button>
          <Link href="/">
            <Button variant="ghost">{t("backToToday")}</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <Card className="flex flex-col gap-3">
      <CardTitle>{t("sessionTitle")}</CardTitle>
      <Button
        variant="outline"
        onClick={() => {
          setStageBoth("select");
        }}
      >
        {t("chooseExercise")}
      </Button>
    </Card>
  );
}
