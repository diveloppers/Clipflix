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
- **Dub studio** (ElevenLabs): dub a full video into up to 3 target languages. Reuses saved transcript (transcribes first if missing), translates segments in LLM batches (DeepSeek first, then OpenRouter fallback) while keeping meaning/names/timing, merges short segments into natural sentences, synthesizes with ElevenLabs multilingual voices (3–4 parallel requests with retry/backoff), fits each segment to its time slot (can borrow the next silent gap, time-stretch 0.85x–1.25x, then auto-shortens/re-synthesizes if still too long), and builds one clean audio track on a silent timeline (numpy/soundfile). Original audio can be replaced or kept quietly in the background (~12%). Exports a dubbed MP4 (size-aware re-encode to stay under Supabase's free file limit), plus separate `.m4a` audio, `.srt`, and `.vtt` subtitle files per language. Optional burn-in captions in the target language. Includes a **Test dub (first 60 seconds)** mode (default) and a character estimate/warning before full runs. Synthesized pieces are cached (voice+text+model+settings hash) so reruns don’t spend characters again; character usage is logged in AI logs.
- Scores clips (hook, emotion, completeness, shareability), renders clips in selected formats (9:16, 1:1, 4:5, 16:9) with captions/hook overlay, and generates post copy. 16:9 is the natural default for long cuts.
- Multilingual captions: bundled static fonts (Anton, Montserrat, Poppins, Bebas Neue, Bangers, Noto Sans, Noto Sans Arabic) with a Font style choice and live preview wherever captions are offered, script-aware selection (Latin/Arabic/Cyrillic/Hebrew/Devanagari/CJK/Thai/etc.) with Noto fallback for Arabic and other non-Latin scripts, RTL shaping support checks, and a 1-second Arabic+Latin self-test before real renders. If captions cannot be rendered safely, clips still render without captions and the exact reason is shown in Activity.
- Generates a thumbnail for each clip and supports sharing (Web Share API, with file share when supported).
- Optional smart reframe (OpenCV face tracking) crops to follow the speaker for portrait/square formats; falls back to blurred background when no face is found.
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

## Stack
Next.js 15 (App Router), Supabase (Postgres, Auth, Realtime, Storage), Vercel Sandbox (Python), FFmpeg (imageio-ffmpeg), yt-dlp, OpenCV, Groq, DeepSeek/OpenRouter.

## Setup
1. `cp .env.example .env.local` (Supabase public values are prefilled for the `clipflix` project).
2. Apply `supabase/migrations/*.sql` in order in Supabase SQL editor. `0009_sources_bucket.sql` creates the private `sources` bucket (50 MB per file), its own-folder policies, and the `projects.source_parts` / `projects.keep_source` columns.
3. Clip outputs use the existing Supabase `clips` bucket. No Vercel Blob store or Blob token is needed.
4. In Vercel, set environment variables (no real values in repo):
   - `GROQ_API_KEY` (required)
   - `OPENROUTER_API_KEY` (required unless `DEEPSEEK_API_KEY` is set)
   - `DEEPSEEK_API_KEY` (optional, used first for LLM calls when set)
   - `DEEPSEEK_MODEL` (optional, default: `deepseek-chat`)
   - `ELEVENLABS_API_KEY` (optional, enables ElevenLabs voiceover; set in Vercel only, never in browser/DB)
   - `CLOUDFLARE_ACCOUNT_ID` (optional, enables Story studio image generation via Cloudflare Workers AI; set in Vercel only)
   - `CLOUDFLARE_API_TOKEN` (optional, Cloudflare Workers AI token for Story studio; set in Vercel only, never in browser/DB)
   - `OPENROUTER_MODELS` (optional, comma-separated model IDs override/fallback chain)
   - `YT_COOKIES` (optional, Netscape cookies.txt content for YouTube downloads)
   - `YTDLP_PROXY` (optional, proxy URL for YouTube downloads)
   - `SANDBOX_SNAPSHOT_ID` (optional, reuse a prebuilt Vercel Sandbox snapshot for faster starts)
5. Deploy: push to GitHub and import the repo in Vercel, or run `vercel --prod`.
6. Open the app and sign up.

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
