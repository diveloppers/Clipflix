# Cloud worker on GitHub Actions

ClipFlix can run its cloud worker on GitHub Actions instead of Vercel Sandbox.
This is useful when the Vercel Sandbox quota is exhausted (for example on a
Hobby plan).

The worker still talks to Supabase exactly like before. GitHub only provides
the compute: a runner checks out this repository, downloads the job config, and
runs `pipeline/pipeline.py` or `lib/remotionRenderScript.mjs`.

## How it works

1. `/api/start` builds the same job config as before, uploads it to the private
   `sources` bucket, and creates a signed download URL (6 hours).
2. It dispatches `.github/workflows/worker.yml` with `mode`, `configUrl`,
   `projectId`, `jobId` and `stage`.
3. The runner downloads the config, injects the ffmpeg path (and the service
   role key when configured), then runs the pipeline. Progress and results are
   written to Supabase by the pipeline itself.
4. API keys stay inside the config file in Supabase Storage - they never appear
   in the workflow inputs or the Actions event payload.

## One-time setup

1. **Merge the workflow into `main`.** GitHub only dispatches workflows that
   exist on the default branch.

2. **Create a GitHub token** with Actions write access:

   ```bash
   gh auth token          # reuse the CLI token (classic, has repo scope)
   ```

   Or create a fine-grained token with `Actions: Read and write` on the repo.

3. **Add it to Vercel** (and `.env.local` for local dev):

   ```bash
   WORKER_BACKEND=github
   GITHUB_WORKER_TOKEN=<token>
   # optional overrides
   GITHUB_WORKER_REPO=diveloppers/Clipflix
   GITHUB_WORKER_WORKFLOW=worker.yml
   GITHUB_WORKER_REF=main
   ```

4. **Add the Supabase service role key as a repo secret** (recommended):

   ```bash
   gh secret set SUPABASE_SERVICE_ROLE_KEY
   ```

   Why: a GitHub job can run for hours while the user JWT expires after about
   one hour. With the service key the worker keeps database and storage access
   for the whole run. Without it, jobs longer than ~1 hour can fail.

5. Push the workflow to `main`.

## Notes and limits

- GitHub Actions gives 2,000 minutes per month on private repos (unlimited on
  public repos), 6 hours per job. The workflow timeout is 350 minutes.
- Runners can queue for a few minutes. In GitHub mode a running job is treated
  as fresh for 30 minutes instead of 5, so a queued job is not marked stale.
- The worker runs the code from the dispatched ref (`main` by default). Push
  your changes before starting a job.
- Remotion mode installs node dependencies and builds the bundle on the runner,
  so it starts slower than the Vercel sandbox.
- Set `WORKER_BACKEND=vercel` to use Vercel Sandbox instead of GitHub Actions. The legacy `WORKER_MODE` variable is ignored.
