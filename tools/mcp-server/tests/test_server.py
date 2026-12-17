from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from server import summarize_history  # noqa: E402


def test_summarize_history_separates_plank_and_reps() -> None:
    items = [
        {
            "session": {"started_at": "2026-12-16T12:00:00+00:00"},
            "sets": [
                {
                    "exercise_id": "biceps-curl",
                    "confirmed_reps": 12,
                    "duration_ms": 30_000,
                    "deleted_at": None,
                },
                {
                    "exercise_id": "plank",
                    "confirmed_reps": 45,
                    "duration_ms": 45_000,
                    "deleted_at": None,
                },
                {
                    "exercise_id": "push-up",
                    "confirmed_reps": 99,
                    "deleted_at": "2026-12-16T13:00:00+00:00",
                },
            ],
        },
        {
            "session": {"started_at": "2026-12-17T12:00:00+00:00"},
            "sets": [
                {
                    "exercise_id": "biceps-curl",
                    "confirmed_reps": 8,
                    "duration_ms": 20_000,
                    "deleted_at": None,
                }
            ],
        },
    ]
    summary = summarize_history(items)
    assert summary["workouts"] == 2
    assert summary["total_sets"] == 3
    assert summary["total_confirmed_reps"] == 20
    assert summary["total_plank_seconds"] == 45
    assert summary["total_duration_ms"] == 95_000
    assert summary["last_workout_date"] == "2026-12-17"
    assert summary["by_exercise"]["biceps-curl"]["confirmed_reps"] == 20
    assert summary["by_exercise"]["plank"]["confirmed_seconds"] == 45
    assert "push-up" not in summary["by_exercise"]


def test_read_only_surface_has_no_write_tools() -> None:
    import inspect

    import server

    source = inspect.getsource(server)
    assert "@mcp.tool()" in source
    tool_names = []
    for line in source.splitlines():
        stripped = line.strip()
        if stripped.startswith("async def ") and not stripped.startswith("async def _"):
            tool_names.append(stripped.split()[2].split("(")[0])
    assert set(tool_names) == {"list_workouts", "get_session", "summarize_progress"}
