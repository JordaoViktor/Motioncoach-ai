"""Optional read-only MCP server for MotionCoach AI (Phase 3).

Tools:
- list_workouts: confirmed workout sessions/history summaries
- get_session: one confirmed session with its sets
- summarize_progress: aggregate confirmed progress over recent sessions

No write tools, no camera frames, no raw landmarks. The server talks to the
existing authenticated MotionCoach API; it never touches Notion/Google Sheets.
Configure:
  MOTIONCOACH_API_URL=http://127.0.0.1:8100
  MOTIONCOACH_API_TOKEN=<bearer token>   # required unless API is local demo mode
"""
from __future__ import annotations

import os
from collections import defaultdict
from typing import Any

import httpx
from mcp.server.fastmcp import FastMCP

API_URL = os.environ.get("MOTIONCOACH_API_URL", "http://127.0.0.1:8100").rstrip("/")
API_TOKEN = os.environ.get("MOTIONCOACH_API_TOKEN", "").strip()

mcp = FastMCP("motioncoach-readonly")


def _headers() -> dict[str, str]:
    headers = {"Accept": "application/json"}
    if API_TOKEN:
        headers["Authorization"] = f"Bearer {API_TOKEN}"
    return headers


async def _get(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        response = await client.get(f"{API_URL}{path}", headers=_headers(), params=params)
    if response.status_code >= 400:
        raise RuntimeError(f"MotionCoach API error {response.status_code}: {response.text[:200]}")
    return response.json()


def summarize_history(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Pure aggregation of history items (session + sets) for progress summaries."""
    workouts = 0
    total_sets = 0
    total_reps = 0
    total_hold_seconds = 0
    total_duration_ms = 0
    by_exercise: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"sets": 0, "confirmed_reps": 0, "confirmed_seconds": 0, "duration_ms": 0}
    )
    dates: list[str] = []
    for item in items:
        session = item.get("session") or {}
        sets = item.get("sets") or session.get("sets") or []
        if session.get("started_at"):
            dates.append(str(session["started_at"])[:10])
        workouts += 1
        for workout_set in sets:
            if workout_set.get("deleted_at"):
                continue
            total_sets += 1
            exercise_id = str(workout_set.get("exercise_id", "unknown"))
            confirmed = int(workout_set.get("confirmed_reps") or 0)
            duration = int(workout_set.get("duration_ms") or 0)
            total_duration_ms += duration
            entry = by_exercise[exercise_id]
            entry["sets"] += 1
            entry["duration_ms"] += duration
            if exercise_id == "plank":
                total_hold_seconds += confirmed
                entry["confirmed_seconds"] += confirmed
            else:
                total_reps += confirmed
                entry["confirmed_reps"] += confirmed
    return {
        "workouts": workouts,
        "total_sets": total_sets,
        "total_confirmed_reps": total_reps,
        "total_plank_seconds": total_hold_seconds,
        "total_duration_ms": total_duration_ms,
        "last_workout_date": max(dates) if dates else None,
        "by_exercise": dict(by_exercise),
        "note": "Confirmed aggregates only. No raw video, no landmarks, no medical claims.",
    }


@mcp.tool()
async def list_workouts(limit: int = 20, cursor: str | None = None) -> dict[str, Any]:
    """List confirmed workouts/sessions (read-only)."""
    params: dict[str, Any] = {"limit": max(1, min(100, limit))}
    if cursor:
        params["cursor"] = cursor
    data = await _get("/api/v1/history", params)
    items = data.get("items", [])
    return {
        "next_cursor": data.get("next_cursor"),
        "workouts": [
            {
                "session_id": item.get("session", {}).get("id"),
                "client_id": item.get("session", {}).get("client_id"),
                "plan_id": item.get("session", {}).get("plan_id"),
                "started_at": item.get("session", {}).get("started_at"),
                "ended_at": item.get("session", {}).get("ended_at"),
                "status": item.get("session", {}).get("status"),
                "sets_count": len(
                    [s for s in item.get("sets", []) if not s.get("deleted_at")]
                ),
            }
            for item in items
        ],
    }


@mcp.tool()
async def get_session(session_id: str) -> dict[str, Any]:
    """Get one confirmed session with its sets (read-only)."""
    data = await _get(f"/api/v1/sessions/{session_id}")
    sets = [
        {
            "client_set_id": s.get("client_set_id"),
            "exercise_id": s.get("exercise_id"),
            "set_index": s.get("set_index"),
            "target_reps": s.get("target_reps"),
            "detected_reps": s.get("detected_reps"),
            "confirmed_reps": s.get("confirmed_reps"),
            "source": s.get("source"),
            "load_kg": s.get("load_kg"),
            "load_basis": s.get("load_basis"),
            "duration_ms": s.get("duration_ms"),
            "rule_version": s.get("rule_version"),
            "created_at": s.get("created_at"),
        }
        for s in data.get("sets", [])
        if not s.get("deleted_at")
    ]
    return {
        "session_id": data.get("id"),
        "client_id": data.get("client_id"),
        "plan_id": data.get("plan_id"),
        "started_at": data.get("started_at"),
        "ended_at": data.get("ended_at"),
        "timezone": data.get("timezone"),
        "status": data.get("status"),
        "sets": sets,
    }


@mcp.tool()
async def summarize_progress(limit: int = 100) -> dict[str, Any]:
    """Summarize confirmed progress across recent workouts (read-only)."""
    data = await _get("/api/v1/history", {"limit": max(1, min(100, limit))})
    return summarize_history(data.get("items", []))


if __name__ == "__main__":
    mcp.run()
