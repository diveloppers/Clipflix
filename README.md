# ClipFlix

Turn long videos into viral vertical shorts. Runs entirely on Vercel + Supabase, usable from a phone.

## How it works
1. Upload a video (Vercel Blob) or paste a direct .mp4 link.
2. `/api/start` launches a Vercel Sandbox that runs `pipeline/pipeline.mjs`:
   FFmpeg audio extraction -> Groq Whisper transcription -> OpenRouter free-model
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
5. Deploy: push to GitHub and import the repo in Vercel, or run `vercel --prod`.
6. Open the app and sign up.

## Notes
- YouTube links are not supported (YouTube blocks cloud downloads). Upload the file instead.
- Only process content you own or have permission to use.
- After creating your account, disable public signups in Supabase (Authentication > Sign In / Providers).
- Free OpenRouter models are rate limited; set `OPENROUTER_MODELS` (comma-separated) in Vercel to override the fallback list, or edit `settings.model_chain` in the database.

## Live app
https://clipflix-diveloppers.vercel.app
