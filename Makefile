SHELL := /bin/bash
.DEFAULT_GOAL := help

.PHONY: help setup dev api-dev web-dev infra-up migrate seed test test-web test-api test-mcp \
	lint typecheck e2e doctor down fixtures eval openapi openapi-check build assets

help:
	@echo "MotionCoach AI targets:"
	@echo "  make setup        Install JS/Python deps, icons and pinned model/WASM assets"
	@echo "  make dev          Run FastAPI (127.0.0.1:8000) and Next.js (localhost:3000)"
	@echo "  make infra-up     Start PostgreSQL via Docker Compose"
	@echo "  make migrate      Run Alembic migrations"
	@echo "  make seed         Seed exercises and DEMO ABC plans"
	@echo "  make test         Run web and API automated tests (also see test-mcp)"
	@echo "  make lint         Run ESLint and Ruff"
	@echo "  make typecheck    Run TypeScript and Mypy"
	@echo "  make e2e          Install Chromium if needed and run Playwright E2E"
	@echo "  make doctor       Check local toolchain and assets"
	@echo "  make down         Stop Docker Compose services"
	@echo "  make fixtures     Regenerate synthetic landmark fixtures"
	@echo "  make eval         Evaluate motion engine on synthetic fixtures"
	@echo "  make openapi      Regenerate OpenAPI JSON and TypeScript types"
	@echo "  make build        Production build of the Next.js app"

setup:
	pnpm install
	cd apps/api && uv sync --python 3.12
	node tools/generate-icons.mjs
	node tools/setup-assets.mjs
	@if [ ! -f .env ]; then cp .env.example .env && echo "Created .env from .env.example"; fi

assets:
	node tools/setup-assets.mjs

dev:
	@trap 'kill 0' EXIT; \
	(cd apps/api && uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000) & \
	(pnpm --filter @motioncoach/web dev) & \
	wait

api-dev:
	cd apps/api && uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

web-dev:
	pnpm --filter @motioncoach/web dev

infra-up:
	docker compose up -d db

migrate:
	cd apps/api && uv run alembic upgrade head

seed:
	cd apps/api && uv run python -m app.services.seed

test: test-web test-api

test-web:
	pnpm test

test-api:
	cd apps/api && uv run pytest

test-mcp:
	cd tools/mcp-server && uv sync --python 3.12 && uv run pytest

lint:
	pnpm lint
	cd apps/api && uv run ruff check app tests

typecheck:
	pnpm typecheck
	cd apps/api && uv run mypy app

e2e:
	cd apps/web && pnpm exec playwright install chromium
	pnpm e2e

doctor:
	bash scripts/doctor.sh

down:
	docker compose down

fixtures:
	pnpm fixtures:generate

eval: fixtures
	pnpm --filter @motioncoach/motion-engine eval:fixtures

openapi:
	cd apps/api && uv run python -m app.tools.export_openapi
	pnpm --filter @motioncoach/contracts generate:api

openapi-check: openapi
	git diff --exit-code packages/contracts/openapi.json packages/contracts/src/api-generated.ts

build:
	pnpm build
