from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select

from app.domain.models import IntegrationOutbox
from app.integrations.base import (
    IntegrationTimeoutAfterSuccess,
    MappingMissingError,
    RateLimitError,
)
from app.integrations.mock import MockIntegrationAdapter
from tests.helpers import make_event, make_session_payload


async def _create_session_for_event(client, headers) -> dict:
    payload = make_session_payload(
        status="completed",
        started_at="2026-01-15T18:00:00+00:00",
        ended_at="2026-01-15T19:00:00+00:00",
    )
    response = await client.post("/api/v1/sessions", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _enable_integration(app) -> None:
    app.state.settings = app.state.settings.model_copy(
        update={"integrations_enabled": True, "integration_approved": True}
    )


@pytest.mark.asyncio
async def test_integration_status_and_disabled_dispatch(client, app, alice_headers) -> None:
    status = await client.get("/api/v1/integrations/status", headers=alice_headers)
    assert status.status_code == 200
    body = status.json()
    assert body["enabled"] is False
    assert body["dry_run_supported"] is True
    assert body["live_writes_enabled"] is False

    session = await _create_session_for_event(client, alice_headers)
    event = make_event(session["client_id"])
    dispatch = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": True},
        headers=alice_headers,
    )
    assert dispatch.status_code == 409
    assert dispatch.json()["error"]["code"] == "integration_disabled"


@pytest.mark.asyncio
async def test_integration_preview_is_dry_run_and_owner_scoped(
    client, alice_headers, bob_headers, db_session
) -> None:
    session = await _create_session_for_event(client, alice_headers)
    event = make_event(session["client_id"])
    preview = await client.post(
        "/api/v1/integrations/preview",
        json={"event": event},
        headers=alice_headers,
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["dry_run"] is True
    assert body["external_writes"] == 0
    assert body["preview"]["rows"][0]["external_name"] == "Biceps Curl"
    assert body["preview"]["workout_date"] == "2026-01-15"

    outbox_count = await db_session.scalar(select(func.count()).select_from(IntegrationOutbox))
    assert outbox_count == 0

    other = await client.post(
        "/api/v1/integrations/preview",
        json={"event": event},
        headers=bob_headers,
    )
    assert other.status_code == 404


@pytest.mark.asyncio
async def test_integration_dispatch_requires_approval_and_is_idempotent(
    client, app, alice_headers, db_session
) -> None:
    session = await _create_session_for_event(client, alice_headers)
    event = make_event(session["client_id"])

    _enable_integration(app)
    unapproved = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": False},
        headers=alice_headers,
    )
    assert unapproved.status_code == 409
    assert unapproved.json()["error"]["code"] == "user_approval_required"

    adapter = app.state.integration_adapter
    first = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": True},
        headers=alice_headers,
    )
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["state"] == "dispatched"
    assert body["duplicate"] is False
    assert body["external_ref"] == f"mock-{event['event_id']}"

    repeat = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": True},
        headers=alice_headers,
    )
    assert repeat.status_code == 200
    assert repeat.json()["duplicate"] is True
    assert adapter.dispatch_calls == 1
    count = await db_session.scalar(select(func.count()).select_from(IntegrationOutbox))
    assert count == 1


@pytest.mark.asyncio
async def test_timeout_after_success_reconciles_before_replay(client, app, alice_headers, db_session) -> None:
    session = await _create_session_for_event(client, alice_headers)
    event = make_event(session["client_id"])
    _enable_integration(app)
    adapter = MockIntegrationAdapter(mode="timeout_after_success")
    app.state.integration_adapter = adapter

    first = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": True},
        headers=alice_headers,
    )
    assert first.status_code == 200, first.text
    assert first.json()["state"] == "ambiguous"
    assert adapter.dispatch_calls == 1

    second = await client.post(
        "/api/v1/integrations/dispatch",
        json={"event": event, "approved": True},
        headers=alice_headers,
    )
    assert second.status_code == 200, second.text
    assert second.json()["state"] == "dispatched"
    assert second.json()["duplicate"] is True
    assert second.json()["external_ref"] == f"mock-{event['event_id']}"
    assert adapter.dispatch_calls == 1  # no blind replay

    row = await db_session.scalar(select(IntegrationOutbox))
    assert row is not None
    assert row.state == "dispatched"
    assert row.attempts == 1


