#!/usr/bin/env python3
"""Analyze shared synthetic landmark fixtures offline (no network, no uploads).

Computes joint-angle ranges for each fixture using source pixel dimensions and
compares them against the fixture's expected rep count metadata. This validates
fixture geometry and shared landmark conventions; it is not model accuracy.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

# Official MediaPipe Pose landmark indices.
LANDMARK = {
    "left_shoulder": 11,
    "right_shoulder": 12,
    "left_elbow": 13,
    "right_elbow": 14,
    "left_wrist": 15,
    "right_wrist": 16,
    "left_hip": 23,
    "right_hip": 24,
    "left_knee": 25,
    "right_knee": 26,
    "left_ankle": 27,
    "right_ankle": 28,
}

TRIPLETS = {
    "biceps-curl": [LANDMARK["right_shoulder"], LANDMARK["right_elbow"], LANDMARK["right_wrist"]],
    "bodyweight-squat": [LANDMARK["right_hip"], LANDMARK["right_knee"], LANDMARK["right_ankle"]],
    "push-up": [LANDMARK["right_shoulder"], LANDMARK["right_elbow"], LANDMARK["right_wrist"]],
    "lateral-raise": [LANDMARK["left_hip"], LANDMARK["left_shoulder"], LANDMARK["left_elbow"]],
    "plank": [LANDMARK["right_shoulder"], LANDMARK["right_hip"], LANDMARK["right_ankle"]],
}


def joint_angle(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> float | None:
    ux, uy = a[0] - b[0], a[1] - b[1]
    vx, vy = c[0] - b[0], c[1] - b[1]
    denom = math.hypot(ux, uy) * math.hypot(vx, vy)
    if not math.isfinite(denom) or denom < 1e-8:
        return None
    cos = max(-1.0, min(1.0, (ux * vx + uy * vy) / denom))
    return math.degrees(math.acos(cos))


def analyze(manifest_path: Path, fixtures_root: Path) -> dict[str, Any]:
    manifest = json.loads(manifest_path.read_text())
    results = []
    for entry in manifest["datasets"]:
        fixture = json.loads((fixtures_root / entry["file"]).read_text())
        exercise = entry["exercise_id"]
        triplet = TRIPLETS[exercise]
        angles = []
        visibility_min = 1.0
        for frame in fixture["frames"]:
            width = frame.get("width") or fixture["width"]
            height = frame.get("height") or fixture["height"]
            landmarks = frame["landmarks"]
            pts = []
            for idx in triplet:
                lm = landmarks[idx]
                visibility_min = min(visibility_min, float(lm.get("visibility", 1.0)))
                pts.append((lm["x"] * width, lm["y"] * height))
            angle = joint_angle(pts[0], pts[1], pts[2])
            if angle is not None:
                angles.append(angle)
        results.append(
            {
                "file": entry["file"],
                "exercise_id": exercise,
                "expected_reps": entry["expected_reps"],
                "frames": len(fixture["frames"]),
                "angle_min_deg": round(min(angles), 2) if angles else None,
                "angle_max_deg": round(max(angles), 2) if angles else None,
                "angle_range_deg": round(max(angles) - min(angles), 2) if angles else None,
                "min_visibility": round(visibility_min, 3),
                "label": entry.get("label", "synthetic"),
            }
        )
    return {
        "kind": "python_synthetic_fixture_geometry",
        "manifest": str(manifest_path),
        "note": "Synthetic landmarks only; not real-video/model accuracy.",
        "results": results,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", default="fixtures/manifest.json")
    parser.add_argument("--fixtures-root", default="fixtures")
    parser.add_argument("--out", default="")
    args = parser.parse_args()
    report = analyze(Path(args.manifest), Path(args.fixtures_root))
    text = json.dumps(report, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
