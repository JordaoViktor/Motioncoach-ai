from __future__ import annotations

import json
from typing import Any, Literal

from app.domain.schemas import WorkoutCompletedEvent
from app.integrations.base import (
    IntegrationAuthError,
    IntegrationError,
    IntegrationTimeoutAfterSuccess,
    MappingMissingError,
    PartialFailureError,
    PreviewResult,
    RateLimitError,
)

DEFAULT_EXERCISE_MAPPING: dict[str, str] = {
    "biceps-curl": "Biceps Curl",
    "bodyweight-squat": "Bodyweight Squat",
    "push-up": "Push-Up",
    "lateral-raise": "Lateral Raise",
}


class MockIntegrationAdapter:
    """In-memory mock adapter for contract tests and dry-run previews. No network."""

    name = "mock"

    def __init__(
        self,
        *,
        mapping: dict[str, str] | None = None,
        credentials: str = "valid",
        mode: Literal[
            "ok",
            "timeout_after_success",
            "rate_limit",
            "partial_failure",
            "invalid_credentials",
        ] = "ok",
        retry_after_seconds: int = 2,
        store: dict[str, str] | None = None,
    ) -> None:
        self.mapping = dict(DEFAULT_EXERCISE_MAPPING if mapping is None else mapping)
        self.credentials = credentials
        self.mode = mode
        self.retry_after_seconds = retry_after_seconds
        self.store: dict[str, str] = store if store is not None else {}
        self.dispatch_calls = 0

    def _check_credentials(self) -> None:
        if self.mode == "invalid_credentials" or self.credentials != "valid":
            raise IntegrationAuthError("Invalid integration credentials")

    def _map_event(self, event: WorkoutCompletedEvent) -> dict[str, Any]:
        missing = [
            exercise.exercise_id for exercise in event.exercises if exercise.exercise_id not in self.mapping
        ]
        if missing:
            raise MappingMissingError(f"Missing mapping for exercise(s): {', '.join(sorted(set(missing)))}")
        rows = []
        for exercise in event.exercises:
            rows.append(
                {
                    "exercise_id": exercise.exercise_id,
                    "external_name": self.mapping[exercise.exercise_id],
                    "sets": [
                        {
                            "set_index": s.set_index,
                            "confirmed_reps": s.confirmed_reps,
                            "load_kg": s.load_kg,
                            "load_basis": s.load_basis,
                            "source": s.source,
                            "completed_at": s.completed_at.isoformat(),
                        }
                        for s in exercise.sets
                    ],
                }
            )
        return {
            "destination": self.name,
            "event_type": event.event_type,
            "schema_version": event.schema_version,
            "event_id": str(event.event_id),
            "workout_id": event.workout_id,
            "workout_date": event.workout_date.isoformat(),
            "timezone": event.timezone,
            "plan_code": event.plan_code,
            "started_at": event.started_at.isoformat(),
            "ended_at": event.ended_at.isoformat(),
            "rows": rows,
        }

    async def fetch_plan(self, plan_code: str) -> dict[str, Any] | None:
        return None

    async def preview(self, event: WorkoutCompletedEvent) -> PreviewResult:
        self._check_credentials()
        preview = self._map_event(event)
        return PreviewResult(
            preview=preview,
            warnings=["dry_run: no external writes performed"],
            external_writes=0,
        )

    async def dispatch(self, event: WorkoutCompletedEvent) -> str:
        self._check_credentials()
        if self.mode == "rate_limit":
            raise RateLimitError("Mock provider rate limited", self.retry_after_seconds)
        if self.mode == "partial_failure":
            raise PartialFailureError("Mock partial failure after mapping")
        self._map_event(event)  # validates mapping
        self.dispatch_calls += 1
        key = str(event.event_id)
        if key in self.store:
            return self.store[key]
        external_ref = f"mock-{event.event_id}"
        self.store[key] = external_ref
        if self.mode == "timeout_after_success":
            raise IntegrationTimeoutAfterSuccess("Mock timeout after external success", external_ref)
        return external_ref

    async def reconcile(self, event: WorkoutCompletedEvent) -> str | None:
        self._check_credentials()
        return self.store.get(str(event.event_id))


def canonical_event_json(event: WorkoutCompletedEvent) -> str:
    return json.dumps(event.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))


__all__ = ["MockIntegrationAdapter", "DEFAULT_EXERCISE_MAPPING", "IntegrationError"]
