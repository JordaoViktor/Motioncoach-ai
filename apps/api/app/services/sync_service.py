from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ServiceError
from app.domain.models import (
    SyncOperationRecord,
    User,
    WorkoutSession,
    WorkoutSet,
)
from app.domain.schemas import (
    ConfirmedSetPayload,
    SessionDeleteOperation,
    SessionDeletePayload,
    SessionUpsertOperation,
    SessionUpsertPayload,
    SetRead,
    SetUpsertOperation,
    SyncOperationError,
    SyncOperationResult,
    SyncRequest,
    SyncResponse,
)


def serialize_set(ws: WorkoutSet) -> dict[str, Any]:
    return {
        "id": str(ws.id),
        "client_set_id": str(ws.client_set_id),
        "session_id": str(ws.session_id),
        "exercise_id": ws.exercise_id,
        "set_index": ws.set_index,
        "target_reps": ws.target_reps,
        "detected_reps": ws.detected_reps,
        "confirmed_reps": ws.confirmed_reps,
        "source": ws.source,
        "load_kg": float(ws.load_kg) if ws.load_kg is not None else None,
        "load_basis": ws.load_basis,
        "duration_ms": ws.duration_ms,
        "quality_summary": ws.quality_summary,
        "model_version": ws.model_version,
        "rule_version": ws.rule_version,
        "revision": ws.revision,
        "notes": ws.notes,
        "rpe": float(ws.rpe) if ws.rpe is not None else None,
        "created_at": ws.created_at.isoformat() if ws.created_at else None,
        "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
        "deleted_at": ws.deleted_at.isoformat() if ws.deleted_at else None,
    }


def serialize_session(ws: WorkoutSession) -> dict[str, Any]:
    return {
        "id": str(ws.id),
        "client_id": str(ws.client_id),
        "plan_id": ws.plan_id,
        "plan_snapshot": ws.plan_snapshot,
        "started_at": ws.started_at.isoformat(),
        "ended_at": ws.ended_at.isoformat() if ws.ended_at else None,
        "timezone": ws.timezone,
        "status": ws.status,
        "revision": ws.revision,
        "created_at": ws.created_at.isoformat() if ws.created_at else None,
        "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
        "deleted_at": ws.deleted_at.isoformat() if ws.deleted_at else None,
    }


