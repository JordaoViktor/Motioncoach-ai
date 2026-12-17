from __future__ import annotations

import httpx
import pytest

from app.core.metrics import metrics


@pytest.mark.asyncio
async def test_metrics_disabled_by_default(client) -> None:
    response = await client.get("/metrics")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "metrics_disabled"


@pytest.mark.asyncio
async def test_metrics_expose_aggregates_without_user_labels(alice_headers) -> None:
    from app.core.config import get_settings
    from app.main import create_app

    metrics.reset()
    settings = get_settings().model_copy(update={"metrics_enabled": True})
    app = create_app(settings)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        await client.get("/healthz")
        await client.get("/api/v1/plans")  # 401
        await client.get("/api/v1/plans", headers=alice_headers)  # 200
        response = await client.get("/metrics")

    assert response.status_code == 200
    assert "text/plain" in response.headers["content-type"]
    text = response.text
    assert 'motioncoach_requests_total{method="GET",status_class="2xx"}' in text
    assert 'motioncoach_requests_total{method="GET",status_class="4xx"}' in text
    assert "motioncoach_request_duration_ms_count" in text
    assert "motioncoach_integration_outbox_backlog" in text
    # No user identifiers, emails or workout/pose content in metrics.
    assert "alice" not in text
    assert "@" not in text
    assert "landmark" not in text.lower()
