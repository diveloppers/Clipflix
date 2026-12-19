# ClipFlix

Turn long videos into viral vertical shorts. Runs entirely on Vercel + Supabase, usable from a phone.

## What it does
- Add a video by **YouTube link**, **file upload**, or **direct video link**.
- Prevents duplicate YouTube projects for the same account (offers to open the existing project).
- Fetches/checks the source first, then generates clips on demand.
- Downloads YouTube videos inside the Vercel Sandbox with `yt-dlp` (Python library, quality selectable up to 1080p for fetch; higher output qualities use the stored 1080p source). Fetch uses parallel fragments, 32 MB source-part uploads to the private Supabase `sources` bucket with retries, and saves completed stages plus a short-lived sandbox snapshot so Retry resumes instead of starting over.
- Transcribes with Groq Whisper and saves timestamped transcript segments (reused on reruns).
- Language options: Auto-detect (majority across sampled audio chunks, then passed explicitly to every transcription call), or pick a specific language. Detected language is saved with the transcript.
- Caption options: original-language captions or English translation (Groq translation endpoint when available, with LLM segment-translation fallback).
- Copy language options: write titles/hooks/summary/post copy in the video language or in English. The on-video hook uses the same language as captions.
- Uses AI to generate summary/chapters/topics and pick the best viral clip moments.
- Supports an optional AI query (e.g. “Funny moments”, “Key lessons”) to guide clip selection and insights.
- Output types: **Shorts** (multiple short clips), **Long cut** (10–15 min), or **Dub full video** (dub the whole video into other languages).
- **Render engine** choice on Quick clip, Clip studio and Story studio options:
  - **Fast (FFmpeg)** — the original renderer, quickest, simple burned-in captions.
  - **Animated (Remotion)** — animated TikTok-style captions (Pop, Karaoke bar, Box highlight, Typewriter, Bounce), hook title animation, progress bar, optional emoji, lower third, credit line, correct Arabic/Hebrew RTL with Noto fonts, and Ken Burns/crossfades for story videos. Slower and uses more of the free Hobby sandbox time.
  - The options screen shows the estimated animated render time per clip (and total) and a live browser preview using `@remotion/player` that costs nothing. The AI only chooses a template, caption preset, theme, emoji and hook from fixed allowlists; all props are validated with zod (`lib/remotionSchema.mjs`) before rendering.
