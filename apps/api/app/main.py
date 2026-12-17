from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from sqlalchemy import func, select, text
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.v1.routes import router as api_router
from app.core.config import Settings, get_settings
from app.core.db import dispose_engine, get_db
from app.core.errors import ApiError
from app.core.metrics import metrics
from app.core.middleware import (
    RequestSizeLimitMiddleware,
    SimpleRateLimitMiddleware,
    StructuredLoggingMiddleware,
    configure_logging,
    error_response,
)
from app.domain.models import IntegrationOutbox
from app.integrations.mock import MockIntegrationAdapter
from app.integrations.webhook import WebhookIntegrationAdapter

logger = logging.getLogger("motioncoach")


def _build_integration_adapter(settings: Settings) -> object:
    if (
        settings.integration_destination == "webhook"
        and settings.integration_webhook_url
        and settings.integration_webhook_secret
    ):
        allowlist = {host.strip() for host in settings.integration_webhook_allowlist.split(",") if host.strip()}
        try:
            return WebhookIntegrationAdapter(
                url=settings.integration_webhook_url,
                secret=settings.integration_webhook_secret,
                allowlist_hosts=allowlist,
            )
        except ValueError:
            logger.warning("Invalid webhook configuration; falling back to mock adapter")
    return MockIntegrationAdapter()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        await dispose_engine()

    app = FastAPI(
        title="MotionCoach AI API",
        version="1.0.0",
        description="Confirmed workout history, plans and sync for MotionCoach AI. No camera frames accepted.",
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.integration_adapter = _build_integration_adapter(settings)

    app.add_middleware(SimpleRateLimitMiddleware)
    app.add_middleware(RequestSizeLimitMiddleware)
    app.add_middleware(StructuredLoggingMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.app_origin],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id"],
        expose_headers=["X-Request-Id", "Retry-After"],
        max_age=600,
    )

    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        return error_response(request, exc)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        location = ".".join(str(p) for p in first.get("loc", []))
        message = first.get("msg", "Invalid request")
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "validation_error",
                    "message": f"{location}: {message}" if location else str(message),
                    "requestId": getattr(request.state, "request_id", None),
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = "not_found" if exc.status_code == 404 else f"http_{exc.status_code}"
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": code,
                    "message": str(exc.detail) if exc.detail else "HTTP error",
                    "requestId": getattr(request.state, "request_id", None),
                }
            },
            headers=exc.headers or None,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        request_id = getattr(request.state, "request_id", None)
        logger.error("unhandled_error request_id=%s type=%s", request_id, type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "internal_error",
                    "message": "Internal server error",
                    "requestId": request_id,
                }
            },
        )

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/metrics", response_model=None)
    async def prometheus_metrics() -> Response:
        if not settings.metrics_enabled:
            return JSONResponse(
                status_code=404,
                content={
                    "error": {
                        "code": "metrics_disabled",
                        "message": "Metrics endpoint is disabled (set METRICS_ENABLED=true)",
                    }
                },
            )
        backlog: dict[str, int] = {}
        try:
            async for db in get_db():
                rows = await db.execute(
                    select(IntegrationOutbox.state, func.count()).group_by(IntegrationOutbox.state)
                )
                backlog = {str(state): int(count) for state, count in rows.all()}
                break
        except Exception:
            backlog = {}
        return PlainTextResponse(
            content=metrics.render_prometheus(backlog),
            media_type="text/plain; version=0.0.4; charset=utf-8",
        )

    @app.get("/readyz")
    async def readyz() -> JSONResponse:
        try:
            async for db in get_db():
                await db.execute(text("SELECT 1"))
                break
            return JSONResponse(status_code=200, content={"status": "ready"})
        except Exception:
            return JSONResponse(status_code=503, content={"status": "not_ready"})

    app.include_router(api_router)
    return app


app = create_app()


__all__ = ["create_app", "app", "uuid"]