def operation_hash(operation_type: str, payload: dict[str, Any]) -> str:
    canonical = json.dumps(
        {"type": operation_type, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _find_session(db: AsyncSession, user_id: uuid.UUID, client_id: uuid.UUID) -> WorkoutSession | None:
    return cast(
        WorkoutSession | None,
        await db.scalar(
            select(WorkoutSession).where(
                WorkoutSession.user_id == user_id,
                WorkoutSession.client_id == client_id,
            )
        ),
    )


async def _find_set(db: AsyncSession, user_id: uuid.UUID, client_set_id: uuid.UUID) -> WorkoutSet | None:
    return cast(
        WorkoutSet | None,
        await db.scalar(
            select(WorkoutSet).where(
                WorkoutSet.user_id == user_id,
                WorkoutSet.client_set_id == client_set_id,
            )
        ),
    )


def _conflict(op_id: uuid.UUID, code: str, message: str, current: dict[str, Any] | None) -> SyncOperationResult:
    return SyncOperationResult(
        operation_id=op_id,
        status="conflict",
        error=SyncOperationError(code=code, message=message, current=current),
    )


async def apply_set_upsert(
    db: AsyncSession,
    user: User,
    payload: ConfirmedSetPayload,
    *,
    explicit_session: WorkoutSession | None = None,
) -> tuple[SyncOperationResult, WorkoutSet | None]:
    session_obj = explicit_session
    if payload.session_client_id is not None:
        found = await _find_session(db, user.id, payload.session_client_id)
        if found is None:
            raise ServiceError("session_not_found", "Session not found", transient=True)
        if explicit_session is not None and found.id != explicit_session.id:
            raise ServiceError("session_mismatch", "Session path does not match payload")
        session_obj = found
    if session_obj is None:
        raise ServiceError(
            "session_required",
            "session_client_id or session path is required for set.upsert",
        )
    if session_obj.deleted_at is not None:
        raise ServiceError("session_deleted", "Session was deleted")

    existing = await _find_set(db, user.id, payload.client_set_id)
    quality = payload.quality_summary.model_dump(mode="json") if payload.quality_summary is not None else None
    load_kg = Decimal(str(payload.load_kg)) if payload.load_kg is not None else None
    rpe = Decimal(str(payload.rpe)) if payload.rpe is not None else None

    if existing is None:
        ws = WorkoutSet(
            user_id=user.id,
            session_id=session_obj.id,
            client_set_id=payload.client_set_id,
            exercise_id=payload.exercise_id,
            set_index=payload.set_index,
            target_reps=payload.target_reps,
            detected_reps=payload.detected_reps,
            confirmed_reps=payload.confirmed_reps,
            source=payload.source,
            load_kg=load_kg,
            load_basis=payload.load_basis,
            duration_ms=payload.duration_ms,
            quality_summary=quality,
            model_version=payload.model_version,
            rule_version=payload.rule_version,
            revision=payload.revision,
            notes=payload.notes,
            rpe=rpe,
        )
        db.add(ws)
        await db.flush()
        await db.refresh(ws)
        return (
            SyncOperationResult(
                operation_id=payload.operation_id,
                status="applied",
                data=serialize_set(ws),
            ),
            ws,
        )

    if existing.session_id != session_obj.id:
        return (
            _conflict(
                payload.operation_id,
                "set_session_mismatch",
                "client_set_id already belongs to another session",
                serialize_set(existing),
            ),
            existing,
        )

    if payload.revision > existing.revision:
        existing.exercise_id = payload.exercise_id
        existing.set_index = payload.set_index
        existing.target_reps = payload.target_reps
        existing.detected_reps = payload.detected_reps
        existing.confirmed_reps = payload.confirmed_reps
        existing.source = payload.source
        existing.load_kg = load_kg
        existing.load_basis = payload.load_basis
        existing.duration_ms = payload.duration_ms
        existing.quality_summary = quality
        existing.model_version = payload.model_version
        existing.rule_version = payload.rule_version
        existing.revision = payload.revision
        existing.notes = payload.notes
        existing.rpe = rpe
        existing.updated_at = datetime.now(UTC)
        await db.flush()
        await db.refresh(existing)
        return (
            SyncOperationResult(
                operation_id=payload.operation_id,
                status="applied",
                data=serialize_set(existing),
            ),
            existing,
        )

    return (
        _conflict(
            payload.operation_id,
            "revision_conflict",
            f"Set revision {payload.revision} conflicts with current revision {existing.revision}",
            serialize_set(existing),
        ),
        existing,
    )


async def apply_session_upsert(db: AsyncSession, user: User, payload: SessionUpsertPayload) -> SyncOperationResult:
    existing = await _find_session(db, user.id, payload.client_id)
    if existing is None:
        session_obj = WorkoutSession(
            user_id=user.id,
            client_id=payload.client_id,
            plan_id=payload.plan_id,
            plan_snapshot=payload.plan_snapshot,
            started_at=payload.started_at,
            ended_at=payload.ended_at,
            timezone=payload.timezone,
            status=payload.status,
            revision=payload.revision,
        )
        db.add(session_obj)
        await db.flush()
        await db.refresh(session_obj)
        return SyncOperationResult(
            operation_id=uuid.UUID(int=0),  # replaced by caller wrapper
            status="applied",
            data=serialize_session(session_obj),
        )

    if existing.deleted_at is not None:
        return _conflict(
            uuid.UUID(int=0),
            "session_deleted",
            "Session was deleted and cannot be updated",
            serialize_session(existing),
        )

    if payload.revision <= existing.revision:
        return _conflict(
            uuid.UUID(int=0),
            "revision_conflict",
            f"Session revision {payload.revision} conflicts with current revision {existing.revision}",
            serialize_session(existing),
        )

    existing.plan_id = payload.plan_id
    existing.plan_snapshot = payload.plan_snapshot
    existing.started_at = payload.started_at
    existing.ended_at = payload.ended_at
    existing.timezone = payload.timezone
    existing.status = payload.status
    existing.revision = payload.revision
    existing.updated_at = datetime.now(UTC)
    await db.flush()
    await db.refresh(existing)
    return SyncOperationResult(
        operation_id=uuid.UUID(int=0),
        status="applied",
        data=serialize_session(existing),
    )


async def apply_session_delete(
    db: AsyncSession, user: User, payload: SessionDeletePayload, op_id: uuid.UUID
) -> SyncOperationResult:
    existing = await _find_session(db, user.id, payload.client_id)
    if existing is None:
        return SyncOperationResult(
            operation_id=op_id,
            status="applied",
            data={"client_id": str(payload.client_id), "deleted": True},
        )
    if existing.deleted_at is not None:
        return SyncOperationResult(
            operation_id=op_id,
            status="applied",
            data={"client_id": str(payload.client_id), "deleted": True, "already": True},
        )
    if payload.revision <= existing.revision:
        return _conflict(
            op_id,
            "revision_conflict",
            f"Delete revision {payload.revision} conflicts with current revision {existing.revision}",
            serialize_session(existing),
        )
    now = datetime.now(UTC)
    existing.deleted_at = now
    existing.status = "abandoned"
    existing.revision = payload.revision
    existing.updated_at = now
    await db.execute(
        update(WorkoutSet)
        .where(WorkoutSet.session_id == existing.id, WorkoutSet.deleted_at.is_(None))
        .values(deleted_at=now, updated_at=now)
    )
    await db.flush()
    return SyncOperationResult(
        operation_id=op_id,
        status="applied",
        data={"client_id": str(payload.client_id), "deleted": True},
    )


async def process_sync_batch(db: AsyncSession, user: User, request: SyncRequest) -> SyncResponse:
    results: list[SyncOperationResult] = []
    for op in request.operations:
        payload_dict = op.payload.model_dump(mode="json")
        op_hash = operation_hash(op.type, payload_dict)
        existing_record = await db.scalar(
            select(SyncOperationRecord).where(
                SyncOperationRecord.user_id == user.id,
                SyncOperationRecord.operation_id == op.operation_id,
            )
        )
        if existing_record is not None:
            if existing_record.request_hash != op_hash:
                results.append(
                    SyncOperationResult(
                        operation_id=op.operation_id,
                        status="conflict",
                        error=SyncOperationError(
                            code="idempotency_conflict",
                            message="operation_id reused with a different payload",
                        ),
                    )
                )
            else:
                stored = dict(existing_record.response or {})
                stored["operation_id"] = str(op.operation_id)
                previous = SyncOperationResult.model_validate(stored)
                if previous.status == "applied":
                    previous = previous.model_copy(update={"status": "duplicate"})
                results.append(previous)
            continue

        try:
            async with db.begin_nested():
                if isinstance(op, SetUpsertOperation):
                    result, _ = await apply_set_upsert(db, user, op.payload)
                elif isinstance(op, SessionUpsertOperation):
                    result = await apply_session_upsert(db, user, op.payload)
                    result = result.model_copy(update={"operation_id": op.operation_id})
                elif isinstance(op, SessionDeleteOperation):
                    result = await apply_session_delete(db, user, op.payload, op.operation_id)
                else:  # pragma: no cover - discriminated union guards this
                    raise ServiceError("unsupported_operation", "Unsupported operation")

                if result.status in ("applied", "conflict"):
                    db.add(
                        SyncOperationRecord(
                            user_id=user.id,
                            operation_id=op.operation_id,
                            operation_type=op.type,
                            request_hash=op_hash,
                            status="done" if result.status == "applied" else "conflict",
                            response=result.model_dump(mode="json"),
                        )
                    )
                    await db.flush()
            results.append(result)
        except ServiceError as exc:
            # Transient/domain errors are not cached so retries can succeed later.
            results.append(
                SyncOperationResult(
                    operation_id=op.operation_id,
                    status="error",
                    error=SyncOperationError(code=exc.code, message=exc.message),
                )
            )
    return SyncResponse(results=results)


async def apply_set_via_single_operation(
    db: AsyncSession,
    user: User,
    session_obj: WorkoutSession,
    payload: ConfirmedSetPayload,
) -> SyncOperationResult:
    operation = SetUpsertOperation(operation_id=payload.operation_id, payload=payload)
    response = await process_sync_batch(
        db,
        user,
        SyncRequest(operations=[operation]),
    )
    result = response.results[0]
    if result.status == "error":
        code = result.error.code if result.error else "sync_error"
        raise ServiceError(code, result.error.message if result.error else code)
    _ = session_obj
    return result


__all__ = [
    "apply_set_upsert",
    "apply_session_upsert",
    "apply_session_delete",
    "process_sync_batch",
    "apply_set_via_single_operation",
    "serialize_set",
    "serialize_session",
    "SetRead",
]
