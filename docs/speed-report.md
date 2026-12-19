# Speed report

Measured on the live database/logs before this change, plus local measurements
of the new code. Numbers that need a deployed one-hour run are marked
**needs production run** and are never guessed.

## Request counts before (12 hours of live logs)

| Request | 12 h | per hour |
| --- | ---: | ---: |
| `PATCH /jobs` | 1,967 | ~164 |
| `GET /projects` | 1,262 | ~105 |
| `rpc my_storage_usage` | 710 | ~59 |
| `GET /auth/user` | 1,259 | ~105 |
| `GET /settings` | 470 | ~39 |
| `GET /ai_logs` | 460 | ~38 |
| `GET /transcripts` | 454 | ~38 |

The project page polled every 10 s and refetched the transcript, AI logs,
settings and storage usage on every tick, even when nothing changed.

## What changed

- **Realtime first.** The project and library pages use Supabase Realtime for
  jobs/projects/clips/transcripts. Polling is now a single 15 s fallback and
  only runs while a job is queued or running.
- **Hidden tabs stop polling.** Every poll and Realtime handler checks
  `document.hidden`; nothing is requested in a background tab.
- **Aux data caching.** The transcript, AI logs and settings are cached for 60 s
  (settings 5 min) and reused across refreshes. The transcript cache is
  invalidated by its Realtime event.
- **Storage usage caching.** `my_storage_usage` is cached for 60 s per user and
  invalidated after uploads and deletes.
- **Progress throttle.** Job progress is written at most once per 3 s and only
  when the value changed (pipeline and Remotion renderer).

Expected effect: the always-on 10 s poll disappears. In a quiet hour the only
steady traffic is Realtime; in an active hour the fallback is ~240 requests/hour
instead of ~360, and the auxiliary queries drop from every tick to at most
~60/hour each. **The exact new one-hour counts need a production run**; the
method is to repeat the same log query after deploying.

Simulated one-hour budget from the actual rules (tools/test_polling_budget.mjs):

| Scenario | Fallback polls | Project loads | Transcript | AI logs | Settings | Storage usage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before (always polling) | 360 | 360 | 360 | 360 | 360 | 360 |
| Active job, visible | 240 | 240 | 60 | 60 | 12 | 60 |
| Active job, hidden tab | 0 | 0 | 0 | 0 | 0 | 0 |
| No job, visible | 0 | 0 | 1 | 1 | 1 | 1 |

## Measured locally

| Measurement | Result |
| --- | --- |
| Caption paging, 32-word narration with no pauses | 8 pages (2-4 words each), no page over ~1.5 s |
| Source upload | 3 parts in parallel (was 1), speed and time-left shown |
| Storage delete batches | max 50 paths per request (was 100) |
| Delete flow tests | all pass, missing objects count as deleted |
| Status constants scan | 102 files, no unknown status |

## Biggest costs (from the timing fields and the live evidence)

1. **Sandbox startup and dependency install.** `pip install -r
   requirements.txt` runs on every job. This is why the worker snapshot
   (`SANDBOX_SNAPSHOT_ID` + `SANDBOX_SNAPSHOT_VERSION`) exists: install once,
   reuse it, and fall back to a normal install when the version hash changes.
2. **Groq transcription.** Now 3 chunks in parallel with 429 backoff, and the
   extracted audio parts and saved transcript are reused.
3. **Remotion rendering.** Concurrency now follows the vCPU count, and the
   720p retry uses `ultrafast` x264.
4. **Source upload from the phone** (about a minute per 32 MB part on the
   observed connection). Now 3 parts in parallel with resume, speed and ETA.

## Timing fields

Every job records timings in `jobs.timings` and the Activity tab shows them:

- `queue_wait_ms`, `sandbox_start_ms`, `dependency_setup_ms`
- `download_ms`, `fetch_download_ms`, `fetch_upload_ms`, `audio_extract_ms`
- `transcription_ms` (+ `transcription_reused`), `groq_chunks[]`
- `ai_ms`, `ai_calls[]` (tag, model, ms, ok)
- `renders[]` (clip, render_ms, upload_ms), `upload_ms`
- `sandbox_stop` (who stopped it and why)
