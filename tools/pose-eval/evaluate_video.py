#!/usr/bin/env python3
"""Optional local-only video pose evaluation (Phase 3 tooling).

Requires the optional extra: `uv sync --extra video`.
Processes local video files only. Nothing is uploaded. Use only clips you recorded
with consent or that are properly licensed. Reports tracking coverage, inference
latency and observed joint-angle range. Rep-count accuracy requires annotated
expected reps plus the shared motion engine; this tool does not upload or retain
frames.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Any

# Official MediaPipe Pose landmark indices.
RIGHT_SHOULDER = 12
RIGHT_ELBOW = 14
RIGHT_WRIST = 16
RIGHT_HIP = 24
RIGHT_KNEE = 26
RIGHT_ANKLE = 28
LEFT_HIP = 23
LEFT_SHOULDER = 11
LEFT_ELBOW = 13

TRIPLETS: dict[str, tuple[int, int, int]] = {
    "biceps-curl": (RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_WRIST),
    "bodyweight-squat": (RIGHT_HIP, RIGHT_KNEE, RIGHT_ANKLE),
    "push-up": (RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_WRIST),
    "lateral-raise": (LEFT_HIP, LEFT_SHOULDER, LEFT_ELBOW),
    "plank": (RIGHT_SHOULDER, RIGHT_HIP, RIGHT_ANKLE),
}


def joint_angle(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> float | None:
    ux, uy = a[0] - b[0], a[1] - b[1]
    vx, vy = c[0] - b[0], c[1] - b[1]
    denom = math.hypot(ux, uy) * math.hypot(vx, vy)
    if not math.isfinite(denom) or denom < 1e-8:
        return None
    cos = max(-1.0, min(1.0, (ux * vx + uy * vy) / denom))
    return math.degrees(math.acos(cos))


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((p / 100) * len(ordered)) - 1))
    return ordered[idx]


def evaluate_clip(clip: dict[str, Any], max_frames: int) -> dict[str, Any]:
    try:
        import cv2  # type: ignore
        import mediapipe as mp  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise SystemExit(
            "Optional video dependencies missing. Install with: uv sync --extra video"
        ) from exc

    video_path = Path(str(clip["video"]))
    if not video_path.exists():
        return {"video": str(video_path), "error": "video_not_found"}
    exercise = str(clip.get("exercise_id", "biceps-curl"))
    triplet = TRIPLETS.get(exercise)
    if triplet is None:
        return {"video": str(video_path), "error": f"unsupported_exercise:{exercise}"}

    pose_solutions = getattr(mp, "solutions", None)
    if pose_solutions is None or not hasattr(pose_solutions, "pose"):
        raise SystemExit("Installed mediapipe package does not expose mediapipe.solutions.pose")

    cap = cv2.VideoCapture(str(video_path))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    frames_processed = 0
    frames_with_pose = 0
    frames_valid_visibility = 0
    latencies_ms: list[float] = []
    angles: list[float] = []
    min_visibility = 1.0

    with pose_solutions.Pose(static_image_mode=False, model_complexity=0) as pose:
        while cap.isOpened() and frames_processed < max_frames:
            ok, frame = cap.read()
            if not ok:
                break
            frames_processed += 1
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            t0 = time.perf_counter()
            result = pose.process(rgb)
            latencies_ms.append((time.perf_counter() - t0) * 1000)
            landmarks = result.pose_landmarks.landmark if result.pose_landmarks else None
            if landmarks is None:
                continue
            frames_with_pose += 1
            height, width = frame.shape[:2]
            points: list[tuple[float, float]] = []
            vis_ok = True
            for idx in triplet:
                lm = landmarks[idx]
                vis = float(getattr(lm, "visibility", 0.0))
                min_visibility = min(min_visibility, vis)
                if vis < 0.5:
                    vis_ok = False
                points.append((lm.x * width, lm.y * height))
            if vis_ok:
                frames_valid_visibility += 1
                angle = joint_angle(points[0], points[1], points[2])
                if angle is not None:
                    angles.append(angle)
    cap.release()

    return {
        "video": str(video_path),
        "exercise_id": exercise,
        "label": clip.get("label", "local_clip"),
        "fps": fps,
        "expected_reps": clip.get("expected_reps"),
        "expected_seconds": clip.get("expected_seconds"),
        "frames_processed": frames_processed,
        "frames_with_pose": frames_with_pose,
        "frames_valid_visibility": frames_valid_visibility,
        "tracking_coverage": (frames_with_pose / frames_processed) if frames_processed else 0.0,
        "valid_visibility_coverage": (frames_valid_visibility / frames_processed)
        if frames_processed
        else 0.0,
        "inference_latency_ms": {
            "p50": round(percentile(latencies_ms, 50), 2),
            "p95": round(percentile(latencies_ms, 95), 2),
        },
        "angle_min_deg": round(min(angles), 2) if angles else None,
        "angle_max_deg": round(max(angles), 2) if angles else None,
        "angle_range_deg": round(max(angles) - min(angles), 2) if angles else None,
        "min_visibility": round(min_visibility, 3),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", help="Local path to a consented/licensed video")
    parser.add_argument("--exercise-id", default="biceps-curl")
    parser.add_argument("--manifest", help="JSON manifest with a clips[] array")
    parser.add_argument("--out", default="", help="Optional JSON report output path")
    parser.add_argument("--max-frames", type=int, default=300)
    args = parser.parse_args()

    clips: list[dict[str, Any]] = []
    if args.manifest:
        manifest = json.loads(Path(args.manifest).read_text())
        clips = list(manifest.get("clips", []))
    elif args.video:
        clips = [{"video": args.video, "exercise_id": args.exercise_id, "label": "local_clip"}]
    else:
        raise SystemExit("Provide --video or --manifest")

    results = [evaluate_clip(clip, args.max_frames) for clip in clips]
    report = {
        "kind": "python_local_video_pose_eval",
        "note": (
            "Local-only evaluation: no uploads. Measures tracking/latency/angle range. "
            "Annotated expected reps are echoed for external comparison with the TS motion "
            "engine; Python does not claim rep-count accuracy by itself."
        ),
        "clips": results,
    }
    text = json.dumps(report, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
