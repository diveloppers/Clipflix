# ClipFlix

Turn long videos into viral vertical shorts. Runs entirely on Vercel + Supabase, usable from a phone.

## How it works
1. Add a video by uploading a file, pasting a YouTube link (youtube.com or youtu.be), or pasting a direct .mp4 link.
2. `/api/start` launches a Vercel Sandbox that runs `pipeline/pipeline.mjs`:
   download the source (YouTube links are downloaded with yt-dlp inside the sandbox) -> FFmpeg audio extraction -> Groq Whisper transcription -> OpenRouter free-model
   clip picking (fallback chain, DeepSeek first) -> 9:16 render with burned-in captions.
3. Clips are stored in a private Supabase Storage bucket and shown in the app.

## Stack
Next.js 15 (App Router), Supabase (Postgres, Auth, Realtime, Storage), Vercel Blob, Vercel Sandbox.

## Setup
1. `cp .env.example .env.local` (values are already filled for the `clipflix` Supabase project).
2. Apply `supabase/migrations/*.sql` in order (already applied to the live project).
3. Create a Vercel Blob store and connect it to the project (adds `BLOB_READ_WRITE_TOKEN`).
4. In Vercel, set environment variables (no real values in repo):
   - `GROQ_API_KEY`
   - `OPENROUTER_API_KEY`
   - Optional: `OPENROUTER_MODELS` (comma-separated model IDs to override the default chain)
   - Optional: `YT_COOKIES` (Netscape-format YouTube cookie file text; used by yt-dlp for YouTube downloads when needed)
   - Optional: `YTDLP_PROXY` (proxy URL for yt-dlp YouTube downloads, if needed)
5. Deploy: push to GitHub and import the repo in Vercel, or run `vercel --prod`.
6. Open the app and sign up.

## Notes
- YouTube downloads can be blocked by YouTube from cloud IPs. If that happens, download the video on your phone and upload the file instead.
- For YouTube videos longer than 60 minutes, ClipFlix processes only the first 60 minutes.
- Only process content you own or have permission to use.
- After creating your account, disable public signups in Supabase (Authentication > Sign In / Providers).
- Free OpenRouter models are rate limited; set `OPENROUTER_MODELS` (comma-separated) in Vercel to override the fallback list, or edit `settings.model_chain` in the database.

## Live app
https://clipflix-diveloppers.vercel.app
