from __future__ import annotations

import httpx
import pytest
from pydantic import ValidationError

from tests.helpers import make_session_payload


@pytest.mark.asyncio
async def test_health_and_ready(client) -> None:
    health = await client.get("/healthz")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}
    ready = await client.get("/readyz")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ready"


@pytest.mark.asyncio
async def test_request_id_and_structured_error(client) -> None:
    response = await client.get("/api/v1/plans")
    assert response.status_code == 401
    assert response.headers.get("X-Request-Id")
    body = response.json()
    assert body["error"]["code"] == "unauthorized"
    assert body["error"]["requestId"]
    assert "message" in body["error"]


@pytest.mark.asyncio
async def test_invalid_token_rejected(client) -> None:
    response = await client.get("/api/v1/plans", headers={"Authorization": "Bearer wrong-token"})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_local_demo_mode_allowed_in_non_production() -> None:
    from app.core.config import get_settings
    from app.main import create_app

    settings = get_settings().model_copy(update={"auth_mode": "local_demo", "app_env": "test"})
    app = create_app(settings)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as local_client:
        response = await local_client.get("/api/v1/exercises")
        assert response.status_code == 200
        assert len(response.json()) == 5


def test_production_requires_non_local_auth() -> None:
    from app.core.config import Settings

    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            app_env="production",
            auth_mode="local_demo",
        )
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            app_env="production",
            auth_mode="bearer",
            auth_tokens="{}",
        )
    ok = Settings(
        _env_file=None,
        app_env="production",
        auth_mode="bearer",
        auth_tokens='{"token":"alice"}',
        app_origin="https://app.example.com",
    )
    assert ok.auth_mode == "bearer"


@pytest.mark.asyncio
async def test_cross_user_denial(client, alice_headers, bob_headers) -> None:
    created = await client.post("/api/v1/sessions", json=make_session_payload(), headers=alice_headers)
    assert created.status_code == 201, created.text
    session_id = created.json()["id"]

    for method, path, body in [
        ("GET", f"/api/v1/sessions/{session_id}", None),
        ("PATCH", f"/api/v1/sessions/{session_id}", {"revision": 0, "status": "active"}),
        ("DELETE", f"/api/v1/sessions/{session_id}", None),
    ]:
        response = await client.request(method, path, json=body, headers=bob_headers)
        assert response.status_code == 404, (method, path, response.text)

    bob_plans = await client.get("/api/v1/plans", headers=bob_headers)
    assert bob_plans.status_code == 200
    assert bob_plans.json() == []


@pytest.mark.asyncio
async def test_validation_error_is_structured(client, alice_headers) -> None:
    response = await client.post(
        "/api/v1/sessions",
        json={"plan_id": "x", "plan_snapshot": {}, "started_at": "not-a-date", "timezone": "UTC"},
        headers=alice_headers,
    )
    assert response.status_code == 422
    payload = response.json()
    assert payload["error"]["code"] == "validation_error"
    assert payload["error"]["requestId"]
