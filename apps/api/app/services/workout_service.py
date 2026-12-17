from __future__ import annotations

import base64
import csv
import io
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.errors import ApiError
from app.domain.models import (
    ExerciseDefinition,
    PlanExercise,
    User,
    WorkoutPlan,
    WorkoutSession,
    WorkoutSet,
)
from app.domain.schemas import (
    ExerciseDefinitionRead,
    HistoryItem,
    HistoryResponse,
    PlanCreate,
    PlanExerciseRead,
    PlanRead,
    PlanUpdate,
    SessionCreate,
    SessionPatch,
    SessionRead,
    SetRead,
)
from app.services.sync_service import serialize_session, serialize_set


def _to_set_read(ws: WorkoutSet) -> SetRead:
    return SetRead.model_validate(ws)


def _to_session_read(ws: WorkoutSession, include_sets: bool = True) -> SessionRead:
    sets = []
    if include_sets:
        sets = [
            _to_set_read(s)
            for s in sorted(ws.sets, key=lambda x: (x.set_index, x.created_at))
            if s.deleted_at is None
        ]
    return SessionRead(
        id=ws.id,
        client_id=ws.client_id,
        plan_id=ws.plan_id,
        plan_snapshot=ws.plan_snapshot,
        started_at=ws.started_at,
        ended_at=ws.ended_at,
        timezone=ws.timezone,
        status=ws.status,
        revision=ws.revision,
        created_at=ws.created_at,
        updated_at=ws.updated_at,
        deleted_at=ws.deleted_at,
        sets=sets,
    )


def _to_plan_read(plan: WorkoutPlan) -> PlanRead:
    return PlanRead(
        id=plan.id,
        name=plan.name,
        code=plan.code,
        description=plan.description,
        is_demo=plan.is_demo,
        revision=plan.revision,
        exercises=[
            PlanExerciseRead(
                id=e.id,
                exercise_id=e.exercise_id,
                order=e.order_index,
                target_sets=e.target_sets,
                target_reps=e.target_reps,
                rest_seconds=e.rest_seconds,
                target_load_kg=float(e.target_load_kg) if e.target_load_kg is not None else None,
                load_basis=e.load_basis,
                notes=e.notes,
            )
            for e in sorted(plan.exercises, key=lambda x: x.order_index)
        ],
        created_at=plan.created_at,
        updated_at=plan.updated_at,
    )


def to_session_read(session_obj: WorkoutSession) -> SessionRead:
    return _to_session_read(session_obj)


def to_plan_read(plan: WorkoutPlan) -> PlanRead:
    return _to_plan_read(plan)


async def list_exercises(db: AsyncSession) -> list[ExerciseDefinitionRead]:
    rows = (await db.scalars(select(ExerciseDefinition).order_by(ExerciseDefinition.exercise_id))).all()
    return [ExerciseDefinitionRead.model_validate(r) for r in rows]


async def _load_plans(db: AsyncSession, user_id: uuid.UUID) -> list[WorkoutPlan]:
    result = await db.scalars(
        select(WorkoutPlan)
        .options(selectinload(WorkoutPlan.exercises))
        .where(WorkoutPlan.user_id == user_id)
        .order_by(WorkoutPlan.created_at)
    )
    return list(result)


async def _load_plan(db: AsyncSession, user_id: uuid.UUID, plan_id: uuid.UUID) -> WorkoutPlan:
    plan = await db.scalar(
        select(WorkoutPlan)
        .options(selectinload(WorkoutPlan.exercises))
        .where(WorkoutPlan.id == plan_id, WorkoutPlan.user_id == user_id)
    )
    if plan is None:
        raise ApiError("not_found", "Plan not found", status_code=404)
    return plan


async def list_plans(db: AsyncSession, user: User) -> list[PlanRead]:
    plans = await _load_plans(db, user.id)
    return [_to_plan_read(p) for p in plans]


def _build_exercises(items: list[Any]) -> list[PlanExercise]:
    ordered = sorted(items, key=lambda e: e.order)
    return [
        PlanExercise(
            exercise_id=e.exercise_id,
            order_index=index,
            target_sets=e.target_sets,
            target_reps=e.target_reps,
            rest_seconds=e.rest_seconds,
            target_load_kg=Decimal(str(e.target_load_kg)) if e.target_load_kg is not None else None,
            load_basis=e.load_basis,
            notes=e.notes,
        )
        for index, e in enumerate(ordered)
    ]


async def create_plan(db: AsyncSession, user: User, payload: PlanCreate) -> PlanRead:
    plan = WorkoutPlan(
        user_id=user.id,
        name=payload.name,
        code=payload.code,
        description=payload.description,
        is_demo=payload.is_demo,
        revision=0,
    )
    plan.exercises = _build_exercises(payload.exercises)
    db.add(plan)
    await db.commit()
    loaded = await _load_plan(db, user.id, plan.id)
    return _to_plan_read(loaded)


