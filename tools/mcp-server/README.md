# MotionCoach AI read-only MCP server (optional, Phase 3)

Exposes **read-only** tools over the authenticated MotionCoach API for assistants:

- `list_workouts(limit, cursor)` — confirmed session summaries
- `get_session(session_id)` — one confirmed session with sets
- `summarize_progress(limit)` — aggregate confirmed reps, plank seconds and duration

There are **no write tools**, no raw video/landmark access and no direct
Notion/Google Sheets access. Data comes from `GET /api/v1/history` and
`GET /api/v1/sessions/{id}` scoped by the API user.

## Run

```bash
cd tools/mcp-server
uv sync --python 3.12
MOTIONCOACH_API_URL=http://127.0.0.1:8100 \
MOTIONCOACH_API_TOKEN=<bearer-token-if-not-local-demo> \
uv run python server.py
```

For local demo mode, start the API on localhost (`AUTH_MODE=local_demo`) and omit
the token. For any non-local/production API, configure server-side bearer tokens
and pass one here; never embed tokens in the repository.

## Tests

```bash
cd tools/mcp-server && uv run pytest
```
