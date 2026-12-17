# Pose evaluation tooling (optional)

Local-only tooling. It never uploads files or connects to external services.

## Shared synthetic fixtures (including Phase 2 plank hold)

Run from the repository root:

```bash
python3 tools/pose-eval/evaluate_fixtures.py \
  --manifest fixtures/manifest.json \
  --fixtures-root fixtures \
  --out docs/eval/python-fixture-analysis.json
```

This computes joint-angle ranges from the shared synthetic landmarks using source
pixel dimensions and checks fixture geometry (including the Phase 2 plank hold
fixture). The TypeScript motion/isometric engines are the source of truth for rep
and hold counting; `pnpm --filter @motioncoach/motion-engine eval:fixtures` produces
`docs/eval/synthetic-results.json`.

## Optional local video evaluation (Phase 3)

```bash
cd tools/pose-eval
uv sync --extra video

# Single clip
uv run python evaluate_video.py --video /path/to/consented-clip.mp4 --exercise-id biceps-curl

# Batch with annotations (local manifest)
uv run python evaluate_video.py --manifest local-clips.json --out report.json
```

Example local manifest (`local-clips.json`, never commit private paths/data):

```json
{
  "clips": [
    {
      "video": "/path/to/with-consent/curl-side.mp4",
      "exercise_id": "biceps-curl",
      "camera_view": "side",
      "expected_reps": 5,
      "label": "real_holdout"
    }
  ]
}
```

The tool reports frames processed, tracking/visibility coverage, inference latency
p50/p95, and observed joint-angle range; expected annotations are echoed so results
can be compared with the shared TypeScript engine. It does not upload or retain
frames and does not itself claim rep-count accuracy.

Use only video you recorded with consent or that is properly licensed. Do not use
private gym footage, copyrighted clips, or any clip you are not allowed to process.

For browser model latency/throughput validation, use
`node apps/web/scripts/validate-pose.mjs <clip.y4m> <out.json> [baseURL]` against the
running production build (see `docs/EVALUATION.md`).
