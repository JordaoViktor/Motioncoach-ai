from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from app.domain.schemas import WorkoutCompletedEvent


class IntegrationError(Exception):
    code = "integration_error"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class MappingMissingError(IntegrationError):
    code = "mapping_missing"


class IntegrationTimeoutAfterSuccess(IntegrationError):
    code = "timeout_after_success"

    def __init__(self, message: str, external_ref: str | None = None) -> None:
        super().__init__(message)
        self.external_ref = external_ref


class RateLimitError(IntegrationError):
    code = "rate_limited"

    def __init__(self, message: str, retry_after_seconds: int = 1) -> None:
        super().__init__(message)
        self.retry_after_seconds = retry_after_seconds


class IntegrationAuthError(IntegrationError):
    code = "integration_auth_failed"


class PartialFailureError(IntegrationError):
    code = "partial_failure"


@dataclass
class PreviewResult:
    preview: dict[str, Any]
    warnings: list[str] = field(default_factory=list)
    external_writes: int = 0


class IntegrationAdapter(Protocol):
    name: str

    async def fetch_plan(self, plan_code: str) -> dict[str, Any] | None: ...

    async def preview(self, event: WorkoutCompletedEvent) -> PreviewResult: ...

    async def dispatch(self, event: WorkoutCompletedEvent) -> str: ...

    async def reconcile(self, event: WorkoutCompletedEvent) -> str | None: ...
