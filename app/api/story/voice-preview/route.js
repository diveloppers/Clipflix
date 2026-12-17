import { userClient, bearer } from '../../../../lib/server';
import { normalizeNarrationForTts, parsePronunciations } from '../../../../lib/narration';
import { synthesizeElevenSpeech, resolveBestElevenModel } from '../../../../lib/elevenlabs';
import { defaultPremadeForGender, normalizeGender } from '../../../../lib/voices';

export const runtime = 'nodejs';
export const maxDuration = 60;

function norm(s) { return String(s || '').trim(); }

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  const apiKey = norm(process.env.ELEVENLABS_API_KEY);
  if (!apiKey) return Response.json({ error: 'Missing ELEVENLABS_API_KEY. Add it in Vercel environment variables.' }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const { projectId, sceneIndex } = body || {};
  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });
  const idx = Number(sceneIndex);
  if (!Number.isInteger(idx) || idx < 0) return Response.json({ error: 'Invalid sceneIndex' }, { status: 400 });

  const { data: project } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project || project.user_id !== user.id) return Response.json({ error: 'Project not found' }, { status: 404 });
  const options = project.options && typeof project.options === 'object' ? project.options : {};
  const story = options.story && typeof options.story === 'object' ? options.story : {};
  const storyboard = project.storyboard && typeof project.storyboard === 'object' ? project.storyboard : {};
  const scenes = Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
  const scene = scenes[idx];
  if (!scene) return Response.json({ error: 'Scene not found' }, { status: 404 });

  const rawNarration = norm(body.narration ?? scene.narration);
  if (!rawNarration) return Response.json({ error: 'This scene has no narration to preview.' }, { status: 400 });

  let language = storyboard?.meta?.resolvedLanguage || storyboard?.meta?.language || story.language || options.language || '';
  if (!language || ['auto', 'detect', 'automatic'].includes(String(language).toLowerCase())) {
    // Try transcript language for video projects
    try {
      const { data: t } = await sb.from('transcripts').select('language').eq('project_id', projectId).maybeSingle();
      if (t?.language) language = t.language;
    } catch { /* ignore */ }
  }
  const langCode = language && !['auto', 'detect', 'automatic'].includes(String(language).toLowerCase())
    ? String(language).trim().toLowerCase().split('-')[0]
    : null;

  const pronunciationsRaw = body.pronunciations ?? storyboard.pronunciations ?? story.pronunciations ?? options.pronunciations;
  const pronunciations = parsePronunciations(pronunciationsRaw);
  const spokenText = normalizeNarrationForTts(rawNarration, langCode, pronunciations);

  const vo = options.voiceover && typeof options.voiceover === 'object' ? options.voiceover : {};
  const gender = normalizeGender(body.gender || story.voiceGender || vo.gender || vo.voiceGender || storyboard?.meta?.voiceGender || '');
  let voiceId = norm(body.voiceId) || norm(vo.voiceId) || norm(story.voiceId) || '';
  const auto = !voiceId;
  if (auto) voiceId = defaultPremadeForGender(gender).id;

  try {
    const resolved = await resolveBestElevenModel(apiKey, langCode);
    const out = await synthesizeElevenSpeech({
      apiKey,
      text: spokenText,
      voiceId,
      languageCode: langCode,
      modelId: body.preferModel ? undefined : resolved.model,
      allowVoiceFallback: true,
    });
    return new Response(out.audio, {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'X-TTS-Model': out.model,
        'X-TTS-Language': langCode || '',
        'X-TTS-Voice-Id': out.voiceId || voiceId,
      },
    });
  } catch (e) {
    const msg = e?.message || 'Voice preview failed';
    const status = e?.status === 401 ? 400 : 502;
    return Response.json({ error: msg.slice(0, 400) }, { status });
  }
}
