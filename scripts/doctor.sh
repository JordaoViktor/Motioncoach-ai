#!/usr/bin/env bash
set -u

fail=0

check() {
  local name="$1"
  shift
  if command -v "$name" >/dev/null 2>&1; then
    echo "[ok] $name: $(command -v "$name")"
  else
    echo "[missing] $name"
    fail=1
  fi
}

check node
check pnpm
check uv
check python3

echo "[info] node $(node -v 2>/dev/null || echo '?')"
echo "[info] pnpm $(pnpm -v 2>/dev/null || echo '?')"
echo "[info] uv $(uv --version 2>/dev/null || echo '?')"

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  echo "[ok] docker daemon reachable"
else
  echo "[warn] docker daemon unavailable (use local PostgreSQL binaries for tests; compose needs Docker)"
fi

if command -v initdb >/dev/null 2>&1; then
  echo "[ok] local PostgreSQL binaries available"
elif [ -n "${TEST_DATABASE_URL:-}" ]; then
  echo "[ok] TEST_DATABASE_URL configured"
else
  echo "[warn] neither local PostgreSQL binaries nor TEST_DATABASE_URL; API tests need one"
fi

if [ -f apps/web/public/models/pose_landmarker_lite.task ]; then
  echo "[ok] pose model present"
else
  echo "[warn] pose model missing — run: make setup (or node tools/setup-assets.mjs)"
fi

if [ -f apps/web/public/wasm/vision_wasm_internal.wasm ]; then
  echo "[ok] MediaPipe WASM present"
else
  echo "[warn] MediaPipe WASM missing — run: node tools/setup-assets.mjs"
fi

if [ -f apps/web/public/icons/icon-192.png ] && [ -f apps/web/public/icons/icon-512.png ]; then
  echo "[ok] PWA icons present"
else
  echo "[warn] PWA icons missing — run: node tools/generate-icons.mjs"
fi

if [ -f pnpm-lock.yaml ] && [ -f apps/api/uv.lock ]; then
  echo "[ok] lockfiles present"
else
  echo "[warn] lockfiles missing (pnpm-lock.yaml / apps/api/uv.lock)"
fi

exit "$fail"