- Per-clip cards show a **Fast** or **Animated** badge and a **Re-render animated** / **Re-render fast** action that re-renders only that clip with the other engine using its saved timings, transcript words and style plan.
- **Dub studio** (ElevenLabs): dub a full video into up to 3 target languages. Reuses saved transcript (transcribes first if missing), translates segments in LLM batches (DeepSeek first, then OpenRouter fallback) while keeping meaning/names/timing, merges short segments into natural sentences, synthesizes with ElevenLabs multilingual voices (3–4 parallel requests with retry/backoff), fits each segment to its time slot (can borrow the next silent gap, time-stretch 0.85x–1.25x, then auto-shortens/re-synthesizes if still too long), and builds one clean audio track on a silent timeline (numpy/soundfile). Original audio can be replaced or kept quietly in the background (~12%). Exports a dubbed MP4 (size-aware re-encode to stay under Supabase's free file limit), plus separate `.m4a` audio, `.srt`, and `.vtt` subtitle files per language. Optional burn-in captions in the target language. Includes a **Test dub (first 60 seconds)** mode (default) and a character estimate/warning before full runs. Synthesized pieces are cached (voice+text+model+settings hash) so reruns don’t spend characters again; character usage is logged in AI logs.
- Scores clips (hook, emotion, completeness, shareability), renders clips in selected formats (9:16, 1:1, 4:5, 16:9) with captions/hook overlay, and generates post copy. 16:9 is the natural default for long cuts.
- Multilingual captions: bundled static fonts (Anton, Montserrat, Poppins, Bebas Neue, Bangers, Noto Sans, Noto Sans Arabic) with a Font style choice and live preview wherever captions are offered, script-aware selection (Latin/Arabic/Cyrillic/Hebrew/Devanagari/CJK/Thai/etc.) with Noto fallback for Arabic and other non-Latin scripts, RTL shaping support checks, and a 1-second Arabic+Latin self-test before real renders. If captions cannot be rendered safely, clips still render without captions and the exact reason is shown in Activity.
- Generates a thumbnail for each clip and supports sharing (Web Share API, with file share when supported).
- Optional smart reframe (OpenCV face tracking) crops to follow the speaker for portrait/square formats; falls back to blurred background when no face is found.
- **Animation Studio**: make your own animated explainer or story video as 2D Stickman or 2D Cartoon (plus a 3D beta when a benchmark allows it). Start from a topic, idea or pasted script, or turn an existing project's transcript into an animation. Drawn 2D animation, not AI generated video.
- Project/library management: delete projects, delete all failed projects, and free stored source space while keeping generated clips and the transcript. Deleting projects removes source parts, clips, outputs and thumbnails from Supabase Storage. A **Keep source for re-runs** switch (default on) controls whether source parts are deleted automatically after a successful generation. Storage usage counts your `sources` + `clips` objects; uploads are blocked at 900 MB of the 1 GB free plan.

## How it works
1. Add a video in the **New** tab (YouTube, Upload, or Link).
2. **Fetch stage** (`/api/start`, stage `fetch`) downloads/checks the source. Browser uploads are split with `File.slice` into 32 MB parts and uploaded one by one to the private Supabase `sources` bucket at `{userId}/{projectId}/part-0001...` with retry and resume (already-uploaded parts with the right size are skipped). Cloud fetches (YouTube/direct links) store the same 32 MB parts from the sandbox. `projects.source_parts` stores the ordered `{path, size}` manifest. YouTube cloud fetch may be blocked; the phone helper is the reliable path.
3. When the source is ready, choose options (AI query, quality, output type/length, language/caption/copy language, output formats, caption/reframe options) and tap **Generate clips**.
4. **Generate stage** (`/api/start`, stage `generate`) runs in a Vercel Sandbox (Python runtime):
   - downloads every stored source part from the private `sources` bucket with the user's JWT and joins them in order into `source.mp4` (verifying sizes before probing)
   - extracts audio + transcribes (Groq Whisper, with auto language detection or explicit language) (reuses saved transcript on re-run)
   - optionally translates captions to English (Groq translation endpoint / LLM fallback)
   - generates insights (summary/chapters/topics)
   - picks and scores clips with AI (guided by your AI query when provided); long cuts use best-segment or highlights-reel selection
   - renders clips for each selected format with caption self-test/font checks (smart reframe/blur for 9:16/1:1/4:5; trim+captions for 16:9)
   - for **Dub full video** mode: translates transcript segments to each target language, generates ElevenLabs speech per segment (cached), fits timing, builds a dubbed audio track, renders a size-aware dubbed MP4 plus `.m4a`/`.srt`/`.vtt` exports, and stores output refs in project options
   - uploads clips/thumbnails to the Supabase `clips` bucket only. Outputs are never stored over 48 MB: long cuts and dubs use a duration-derived video bitrate (`(46 MB * 8 / duration) - audio bitrate`) and pick 1080p / 720p / 540p / 480p depending on the bitrate, with maxrate/bufsize and a post-encode size check that lowers and re-encodes if needed. The **Split into parts** output mode cuts long videos into playable parts under 45 MB and the player auto-advances
5. The project page shows clips, transcript, insights, and activity in realtime with specific progress and a time estimate while processing. The Transcript tab is searchable/timestamped and supports `.txt`/`.srt` export.
6. Finished projects can be rerun with a new AI query; reruns reuse the stored source and transcript and only redo AI + rendering.

## Render engines (FFmpeg vs Remotion)

### Fast (FFmpeg)
The default engine. A Python Vercel Sandbox downloads the stored source parts, renders each clip/story scene with FFmpeg and libass, and uploads results to Supabase Storage. It supports long cuts, dubs, added voiceover and stories of any length.

### Animated (Remotion)
- **What it is:** a separate Vercel Sandbox job (`render_remotion`) built with `@remotion/vercel` `createSandbox()` and `addBundleToSandbox()`. All `remotion` / `@remotion/*` packages are pinned to the same exact version (`4.0.550`), and `zod` is pinned to `4.6.7`. `npm run build` type-checks the Remotion project (`npm run typecheck:remotion`) and bundles it into `remotion-bundle/`, which `/api/start` includes via `outputFileTracingIncludes`.
- **How it renders:** the job downloads the private source parts from the Supabase `sources` bucket (or story images/audio from `clips`) with the user's JWT over REST, joins the parts, serves them to the renderer through a local Range-capable HTTP server inside the sandbox, and renders clips one after another with `concurrency: 2` on 4 vCPUs. Results are encoded with CRF/videoBitrate/encodingMaxRate limits and checked to stay under **48 MB**, then uploaded to the Supabase `clips` bucket with the user's JWT. A detached Node script reports progress to `jobs`, `projects` and `clips`, logs render seconds in `jobs.timings.remotionSeconds`, and calls `/api/stop` to end its own sandbox.
- **Style choice:** after clip picking, one LLM call (DeepSeek first, then the OpenRouter chain) picks template, caption preset, theme, emoji suggestions and hook per clip. The AI never writes or runs code; it only fills JSON validated by zod. User overrides in the UI win over AI choices. Invalid props fall back to safe defaults.
- **Limits and fallback:** Remotion is only used for clips and story videos up to **3 minutes**. Long cuts and dubs stay on FFmpeg and the reason is shown. Added clip voiceover forces FFmpeg. If an animated clip fails (or the animated job cannot start), ClipFlix queues an internal FFmpeg fallback job for that clip and records a warning in the Activity tab; clips are never left stuck in rendering.
- **Estimates and usage:** the options screen shows an estimated animated render time per clip before starting. Each animated job logs `jobs.timings.remotionSeconds`, and the Account page shows **“Remotion render time this month”** summed from those timings.
- **CPU cost:** animated rendering uses the free Hobby Vercel Sandbox (45-minute max session, 4 vCPUs). Remotion rendering is CPU-heavy and slower than FFmpeg, so the app shows estimates, limits animated output to 3 minutes, uses `concurrency: 2`, and keeps the Remotion browser bundle small. Prefer Fast for long videos or many clips.
- **Storage rule (hard):** Vercel Blob is not available/suspended. ClipFlix never uses `uploadToVercelBlob`, never uses Remotion template Blob storage, and never calls `renderMediaOnVercel({ detached: true })`. Source files, story assets, and rendered outputs live only in Supabase Storage (`sources` and `clips` buckets), accessed over REST with the user's JWT.
- **Remotion license:** Remotion is free for individuals and small companies and paid for larger companies. See https://remotion.dev/license — the app owner must check their own eligibility and buy a company license if required.

## Animation Studio

A workflow for original, drawn animation: the user writes or picks a topic, and an AI storyboard is turned into a 2D Stickman or Cartoon video (3D is a gated beta).

- **Entry:** the **Animation Studio** card in Create. Input is a topic/idea/script, or an existing project whose transcript is reused (the original project is never modified). Options: style, format (9:16, 16:9, 1:1), length (30/60/90/180s), theme + up to 3 accent colors, language, the ElevenLabs voice picker (or Auto / No voice), sound effects, and the existing caption style/size/position. The screen shows the estimated render time and ElevenLabs characters before starting.
- **Fixed vocabulary:** `remotion/animation/vocab.mjs` is the single source of truth (20 poses, 8 emotions, 12 backgrounds, 40 props, 8 camera moves, 8 transitions, 12 SFX, chart types, 14 stickman and 8 cartoon character presets, plus the Visual pack v2 lists: hand-drawn marks, overview shots, 12 stickers, bubble/narrator styles, 6 evidence cards, 4 chapter designs, crowd moods, 6 music moods and beat kinds). The AI prompt and the zod schema both import it.
- **Rig:** React + SVG skeleton (head, torso, upper/lower arms and legs). Poses are joint angles with springs/easing, a procedural walk/run cycle, seeded breathing and blinking, deterministic joint limits and two-bone IK for reaching props/targets. Faces come from the 8 emotions; mouth shapes follow narration word timings (or a character mapping). Cartoon adds filled shapes, outfits, hair, hats and fixed colors.
- **World:** 12 procedural SVG backgrounds with parallax and a ground line, the 40 props, camera moves, scene transitions, kinetic text, charts (real numbers only), and callouts.
- **Visual pack v2 (long-form storytelling and documentary):**
  - Hand-drawn reveals for text, lines, arrows, circles, underlines and boxes using SVG stroke-dashoffset with a seeded wobble; the whiteboard theme shows a moving drawing hand/pen.
  - Overview shots: an original vector world map, a country highlight that fills in with dropping pins, a dated timeline whose markers appear one by one with a travelling camera, and a wide-to-scene zoom.
  - 12 pop-up stickers (tick, cross, exclamation, question, star, heart, warning, money, lightbulb, clock, lock, fire) with a bouncy spring entry, wiggle and exit, attachable to a canvas position or a character.
  - Character speech/thought bubbles that follow the character and type out their text, plus narrator caption boxes in bar, card and tape styles.
  - Evidence cards: newspaper clipping, document with highlighted lines, sticky note, empty photo frame with a drawn icon, letter and poster, each sliding/dropping in with a slight rotation and a drop shadow.
  - Chapter title cards (number, title, optional subtitle) in 4 designs, an optional thin chapter progress bar, and a lower third for names and places.
  - Crowd scenes of 3 to 30 background stickmen or cartoon figures with seeded height/color/outfit variation that walk, stand, cheer or react, drawn as one efficient flat SVG.
  - Ambient background music synthesized from code in 6 moods (calm, tense, epic, sad, curious, upbeat) as gentle 8 second loops, automatically ducked under narration. Users can instead upload their own track (only used after ticking "I have the rights"), set the volume, or turn music Off.
  - Long-form pacing: the first scene is an 8–15 second hook and any scene over 6 seconds needs a new visual beat (camera move, sticker, text change or prop) at least every 6 seconds. The validator inserts safe default beats when the AI forgets one, and `holdSeconds` can hold a drawing a little longer.
- **Storyboard and safety:** `/api/animation/plan` asks the AI (DeepSeek first, then the OpenRouter chain) for JSON with 5–20 scenes and narration near 2.5 words/second. zod repairs every unknown id and clamps bad timings. A short check refuses sexual content, graphic violence, hate and harassment of real people.
- **Voicing and SFX:** the existing story voicing step (ElevenLabs with timestamps, cache, no silent skip) sets the real scene lengths. The 12 sound effects and the ambient music are synthesized in Python (original WAVs, no downloaded audio), then narration, effects and ducked music are mixed.
- **Preview and editor:** `@remotion/player` previews the real composition scene by scene for free. The storyboard screen edits narration, character, pose, emotion, background, props, camera, hand-drawn marks, overview shots, stickers, bubbles, evidence cards, crowd and chapter cards, music mood/volume/upload, adds/deletes/reorders scenes, regenerates one scene with an AI instruction, and has the voice/render buttons.
- **Render:** a sandbox job (`render_animation`) uses the same Remotion bundle setup. It renders `AnimationVideo`, reports per-scene progress, encodes size-aware under 46 MB, uploads to the Supabase `clips` bucket under `{userId}/{projectId}/animation/`, and saves a `clips` row with `kind = 'animation'`, a real still-frame thumbnail and the plan. One retry runs at 720p with concurrency 1; then it fails with the exact error while keeping the storyboard and preview. There is no FFmpeg fallback.
- **3D beta:** only enabled when a sandbox benchmark estimates a 60 second 3D render under 15 minutes. This deployment does not have `@remotion/three`, so the 3D style is hidden and the Account page's **Test 3D** button explains why.
- **No SQL needed:** animation projects are `source_type = 'idea'` with `projects.storyboard` / `projects.options`, and outputs are `clips.kind = 'animation'` (the column already exists).
- **Dev gallery:** `/dev/gallery` shows every pose, emotion, character, prop, background and Visual pack v2 element, plus a free one minute demo storyboard fixture that uses all the new elements.

### Database
`supabase/migrations/0010_clips_engine_template.sql` adds `clips.engine` (text, default `'ffmpeg'`) and `clips.template` (text). Apply it with the other migrations in order.

## Stack
Next.js 15 (App Router), Supabase (Postgres, Auth, Realtime, Storage), Vercel Sandbox (Python and Node for Remotion), FFmpeg (imageio-ffmpeg), Remotion 4.0.550 (`@remotion/vercel`, `@remotion/renderer`, `@remotion/player`), zod 4.6.7, yt-dlp, OpenCV, Groq, DeepSeek/OpenRouter.

## Setup
1. `cp .env.example .env.local` (Supabase public values are prefilled for the `clipflix` project).
2. Apply `supabase/migrations/*.sql` in order in Supabase SQL editor. `0009_sources_bucket.sql` creates the private `sources` bucket (50 MB per file), its own-folder policies, and the `projects.source_parts` / `projects.keep_source` columns. `0010_clips_engine_template.sql` adds `clips.engine` and `clips.template` for the render engine choice.
3. Clip outputs use the existing Supabase `clips` bucket. No Vercel Blob store or Blob token is needed for either engine. Do not set `BLOB_READ_WRITE_TOKEN`; all storage is Supabase-only.
4. Animated (Remotion) rendering needs no extra environment variables beyond Supabase and the AI keys below — the Remotion sandbox is created on demand with your Vercel project credentials.
5. In Vercel, set environment variables (no real values in repo). See the full list below.
6. Deploy: push to GitHub and import the repo in Vercel, or run `vercel --prod`.
7. Open the app and sign up.

### Vercel environment variables

| Name | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | required | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | required | Supabase publishable/anon key. |
| `GROQ_API_KEY` | required | Used for transcription and related AI steps. |
| `OPENROUTER_API_KEY` | required unless `DEEPSEEK_API_KEY` is set | LLM access via OpenRouter. |
| `DEEPSEEK_API_KEY` | optional | Used first for LLM calls when set. |
| `DEEPSEEK_MODEL` | optional | Default: `deepseek-chat`. |
| `ELEVENLABS_API_KEY` | optional | Enables ElevenLabs voiceover; set in Vercel only, never in browser/DB. |
| `CLOUDFLARE_ACCOUNT_ID` | optional | Enables Story studio image generation via Cloudflare Workers AI; set in Vercel only. |
| `CLOUDFLARE_API_TOKEN` | optional | Cloudflare Workers AI token for Story studio; set in Vercel only, never in browser/DB. |
| `OPENROUTER_MODELS` | optional | Comma-separated model IDs override/fallback chain. |
| `YT_COOKIES` | optional | Netscape cookies.txt content for YouTube downloads. |
| `YTDLP_PROXY` | optional | Proxy URL for YouTube downloads. |
| `SANDBOX_SNAPSHOT_ID` | optional | Reuse a prebuilt Vercel Sandbox snapshot for faster starts. |
| `SANDBOX_SNAPSHOT_VERSION` | optional | Dependency version hash printed by Account → Prepare fast worker; a mismatched snapshot is ignored. |
| `WORKER_BACKEND` | optional | `github` (default) or `vercel`. Only switch for the worker backend. |
| `GITHUB_WORKER_TOKEN` | required when `WORKER_BACKEND=github` | GitHub token with Actions read/write for this repo. |
| `GITHUB_WORKER_REPO` | optional | Default: `diveloppers/Clipflix`. |
| `GITHUB_WORKER_WORKFLOW` | optional | Default: `worker.yml`. |
| `GITHUB_WORKER_REF` | optional | Default: `main`. |

### Free cloud worker on GitHub Actions
When the Vercel Sandbox quota is used up, use the GitHub worker backend (`WORKER_BACKEND=github`, the default) plus `GITHUB_WORKER_TOKEN`. See `docs/github-worker.md` for the one-time setup (workflow must be on `main`). The legacy `WORKER_MODE` variable is ignored.

### GitHub Actions secrets

Set these as repository Actions secrets (names only; never commit values):

| Name | Required | Notes |
|---|---|---|
| `SUPABASE_URL` | required | Supabase project URL used by the worker. |
| `SUPABASE_SERVICE_ROLE_KEY` | required | Service role key for worker DB/storage access; keep in GitHub secrets only. |
| `GROQ_API_KEY` | required | Checked by the worker test/pipeline jobs. |
| `OPENROUTER_API_KEY` | required | Checked by the worker test/pipeline jobs. |
| `DEEPSEEK_API_KEY` | required | Checked by the worker test/pipeline jobs. |
| `ELEVENLABS_API_KEY` | required | Checked by the worker test/pipeline jobs. |
| `CLOUDFLARE_ACCOUNT_ID` | required | Checked by the worker test/pipeline jobs. |
| `CLOUDFLARE_API_TOKEN` | required | Checked by the worker test/pipeline jobs. |

## Reliability, speed and quality

- **Statuses:** `lib/statuses.mjs` (mirrored by `pipeline/statuses.py` and the inline constants in `pipeline.py`) is the only source of project/job/clip statuses. `tools/test_status_constants.mjs` fails if code writes a status outside it. Migration `0013_relax_status_checks.sql` relaxes the database checks to a slug pattern.
- **Final statuses never flip a finished project to failed:** final job/project writes retry 3 times with backoff, then warn. A project that already has a ready output ends as `done`.
- **Storage deletes:** every path is normalised (no empty strings, leading slash, URL or wrong bucket), deletes run in batches of 50, a missing object counts as deleted, and a failed delete never blocks a run or a retry.
- **Sandbox uploads:** `/api/start` creates Supabase signed upload URLs (about 2 hours) for the expected outputs while the user is signed in. The sandbox uploads with those URLs (4 attempts, exponential backoff) and verifies the object, so a render no longer dies when the user JWT expires after an hour.
- **Per-step errors:** failure messages name the step (download, transcribe, AI, render, upload, voice) and the Activity tab offers a button to retry just that step.
- **Timings:** every job writes stage timings to `jobs.timings` and Activity shows them. See `docs/speed-report.md`.
- **Polling:** Realtime is the main path; only one 15 second fallback poll runs while a job is active, and nothing polls in a hidden tab. Storage usage is cached for 60 seconds and refreshed after uploads/deletes.
- **Uploads from the phone:** source parts upload 3 at a time with resume, speed, time left and a slow-connection warning.
- **Captions:** translation is per clip (only that clip's words, one batched call, timing kept, RTL safe). Clips show `Captions: English (translated from Arabic)` and Activity records each translation. A failed translation keeps the original text with a warning. In animations, captions are paged 2–4 words at a time and can be translated without changing the narration voice.
- **Animation audio:** narration is normalised to about −16 LUFS, sound effects sit about 10 dB lower with ducking and a soft limiter, and the real level is checked with `ffmpeg volumedetect`. A missing or too-quiet voice shows “Voice missing or too quiet” in Activity and is remixed.

## Phone download helper (Termux, recommended for YouTube)

YouTube cloud downloads can be blocked. The reliable path is to download on your phone and upload the source to ClipFlix.

1. Install Termux packages:
   ```bash
   pkg install nodejs-lts yt-dlp ffmpeg
   ```
2. Clone this repo in Termux and install dependencies:
   ```bash
   cd ~
   git clone <your-repo-url> clipflix-app
   cd clipflix-app
   npm install
   ```
3. Set your ClipFlix login (used to create the project in your account):
   ```bash
   export CLIPFLIX_EMAIL="you@example.com"
   export CLIPFLIX_PASSWORD="your-password"
   ```
4. Download a YouTube video and upload it to ClipFlix:
   ```bash
   node ~/clipflix-app/tools/clipflix-dl.mjs "https://www.youtube.com/watch?v=..."
   ```
   Optional quality:
   ```bash
   node ~/clipflix-app/tools/clipflix-dl.mjs "https://www.youtube.com/watch?v=..." --quality 1080
   ```
5. Optional shell alias:
   ```bash
   alias cfdl='node ~/clipflix-app/tools/clipflix-dl.mjs'
   # then:
   cfdl "https://www.youtube.com/watch?v=..."
   ```

The script signs in to Supabase, downloads the video locally with yt-dlp, creates the project, uploads it to Supabase Storage in 32 MB parts to the private `sources` bucket with a terminal progress bar and retries, marks it ready, and prints the project link. It caches a refresh token in `~/.clipflix.json` (mode 600) so you don't have to retype credentials every time.

## Notes
- YouTube downloads can be blocked by YouTube from cloud IPs. If that happens, use the phone download helper above (recommended) or upload the file manually.
- For YouTube videos longer than 60 minutes, ClipFlix processes only the first 60 minutes.
- Old projects whose source was stored in the suspended Vercel Blob store show “This old source was stored in the suspended Blob store, please upload it again” instead of failing with an error.
- Hobby sandbox limit is 45 minutes; the app sets that maximum and logs the sandbox id, configured/actual timeout, elapsed time and stop reason. A healthy running job is protected by heartbeats and is never superseded by a refresh/duplicate start; fetch failures keep a 12-hour resume snapshot for Retry. Long cuts are limited to 3 outputs per run; the UI warns when a long-cut render may be too heavy. Prefer 1-2 formats for long cuts.
- Clip outputs are stored only in Supabase Storage and are never over 48 MB per file (free plan limit is 50 MB per file, ~1 GB total). Long cuts are compressed to fit; use the **Split into parts** output mode for playable parts under 45 MB. Old Vercel Blob links are shown as unavailable and never crash the app.
- Dub studio is for videos you own. It uses one voice per language, has no lip sync, and only keeps background sounds when “Keep original audio” is selected (quiet background). Use the test dub (first 60s) to check voice/translation before a full run. ElevenLabs character usage depends on your plan.
- Story studio turns your own transcript, topic, or script into an illustrated slideshow-style video (AI pictures + voice + captions). Scripts are written by a professional-scriptwriter prompt (strong hook, clear arc, emotion, vivid natural spoken lines, payoff ending), then critiqued and rewritten by separate LLM passes; tone can be Cinematic, Emotional, Funny or Documentary, and explainers carry a strict no-invented-facts rule. Image prompts require shot type, lighting and repeated consistent character details. Before voiceover, narration is proofread by a second LLM pass and numbers, dates, symbols and abbreviations are normalized for the chosen language. Each storyboard has an editable pronunciation list and a per-scene voice preview. Story narration uses the best ElevenLabs multilingual model available on the account's plan (prefers Eleven v4, then v3, then Multilingual v2, with automatic fallback if the plan rejects a model), sends the language code, and uses explicit stable voice settings. It is not full animation. Use only content you own or have rights to, and add real new value/angle for each remix (mass-produced repetitive videos may not be monetized by YouTube). Images use Cloudflare Workers AI (FLUX.2 Klein 4B) generated at the selected native aspect ratio (9:16, 16:9, 1:1, 4:5) so subjects are composed for the frame without cropped heads; pricing is ~26.05 neurons per 512×512 output tile (free tier limit applies, ~64 images/day for 9:16 at 720×1280).
- Voice picker shows built-in ElevenLabs premade voices immediately, loads the full account voice list with a 30-minute cache, an 8-second timeout and one automatic retry, and offers All / Male / Female filters plus voice samples. Auto voice selection respects the chosen gender filter (for clip voiceover, story narration and dub).
- Captions use bundled fonts and a render self-test. The selected Font style (Anton, Montserrat, Poppins, Bebas Neue, Bangers, or Noto Sans) is saved with the project and burned into clips, stories, and dub captions; Arabic and other non-Latin scripts fall back to Noto. If a required script/font/render check fails, the clip is still rendered without captions and the reason is recorded in Activity.
- Only process content you own or have permission to use.
- After creating your account, disable public signups in Supabase (Authentication > Sign In / Providers).

## Live app
https://clipflix-diveloppers.vercel.app
