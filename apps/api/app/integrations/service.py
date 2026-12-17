from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import ApiError
from app.domain.models import IntegrationOutbox, User, WorkoutSession
from app.domain.schemas import (
    IntegrationDispatchResponse,
    IntegrationPreviewResponse,
    IntegrationStatusResponse,
    WorkoutCompletedEvent,
)
from app.integrations.base import (
    IntegrationAdapter,
    IntegrationAuthError,
    IntegrationError,
    IntegrationTimeoutAfterSuccess,
    MappingMissingError,
    PartialFailureError,
    RateLimitError,
)


class IntegrationService:
    def __init__(
        self,
        db: AsyncSession,
        settings: Settings,
        adapter: IntegrationAdapter,
    ) -> None:
        self.db = db
        self.settings = settings
        self.adapter = adapter

    def status(self) -> IntegrationStatusResponse:
        enabled = self.settings.integrations_enabled
        approved = self.settings.integration_approved
        allowed = [self.settings.integration_destination or "mock"]
        if self.settings.integration_webhook_url:
            allowed.append("webhook")
        return IntegrationStatusResponse(
            enabled=enabled,
            approved=approved,
            destination=self.settings.integration_destination,
            dry_run_supported=True,
            mapping_approved=approved,
            live_writes_enabled=enabled and approved,
            allowed_destinations=allowed,
        )

    async def _verify_ownership(self, user: User, event: WorkoutCompletedEvent) -> WorkoutSession:
        try:
            workout_id = uuid.UUID(event.workout_id)
        except ValueError as exc:
            raise ApiError(
                "workout_not_found",
                "workout_id must reference an existing session client_id",
                status_code=404,
            ) from exc
        session_obj = await self.db.scalar(
            select(WorkoutSession).where(
                WorkoutSession.user_id == user.id,
                WorkoutSession.client_id == workout_id,
                WorkoutSession.deleted_at.is_(None),
            )
        )
        if session_obj is None:
            raise ApiError("workout_not_found", "Workout session not found for user", status_code=404)
        return session_obj

    async def preview(self, user: User, event: WorkoutCompletedEvent) -> IntegrationPreviewResponse:
        await self._verify_ownership(user, event)
        try:
            result = await self.adapter.preview(event)
        except MappingMissingError as exc:
            raise ApiError("mapping_missing", exc.message, status_code=422) from exc
        except IntegrationAuthError as exc:
            raise ApiError("integration_auth_failed", exc.message, status_code=502) from exc
        except IntegrationError as exc:
            raise ApiError(exc.code, exc.message, status_code=502) from exc
        return IntegrationPreviewResponse(
            dry_run=True,
            destination=self.settings.integration_destination or self.adapter.name,
            event_id=event.event_id,
            preview=result.preview,
            warnings=result.warnings,
            external_writes=0,
        )

    async def dispatch(
        self, user: User, event: WorkoutCompletedEvent, approved: bool
    ) -> IntegrationDispatchResponse:
        if not self.settings.integrations_enabled:
            raise ApiError(
                "integration_disabled",
                "Integrations are disabled by default; set INTEGRATIONS_ENABLED=true explicitly",
                status_code=409,
            )
        if not self.settings.integration_approved:
            raise ApiError(
                "approval_required",
                "Integration mapping and ownership must be explicitly approved",
                status_code=409,
            )
        if not approved:
            raise ApiError(
                "user_approval_required",
                "Explicit user approval is required before dispatching",
                status_code=409,
            )
        await self._verify_ownership(user, event)
        destination = self.settings.integration_destination or self.adapter.name
        outbox = await self.db.scalar(
            select(IntegrationOutbox).where(
                IntegrationOutbox.user_id == user.id,
                IntegrationOutbox.destination == destination,
                IntegrationOutbox.event_id == event.event_id,
            )
        )
        if outbox is not None and outbox.state == "dispatched":
            return IntegrationDispatchResponse(
                state=outbox.state,
                destination=destination,
                event_id=event.event_id,
                external_ref=outbox.external_ref,
                duplicate=True,
                outbox_id=outbox.id,
            )
        if outbox is None:
            outbox = IntegrationOutbox(
                user_id=user.id,
                destination=destination,
                event_id=event.event_id,
                state="pending",
                attempts=0,
                event_payload=event.model_dump(mode="json"),
            )
            self.db.add(outbox)
            await self.db.flush()
        elif outbox.state == "ambiguous":
            try:
                ref = await self.adapter.reconcile(event)
            except IntegrationError:
                ref = None
            if ref:
                outbox.state = "dispatched"
                outbox.external_ref = ref
                outbox.last_error = None
                outbox.updated_at = datetime.now(UTC)
                await self.db.commit()
                return IntegrationDispatchResponse(
                    state=outbox.state,
                    destination=destination,
                    event_id=event.event_id,
                    external_ref=ref,
                    duplicate=True,
                    outbox_id=outbox.id,
                )
            if outbox.attempts >= 3:
                raise ApiError(
                    "ambiguous_unresolved",
                    "Previous dispatch is ambiguous and reconciliation did not find it",
                    status_code=409,
                )

        outbox.attempts += 1
        outbox.updated_at = datetime.now(UTC)
        try:
            ref = await self.adapter.dispatch(event)
            outbox.state = "dispatched"
            outbox.external_ref = ref
            outbox.last_error = None
            await self.db.commit()
            return IntegrationDispatchResponse(
                state="dispatched",
                destination=destination,
                event_id=event.event_id,
                external_ref=ref,
                duplicate=False,
                outbox_id=outbox.id,
            )
        except IntegrationTimeoutAfterSuccess as exc:
            outbox.state = "ambiguous"
            outbox.last_error = exc.message
            await self.db.commit()
            return IntegrationDispatchResponse(
                state="ambiguous",
                destination=destination,
                event_id=event.event_id,
                external_ref=None,
                duplicate=False,
                outbox_id=outbox.id,
            )
        except RateLimitError as exc:
            outbox.state = "retry_scheduled"
            outbox.last_error = exc.message
            await self.db.commit()
            raise ApiError(
                "rate_limited",
                exc.message,
                status_code=429,
                headers={"Retry-After": str(exc.retry_after_seconds)},
            ) from exc
        except MappingMissingError as exc:
            outbox.state = "failed"
            outbox.last_error = exc.message
            await self.db.commit()
            raise ApiError("mapping_missing", exc.message, status_code=422) from exc
        except IntegrationAuthError as exc:
            outbox.state = "failed"
            outbox.last_error = exc.message
            await self.db.commit()
            raise ApiError("integration_auth_failed", exc.message, status_code=502) from exc
        except PartialFailureError as exc:
            outbox.state = "partially_failed"
            outbox.last_error = exc.message
            await self.db.commit()
            raise ApiError("partial_failure", exc.message, status_code=502) from exc
        except IntegrationError as exc:
            outbox.state = "failed"
            outbox.last_error = exc.message
            await self.db.commit()
            raise ApiError(exc.code, exc.message, status_code=502) from exc
