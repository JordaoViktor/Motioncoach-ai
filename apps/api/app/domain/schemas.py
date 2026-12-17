from __future__ import annotations

import math
import uuid
from datetime import date, datetime
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ExerciseId = Literal["biceps-curl", "bodyweight-squat", "push-up", "lateral-raise", "plank"]
SetSource = Literal["camera_confirmed", "camera_corrected", "manual"]
LoadBasis = Literal["per_dumbbell", "total", "bodyweight"]
SessionStatus = Literal["draft", "active", "paused", "review", "resting", "completed", "abandoned"]


def _validate_timezone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError(f"Invalid IANA timezone: {value}") from exc
    return value


def _validate_aware(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timestamp must include timezone information")
    return value


class QualitySummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["camera", "manual", "synthetic_demo"]
    inferenceFps: float | None = Field(default=None, ge=0)
    meanInferenceMs: float | None = Field(default=None, ge=0)
    p95InferenceMs: float | None = Field(default=None, ge=0)
    droppedFrames: int | None = Field(default=None, ge=0)
    framesProcessed: int | None = Field(default=None, ge=0)
    trackingCoverage: float | None = Field(default=None, ge=0, le=1)
    partialReps: int | None = Field(default=None, ge=0)
    modelDelegate: str | None = Field(default=None, max_length=40)
    calibrated: bool | None = None
    observedMinAngleDeg: float | None = Field(default=None, ge=0, le=180)
    observedMaxAngleDeg: float | None = Field(default=None, ge=0, le=180)
    lastCycleTotalMs: int | None = Field(default=None, ge=0)
    lastCycleStartToEndMs: int | None = Field(default=None, ge=0)
    lastCycleReturnMs: int | None = Field(default=None, ge=0)
    holdInterruptions: int | None = Field(default=None, ge=0)


class ConfirmedSetPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: uuid.UUID
    client_set_id: uuid.UUID
    session_client_id: uuid.UUID | None = None
    exercise_id: ExerciseId
    set_index: int = Field(ge=0, le=100)
    target_reps: int | None = Field(default=None, ge=0, le=1000)
    detected_reps: int | None = Field(default=None, ge=0, le=1000)
    confirmed_reps: int = Field(ge=0, le=1000)
    source: SetSource
    load_kg: float | None = Field(default=None, ge=0, le=1000)
    load_basis: LoadBasis | None = None
    duration_ms: int = Field(ge=0, le=24 * 60 * 60 * 1000)
    model_version: str | None = Field(default=None, max_length=120)
    rule_version: str = Field(min_length=1, max_length=80)
    revision: int = Field(ge=0)
    notes: str | None = Field(default=None, max_length=1000)
    rpe: float | None = Field(default=None, ge=1, le=10)
    quality_summary: QualitySummary | None = None

    @field_validator("load_kg")
    @classmethod
    def finite_load(cls, value: float | None) -> float | None:
        if value is not None and not math.isfinite(value):
            raise ValueError("load_kg must be finite")
        return value

    @model_validator(mode="after")
    def validate_semantics(self) -> ConfirmedSetPayload:
        if self.source == "manual" and self.detected_reps is not None:
            raise ValueError("manual sets must have detected_reps = null")
        if (self.load_kg is None) != (self.load_basis is None):
            raise ValueError("load_kg and load_basis must both be set or both be null")
        return self


class SessionUpsertPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: uuid.UUID
    plan_id: str = Field(min_length=1, max_length=120)
    plan_snapshot: dict[str, Any]
    started_at: datetime
    ended_at: datetime | None = None
    timezone: str = Field(min_length=1, max_length=80)
    status: SessionStatus
    revision: int = Field(ge=0)

    @field_validator("started_at", "ended_at")
    @classmethod
    def aware(cls, value: datetime | None) -> datetime | None:
        return _validate_aware(value) if value is not None else None

    @field_validator("timezone")
    @classmethod
    def valid_tz(cls, value: str) -> str:
        return _validate_timezone(value)

    @model_validator(mode="after")
    def validate_times(self) -> SessionUpsertPayload:
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        return self


class SessionDeletePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: uuid.UUID
    revision: int = Field(ge=0)


class SetUpsertOperation(BaseModel):
    operation_id: uuid.UUID
    type: Literal["set.upsert"] = "set.upsert"
    payload: ConfirmedSetPayload

    @model_validator(mode="after")
    def check_operation_id(self) -> SetUpsertOperation:
        if self.payload.operation_id != self.operation_id:
            raise ValueError("operation_id must match payload.operation_id")
        return self


class SessionUpsertOperation(BaseModel):
    operation_id: uuid.UUID
    type: Literal["session.upsert"] = "session.upsert"
    payload: SessionUpsertPayload


class SessionDeleteOperation(BaseModel):
    operation_id: uuid.UUID
    type: Literal["session.delete"] = "session.delete"
    payload: SessionDeletePayload


SyncOperation = Annotated[
    SetUpsertOperation | SessionUpsertOperation | SessionDeleteOperation,
    Field(discriminator="type"),
]


class SyncRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operations: list[SyncOperation] = Field(min_length=1, max_length=50)


class SyncOperationError(BaseModel):
    code: str
    message: str
    current: dict[str, Any] | None = None


class SyncOperationResult(BaseModel):
    operation_id: uuid.UUID
    status: Literal["applied", "duplicate", "conflict", "error"]
    error: SyncOperationError | None = None
    data: dict[str, Any] | None = None


class SyncResponse(BaseModel):
    results: list[SyncOperationResult]


class SetRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    client_set_id: uuid.UUID
    session_id: uuid.UUID
    exercise_id: str
    set_index: int
    target_reps: int | None
    detected_reps: int | None
    confirmed_reps: int
    source: str
    load_kg: float | None
    load_basis: str | None
    duration_ms: int
    quality_summary: dict[str, Any] | None
    model_version: str | None
    rule_version: str
    revision: int
    notes: str | None
    rpe: float | None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None


class SessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: uuid.UUID | None = None
    plan_id: str = Field(min_length=1, max_length=120)
    plan_snapshot: dict[str, Any]
    started_at: datetime
    ended_at: datetime | None = None
    timezone: str = Field(min_length=1, max_length=80)
    status: SessionStatus = "draft"

    @field_validator("started_at", "ended_at")
    @classmethod
    def aware(cls, value: datetime | None) -> datetime | None:
        return _validate_aware(value) if value is not None else None

    @field_validator("timezone")
    @classmethod
    def valid_tz(cls, value: str) -> str:
        return _validate_timezone(value)

    @model_validator(mode="after")
    def validate_times(self) -> SessionCreate:
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        return self


class SessionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=0)
    plan_id: str | None = Field(default=None, min_length=1, max_length=120)
    plan_snapshot: dict[str, Any] | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    timezone: str | None = Field(default=None, min_length=1, max_length=80)
    status: SessionStatus | None = None

    @field_validator("started_at", "ended_at")
    @classmethod
    def aware(cls, value: datetime | None) -> datetime | None:
        return _validate_aware(value) if value is not None else None

    @field_validator("timezone")
    @classmethod
    def valid_tz(cls, value: str | None) -> str | None:
        return _validate_timezone(value) if value is not None else None


class SessionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    client_id: uuid.UUID
    plan_id: str
    plan_snapshot: dict[str, Any]
    started_at: datetime
    ended_at: datetime | None
    timezone: str
    status: str
    revision: int
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    sets: list[SetRead] = Field(default_factory=list)


class PlanExerciseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    exercise_id: ExerciseId
    target_sets: int = Field(ge=1, le=20)
    target_reps: int = Field(ge=1, le=200)
    rest_seconds: int = Field(ge=0, le=600)
    target_load_kg: float | None = Field(default=None, ge=0, le=1000)
    load_basis: LoadBasis
    notes: str = Field(default="", max_length=500)
    order: int = Field(default=0, ge=0, le=100)


class PlanExerciseRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    exercise_id: str
    order: int
    target_sets: int
    target_reps: int
    rest_seconds: int
    target_load_kg: float | None
    load_basis: str
    notes: str


class PlanCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    code: str = Field(min_length=1, max_length=16)
    description: str = Field(default="", max_length=500)
    is_demo: bool = False
    exercises: list[PlanExerciseIn] = Field(min_length=1, max_length=30)


class PlanUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int | None = Field(default=None, ge=0)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    code: str | None = Field(default=None, min_length=1, max_length=16)
    description: str | None = Field(default=None, max_length=500)
    is_demo: bool | None = None
    exercises: list[PlanExerciseIn] | None = Field(default=None, min_length=1, max_length=30)


class PlanRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    code: str
    description: str
    is_demo: bool
    revision: int
    exercises: list[PlanExerciseRead]
    created_at: datetime
    updated_at: datetime


class ExerciseDefinitionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    exercise_id: str
    version: str
    name: str
    config: dict[str, Any]


class HistoryItem(BaseModel):
    session: SessionRead
    sets: list[SetRead]


class HistoryResponse(BaseModel):
    items: list[HistoryItem]
    next_cursor: str | None = None


class WorkoutCompletedSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    set_index: int = Field(ge=0, le=100)
    confirmed_reps: int = Field(ge=0, le=1000)
    load_kg: float | None = Field(default=None, ge=0, le=1000)
    load_basis: LoadBasis | None = None
    source: SetSource
    completed_at: datetime

    @field_validator("completed_at")
    @classmethod
    def aware(cls, value: datetime) -> datetime:
        return _validate_aware(value)

    @model_validator(mode="after")
    def validate_load_pair(self) -> WorkoutCompletedSet:
        if (self.load_kg is None) != (self.load_basis is None):
            raise ValueError("load_kg and load_basis must both be set or both be null")
        return self


class WorkoutCompletedExercise(BaseModel):
    model_config = ConfigDict(extra="forbid")

    exercise_id: ExerciseId
    sets: list[WorkoutCompletedSet] = Field(min_length=1, max_length=100)


class WorkoutCompletedEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_type: Literal["WorkoutCompleted"] = "WorkoutCompleted"
    schema_version: Literal["1"] = "1"
    event_id: uuid.UUID
    workout_date: date
    timezone: str
    workout_id: str = Field(min_length=1, max_length=120)
    plan_code: str = Field(min_length=1, max_length=16)
    exercises: list[WorkoutCompletedExercise] = Field(min_length=1, max_length=30)
    started_at: datetime
    ended_at: datetime

    @field_validator("timezone")
    @classmethod
    def valid_tz(cls, value: str) -> str:
        return _validate_timezone(value)

    @field_validator("started_at", "ended_at")
    @classmethod
    def aware(cls, value: datetime) -> datetime:
        return _validate_aware(value)

    @model_validator(mode="after")
    def validate_times(self) -> WorkoutCompletedEvent:
        if self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        return self


class IntegrationPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: WorkoutCompletedEvent


class IntegrationPreviewResponse(BaseModel):
    dry_run: bool = True
    destination: str
    event_id: uuid.UUID
    preview: dict[str, Any]
    warnings: list[str] = Field(default_factory=list)
    external_writes: int = 0


class IntegrationDispatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: WorkoutCompletedEvent
    approved: bool = False


class IntegrationDispatchResponse(BaseModel):
    state: str
    destination: str
    event_id: uuid.UUID
    external_ref: str | None
    duplicate: bool
    outbox_id: uuid.UUID


class IntegrationStatusResponse(BaseModel):
    enabled: bool
    approved: bool
    destination: str
    dry_run_supported: bool = True
    mapping_approved: bool
    live_writes_enabled: bool
    allowed_destinations: list[str]
