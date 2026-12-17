from __future__ import annotations

import json
import logging
import time
import uuid

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import JSONResponse, Response

from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.metrics import metrics

logger = logging.getLogger("motioncoach.request")


def configure_logging(level: str) -> None:
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(message)s",
    )


class StructuredLoggingMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = request.headers.get("X-Request-Id") or uuid.uuid4().hex
        request.state.request_id = request_id
        started = time.perf_counter()
        metrics.in_flight += 1
        try:
            response = await call_next(request)
        except Exception:
            duration_ms = round((time.perf_counter() - started) * 1000, 2)
            metrics.in_flight = max(0, metrics.in_flight - 1)
            metrics.observe(request.method, 500, duration_ms)
            logger.log(
                logging.ERROR,
                json.dumps(
                    {
                        "event": "request_error",
                        "request_id": request_id,
                        "method": request.method,
                        "path": request.url.path,
                        "duration_ms": duration_ms,
                    }
                ),
            )
            raise
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        metrics.in_flight = max(0, metrics.in_flight - 1)
        metrics.observe(request.method, response.status_code, duration_ms)
        response.headers["X-Request-Id"] = request_id
        logger.log(
            logging.INFO,
            json.dumps(
                {
                    "event": "request",
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                    "status": response.status_code,
                    "duration_ms": duration_ms,
                }
            ),
        )
        return response


class RequestSizeLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        settings = get_settings()
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > settings.max_request_bytes:
                    return JSONResponse(
                        status_code=413,
                        content={
                            "error": {
                                "code": "payload_too_large",
                                "message": "Request body exceeds configured limit",
                                "requestId": getattr(request.state, "request_id", None),
                            }
                        },
                    )
            except ValueError:
                pass
        return await call_next(request)


class SimpleRateLimitMiddleware(BaseHTTPMiddleware):
    """In-memory sliding-window limiter; aggregate only, never keyed by user content."""

    def __init__(self, app: object) -> None:
        super().__init__(app)  # type: ignore[arg-type]
        self._hits: dict[str, list[float]] = {}

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        if request.url.path in ("/healthz", "/readyz"):
            return await call_next(request)
        settings = get_settings()
        client = request.client.host if request.client else "unknown"
        now = time.time()
        window = [t for t in self._hits.get(client, []) if now - t < 60]
        if len(window) >= settings.rate_limit_per_minute:
            return JSONResponse(
                status_code=429,
                headers={"Retry-After": "60"},
                content={
                    "error": {
                        "code": "rate_limited",
                        "message": "Too many requests",
                        "requestId": getattr(request.state, "request_id", None),
                    }
                },
            )
        window.append(now)
        self._hits[client] = window
        if len(self._hits) > 10_000:
            self._hits.clear()
        return await call_next(request)


def error_response(request: Request, error: ApiError) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    payload: dict[str, object] = {
        "error": {
            "code": error.code,
            "message": error.message,
            "requestId": request_id,
        }
    }
    if error.details is not None:
        payload["error"]["details"] = error.details  # type: ignore[index]
    return JSONResponse(status_code=error.status_code, content=payload, headers=error.headers)
