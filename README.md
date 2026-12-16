# ClipFlix

Turn long videos into viral vertical shorts. Runs entirely on Vercel + Supabase, usable from a phone.

## What it does
- Add a video by **YouTube link**, **file upload**, or **direct video link**.
- Downloads YouTube videos inside the Vercel Sandbox with `yt-dlp` (Python library, quality selectable: 720p / 1080p / 1440p / 4K).
- Transcribes with Groq Whisper and saves timestamped transcript segments.
- Uses AI to generate summary/chapters/topics and pick the best viral clip moments.
- Scores clips (hook, emotion, completeness, shareability), renders vertical 9:16 clips with captions/hook overlay, and generates post copy.
- Optional smart reframe (OpenCV face tracking) crops to follow the speaker; falls back to blurred background when no face is found.

## How it works
1. Add a video in the **New** tab (YouTube, Upload, or Link).
2. `/api/start` launches a Vercel Sandbox (Python runtime) that runs `pipeline/pipeline.py`:
   - fetch video metadata (YouTube)
   - download source (yt-dlp Python library for YouTube, direct fetch for links/uploads)
   - extract audio + transcribe (Groq Whisper)
   - generate insights (summary/chapters/topics)
   - pick and score clips with AI
   - render vertical clips (smart reframe or blurred background) with captions/hook overlay
   - upload clips to Supabase Storage
3. The project page shows clips, transcript, insights, and activity in realtime.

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
   - `OPENROUTER_MODELS` (optional, comma-separated model IDs override/fallback chain)
   - `YT_COOKIES` (optional, Netscape cookies.txt content for YouTube downloads)
   - `YTDLP_PROXY` (optional, proxy URL for YouTube downloads)
   - `SANDBOX_SNAPSHOT_ID` (optional, reuse a prebuilt Vercel Sandbox snapshot for faster starts)
5. Deploy: push to GitHub and import the repo in Vercel, or run `vercel --prod`.
6. Open the app and sign up.

## Notes
- YouTube downloads can be blocked by YouTube from cloud IPs. If that happens, download the video on your phone and upload the file instead.
- For YouTube videos longer than 60 minutes, ClipFlix processes only the first 60 minutes.
- Hobby sandbox limit is 45 minutes.
- Only process content you own or have permission to use.
- After creating your account, disable public signups in Supabase (Authentication > Sign In / Providers).

## Live app
https://clipflix-diveloppers.vercel.app
