from __future__ import annotations

import json
from functools import lru_cache
from typing import Literal

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_env: Literal["development", "test", "production"] = "development"
    database_url: str = "postgresql+psycopg://motioncoach:motioncoach@localhost:5432/motioncoach"
    app_origin: str = "http://localhost:3000"
    auth_mode: Literal["local_demo", "bearer"] = "local_demo"
    auth_tokens: str = "{}"
    integrations_enabled: bool = False
    integration_approved: bool = False
    integration_destination: str = "mock"
    integration_webhook_url: str = ""
    integration_webhook_secret: str = ""
    integration_webhook_allowlist: str = ""
    model_asset_version: str = "pose_landmarker_lite-float16-1"
    log_level: str = "INFO"
    max_request_bytes: int = 1_000_000
    rate_limit_per_minute: int = 240
    metrics_enabled: bool = False
    db_pool_size: int = 5
    db_max_overflow: int = 10

    @field_validator("database_url")
    @classmethod
    def normalize_database_url(cls, value: str) -> str:
        if value.startswith("postgresql://"):
            return value.replace("postgresql://", "postgresql+psycopg://", 1)
        if value.startswith("postgres://"):
            return value.replace("postgres://", "postgresql+psycopg://", 1)
        return value

    @field_validator("app_origin")
    @classmethod
    def validate_origin(cls, value: str) -> str:
        value = value.strip().rstrip("/")
        if not (value.startswith("http://") or value.startswith("https://")):
            raise ValueError("APP_ORIGIN must be an http(s) origin")
        return value

    @model_validator(mode="after")
    def enforce_production_auth(self) -> Settings:
        if self.app_env == "production" and self.auth_mode == "local_demo":
            raise ValueError("AUTH_MODE=local_demo is not allowed when APP_ENV=production; configure bearer auth.")
        if self.app_env == "production" and not self.parsed_auth_tokens():
            raise ValueError("AUTH_TOKENS must be configured for production bearer auth.")
        return self

    def parsed_auth_tokens(self) -> dict[str, str]:
        raw = self.auth_tokens.strip()
        if not raw:
            return {}
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                return {str(k): str(v) for k, v in data.items() if str(k) and str(v)}
        except json.JSONDecodeError:
            # Fallback "token:user,token2:user2" format.
            result: dict[str, str] = {}
            for part in raw.split(","):
                if ":" in part:
                    token, user = part.split(":", 1)
                    if token.strip() and user.strip():
                        result[token.strip()] = user.strip()
            return result
        return {}


@lru_cache
def get_settings() -> Settings:
    return Settings()


def clear_settings_cache() -> None:
    get_settings.cache_clear()
