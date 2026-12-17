from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select

from app.domain.models import WorkoutSession, WorkoutSet
from tests.helpers import make_session_payload, make_set_payload


async def _create_session(client, headers, **overrides) -> dict:
    payload = make_session_payload(**overrides)
    response = await client.post("/api/v1/sessions", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio
async def test_session_create_and_duplicate_client_id(client, alice_headers) -> None:
    payload = make_session_payload()
    created = await client.post("/api/v1/sessions", json=payload, headers=alice_headers)
    assert created.status_code == 201
    body = created.json()
    assert body["client_id"] == payload["client_id"]
    assert body["revision"] == 0
    duplicate = await client.post("/api/v1/sessions", json=payload, headers=alice_headers)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "session_exists"


@pytest.mark.asyncio
async def test_put_set_is_idempotent_and_conflicts(client, alice_headers, db_session) -> None:
    session = await _create_session(client, alice_headers)
    set_payload = make_set_payload()
    url = f"/api/v1/sessions/{session['id']}/sets/{set_payload['client_set_id']}"

    first = await client.put(url, json=set_payload, headers=alice_headers)
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert first_body["confirmed_reps"] == 12
    assert first_body["detected_reps"] == 11
    assert first_body["load_kg"] == 10.0

    repeat = await client.put(url, json=set_payload, headers=alice_headers)
    assert repeat.status_code == 200
    assert repeat.json()["id"] == first_body["id"]

    count = await db_session.scalar(
        select(func.count())
        .select_from(WorkoutSet)
        .where(WorkoutSet.client_set_id == uuid.UUID(set_payload["client_set_id"]))
    )
    assert count == 1

    different_body = make_set_payload(
        operation_id=set_payload["operation_id"],
        client_set_id=set_payload["client_set_id"],
        confirmed_reps=13,
    )
    conflict_idempotency = await client.put(url, json=different_body, headers=alice_headers)
    assert conflict_idempotency.status_code == 409
    assert conflict_idempotency.json()["error"]["code"] == "idempotency_conflict"

    new_operation = make_set_payload(client_set_id=set_payload["client_set_id"], revision=0)
    conflict_revision = await client.put(url, json=new_operation, headers=alice_headers)
    assert conflict_revision.status_code == 409
    assert conflict_revision.json()["error"]["code"] == "revision_conflict"

    higher_revision = make_set_payload(
        client_set_id=set_payload["client_set_id"], operation_id=str(uuid.uuid4()), revision=1, confirmed_reps=14
    )
    updated = await client.put(url, json=higher_revision, headers=alice_headers)
    assert updated.status_code == 200
    assert updated.json()["confirmed_reps"] == 14


@pytest.mark.asyncio
async def test_set_validation_bounds_and_semantics(client, alice_headers) -> None:
    session = await _create_session(client, alice_headers)

    def url(payload: dict) -> str:
        return f"/api/v1/sessions/{session['id']}/sets/{payload['client_set_id']}"

    manual_with_detected = make_set_payload(source="manual", detected_reps=5)
    response = await client.put(url(manual_with_detected), json=manual_with_detected, headers=alice_headers)
    assert response.status_code == 422

    manual_ok = make_set_payload(source="manual", detected_reps=None)
    response = await client.put(url(manual_ok), json=manual_ok, headers=alice_headers)
    assert response.status_code == 200
    assert response.json()["detected_reps"] is None
    assert response.json()["source"] == "manual"

    bad_load = make_set_payload(load_kg=10, load_basis=None)
    response = await client.put(url(bad_load), json=bad_load, headers=alice_headers)
    assert response.status_code == 422

    negative = make_set_payload(confirmed_reps=-1)
    response = await client.put(url(negative), json=negative, headers=alice_headers)
    assert response.status_code == 422

    too_high = make_set_payload(confirmed_reps=1001)
    response = await client.put(url(too_high), json=too_high, headers=alice_headers)
    assert response.status_code == 422

    extra_landmarks = make_set_payload(landmarks=[{"x": 0.1, "y": 0.2}])
    response = await client.put(url(extra_landmarks), json=extra_landmarks, headers=alice_headers)
    assert response.status_code == 422

    bad_path = await client.put(
        f"/api/v1/sessions/{session['id']}/sets/{uuid.uuid4()}",
        json=make_set_payload(),
        headers=alice_headers,
    )
    assert bad_path.status_code == 422


@pytest.mark.asyncio
async def test_session_patch_revision_conflict(client, alice_headers) -> None:
    session = await _create_session(client, alice_headers)
    patched = await client.patch(
        f"/api/v1/sessions/{session['id']}",
        json={"revision": 0, "status": "active"},
        headers=alice_headers,
    )
    assert patched.status_code == 200
    assert patched.json()["revision"] == 1
    assert patched.json()["status"] == "active"

    stale = await client.patch(
        f"/api/v1/sessions/{session['id']}",
        json={"revision": 0, "status": "paused"},
        headers=alice_headers,
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "revision_conflict"


@pytest.mark.asyncio
async def test_put_set_on_other_users_session_is_404(client, alice_headers, bob_headers) -> None:
    session = await _create_session(client, alice_headers)
    payload = make_set_payload()
    response = await client.put(
        f"/api/v1/sessions/{session['id']}/sets/{payload['client_set_id']}",
        json=payload,
        headers=bob_headers,
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_sync_batch_session_set_idempotency_and_rollback(client, alice_headers, db_session) -> None:
    client_session_id = str(uuid.uuid4())
    session_op_id = str(uuid.uuid4())
    set_payload = make_set_payload(session_client_id=client_session_id)
    payload = {
        "operations": [
            {
                "operation_id": session_op_id,
                "type": "session.upsert",
                "payload": {
                    "client_id": client_session_id,
                    "plan_id": "demo-plan-a",
                    "plan_snapshot": {"id": "demo-plan-a", "code": "A", "exercises": []},
                    "started_at": "2026-01-15T18:00:00+00:00",
                    "ended_at": None,
                    "timezone": "America/Sao_Paulo",
                    "status": "active",
                    "revision": 0,
                },
            },
            {"operation_id": set_payload["operation_id"], "type": "set.upsert", "payload": set_payload},
        ]
    }
    response = await client.post("/api/v1/sync", json=payload, headers=alice_headers)
    assert response.status_code == 200, response.text
    results = response.json()["results"]
    assert [r["status"] for r in results] == ["applied", "applied"]
    assert results[1]["data"]["confirmed_reps"] == 12

    repeat = await client.post("/api/v1/sync", json=payload, headers=alice_headers)
    assert [r["status"] for r in repeat.json()["results"]] == ["duplicate", "duplicate"]

    counts = await db_session.execute(
        select(func.count()).select_from(WorkoutSession).where(WorkoutSession.user_id.is_not(None))
    )
    assert counts.scalar() == 1
    set_count = await db_session.scalar(select(func.count()).select_from(WorkoutSet))
    assert set_count == 1

    changed_payload = make_set_payload(
        operation_id=set_payload["operation_id"],
        client_set_id=set_payload["client_set_id"],
        session_client_id=client_session_id,
        confirmed_reps=99,
    )
    conflict = await client.post(
        "/api/v1/sync",
        json={
            "operations": [
                {"operation_id": changed_payload["operation_id"], "type": "set.upsert", "payload": changed_payload}
            ]
        },
        headers=alice_headers,
    )
    assert conflict.status_code == 200
    result = conflict.json()["results"][0]
    assert result["status"] == "conflict"
    assert result["error"]["code"] == "idempotency_conflict"

    missing_session_set = make_set_payload(session_client_id=str(uuid.uuid4()))
    rollback_batch = {
        "operations": [
            {
                "operation_id": missing_session_set["operation_id"],
                "type": "set.upsert",
                "payload": missing_session_set,
            },
            {
                "operation_id": str(uuid.uuid4()),
                "type": "session.upsert",
                "payload": {
                    "client_id": str(uuid.uuid4()),
                    "plan_id": "demo-plan-b",
                    "plan_snapshot": {"id": "demo-plan-b", "code": "B", "exercises": []},
                    "started_at": "2026-01-16T18:00:00+00:00",
                    "ended_at": None,
                    "timezone": "America/Sao_Paulo",
                    "status": "draft",
                    "revision": 0,
                },
            },
        ]
    }
    rollback_response = await client.post("/api/v1/sync", json=rollback_batch, headers=alice_headers)
    rollback_results = rollback_response.json()["results"]
    assert rollback_results[0]["status"] == "error"
    assert rollback_results[0]["error"]["code"] == "session_not_found"
    assert rollback_results[1]["status"] == "applied"
    missing_count = await db_session.scalar(
        select(func.count())
        .select_from(WorkoutSet)
        .where(WorkoutSet.client_set_id == uuid.UUID(missing_session_set["client_set_id"]))
    )
    assert missing_count == 0


@pytest.mark.asyncio
async def test_sync_session_revisions_and_delete_tombstone(client, alice_headers) -> None:
    client_id = str(uuid.uuid4())

    def session_op(operation_id: str, revision: int, status: str) -> dict:
        return {
            "operation_id": operation_id,
            "type": "session.upsert",
            "payload": {
                "client_id": client_id,
                "plan_id": "demo-plan-a",
                "plan_snapshot": {"id": "demo-plan-a", "code": "A", "exercises": []},
                "started_at": "2026-01-15T18:00:00+00:00",
                "ended_at": "2026-01-15T19:00:00+00:00" if status == "completed" else None,
                "timezone": "America/Sao_Paulo",
                "status": status,
                "revision": revision,
            },
        }

    set_payload = make_set_payload(session_client_id=client_id)
    response = await client.post(
        "/api/v1/sync",
        json={
            "operations": [
                session_op(str(uuid.uuid4()), 0, "active"),
                {"operation_id": set_payload["operation_id"], "type": "set.upsert", "payload": set_payload},
                session_op(str(uuid.uuid4()), 1, "completed"),
            ]
        },
        headers=alice_headers,
    )
    assert [r["status"] for r in response.json()["results"]] == ["applied", "applied", "applied"]

    stale = await client.post(
        "/api/v1/sync",
        json={"operations": [session_op(str(uuid.uuid4()), 0, "active")]},
        headers=alice_headers,
    )
    assert stale.json()["results"][0]["status"] == "conflict"
    assert stale.json()["results"][0]["error"]["code"] == "revision_conflict"

    history = await client.get("/api/v1/history", headers=alice_headers)
    assert len(history.json()["items"]) == 1

    delete_op = {
        "operation_id": str(uuid.uuid4()),
        "type": "session.delete",
        "payload": {"client_id": client_id, "revision": 2},
    }
    deleted = await client.post("/api/v1/sync", json={"operations": [delete_op]}, headers=alice_headers)
    assert deleted.json()["results"][0]["status"] == "applied"

    history_after = await client.get("/api/v1/history", headers=alice_headers)
    assert history_after.json()["items"] == []
    export = await client.get("/api/v1/export", headers=alice_headers)
    assert export.json()["sessions"] == []
    get_after = await client.get(f"/api/v1/sessions/{client_id}", headers=alice_headers)
    assert get_after.status_code == 404


@pytest.mark.asyncio
async def test_history_pagination_and_export_csv_sanitization(client, alice_headers) -> None:
    for i in range(3):
        session = await _create_session(
            client,
            alice_headers,
            started_at=f"2026-01-1{i + 1}T18:00:00+00:00",
            status="completed",
            ended_at=f"2026-01-1{i + 1}T19:00:00+00:00",
        )
        set_payload = make_set_payload(
            session_client_id=session["client_id"],
            notes="=SUM(A1:A2)" if i == 0 else None,
        )
        response = await client.put(
            f"/api/v1/sessions/{session['id']}/sets/{set_payload['client_set_id']}",
            json=set_payload,
            headers=alice_headers,
        )
        assert response.status_code == 200

    page1 = await client.get("/api/v1/history?limit=2", headers=alice_headers)
    assert page1.status_code == 200
    body1 = page1.json()
    assert len(body1["items"]) == 2
    assert body1["next_cursor"]
    page2 = await client.get(f"/api/v1/history?limit=2&cursor={body1['next_cursor']}", headers=alice_headers)
    assert len(page2.json()["items"]) == 1
    assert page2.json()["next_cursor"] is None

    export_json = await client.get("/api/v1/export", headers=alice_headers)
    assert export_json.status_code == 200
    data = export_json.json()
    assert len(data["sessions"]) == 3
    assert data["sessions"][0]["sets"]

    export_csv = await client.get("/api/v1/export?format=csv", headers=alice_headers)
    assert export_csv.status_code == 200
    assert "text/csv" in export_csv.headers["content-type"]
    text = export_csv.text
    assert "'=SUM(A1:A2)" in text
    assert "landmarks" not in text


@pytest.mark.asyncio
async def test_delete_session_endpoint(client, alice_headers) -> None:
    session = await _create_session(client, alice_headers, status="completed")
    response = await client.delete(f"/api/v1/sessions/{session['id']}", headers=alice_headers)
    assert response.status_code == 204
    assert (await client.get(f"/api/v1/sessions/{session['id']}", headers=alice_headers)).status_code == 404
    history = await client.get("/api/v1/history", headers=alice_headers)
    assert history.json()["items"] == []


@pytest.mark.asyncio
async def test_invalid_timezone_and_naive_timestamp_rejected(client, alice_headers) -> None:
    bad_tz = await client.post(
        "/api/v1/sessions",
        json=make_session_payload(timezone="Mars/Olympus"),
        headers=alice_headers,
    )
    assert bad_tz.status_code == 422
    naive = await client.post(
        "/api/v1/sessions",
        json=make_session_payload(started_at="2026-01-15T18:00:00"),
        headers=alice_headers,
    )
    assert naive.status_code == 422


@pytest.mark.asyncio
async def test_openapi_has_no_camera_frame_fields(client) -> None:
    response = await client.get("/openapi.json")
    assert response.status_code == 200
    schema_text = response.text.lower()
    for forbidden in ["landmark", "video_frame", "imagebitmap", "camera_frame"]:
        assert forbidden not in schema_text


@pytest.mark.asyncio
async def test_plank_set_and_phase2_quality_summary(client, alice_headers) -> None:
    session = await _create_session(client, alice_headers)
    payload = make_set_payload(
        exercise_id="plank",
        target_reps=30,
        detected_reps=6,
        confirmed_reps=6,
        source="camera_confirmed",
        load_kg=None,
        load_basis=None,
        rule_version="plank-v1",
        quality_summary={
            "mode": "camera",
            "framesProcessed": 120,
            "holdInterruptions": 1,
            "observedMinAngleDeg": 164.2,
            "observedMaxAngleDeg": 178.4,
        },
    )
    response = await client.put(
        f"/api/v1/sessions/{session['id']}/sets/{payload['client_set_id']}",
        json=payload,
        headers=alice_headers,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["exercise_id"] == "plank"
    assert body["confirmed_reps"] == 6
    assert body["quality_summary"]["holdInterruptions"] == 1
    assert body["quality_summary"]["observedMinAngleDeg"] == 164.2
