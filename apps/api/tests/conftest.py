from __future__ import annotations

import atexit
import os
import shutil
import socket
import subprocess
import sys
import tempfile
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import pytest
import pytest_asyncio

API_DIR = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start_local_postgres() -> tuple[str, callable]:
    initdb = shutil.which("initdb")
    pg_ctl = shutil.which("pg_ctl")
    createdb = shutil.which("createdb")
    if not (initdb and pg_ctl and createdb):
        raise RuntimeError(
            "PostgreSQL binaries not found and TEST_DATABASE_URL is not set. "
            "Start Postgres (e.g. docker compose up db) and set TEST_DATABASE_URL."
        )
    data_dir = Path(tempfile.mkdtemp(prefix="motioncoach-pg-"))
    port = _free_port()
    subprocess.run(
        [initdb, "-D", str(data_dir), "-U", "postgres", "--auth=trust"],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    log_file = data_dir / "pg.log"
    subprocess.run(
        [pg_ctl, "-D", str(data_dir), "-o", f"-p {port} -k /tmp", "-l", str(log_file), "start"],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    subprocess.run(
        [createdb, "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "motioncoach_test"],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    def stop() -> None:
        subprocess.run(
            [pg_ctl, "-D", str(data_dir), "stop", "-m", "immediate"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        shutil.rmtree(data_dir, ignore_errors=True)

    return (
        f"postgresql+psycopg://postgres@127.0.0.1:{port}/motioncoach_test",
        stop,
    )


def _configure_environment() -> None:
    test_url = os.environ.get("TEST_DATABASE_URL")
    stop_callback = None
    if test_url:
        if test_url.startswith("postgresql://") or test_url.startswith("postgres://"):
            test_url = test_url.replace("postgresql://", "postgresql+psycopg://", 1).replace(
                "postgres://", "postgresql+psycopg://", 1
            )
    else:
        test_url, stop_callback = _start_local_postgres()
        atexit.register(stop_callback)
    os.environ["DATABASE_URL"] = test_url
    os.environ["APP_ENV"] = "test"
    os.environ["AUTH_MODE"] = "bearer"
    os.environ["AUTH_TOKENS"] = '{"token-alice":"alice","token-bob":"bob"}'
    os.environ["APP_ORIGIN"] = "http://localhost:3000"
    os.environ["INTEGRATIONS_ENABLED"] = "false"
    os.environ["INTEGRATION_APPROVED"] = "false"
    os.environ["RATE_LIMIT_PER_MINUTE"] = "5000"
    os.environ["LOG_LEVEL"] = "WARNING"
    os.environ["_MOTIONCOACH_PG_DSN"] = test_url.replace("postgresql+psycopg://", "postgresql://", 1)


_configure_environment()


def _run_migrations() -> None:
    import psycopg

    dsn = os.environ["_MOTIONCOACH_PG_DSN"]
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;")
    env = os.environ.copy()
    env["DATABASE_URL"] = os.environ["DATABASE_URL"]
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=str(API_DIR),
        env=env,
        check=True,
        stdout=subprocess.DEVNULL,
    )


@pytest.fixture(scope="session", autouse=True)
def migrated_database() -> Iterator[None]:
    _run_migrations()
    yield
    import asyncio

    from app.core.db import dispose_engine

    asyncio.run(dispose_engine())


@pytest_asyncio.fixture(autouse=True)
async def clean_db(migrated_database: None) -> AsyncIterator[None]:
    from sqlalchemy import text

    from app.core.db import get_session_factory
    from app.services.seed import seed_exercises

    async with get_session_factory()() as session:
        await session.execute(
            text(
                "TRUNCATE TABLE integration_outbox, sync_operations, workout_sets, "
                "workout_sessions, plan_exercises, workout_plans, exercise_definitions, users "
                "RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
        await seed_exercises(session)
    yield


@pytest.fixture
def app(migrated_database: None):
    from app.core.config import clear_settings_cache, get_settings
    from app.main import create_app

    clear_settings_cache()
    application = create_app(get_settings())
    return application


@pytest_asyncio.fixture
async def client(app) -> AsyncIterator[object]:
    import httpx

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


@pytest_asyncio.fixture
async def db_session() -> AsyncIterator[object]:
    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        yield session


@pytest.fixture
def alice_headers() -> dict[str, str]:
    return {"Authorization": "Bearer token-alice"}


@pytest.fixture
def bob_headers() -> dict[str, str]:
    return {"Authorization": "Bearer token-bob"}