@pytest.mark.asyncio
async def test_rate_limit_partial_failure_auth_and_mapping_errors(client, app, alice_headers, db_session) -> None:
    _enable_integration(app)

    async def make_and_dispatch(adapter: MockIntegrationAdapter):
        session = await _create_session_for_event(client, alice_headers)
        event = make_event(session["client_id"])
        app.state.integration_adapter = adapter
        return await client.post(
            "/api/v1/integrations/dispatch",
            json={"event": event, "approved": True},
            headers=alice_headers,
        )

    rate = await make_and_dispatch(MockIntegrationAdapter(mode="rate_limit", retry_after_seconds=2))
    assert rate.status_code == 429
    assert rate.headers.get("Retry-After") == "2"
    assert rate.json()["error"]["code"] == "rate_limited"

    partial = await make_and_dispatch(MockIntegrationAdapter(mode="partial_failure"))
    assert partial.status_code == 502
    assert partial.json()["error"]["code"] == "partial_failure"

    auth = await make_and_dispatch(MockIntegrationAdapter(mode="invalid_credentials"))
    assert auth.status_code == 502
    assert auth.json()["error"]["code"] == "integration_auth_failed"

    mapping_missing = await make_and_dispatch(MockIntegrationAdapter(mapping={"bodyweight-squat": "Squat"}))
    assert mapping_missing.status_code == 422
    assert mapping_missing.json()["error"]["code"] == "mapping_missing"

    states = list((await db_session.scalars(select(IntegrationOutbox.state))).all())
    assert "retry_scheduled" in states
    assert "partially_failed" in states
    assert "failed" in states


@pytest.mark.asyncio
async def test_preview_mapping_missing_and_timezone_boundary(client, app, alice_headers) -> None:
    session = await _create_session_for_event(client, alice_headers)
    event = make_event(
        session["client_id"],
        workout_date="2026-01-01",
        timezone="America/Sao_Paulo",
        started_at="2026-01-02T01:00:00+00:00",
        ended_at="2026-01-02T02:00:00+00:00",
    )
    app.state.integration_adapter = MockIntegrationAdapter(mapping={"bodyweight-squat": "Squat"})
    missing = await client.post(
        "/api/v1/integrations/preview",
        json={"event": event},
        headers=alice_headers,
    )
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "mapping_missing"

    app.state.integration_adapter = MockIntegrationAdapter()
    preview = await client.post(
        "/api/v1/integrations/preview",
        json={"event": event},
        headers=alice_headers,
    )
    assert preview.status_code == 200
    body = preview.json()
    assert body["preview"]["workout_date"] == "2026-01-01"
    assert body["preview"]["timezone"] == "America/Sao_Paulo"

    bad_tz = await client.post(
        "/api/v1/integrations/preview",
        json={"event": make_event(session["client_id"], timezone="Not/AZone")},
        headers=alice_headers,
    )
    assert bad_tz.status_code == 422


@pytest.mark.asyncio
async def test_mock_adapter_contract_directly() -> None:
    event_model = None
    from app.domain.schemas import WorkoutCompletedEvent

    event_model = WorkoutCompletedEvent.model_validate(make_event(str(uuid.uuid4())))
    adapter = MockIntegrationAdapter()
    preview = await adapter.preview(event_model)
    assert preview.external_writes == 0
    ref = await adapter.dispatch(event_model)
    assert ref == await adapter.reconcile(event_model)
    assert await adapter.fetch_plan("A") is None

    missing_adapter = MockIntegrationAdapter(mapping={})
    with pytest.raises(MappingMissingError):
        await missing_adapter.preview(event_model)

    timeout_adapter = MockIntegrationAdapter(mode="timeout_after_success")
    with pytest.raises(IntegrationTimeoutAfterSuccess):
        await timeout_adapter.dispatch(event_model)
    assert await timeout_adapter.reconcile(event_model) == f"mock-{event_model.event_id}"

    rate_adapter = MockIntegrationAdapter(mode="rate_limit")
    with pytest.raises(RateLimitError):
        await rate_adapter.dispatch(event_model)
