from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any


def make_session_payload(**overrides: Any) -> dict[str, Any]:
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "client_id": str(uuid.uuid4()),
        "plan_id": "demo-plan-a",
        "plan_snapshot": {
            "id": "demo-plan-a",
            "name": "Treino A — DEMO",
            "code": "A",
            "isDemo": True,
            "exercises": [
                {
                    "id": "ex-1",
                    "exerciseId": "biceps-curl",
                    "plannedSets": 3,
                    "plannedReps": 12,
                    "restSeconds": 60,
                    "targetLoadKg": None,
                    "loadBasis": "per_dumbbell",
                    "order": 0,
                }
            ],
        },
        "started_at": now.isoformat(),
        "ended_at": None,
        "timezone": "America/Sao_Paulo",
        "status": "draft",
    }
    payload.update(overrides)
    return payload


def make_set_payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "operation_id": str(uuid.uuid4()),
        "client_set_id": str(uuid.uuid4()),
        "exercise_id": "biceps-curl",
        "set_index": 0,
        "target_reps": 12,
        "detected_reps": 11,
        "confirmed_reps": 12,
        "source": "camera_corrected",
        "load_kg": 10,
        "load_basis": "per_dumbbell",
        "duration_ms": 34000,
        "model_version": "pose_landmarker_lite-float16-1",
        "rule_version": "curl-v1",
        "revision": 0,
    }
    payload.update(overrides)
    return payload


def make_event(workout_id: str, **overrides: Any) -> dict[str, Any]:
    started = datetime(2026, 1, 15, 18, 0, tzinfo=UTC)
    ended = started + timedelta(minutes=30)
    completed = ended - timedelta(minutes=2)
    payload: dict[str, Any] = {
        "event_type": "WorkoutCompleted",
        "schema_version": "1",
        "event_id": str(uuid.uuid4()),
        "workout_date": "2026-01-15",
        "timezone": "America/Sao_Paulo",
        "workout_id": workout_id,
        "plan_code": "A",
        "exercises": [
            {
                "exercise_id": "biceps-curl",
                "sets": [
                    {
                        "set_index": 0,
                        "confirmed_reps": 12,
                        "load_kg": 10,
                        "load_basis": "per_dumbbell",
                        "source": "camera_corrected",
                        "completed_at": completed.isoformat(),
                    }
                ],
            }
        ],
        "started_at": started.isoformat(),
        "ended_at": ended.isoformat(),
    }
    payload.update(overrides)
    return payload
