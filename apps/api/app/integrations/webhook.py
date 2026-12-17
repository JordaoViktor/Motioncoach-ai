from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

import httpx

from app.domain.schemas import WorkoutCompletedEvent
from app.integrations.base import (
    IntegrationAuthError,
    IntegrationTimeoutAfterSuccess,
    MappingMissingError,
    PreviewResult,
    RateLimitError,
)


class WebhookIntegrationAdapter:
    """Generic signed webhook adapter. Destination must be allowlisted HTTPS."""

    name = "webhook"

    def __init__(
        self,
        *,
        url: str,
        secret: str,
        allowlist_hosts: set[str],
        mapping: dict[str, str] | None = None,
        timeout_seconds: float = 8.0,
    ) -> None:
        if not url.startswith("https://"):
            raise ValueError("Webhook destination must use HTTPS")
        host = httpx.URL(url).host
        if host not in allowlist_hosts:
            raise ValueError("Webhook destination host is not in allowlist")
        if not secret:
            raise ValueError("Webhook signing secret is required")
        self.url = url
        self.secret = secret
        self.mapping = mapping or {}
        self.timeout_seconds = timeout_seconds

    def _check_mapping(self, event: WorkoutCompletedEvent) -> None:
        missing = [e.exercise_id for e in event.exercises if e.exercise_id not in self.mapping]
        if missing:
            raise MappingMissingError(f"Missing mapping for exercise(s): {', '.join(sorted(set(missing)))}")

    def _sign(self, body: bytes) -> str:
        digest = hmac.new(self.secret.encode(), body, hashlib.sha256).hexdigest()
        return f"sha256={digest}"

    async def fetch_plan(self, plan_code: str) -> dict[str, Any] | None:
        return None

    async def preview(self, event: WorkoutCompletedEvent) -> PreviewResult:
        self._check_mapping(event)
        return PreviewResult(
            preview={
                "destination": self.name,
                "url_host": httpx.URL(self.url).host,
                "event_id": str(event.event_id),
                "workout_date": event.workout_date.isoformat(),
                "rows": [
                    {"exercise_id": e.exercise_id, "external_name": self.mapping[e.exercise_id]}
                    for e in event.exercises
                ],
            },
            warnings=["dry_run: no external writes performed"],
            external_writes=0,
        )

    async def dispatch(self, event: WorkoutCompletedEvent) -> str:
        self._check_mapping(event)
        body = json.dumps(event.model_dump(mode="json"), sort_keys=True).encode()
        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": str(event.event_id),
            "X-MotionCoach-Signature": self._sign(body),
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                response = await client.post(self.url, content=body, headers=headers)
        except httpx.TimeoutException as exc:
            raise IntegrationTimeoutAfterSuccess("Webhook request timed out") from exc
        if response.status_code in (401, 403):
            raise IntegrationAuthError("Webhook authentication rejected")
        if response.status_code == 429:
            retry_after = int(response.headers.get("Retry-After", "60"))
            raise RateLimitError("Webhook rate limited", retry_after)
        if response.status_code >= 400:
            raise RuntimeError(f"Webhook failed with HTTP {response.status_code}")
        try:
            data = response.json()
            return str(data.get("id") or data.get("external_ref") or event.event_id)
        except ValueError:
            return str(event.event_id)

    async def reconcile(self, event: WorkoutCompletedEvent) -> str | None:
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                response = await client.get(f"{self.url}/{event.event_id}")
        except httpx.HTTPError:
            return None
        if response.status_code == 404:
            return None
        if response.status_code >= 400:
            return None
        try:
            data = response.json()
            ref = data.get("id") or data.get("external_ref")
            return str(ref) if ref else None
        except ValueError:
            return None
