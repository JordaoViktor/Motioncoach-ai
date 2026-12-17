from __future__ import annotations

import pytest
from sqlalchemy import select

from app.domain.models import User
from app.services.seed import seed_demo_plans


@pytest.mark.asyncio
async def test_exercises_seeded(client, alice_headers) -> None:
    response = await client.get("/api/v1/exercises", headers=alice_headers)
    assert response.status_code == 200
    items = response.json()
    ids = {item["exercise_id"] for item in items}
    assert ids == {"biceps-curl", "bodyweight-squat", "push-up", "lateral-raise", "plank"}
    assert all(item["version"] for item in items)


@pytest.mark.asyncio
async def test_seed_demo_plans_idempotent_and_never_overwrites(client, db_session, alice_headers) -> None:
    await seed_demo_plans(db_session, "alice")
    alice = await db_session.scalar(select(User).where(User.slug == "alice"))
    plans = await client.get("/api/v1/plans", headers=alice_headers)
    assert plans.status_code == 200
    codes = sorted(p["code"] for p in plans.json())
    assert codes == ["A", "B", "C"]
    assert all(p["is_demo"] for p in plans.json())

    plan_a = next(p for p in plans.json() if p["code"] == "A")
    updated = await client.patch(
        f"/api/v1/plans/{plan_a['id']}",
        json={"revision": plan_a["revision"], "name": "Meu Treino A editado"},
        headers=alice_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Meu Treino A editado"

    await seed_demo_plans(db_session, "alice")
    again = await client.get("/api/v1/plans", headers=alice_headers)
    assert sorted(p["code"] for p in again.json()) == ["A", "B", "C"]
    plan_a_again = next(p for p in again.json() if p["code"] == "A")
    assert plan_a_again["name"] == "Meu Treino A editado"
    assert alice is not None


@pytest.mark.asyncio
async def test_plan_crud_and_reordering(client, alice_headers) -> None:
    create_payload = {
        "name": "Plano custom",
        "code": "X",
        "description": "Teste",
        "is_demo": False,
        "exercises": [
            {
                "exercise_id": "push-up",
                "target_sets": 3,
                "target_reps": 10,
                "rest_seconds": 60,
                "target_load_kg": None,
                "load_basis": "bodyweight",
                "notes": "",
                "order": 1,
            },
            {
                "exercise_id": "biceps-curl",
                "target_sets": 4,
                "target_reps": 12,
                "rest_seconds": 45,
                "target_load_kg": 8,
                "load_basis": "per_dumbbell",
                "notes": "teste",
                "order": 0,
            },
        ],
    }
    created = await client.post("/api/v1/plans", json=create_payload, headers=alice_headers)
    assert created.status_code == 201, created.text
    plan = created.json()
    assert [e["exercise_id"] for e in plan["exercises"]] == ["biceps-curl", "push-up"]
    assert [e["order"] for e in plan["exercises"]] == [0, 1]

    patched = await client.patch(
        f"/api/v1/plans/{plan['id']}",
        json={
            "revision": plan["revision"],
            "exercises": [
                {**create_payload["exercises"][0], "order": 0},
                {**create_payload["exercises"][1], "order": 1},
            ],
        },
        headers=alice_headers,
    )
    assert patched.status_code == 200
    assert [e["exercise_id"] for e in patched.json()["exercises"]] == ["push-up", "biceps-curl"]

    stale = await client.patch(
        f"/api/v1/plans/{plan['id']}",
        json={"revision": plan["revision"], "name": "Stale"},
        headers=alice_headers,
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "revision_conflict"


@pytest.mark.asyncio
async def test_plan_validation(client, alice_headers) -> None:
    bad = await client.post(
        "/api/v1/plans",
        json={
            "name": "Bad",
            "code": "B",
            "exercises": [
                {
                    "exercise_id": "not-supported",
                    "target_sets": 0,
                    "target_reps": 10,
                    "rest_seconds": 60,
                    "load_basis": "total",
                }
            ],
        },
        headers=alice_headers,
    )
    assert bad.status_code == 422