async def update_plan(db: AsyncSession, user: User, plan_id: uuid.UUID, payload: PlanUpdate) -> PlanRead:
    plan = await _load_plan(db, user.id, plan_id)
    if payload.revision is not None and payload.revision != plan.revision:
        raise ApiError(
            "revision_conflict",
            f"Plan revision {payload.revision} conflicts with current revision {plan.revision}",
            status_code=409,
            details=_to_plan_read(plan).model_dump(mode="json"),
        )
    if payload.name is not None:
        plan.name = payload.name
    if payload.code is not None:
        plan.code = payload.code
    if payload.description is not None:
        plan.description = payload.description
    if payload.is_demo is not None:
        plan.is_demo = payload.is_demo
    if payload.exercises is not None:
        plan.exercises = _build_exercises(payload.exercises)
    plan.revision += 1
    plan.updated_at = datetime.now(UTC)
    await db.commit()
    loaded = await _load_plan(db, user.id, plan_id)
    return _to_plan_read(loaded)


async def get_session_or_404(
    db: AsyncSession, user: User, identifier: str, *, include_deleted: bool = False
) -> WorkoutSession:
    try:
        uid = uuid.UUID(identifier)
    except ValueError as exc:
        raise ApiError("not_found", "Session not found", status_code=404) from exc

    base = select(WorkoutSession).options(selectinload(WorkoutSession.sets))
    filters = [WorkoutSession.user_id == user.id]
    if not include_deleted:
        filters.append(WorkoutSession.deleted_at.is_(None))
    found = await db.scalar(base.where(*filters, WorkoutSession.id == uid))
    if found is None:
        found = await db.scalar(base.where(*filters, WorkoutSession.client_id == uid))
    if found is None:
        raise ApiError("not_found", "Session not found", status_code=404)
    return found


async def create_session(db: AsyncSession, user: User, payload: SessionCreate) -> SessionRead:
    client_id = payload.client_id or uuid.uuid4()
    existing = await db.scalar(
        select(WorkoutSession).where(WorkoutSession.user_id == user.id, WorkoutSession.client_id == client_id)
    )
    if existing is not None:
        raise ApiError(
            "session_exists",
            "A session with this client_id already exists",
            status_code=409,
            details=serialize_session(existing),
        )
    session_obj = WorkoutSession(
        user_id=user.id,
        client_id=client_id,
        plan_id=payload.plan_id,
        plan_snapshot=payload.plan_snapshot,
        started_at=payload.started_at,
        ended_at=payload.ended_at,
        timezone=payload.timezone,
        status=payload.status,
        revision=0,
    )
    db.add(session_obj)
    await db.commit()
    loaded = await get_session_or_404(db, user, str(session_obj.id))
    return _to_session_read(loaded)


async def patch_session(db: AsyncSession, user: User, identifier: str, payload: SessionPatch) -> SessionRead:
    session_obj = await get_session_or_404(db, user, identifier)
    if payload.revision != session_obj.revision:
        raise ApiError(
            "revision_conflict",
            f"Session revision {payload.revision} conflicts with current revision {session_obj.revision}",
            status_code=409,
            details=serialize_session(session_obj),
        )
    if payload.plan_id is not None:
        session_obj.plan_id = payload.plan_id
    if payload.plan_snapshot is not None:
        session_obj.plan_snapshot = payload.plan_snapshot
    if payload.started_at is not None:
        session_obj.started_at = payload.started_at
    if payload.ended_at is not None:
        session_obj.ended_at = payload.ended_at
    if payload.timezone is not None:
        session_obj.timezone = payload.timezone
    if payload.status is not None:
        session_obj.status = payload.status
    if session_obj.ended_at is not None and session_obj.ended_at < session_obj.started_at:
        raise ApiError("validation_error", "ended_at must be >= started_at", status_code=422)
    session_obj.revision += 1
    session_obj.updated_at = datetime.now(UTC)
    await db.commit()
    loaded = await get_session_or_404(db, user, str(session_obj.id))
    return _to_session_read(loaded)


async def delete_session(db: AsyncSession, user: User, identifier: str) -> None:
    session_obj = await get_session_or_404(db, user, identifier)
    now = datetime.now(UTC)
    session_obj.deleted_at = now
    session_obj.status = "abandoned"
    session_obj.revision += 1
    session_obj.updated_at = now
    await db.execute(
        update(WorkoutSet)
        .where(WorkoutSet.session_id == session_obj.id, WorkoutSet.deleted_at.is_(None))
        .values(deleted_at=now, updated_at=now)
    )
    await db.commit()


