import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXERCISE_IDS, generateSyntheticHoldSequence, generateSyntheticSequence } from "../src";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../../../fixtures/synthetic");
mkdirSync(outDir, { recursive: true });

interface ManifestEntry {
  file: string;
  exercise_id: string;
  label: "synthetic";
  camera_view: string;
  expected_reps: number;
  expected_seconds?: number;
  kind?: "reps" | "timer_hold";
  rule_version: string;
  model_version: string;
  frames: number;
  duration_ms: number;
  notes: string;
}

const manifest: { generated_by: string; datasets: ManifestEntry[] } = {
  generated_by: "packages/motion-engine/scripts/write-fixtures.ts",
  datasets: [],
};

for (const exercise of EXERCISE_IDS) {
  if (exercise === "plank") {
    const hold = generateSyntheticHoldSequence("plank", { durationMs: 6500, fps: 30 });
    const file = "plank-hold-6s.json";
    writeFileSync(resolve(outDir, file), JSON.stringify(hold, null, 2));
    manifest.datasets.push({
      file: `synthetic/${file}`,
      exercise_id: "plank",
      label: "synthetic",
      camera_view: "side",
      expected_reps: 0,
      expected_seconds: hold.expectedSeconds,
      kind: "timer_hold",
      rule_version: hold.ruleVersion,
      model_version: "synthetic-landmarks",
      frames: hold.frames.length,
      duration_ms: hold.frames[hold.frames.length - 1]!.timestampMs,
      notes:
        "Deterministic synthetic isometric hold (Phase 2 plank timer). Not a real-video accuracy benchmark.",
    });
    continue;
  }
  const sequence = generateSyntheticSequence(exercise, { reps: 3, fps: 30 });
  const file = `${exercise}-3reps.json`;
  writeFileSync(resolve(outDir, file), JSON.stringify(sequence, null, 2));
  manifest.datasets.push({
    file: `synthetic/${file}`,
    exercise_id: exercise,
    label: "synthetic",
    camera_view: exercise === "lateral-raise" ? "front" : "side",
    expected_reps: 3,
    kind: "reps",
    rule_version: sequence.ruleVersion,
    model_version: "synthetic-landmarks",
    frames: sequence.frames.length,
    duration_ms: sequence.frames[sequence.frames.length - 1]!.timestampMs,
    notes:
      "Deterministic synthetic landmark sequence. Not a real-video accuracy benchmark; validates the motion engine and shared fixture tooling.",
  });
}

// Static (zero-rep) fixture for false-positive evaluation.
const curl = generateSyntheticSequence("biceps-curl", { reps: 1 });
const staticFrames = curl.frames
  .filter((f) => f.timestampMs < 350)
  .map((f, i) => ({ ...f, timestampMs: i * 33 }));
const staticFile = "biceps-curl-static.json";
writeFileSync(
  resolve(outDir, staticFile),
  JSON.stringify(
    {
      exerciseId: "biceps-curl",
      label: "synthetic",
      ruleVersion: curl.ruleVersion,
      expectedReps: 0,
      frames: staticFrames,
      width: curl.width,
      height: curl.height,
      fps: curl.fps,
    },
    null,
    2,
  ),
);
manifest.datasets.push({
  file: `synthetic/${staticFile}`,
  exercise_id: "biceps-curl",
  label: "synthetic",
  camera_view: "side",
  expected_reps: 0,
  rule_version: curl.ruleVersion,
  model_version: "synthetic-landmarks",
  frames: staticFrames.length,
  duration_ms: staticFrames[staticFrames.length - 1]!.timestampMs,
  notes: "Static start pose; expected zero reps (false-positive guard).",
});

writeFileSync(
  resolve(here, "../../../fixtures/manifest.json"),
  JSON.stringify(manifest, null, 2),
);

console.log(`Wrote ${manifest.datasets.length} synthetic fixtures to ${outDir}`);
