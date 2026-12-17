from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.db import get_db
from app.core.errors import ApiError
from app.domain.models import User


async def get_or_create_user(db: AsyncSession, slug: str) -> User:
    user = await db.scalar(select(User).where(User.slug == slug))
    if user is None:
        user = User(slug=slug)
        db.add(user)
        await db.flush()
    return user


def _resolve_settings(request: Request) -> Settings:
    settings = getattr(request.app.state, "settings", None)
    if isinstance(settings, Settings):
        return settings
    return get_settings()


DbSession = Annotated[AsyncSession, Depends(get_db)]


async def get_current_user(
    request: Request,
    db: DbSession,
) -> User:
    settings = _resolve_settings(request)
    if settings.auth_mode == "local_demo":
        if settings.app_env == "production":
            raise ApiError(
                "auth_misconfigured",
                "Local demo auth is not allowed in production",
                status_code=500,
            )
        user = await get_or_create_user(db, "local-demo")
        await db.commit()
        return user

    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        raise ApiError("unauthorized", "Missing bearer token", status_code=401)
    token = header.removeprefix("Bearer ").strip()
    tokens = settings.parsed_auth_tokens()
    matched_slug: str | None = None
    for candidate, slug in tokens.items():
        if hmac.compare_digest(candidate.encode("utf-8"), token.encode("utf-8")):
            matched_slug = slug
            break
    if not matched_slug:
        raise ApiError("unauthorized", "Invalid bearer token", status_code=401)
    user = await get_or_create_user(db, matched_slug)
    await db.commit()
    return user