def _encode_cursor(offset: int) -> str:
    return base64.urlsafe_b64encode(f"offset:{offset}".encode()).decode().rstrip("=")


def _decode_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        decoded = base64.urlsafe_b64decode(padded.encode()).decode()
        if not decoded.startswith("offset:"):
            raise ValueError
        return max(0, int(decoded.split(":", 1)[1]))
    except Exception as exc:
        raise ApiError("invalid_cursor", "Invalid pagination cursor", status_code=422) from exc


async def get_history(db: AsyncSession, user: User, cursor: str | None = None, limit: int = 20) -> HistoryResponse:
    offset = _decode_cursor(cursor)
    limit = max(1, min(100, limit))
    rows = (
        await db.scalars(
            select(WorkoutSession)
            .options(selectinload(WorkoutSession.sets))
            .where(
                WorkoutSession.user_id == user.id,
                WorkoutSession.deleted_at.is_(None),
            )
            .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
            .offset(offset)
            .limit(limit + 1)
        )
    ).all()
    has_more = len(rows) > limit
    selected = rows[:limit]
    items = [HistoryItem(session=_to_session_read(s), sets=_to_session_read(s).sets) for s in selected]
    next_cursor = _encode_cursor(offset + limit) if has_more else None
    return HistoryResponse(items=items, next_cursor=next_cursor)


def _sanitize_csv_cell(value: object) -> object:
    if value is None:
        return ""
    text = str(value)
    if text[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return value


async def build_export_json(db: AsyncSession, user: User) -> dict[str, Any]:
    plans = await _load_plans(db, user.id)
    sessions = (
        await db.scalars(
            select(WorkoutSession)
            .options(selectinload(WorkoutSession.sets))
            .where(
                WorkoutSession.user_id == user.id,
                WorkoutSession.deleted_at.is_(None),
            )
            .order_by(WorkoutSession.started_at.desc())
        )
    ).all()
    return {
        "exported_at": datetime.now(UTC).isoformat(),
        "user": {"slug": user.slug},
        "plans": [_to_plan_read(p).model_dump(mode="json") for p in plans],
        "sessions": [
            {
                **_to_session_read(s).model_dump(mode="json"),
                "sets": [
                    _to_set_read(ws).model_dump(mode="json")
                    for ws in sorted(s.sets, key=lambda x: (x.set_index, x.created_at))
                    if ws.deleted_at is None
                ],
            }
            for s in sessions
        ],
    }


def build_export_csv(db_sessions: list[WorkoutSession]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, quoting=csv.QUOTE_ALL)
    headers = [
        "session_client_id",
        "workout_date",
        "timezone",
        "session_status",
        "exercise_id",
        "set_index",
        "target_reps",
        "detected_reps",
        "confirmed_reps",
        "source",
        "load_kg",
        "load_basis",
        "duration_ms",
        "rule_version",
        "notes",
        "created_at",
    ]
    writer.writerow(headers)
    for session_obj in db_sessions:
        for ws in sorted(session_obj.sets, key=lambda x: (x.set_index, x.created_at)):
            if ws.deleted_at is not None:
                continue
            row: list[object] = [
                str(session_obj.client_id),
                session_obj.started_at.date().isoformat(),
                session_obj.timezone,
                session_obj.status,
                ws.exercise_id,
                ws.set_index,
                ws.target_reps if ws.target_reps is not None else "",
                ws.detected_reps if ws.detected_reps is not None else "",
                ws.confirmed_reps,
                ws.source,
                float(ws.load_kg) if ws.load_kg is not None else "",
                ws.load_basis or "",
                ws.duration_ms,
                ws.rule_version,
                ws.notes or "",
                ws.created_at.isoformat() if ws.created_at else "",
            ]
            writer.writerow([_sanitize_csv_cell(cell) for cell in row])
    return buffer.getvalue()


async def export_sessions_with_sets(db: AsyncSession, user: User) -> list[WorkoutSession]:
    return list(
        (
            await db.scalars(
                select(WorkoutSession)
                .options(selectinload(WorkoutSession.sets))
                .where(
                    WorkoutSession.user_id == user.id,
                    WorkoutSession.deleted_at.is_(None),
                )
                .order_by(WorkoutSession.started_at.desc())
            )
        ).all()
    )


__all__ = [
    "list_exercises",
    "list_plans",
    "create_plan",
    "update_plan",
    "get_session_or_404",
    "create_session",
    "patch_session",
    "delete_session",
    "get_history",
    "build_export_json",
    "build_export_csv",
    "export_sessions_with_sets",
    "serialize_session",
    "serialize_set",
    "or_",
]
