# ClipFlix

Turn long videos into viral vertical shorts. Runs entirely on Vercel + Supabase, usable from a phone.

## What it does
- Add a video by **YouTube link**, **file upload**, or **direct video link**.
- Prevents duplicate YouTube projects for the same account (offers to open the existing project).
- Fetches/checks the source first, then generates clips on demand.
- Downloads YouTube videos inside the Vercel Sandbox with `yt-dlp` (Python library, quality selectable: 720p / 1080p / 1440p / 4K).
- Transcribes with Groq Whisper and saves timestamped transcript segments (reused on reruns).
- Language options: Auto-detect (majority across sampled audio chunks, then passed explicitly to every transcription call), or pick a specific language. Detected language is saved with the transcript.
- Caption options: original-language captions or English translation (Groq translation endpoint when available, with LLM segment-translation fallback).
- Copy language options: write titles/hooks/summary/post copy in the video language or in English. The on-video hook uses the same language as captions.
- Uses AI to generate summary/chapters/topics and pick the best viral clip moments.
- Supports an optional AI query (e.g. “Funny moments”, “Key lessons”) to guide clip selection and insights.
- Output types: **Shorts** (multiple short clips) or **Long cut** (3-5 / 5-10 / 10-15 min). Long cut modes: **Best segment** (one continuous stretch, chapter/summary-guided with 2-pass selection) or **Highlights reel** (top moments stitched chronologically with 0.3s crossfades and remapped captions).
- Scores clips (hook, emotion, completeness, shareability), renders clips in selected formats (9:16, 1:1, 4:5, 16:9) with captions/hook overlay, and generates post copy. 16:9 is the natural default for long cuts.
- Multilingual captions: bundled static fonts (Noto Sans, Noto Sans Arabic, Anton) with script-aware font selection (Latin/Arabic/Cyrillic/Hebrew/Devanagari/CJK/Thai/etc.), RTL shaping support checks, and a 1-second Arabic+Latin self-test before real renders. If captions cannot be rendered safely, clips still render without captions and the exact reason is shown in Activity.
- Generates a thumbnail for each clip and supports sharing (Web Share API, with file share when supported).
- Optional smart reframe (OpenCV face tracking) crops to follow the speaker for portrait/square formats; falls back to blurred background when no face is found.
- Project/library management: delete projects, delete all failed projects, and free stored source space while keeping generated clips. Deleting projects also removes Blob-stored clip outputs.

## How it works
1. Add a video in the **New** tab (YouTube, Upload, or Link).
2. **Fetch stage** (`/api/start`, stage `fetch`) downloads/checks the source and stores it in Vercel Blob. YouTube cloud fetch may be blocked; the phone helper is the reliable path.
3. When the source is ready, choose options (AI query, quality, output type/length, language/caption/copy language, output formats, caption/reframe options) and tap **Generate clips**.
4. **Generate stage** (`/api/start`, stage `generate`) runs in a Vercel Sandbox (Python runtime):
   - downloads the stored source from Blob
   - extracts audio + transcribes (Groq Whisper, with auto language detection or explicit language) (reuses saved transcript on re-run)
   - optionally translates captions to English (Groq translation endpoint / LLM fallback)
   - generates insights (summary/chapters/topics)
   - picks and scores clips with AI (guided by your AI query when provided); long cuts use best-segment or highlights-reel selection
   - renders clips for each selected format with caption self-test/font checks (smart reframe/blur for 9:16/1:1/4:5; trim+captions for 16:9)
   - uploads clips/thumbnails (Supabase Storage for normal outputs; Vercel Blob for outputs over 45 MB or when Supabase rejects large uploads)
5. The project page shows clips, transcript, insights, and activity in realtime with specific progress and a time estimate while processing. The Transcript tab is searchable/timestamped and supports `.txt`/`.srt` export.
6. Finished projects can be rerun with a new AI query; reruns reuse the stored source and transcript and only redo AI + rendering.

## Stack
Next.js 15 (App Router), Supabase (Postgres, Auth, Realtime, Storage), Vercel Blob, Vercel Sandbox (Python), FFmpeg (imageio-ffmpeg), yt-dlp, OpenCV, Groq, DeepSeek/OpenRouter.

## Setup
1. `cp .env.example .env.local` (Supabase public values are prefilled for the `clipflix` project).
2. Apply `supabase/migrations/*.sql` in order in Supabase SQL editor.
3. Create a Vercel Blob store and connect it to the project (adds `BLOB_READ_WRITE_TOKEN`).
4. In Vercel, set environment variables (no real values in repo):
   - `GROQ_API_KEY` (required)
   - `OPENROUTER_API_KEY` (required unless `DEEPSEEK_API_KEY` is set)
   - `DEEPSEEK_API_KEY` (optional, used first for LLM calls when set)
   - `DEEPSEEK_MODEL` (optional, default: `deepseek-chat`)
   - `ELEVENLABS_API_KEY` (optional, enables ElevenLabs voiceover; set in Vercel only, never in browser/DB)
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

The script signs in to Supabase, downloads the video locally with yt-dlp, uploads it to Vercel Blob, creates a ready project, and prints the project link. It caches a refresh token in `~/.clipflix.json` (mode 600) so you don't have to retype credentials every time.

## Notes
- YouTube downloads can be blocked by YouTube from cloud IPs. If that happens, use the phone download helper above (recommended) or upload the file manually.
- For YouTube videos longer than 60 minutes, ClipFlix processes only the first 60 minutes.
- Hobby sandbox limit is 45 minutes. Long cuts are limited to 3 outputs per run; the UI warns when a long-cut render may be too heavy. Prefer 1-2 formats for long cuts.
- Clip outputs over 45 MB are uploaded to Vercel Blob (Supabase free storage rejects large files). The player/download/share UI and delete cleanup handle both Supabase and Blob outputs.
- Captions use bundled fonts and a render self-test; if a required script/font/render check fails, the clip is still rendered without captions and the reason is recorded in Activity.
- Only process content you own or have permission to use.
- After creating your account, disable public signups in Supabase (Authentication > Sign In / Providers).

## Live app
https://clipflix-diveloppers.vercel.app
