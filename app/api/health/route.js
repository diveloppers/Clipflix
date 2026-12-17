export const runtime = 'nodejs';

export async function GET() {
  return Response.json({
    groq: Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()),
    openrouter: Boolean(process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY.trim()),
    elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_API_KEY.trim()),
  });
}
