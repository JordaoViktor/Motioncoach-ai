from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import get_or_create_user
from app.domain.models import ExerciseDefinition, PlanExercise, User, WorkoutPlan

NAMESPACE = uuid.UUID("4f0c8b0e-7e5a-4b7a-9a5e-2f6f7a1b9c3d")

EXERCISE_SEED: list[dict[str, Any]] = [
    {
        "exercise_id": "biceps-curl",
        "version": "curl-v1",
        "name": "Rosca bíceps",
        "config": {
            "view": "side",
            "features": ["shoulder-elbow-wrist-angle"],
            "start": {"direction": "gte", "threshold_deg": 150},
            "end": {"direction": "lte", "threshold_deg": 65},
            "hysteresis_deg": 5,
            "dwell_ms": 150,
            "min_cycle_ms": 400,
            "side_mode": "unilateral",
            "notes": "Prototype thresholds; calibrate and validate. Not technique or safety guidance.",
        },
    },
    {
        "exercise_id": "bodyweight-squat",
        "version": "squat-v1",
        "name": "Agachamento livre",
        "config": {
            "view": "side",
            "features": ["hip-knee-ankle-angle", "hip-displacement-sanity-check"],
            "start": {"direction": "gte", "threshold_deg": 155},
            "end": {"direction": "lte", "threshold_deg": 105},
            "hysteresis_deg": 5,
            "dwell_ms": 150,
            "min_cycle_ms": 400,
            "side_mode": "unilateral",
            "hip_drop_min_normalized": 0.04,
            "notes": "Prototype thresholds; calibrate and validate.",
        },
    },
    {
        "exercise_id": "push-up",
        "version": "pushup-v1",
        "name": "Flexão de braço",
        "config": {
            "view": "side",
            "features": ["shoulder-elbow-wrist-angle", "body-landmark-visibility"],
            "start": {"direction": "gte", "threshold_deg": 150},
            "end": {"direction": "lte", "threshold_deg": 100},
            "hysteresis_deg": 5,
            "dwell_ms": 150,
            "min_cycle_ms": 400,
            "side_mode": "unilateral",
            "notes": "Prototype thresholds; calibrate and validate.",
        },
    },
    {
        "exercise_id": "lateral-raise",
        "version": "lateral-raise-v1",
        "name": "Elevação lateral",
        "config": {
            "view": "front",
            "features": ["hip-shoulder-elbow-angle", "bilateral-sync-window"],
            "start": {"direction": "lte", "threshold_deg": 25},
            "end": {"direction": "gte", "threshold_deg": 65},
            "hysteresis_deg": 5,
            "dwell_ms": 150,
            "min_cycle_ms": 400,
            "side_mode": "bilateral",
            "sync_window_ms": 600,
            "notes": "Prototype thresholds; bilateral synchronized count by default.",
        },
    },
    {
        "exercise_id": "plank",
        "version": "plank-v1",
        "name": "Prancha",
        "config": {
            "view": "side",
            "mode": "timer",
            "features": ["shoulder-hip-ankle-angle", "body-landmark-visibility"],
            "position": {"direction": "gte", "threshold_deg": 155},
            "hysteresis_deg": 5,
            "dwell_ms": 150,
            "side_mode": "unilateral",
            "notes": (
                "Phase 2 isometric timer: elapsed time while visible and position condition "
                "holds; interruptions reported separately. Not a medical form assessment."
            ),
        },
    },
]


def demo_plan_id(code: str) -> uuid.UUID:
    return uuid.uuid5(NAMESPACE, f"demo-plan:{code}")


async def seed_exercises(db: AsyncSession) -> None:
    for item in EXERCISE_SEED:
        existing = await db.scalar(
            select(ExerciseDefinition).where(
                ExerciseDefinition.exercise_id == item["exercise_id"],
                ExerciseDefinition.version == item["version"],
            )
        )
        if existing is None:
            db.add(
                ExerciseDefinition(
                    exercise_id=item["exercise_id"],
                    version=item["version"],
                    name=item["name"],
                    config=item["config"],
                )
            )
    await db.commit()


DEMO_PLANS: list[dict[str, Any]] = [
    {
        "code": "A",
        "name": "Treino A — DEMO",
        "description": "Plano demonstrativo ABC. Editável.",
        "exercises": [
            {
                "exercise_id": "biceps-curl",
                "target_sets": 3,
                "target_reps": 12,
                "rest_seconds": 60,
                "target_load_kg": None,
                "load_basis": "per_dumbbell",
                "notes": "Demonstração: rosca bíceps com câmera ou modo manual.",
            },
            {
                "exercise_id": "lateral-raise",
                "target_sets": 3,
                "target_reps": 12,
                "rest_seconds": 60,
                "target_load_kg": None,
                "load_basis": "per_dumbbell",
                "notes": "Demonstração: elevação lateral bilateral sincronizada.",
            },
        ],
    },
    {
        "code": "B",
        "name": "Treino B — DEMO",
        "description": "Plano demonstrativo ABC. Editável.",
        "exercises": [
            {
                "exercise_id": "push-up",
                "target_sets": 3,
                "target_reps": 10,
                "rest_seconds": 75,
                "target_load_kg": None,
                "load_basis": "bodyweight",
                "notes": "Demonstração: flexão com corpo visível.",
            }
        ],
    },
    {
        "code": "C",
        "name": "Treino C — DEMO",
        "description": "Plano demonstrativo ABC. Editável.",
        "exercises": [
            {
                "exercise_id": "bodyweight-squat",
                "target_sets": 3,
                "target_reps": 12,
                "rest_seconds": 75,
                "target_load_kg": None,
                "load_basis": "bodyweight",
                "notes": "Demonstração: agachamento com quadril e joelhos visíveis.",
            }
        ],
    },
]


async def seed_demo_plans(db: AsyncSession, user_slug: str = "local-demo") -> User:
    user = await get_or_create_user(db, user_slug)
    await db.flush()
    for spec in DEMO_PLANS:
        plan_id = demo_plan_id(spec["code"])
        existing = await db.get(WorkoutPlan, plan_id)
        if existing is not None:
            continue
        plan = WorkoutPlan(
            id=plan_id,
            user_id=user.id,
            name=spec["name"],
            code=spec["code"],
            description=spec["description"],
            is_demo=True,
            revision=0,
        )
        for index, exercise in enumerate(spec["exercises"]):
            plan.exercises.append(
                PlanExercise(
                    exercise_id=exercise["exercise_id"],
                    order_index=index,
                    target_sets=exercise["target_sets"],
                    target_reps=exercise["target_reps"],
                    rest_seconds=exercise["rest_seconds"],
                    target_load_kg=exercise["target_load_kg"],
                    load_basis=exercise["load_basis"],
                    notes=exercise["notes"],
                )
            )
        db.add(plan)
    await db.commit()
    return user


async def seed_all(db: AsyncSession, user_slug: str = "local-demo") -> None:
    await seed_exercises(db)
    await seed_demo_plans(db, user_slug)


async def run_seed() -> None:
    from app.core.db import dispose_engine, get_session_factory

    factory = get_session_factory()
    async with factory() as session:
        await seed_all(session)
    await dispose_engine()


if __name__ == "__main__":
    import asyncio

    asyncio.run(run_seed())
