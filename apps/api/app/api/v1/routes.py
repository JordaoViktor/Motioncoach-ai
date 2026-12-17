from __future__ import annotations

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.errors import ApiError
from app.core.security import get_current_user
from app.domain.models import User
from app.domain.schemas import (
    ConfirmedSetPayload,
    ExerciseDefinitionRead,
    HistoryResponse,
    IntegrationDispatchRequest,
    IntegrationDispatchResponse,
    IntegrationPreviewRequest,
    IntegrationPreviewResponse,
    IntegrationStatusResponse,
    PlanCreate,
    PlanRead,
    PlanUpdate,
    SessionCreate,
    SessionPatch,
    SessionRead,
    SetRead,
    SyncRequest,
    SyncResponse,
)
from app.integrations.base import IntegrationAdapter
from app.integrations.service import IntegrationService
from app.services import workout_service
from app.services.sync_service import process_sync_batch

router = APIRouter(prefix="/api/v1")

DbDep = Annotated[AsyncSession, Depends(get_db)]
UserDep = Annotated[User, Depends(get_current_user)]


def get_integration_service(request: Request, db: DbDep) -> IntegrationService:
    settings = request.app.state.settings
    adapter: IntegrationAdapter = request.app.state.integration_adapter
    return IntegrationService(db, settings, adapter)


IntegrationServiceDep = Annotated[IntegrationService, Depends(get_integration_service)]


@router.get("/exercises", response_model=list[ExerciseDefinitionRead])
async def get_exercises(db: DbDep, user: UserDep) -> list[ExerciseDefinitionRead]:
    return await workout_service.list_exercises(db)


@router.get("/plans", response_model=list[PlanRead])
async def get_plans(db: DbDep, user: UserDep) -> list[PlanRead]:
    return await workout_service.list_plans(db, user)


@router.post("/plans", response_model=PlanRead, status_code=status.HTTP_201_CREATED)
async def post_plan(payload: PlanCreate, db: DbDep, user: UserDep) -> PlanRead:
    return await workout_service.create_plan(db, user, payload)


@router.patch("/plans/{plan_id}", response_model=PlanRead)
async def patch_plan(plan_id: uuid.UUID, payload: PlanUpdate, db: DbDep, user: UserDep) -> PlanRead:
    return await workout_service.update_plan(db, user, plan_id, payload)


@router.get("/sessions", response_model=list[SessionRead])
async def get_sessions(db: DbDep, user: UserDep) -> list[SessionRead]:
    history = await workout_service.get_history(db, user, limit=100)
    return [item.session for item in history.items]


@router.post("/sessions", response_model=SessionRead, status_code=status.HTTP_201_CREATED)
async def post_session(payload: SessionCreate, db: DbDep, user: UserDep) -> SessionRead:
    return await workout_service.create_session(db, user, payload)


@router.get("/sessions/{session_id}", response_model=SessionRead)
async def get_session(session_id: str, db: DbDep, user: UserDep) -> SessionRead:
    session_obj = await workout_service.get_session_or_404(db, user, session_id)
    return workout_service.to_session_read(session_obj)


@router.patch("/sessions/{session_id}", response_model=SessionRead)
async def patch_session(session_id: str, payload: SessionPatch, db: DbDep, user: UserDep) -> SessionRead:
    return await workout_service.patch_session(db, user, session_id, payload)


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(session_id: str, db: DbDep, user: UserDep) -> Response:
    await workout_service.delete_session(db, user, session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/sessions/{session_id}/sets/{client_set_id}", response_model=SetRead)
async def put_session_set(
    session_id: str,
    client_set_id: uuid.UUID,
    payload: ConfirmedSetPayload,
    db: DbDep,
    user: UserDep,
) -> SetRead:
    session_obj = await workout_service.get_session_or_404(db, user, session_id)
    if payload.client_set_id != client_set_id:
        raise ApiError(
            "client_set_id_mismatch",
            "client_set_id in path and body must match",
            status_code=422,
        )
    if payload.session_client_id is not None and payload.session_client_id != session_obj.client_id:
        raise ApiError(
            "session_mismatch",
            "session_client_id does not match session path",
            status_code=422,
        )
    fixed_payload = payload.model_copy(update={"session_client_id": session_obj.client_id})
    from app.services.sync_service import apply_set_via_single_operation

    try:
        result = await apply_set_via_single_operation(db, user, session_obj, fixed_payload)
    except Exception as exc:
        from app.core.errors import ServiceError

        if isinstance(exc, ServiceError):
            await db.rollback()
            raise ApiError(
                exc.code,
                exc.message,
                status_code=404 if exc.code in ("session_not_found", "session_deleted") else 400,
            ) from exc
        raise
    if result.status == "conflict":
        await db.commit()
        error = result.error
        raise ApiError(
            error.code if error else "conflict",
            error.message if error else "Revision conflict",
            status_code=409,
            details=error.current if error else None,
        )
    if result.status == "error":
        error = result.error
        await db.rollback()
        raise ApiError(
            error.code if error else "sync_error",
            error.message if error else "Sync error",
            status_code=400,
        )
    await db.commit()
    if not result.data:
        raise ApiError("unexpected_response", "Missing set data in result", status_code=500)
    return SetRead.model_validate(result.data)


@router.post("/sync", response_model=SyncResponse)
async def post_sync(payload: SyncRequest, db: DbDep, user: UserDep) -> SyncResponse:
    response = await process_sync_batch(db, user, payload)
    await db.commit()
    return response


@router.get("/history", response_model=HistoryResponse)
async def get_history(
    db: DbDep,
    user: UserDep,
    cursor: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
) -> HistoryResponse:
    return await workout_service.get_history(db, user, cursor=cursor, limit=limit)


@router.get("/export", response_model=None)
async def get_export(
    db: DbDep,
    user: UserDep,
    format: Literal["json", "csv"] = Query(default="json"),
) -> Any:
    if format == "csv":
        sessions = await workout_service.export_sessions_with_sets(db, user)
        csv_content = workout_service.build_export_csv(sessions)
        return Response(
            content=csv_content,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="motioncoach-export.csv"'},
        )
    return await workout_service.build_export_json(db, user)


@router.get("/integrations/status", response_model=IntegrationStatusResponse)
async def integration_status(service: IntegrationServiceDep) -> IntegrationStatusResponse:
    return service.status()


@router.post("/integrations/preview", response_model=IntegrationPreviewResponse)
async def integration_preview(
    payload: IntegrationPreviewRequest,
    db: DbDep,
    user: UserDep,
    service: IntegrationServiceDep,
) -> IntegrationPreviewResponse:
    return await service.preview(user, payload.event)


@router.post("/integrations/dispatch", response_model=IntegrationDispatchResponse)
async def integration_dispatch(
    payload: IntegrationDispatchRequest,
    db: DbDep,
    user: UserDep,
    service: IntegrationServiceDep,
) -> IntegrationDispatchResponse:
    return await service.dispatch(user, payload.event, payload.approved)
