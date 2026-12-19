'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { supabase } from '../../../lib/supabase';
import { parsePronunciationLines, pronunciationLines } from '../../../lib/narration';
import { VoicePickerList, GenderFilter } from '../../components/VoicePicker';
import { CaptionFontPreviewBlock } from '../../components/CaptionPreview';
import RemotionOptions, { remotionEstimateText } from '../../components/RemotionOptions';
import { CAPTION_FONT_OPTIONS, normalizeCaptionFont } from '../../../lib/captionFonts';
import { CAPTION_Y_PRESETS } from '../../../lib/overlayLayout.mjs';
import { normalizePresenter } from '../../../lib/presenter.mjs';
import { mergeVoices, getCachedVoiceList, fetchVoicesWithRetry, normalizeGender } from '../../../lib/voices';
import { useBackLayer } from '../../../lib/back';
import { normalizeOutputRef, resolveOutputRefs, isUnavailableOutput } from '../../../lib/storage';
import { ConfirmSheet } from '../../components/ConfirmSheet';
import AnimationStoryboard from '../../components/AnimationStoryboard';
import AddVoiceSheet from '../../components/AddVoiceSheet';
import ErrorBoundary from '../../components/ErrorBoundary';
import { estimateVoiceChars } from '../../../lib/animationPlan.mjs';
import { friendlyVoiceError } from '../../../lib/voiceCredits.mjs';
import { resolveProjectAction } from '../../../lib/projectAction.mjs';

// The editor ships the Remotion Player, so load it only when a clip is edited.
const ClipEditor = dynamic(() => import('../../components/ClipEditor'), {
  ssr: false,
  loading: () => <div style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#08080d', color: '#a2a2b3' }}>Loading clip editor...</div>,
});
const RemotionPreview = dynamic(() => import('../../components/RemotionPreview'), {
  ssr: false,
  loading: () => <div className='tiny' style={{ textAlign: 'center', padding: 18 }}>Loading preview...</div>,
});

const OVERLAY_BASE = {
  '9:16': { captionY: 58, anchor: 'video' },
  '1:1': { captionY: 70, anchor: 'video' },
  '4:5': { captionY: 68, anchor: 'video' },
  '16:9': { captionY: 72, anchor: 'video' },
  title: { duration: 'full', position: 'top', style: 'pill' },
};
function mergeOverlay(account, project) {
  const a = account && typeof account === 'object' ? account : {};
  const p = project && typeof project === 'object' ? project : {};
  return {
    ...OVERLAY_BASE, ...a, ...p,
    '9:16': {...OVERLAY_BASE['9:16'], ...(a['9:16'] || {}), ...(p['9:16'] || {})},
    '1:1': {...OVERLAY_BASE['1:1'], ...(a['1:1'] || {}), ...(p['1:1'] || {})},
    '4:5': {...OVERLAY_BASE['4:5'], ...(a['4:5'] || {}), ...(p['4:5'] || {})},
    '16:9': {...OVERLAY_BASE['16:9'], ...(a['16:9'] || {}), ...(p['16:9'] || {})},
    title: {...OVERLAY_BASE.title, ...(a.title || {}), ...(p.title || {})},
  };
}

const STORY_CF_MODELS = ['cloudflare-flux-2-klein-4b', 'cloudflare-flux-1-schnell'];
const STORY_CF_MODEL = 'cloudflare-flux-2-klein-4b';
const STORY_NEURONS_PER_TILE = 26.05;
const STORY_IMAGE_DIMS = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [1024, 1024], '4:5': [864, 1080] };
function storyFormatOf(project, storyboard) {
  const f = storyboard?.meta?.format || project?.options?.story?.format || '9:16';
  return STORY_IMAGE_DIMS[f] ? f : '9:16';
}
function storyImageEstimate(format) {
  const [w, h] = STORY_IMAGE_DIMS[format] || STORY_IMAGE_DIMS['9:16'];
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  return { width: w, height: h, tiles, neurons: tiles * STORY_NEURONS_PER_TILE };
}
function storyAspectStyle(project, storyboard) {
  const f = storyFormatOf(project, storyboard);
  return { aspectRatio: f === '16:9' ? '16/9' : (f === '1:1' ? '1/1' : (f === '4:5' ? '4/5' : '9/16')) };
}

function fmtDur(s) {
  const n = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
  return m + ':' + String(sec).padStart(2, '0');
}
function fmtClock(s) {
  const n = Math.max(0, Number(s) || 0);
  const m = Math.floor(n / 60);
  const sec = Math.floor(n % 60);
  return m + ':' + String(sec).padStart(2, '0');
}
function fmtDate(s) { try { return new Date(s).toLocaleString(); } catch { return ''; } }
function qLabel(q) { return String(q) === '2160' ? '4K' : (q ? q + 'p' : '1080p'); }
function fmtBytes(n) {
  const v = Number(n);
  if (!v || v <= 0) return '';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function publicClipUrl(path) {
  if (!path) return '';
  try {
    const { data } = supabase.storage.from('clips').getPublicUrl(path);
    return data?.publicUrl || '';
  } catch { return ''; }
}
function projectThumb(p) {
  if (p?.thumbnail_url) return p.thumbnail_url;
  const clips = [...(p?.clips || [])].sort((a,b)=> (b.score||0)-(a.score||0));
  for (const c of clips) {
    if (c.thumbnail_path) { const u = publicClipUrl(c.thumbnail_path); if (u) return u; }
  }
  return '';
}

function Thumb({ src, alt = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [src]);
  if (!src || bad) return <div className='thumb-fallback'>CF</div>;
  return <img src={src} alt={alt} onError={() => setBad(true)} />;
}

function fmtEta(job) {
  if (!job) return '';
  const p = Math.max(0, Math.min(100, Number(job.progress) || 0));
  if (p <= 0 || p >= 100) return '';
  const start = new Date(job.created_at || job.updated_at || Date.now()).getTime();
  if (!Number.isFinite(start)) return '';
  const elapsed = (Date.now() - start) / 1000;
  if (elapsed < 15) return 'Estimating time left...';
  const total = elapsed * (100 / p);
  const remaining = Math.max(0, total - elapsed);
  if (!Number.isFinite(remaining)) return '';
  if (remaining < 60) return 'About ' + Math.max(1, Math.round(remaining / 5) * 5) + 's left';
  const mins = Math.ceil(remaining / 60);
  if (mins === 1) return 'About 1 min left';
  return 'About ' + mins + ' min left';
}

function friendlyErr(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Something went wrong. Please try again.';
  const lower = s.toLowerCase();
  if (lower.includes('unsupported language') || lower.includes('invalid language')) return 'The selected language was not supported. Please retry.';
  if (lower.includes('groq') && lower.includes('429')) return 'Transcription is busy right now. Please retry in a moment.';
  if (lower.includes('groq') && lower.includes('401')) return 'Transcription key is invalid. Check GROQ_API_KEY in Vercel.';
  if (lower.includes('youtube blocked')) return 'YouTube blocked the cloud download. Use “Download on my phone” on the New project screen.';
  if (lower.includes('not signed in')) return 'Your session expired. Please sign in again.';
  if (lower.includes('another job is already running')) return 'Another job is already running. Wait for it to finish, then retry.';
  if (lower.includes('missing groq_api_key')) return 'Missing GROQ_API_KEY in Vercel settings.';
  if (lower.includes('missing openrouter') || lower.includes('deepseek_api_key')) return 'Missing AI key in Vercel settings.';
  if (lower.includes('no speech found')) return 'No speech was detected in this video.';
  if (lower.includes('usage limit exceeded') || lower.includes('payment_required') || lower.includes('hobby plan')) return 'The Vercel Sandbox usage limit for this period is used up. It resets at the start of the next period, or upgrade the Vercel plan to continue now.';
  if (lower.includes('could not start cloud worker')) {
    const reason = s.replace(/^.*?could not start cloud worker:?\s*/i, '').trim().replace(/[.\s]+$/, '');
    const useful = reason && !reason.startsWith('{') && !reason.startsWith('[') && reason.length <= 300;
    if (!useful) return 'Could not start the cloud worker. Please retry.';
    const short = reason.length > 160 ? reason.slice(0, 157) + '...' : reason;
    return 'Could not start the cloud worker: ' + short + '. Please retry.';
  }
  if (/run stopped by signal|stopped by signal|sigterm|killed by signal/.test(lower)) return 'The cloud worker was stopped before it finished. Tap Retry to continue from saved progress.';
  if (lower.includes('sandbox_timeout') || lower.includes('sandbox timeout') || lower.includes('timed out')) return 'The cloud worker timed out before finishing. Tap Retry to continue from saved progress.';
  if (lower.includes('cloud worker was stopped')) return 'The cloud worker was stopped before it finished. Tap Retry to continue from saved progress.';
  const main = s.split(' | detail:')[0].trim();
  if ((main.startsWith('{') || main.startsWith('[')) && main.length > 140) return 'Something went wrong while processing this project.';
  return main.length > 200 ? main.slice(0, 197) + '...' : main;
}

export default function ProjectPage() {
  const params = useParams();
  const id = params?.id;
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('clips');
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && ['clips', 'dubs', 'transcript', 'insights', 'activity'].includes(t)) setTab(t);
    } catch { /* ignore */ }
  }, []);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [blockedJob, setBlockedJob] = useState(null); // guard: another job is running
  const [confirmAction, setConfirmAction] = useState(null); // 'delete' | 'free_space' | {type}
  const [deleteResult, setDeleteResult] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deletePreview, setDeletePreview] = useState(null);
  const [freePreview, setFreePreview] = useState(null);
  const [freeResult, setFreeResult] = useState(null);
  const [freeError, setFreeError] = useState('');
  const [genQuality, setGenQuality] = useState('1080');
  const [genLen, setGenLen] = useState('30-60');
  const [genMax, setGenMax] = useState(5);
  const [genQuery, setGenQuery] = useState('');
  const [genFormats, setGenFormats] = useState(['9:16']);
  const [genJumpCuts, setGenJumpCuts] = useState(false);
  const [genHookOverlay, setGenHookOverlay] = useState(true);
  const [genSmartReframe, setGenSmartReframe] = useState(true);
  const [genCaptionStyle, setGenCaptionStyle] = useState('bold');
  const [genCaptionFont, setGenCaptionFont] = useState('anton');
  const [genRenderEngine, setGenRenderEngine] = useState('ffmpeg');
  const [genRenderTemplate, setGenRenderTemplate] = useState('clip_modern');
  const [genRenderCaptionPreset, setGenRenderCaptionPreset] = useState('pop');
  const [genRenderTheme, setGenRenderTheme] = useState('viral');
  const [genPresenter, setGenPresenter] = useState(() => normalizePresenter({}, {durationSeconds: 0}));
  const [genLanguage, setGenLanguage] = useState('auto');
  const [genCaptionLang, setGenCaptionLang] = useState('original');
  const [genCopyLang, setGenCopyLang] = useState('same');
  const [genOutputType, setGenOutputType] = useState('shorts');
  const [genLongLength, setGenLongLength] = useState('10-15');
  const [genLongMode, setGenLongMode] = useState('best_segment');
  const [genCaptionSize, setGenCaptionSize] = useState('large');
  const [genCaptions, setGenCaptions] = useState(true);
  const [genVoiceover, setGenVoiceover] = useState({ enabled: false, mode: 'auto', voiceId: '', voiceName: '', mix: 'duck', volume: 0.9, language: 'same', gender: 'all' });
  const [usage, setUsage] = useState({ cfToday: 0, voiceMonth: 0 });
  const [storyAngle, setStoryAngle] = useState('60s_story');
  const [storyAngleText, setStoryAngleText] = useState('');
  const [storyTone, setStoryTone] = useState('cinematic');
  const [storyLength, setStoryLength] = useState('60');
  const [storyArtStyle, setStoryArtStyle] = useState('bold_cartoon');
  const [storyArtText, setStoryArtText] = useState('');
  const [storyFormat, setStoryFormat] = useState('9:16');
  const [storyCaptions, setStoryCaptions] = useState(true);
  const [storyVoiceId, setStoryVoiceId] = useState('');
  const [storyVoiceMode, setStoryVoiceMode] = useState('auto');
  const [storyVoiceGender, setStoryVoiceGender] = useState('all');
  const [storyVoiceEnabled, setStoryVoiceEnabled] = useState(false);
  const [storyRightsOk, setStoryRightsOk] = useState(false);
  const [storyIdeaText, setStoryIdeaText] = useState('');
  const [voices, setVoices] = useState(() => getCachedVoiceList() || mergeVoices([]));
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState('');
  const [voiceSheetFor, setVoiceSheetFor] = useState(null);
  const [voiceDraft, setVoiceDraft] = useState({mode: 'auto', voiceId: '', gender: 'all', mix: 'replace', volume: 1, language: 'same'});  const voiceQuery = '';
  const voicePreviewing = '';
  const voiceAudioRef = useRef(null);
  const voicesFetchedRef = useRef(false);
  const hydratedProjectIdRef = useRef(null);
  const autoStartedRef = useRef('');
  // Slow-changing data is cached so a 15s poll or a Realtime event does not
  // refetch the transcript, AI logs and settings every time.
  const auxCacheRef = useRef({transcript: null, transcriptAt: 0, logs: null, logsAt: 0, settings: null, settingsAt: 0});
  const runningRef = useRef(false);
  const [dubTestMode, setDubTestMode] = useState(true);
  const [dubLangs, setDubLangs] = useState(['es']);
  const [dubVoices, setDubVoices] = useState({});
  const [dubOriginalAudio, setDubOriginalAudio] = useState('keep');
  const [dubBurnCaptions, setDubBurnCaptions] = useState(false);
  const [keepSource, setKeepSource] = useState(true);
  const [outputMode, setOutputMode] = useState('single');
  const [editingClip, setEditingClip] = useState(null);
  const [accountOverlay, setAccountOverlay] = useState({});
  const [projectOverlay, setProjectOverlay] = useState({});
  const [overlaySaving, setOverlaySaving] = useState(false);
  const [overlayMsg, setOverlayMsg] = useState('');
  const overlayDefaults = useMemo(() => mergeOverlay(accountOverlay, projectOverlay), [accountOverlay, projectOverlay]);


  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(''), 2200); };

  const load = useCallback(async () => {
    if (!id) return;
    const { data, error } = await supabase
      .from('projects')
      .select('*, jobs(*), clips(*), ai_logs(*)')
      .eq('id', id)
      .maybeSingle();
    if (error) {
      setErr(error.message);
      setLoading(false);
      return;
    }
    // Load transcript separately (avoid huge words payload; handle object/array shape).
    // Cached for 60 seconds so refreshes do not refetch it every time.
    const aux = auxCacheRef.current;
    const nowMs = Date.now();
    const AUX_TTL = 60 * 1000;
    if (!aux.transcript || nowMs - aux.transcriptAt > AUX_TTL) {
      try {
        const { data: t } = await supabase
          .from('transcripts')
          .select('id,project_id,language,segments,full_text,created_at')
          .eq('project_id', id)
          .maybeSingle();
        aux.transcript = t || null;
        aux.transcriptAt = nowMs;
      } catch { /* keep the cached transcript */ }
    }
    const transcript = aux.transcript;
    try {
      if (!aux.logs || nowMs - aux.logsAt > AUX_TTL) {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        const { data: logs } = await supabase.from('ai_logs').select('model,prompt_tokens,input_tokens,created_at').gte('created_at', monthStart);
        aux.logs = logs || [];
        aux.logsAt = nowMs;
      }
      const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
      let cfToday = 0; let voiceMonth = 0;
      for (const row of (aux.logs || [])) {
        const model = String(row.model || '');
        const val = Number(row.input_tokens != null ? row.input_tokens : row.prompt_tokens) || 0;
        if (STORY_CF_MODELS.includes(model) && new Date(row.created_at) >= dayStart) cfToday += val;
        if (model.startsWith('elevenlabs')) voiceMonth += val;
      }
      setUsage({ cfToday, voiceMonth });
    } catch {}
    const merged = data ? { ...data, transcript } : data;
    setProject(merged);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      let account = {};
      if (user) {
        if (!aux.settings || nowMs - aux.settingsAt > 5 * 60 * 1000) {
          const { data: st } = await supabase.from('settings').select('overlay_defaults').eq('user_id', user.id).maybeSingle();
          aux.settings = st || {};
          aux.settingsAt = nowMs;
        }
        if (aux.settings && aux.settings.overlay_defaults && typeof aux.settings.overlay_defaults === 'object') account = aux.settings.overlay_defaults;
      }
      setAccountOverlay(account);
      const rawOverrides = data?.options?.overlayDefaults;
      setProjectOverlay(rawOverrides && typeof rawOverrides === 'object' ? rawOverrides : {});
    } catch {
      setAccountOverlay({}); setProjectOverlay({});
    }
    if (data && hydratedProjectIdRef.current !== data.id) {
      hydratedProjectIdRef.current = data.id;
      setGenQuality(String(data.quality || '1080'));
      setKeepSource(data.keep_source !== false);
      setGenLen(data.clip_length || '30-60');
      setGenQuery(data.ai_query || '');
      setGenFormats(Array.isArray(data.output_formats) && data.output_formats.length ? data.output_formats : ['9:16']);
      const o = (data.options && typeof data.options === 'object') ? data.options : {};
      if (typeof o.jumpCuts === 'boolean') setGenJumpCuts(o.jumpCuts);
      if (typeof o.hookOverlay === 'boolean') setGenHookOverlay(o.hookOverlay);
      if (typeof o.smartReframe === 'boolean') setGenSmartReframe(o.smartReframe);
      if (o.captionStyle) setGenCaptionStyle(o.captionStyle);
      if (o.captionFont) setGenCaptionFont(normalizeCaptionFont(o.captionFont));
      else if (o.story && o.story.captionFont) setGenCaptionFont(normalizeCaptionFont(o.story.captionFont));
      if (o.language) setGenLanguage(o.language);
      if (o.captionLanguage) setGenCaptionLang(o.captionLanguage);
      if (o.copyLanguage) setGenCopyLang(o.copyLanguage);
      if (o.outputType) setGenOutputType(o.outputType);
      if (o.outputType === 'long_cut') setGenFormats(['16:9']);
      if (o.longLength) setGenLongLength(o.longLength);
      if (o.longMode) setGenLongMode(o.longMode);
      if (o.outputMode === 'parts' || o.outputMode === 'single') setOutputMode(o.outputMode);
      if (o.maxClips) setGenMax(Number(o.maxClips));
      if (o.captionSize) setGenCaptionSize(o.captionSize);
      if (typeof o.captions === 'boolean') setGenCaptions(o.captions);
      if (o.voiceover && typeof o.voiceover === 'object') setGenVoiceover((prev) => ({ ...prev, ...o.voiceover }));
      if (o.dub && typeof o.dub === 'object') {
        if (Array.isArray(o.dub.targetLangs) && o.dub.targetLangs.length) setDubLangs(o.dub.targetLangs.slice(0, 3));
        if (o.dub.voices && typeof o.dub.voices === 'object') setDubVoices(o.dub.voices);
        if (o.dub.originalAudio) setDubOriginalAudio(o.dub.originalAudio);
        if (typeof o.dub.burnCaptions === 'boolean') setDubBurnCaptions(o.dub.burnCaptions);
        if (typeof o.dub.testMode === 'boolean') setDubTestMode(o.dub.testMode);
      }
      if (o.ideaText) setStoryIdeaText(String(o.ideaText));
      if (o.story && typeof o.story === 'object') {
        if (o.story.angle) setStoryAngle(o.story.angle);
        if (o.story.angleText) setStoryAngleText(o.story.angleText);
        if (o.story.tone) setStoryTone(o.story.tone);
        if (o.story.lengthSec) setStoryLength(String(o.story.lengthSec));
        if (o.story.artStyle) setStoryArtStyle(o.story.artStyle);
        if (o.story.artStyleText) setStoryArtText(o.story.artStyleText);
        if (o.story.format) setStoryFormat(o.story.format);
        if (typeof o.story.captions === 'boolean') setStoryCaptions(o.story.captions);
        if (o.story.voiceMode) setStoryVoiceMode(o.story.voiceMode);
        if (o.story.voiceId) setStoryVoiceId(o.story.voiceId);
        if (o.story.voiceGender) setStoryVoiceGender(o.story.voiceGender);
        else if (o.voiceover && o.voiceover.gender) setStoryVoiceGender(o.voiceover.gender);
        if (o.story.ideaText) setStoryIdeaText(o.story.ideaText);
        if (typeof o.story.voiceEnabled === 'boolean') setStoryVoiceEnabled(o.story.voiceEnabled);
        else if (o.voiceover && typeof o.voiceover.enabled === 'boolean') setStoryVoiceEnabled(o.voiceover.enabled);
        if (o.story.rightsOk) setStoryRightsOk(true);
      }
      const rp = { ...(o.story && typeof o.story === 'object' ? o.story : {}), ...o };
      if (rp.renderEngine === 'remotion' || rp.renderEngine === 'ffmpeg') setGenRenderEngine(rp.renderEngine);
      if (rp.renderTemplate) setGenRenderTemplate(rp.renderTemplate === 'story_animated' ? 'clip_modern' : rp.renderTemplate);
      if (rp.renderCaptionPreset) setGenRenderCaptionPreset(rp.renderCaptionPreset);
      if (rp.renderTheme) setGenRenderTheme(rp.renderTheme);
      if (o.presenter && typeof o.presenter === 'object') setGenPresenter(normalizePresenter(o.presenter, {durationSeconds: 0, format: rp.format || '9:16'}));
      if (data.source_type === 'idea' && !o.outputType) setGenOutputType('story');
    }
    setLoading(false);
  }, [id]);

  const saveProjectOverlay = useCallback(async (next) => {
    setProjectOverlay(next);
    setOverlaySaving(true); setOverlayMsg('');
    try {
      const cur = { ...(project?.options && typeof project.options === 'object' ? project.options : {}) };
      if (Object.keys(next).length) cur.overlayDefaults = next;
      else delete cur.overlayDefaults;
      const { error } = await supabase.from('projects').update({ options: cur }).eq('id', id);
      if (error) throw error;
      setProject((prev) => prev ? { ...prev, options: cur } : prev);
      setOverlayMsg('Saved for this project.');
    } catch (e) {
      setOverlayMsg('Save failed: ' + ((e && e.message) || String(e)));
    }
    setOverlaySaving(false);
  }, [id, project]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!project || confirmAction !== 'delete') { setDeletePreview(null); return; }
    if (deleteResult) return;
    let off = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ projectId: project.id, action: 'preview' }) });
        const j = await r.json().catch(() => ({}));
        if (!off && r.ok) setDeletePreview({ fileCount: j.fileCount || 0, bytes: j.bytes || 0 });
      } catch {}
    })();
    return () => { off = true; };
  }, [project?.id, confirmAction, deleteResult]);

  useEffect(() => {
    if (!project || confirmAction !== 'free_space') { setFreePreview(null); return; }
    let off = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ projectId: project.id, action: 'preview_free_space' }) });
        const j = await r.json().catch(() => ({}));
        if (!off && r.ok) setFreePreview({ fileCount: j.fileCount || 0, bytes: j.bytes || 0 });
      } catch {}
    })();
    return () => { off = true; };
  }, [project?.id, confirmAction]);

  useEffect(() => {
    if (!project?.id || project.status !== 'fetched') return;
    const auto = project?.options?.autoStartStage;
    if (!auto) return;
    const key = project.id + ':' + auto;
    if (autoStartedRef.current === key) return;
    autoStartedRef.current = key;
    (async () => {
      try {
        const nextOpts = { ...(project.options || {}) };
        delete nextOpts.autoStartStage;
        await supabase.from('projects').update({ options: nextOpts }).eq('id', project.id);
        if (auto === 'story_script') await startStage('story_script');
        else if (auto === 'animation_script') await startStage('animation_script');
        else await startStage('generate');
      } catch (e) { setErr((e && e.message) || String(e)); }
    })();
  }, [project?.id, project?.status, project?.options?.autoStartStage]);

  const loadVoices = useCallback(async (force = false) => {
    if (voicesLoading) return;
    setVoicesLoading(true);
    setVoicesError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetchVoicesWithRetry(session?.access_token || '', { force, timeoutMs: 8000, retries: 1 });
      if (res.voices && res.voices.length) setVoices(res.voices);
      if (res.error) setVoicesError(res.error);
      voicesFetchedRef.current = true;
    } catch (e) {
      setVoicesError((e && e.message) || 'Could not load voices. Showing built-in voices.');
    }
    setVoicesLoading(false);
  }, [voicesLoading]);

  useEffect(() => {
    const needVoices = genVoiceover.enabled || genOutputType === 'dub' || (genOutputType === 'story' && storyVoiceEnabled);
    if (!needVoices) return;
    if (voicesFetchedRef.current) return;
    loadVoices();
  }, [genVoiceover.enabled, genOutputType, storyVoiceEnabled, loadVoices]);

  useEffect(() => {
    const onEvent = () => { if (!document.hidden) load(); };
    const onTranscript = () => { auxCacheRef.current.transcriptAt = 0; if (!document.hidden) load(); };
    const ch = supabase
      .channel('project-' + id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs', filter: `project_id=eq.${id}` }, onEvent)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects', filter: `id=eq.${id}` }, onEvent)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clips', filter: `project_id=eq.${id}` }, onEvent)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transcripts', filter: `project_id=eq.${id}` }, onTranscript)
      .subscribe();
    // Realtime is the main path. Keep only one 15 second fallback poll while a
    // job is running, and never poll while the tab is hidden.
    const tick = () => {
      if (document.hidden || !runningRef.current) return;
      load();
    };
    const t = setInterval(tick, 15000);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { supabase.removeChannel(ch); clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [id, load]);

  // Ask the server watcher about the GitHub run every 15 seconds while a job is
  // queued or running. It records runner waits, failed steps and stale runs.
  useEffect(() => {
    const latest = project ? [...(project.jobs || [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] : null;
    if (!latest || !['queued', 'running'].includes(String(latest.status || ''))) return undefined;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        await fetch('/api/worker/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
          body: JSON.stringify({ jobId: latest.id }),
        });
      } catch { /* best effort */ }
    };
    tick();
    const t = setInterval(tick, 15000);
    return () => clearInterval(t);
  }, [project?.id, project?.jobs]);

  async function startStage(stage, extra = {}) {
    if (!project) return;
    setBusy(true); setErr('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      // create a fresh job
      const isAnimationStage = String(stage).startsWith('animation_') || stage === 'render_animation';
      const jobType = stage === 'fetch' ? 'fetch' : (String(stage).startsWith('story_') ? 'story' : (isAnimationStage ? 'animation' : 'process_video'));
      if (stage === 'render_animation') {
        const {data: fresh} = await supabase.from('projects').select('options').eq('id', project.id).maybeSingle();
        const opts = {...((fresh && fresh.options) || project.options || {}), animationRender: {kind: 'animation'}};
        await supabase.from('projects').update({ options: opts, error: null }).eq('id', project.id);
      }
      const { data: j, error: je } = await supabase.from('jobs').insert({ project_id: project.id, type: jobType }).select().single();
      if (je) throw je;
      const voiceoverOnly = !!extra.voiceoverOnly;
      const voiceOverride = extra.voiceoverOverride && typeof extra.voiceoverOverride === 'object' ? extra.voiceoverOverride : null;
      const storySecNow = Number(storyLength) || 60;
      const storyEngineNow = (storySecNow <= 180 && genRenderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
      if (stage === 'generate') {
        const formatsToSave = genOutputType === 'long_cut' ? ['16:9'] : (genOutputType === 'story' ? [storyFormat || '9:16'] : genFormats);
        if (genOutputType === 'long_cut') setGenFormats(['16:9']);
        const clipsAnimatedOk = !['long_cut', 'dub'].includes(genOutputType) && !genVoiceover.enabled;
        const effectiveEngine = (clipsAnimatedOk && genRenderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
        const dubCfg = {
          testMode: typeof extra.dubTestMode === 'boolean' ? extra.dubTestMode : !!dubTestMode,
          targetLangs: (dubLangs || []).slice(0, 3),
          voices: dubVoices || {},
          originalAudio: dubOriginalAudio || 'keep',
          burnCaptions: !!dubBurnCaptions,
        };
        await supabase.from('projects').update({
          clip_length: genLen,
          quality: String(genQuality),
          ai_query: genQuery.trim() || null,
          output_formats: formatsToSave,
          options: { jumpCuts: genJumpCuts, hookOverlay: genHookOverlay, smartReframe: genSmartReframe, captionStyle: genCaptionStyle, captionFont: normalizeCaptionFont(genCaptionFont), language: genLanguage, captionLanguage: genCaptionLang, copyLanguage: genCopyLang, outputType: genOutputType, longLength: genLongLength, longMode: genLongMode, outputMode, maxClips: Number(genMax) || 5, captionSize: genCaptionSize, captions: genCaptions, renderEngine: effectiveEngine, renderTemplate: genRenderTemplate, renderCaptionPreset: genRenderCaptionPreset, renderTheme: genRenderTheme, renderEmojis: 'on', presenter: normalizePresenter(genPresenter, { durationSeconds: Number(String(genLen).split('-')[1]) || 45, format: (genFormats && genFormats[0]) || '9:16' }), ...(Object.keys(projectOverlay || {}).length ? { overlayDefaults: projectOverlay } : {}), voiceover: { ...(voiceOverride || genVoiceover), selectedVoiceId: undefined, selectedVoiceName: undefined, reason: undefined }, voiceoverOnly, dub: { ...(project?.options?.dub || {}), ...dubCfg } },
          error: null,
        }).eq('id', project.id);
      } else if (stage === 'story_script') {
        if (project.source_type !== 'idea' && !storyRightsOk) throw new Error('Please confirm you own this content or have the rights before generating.');
        if (project.source_type === 'idea' && !storyIdeaText.trim()) throw new Error('Please type a topic or paste a script.');
        const storyOpts = {
          angle: storyAngle,
          angleText: storyAngleText || '',
          tone: storyTone || 'cinematic',
          lengthSec: Number(storyLength) || 60,
          artStyle: storyArtStyle,
          artStyleText: storyArtText || '',
          format: storyFormat || '9:16',
          captions: !!storyCaptions,
          voiceMode: storyVoiceMode || 'auto',
          voiceId: storyVoiceMode === 'manual' ? (storyVoiceId || '') : '',
          voiceGender: storyVoiceGender || 'all',
          ideaText: storyIdeaText || '',
          captionSize: genCaptionSize || 'large',
          captionFont: normalizeCaptionFont(genCaptionFont),
          language: genLanguage || 'auto',
          voiceEnabled: !!storyVoiceEnabled,
          rightsOk: !!storyRightsOk,
          renderEngine: storyEngineNow,
          renderTemplate: 'story_animated',
          renderCaptionPreset: genRenderCaptionPreset,
          renderTheme: genRenderTheme,
          renderEmojis: 'on',
        };
        await supabase.from('projects').update({
          quality: String(genQuality),
          ai_query: genQuery.trim() || null,
          output_formats: [storyFormat || '9:16'],
          options: { ...(project?.options || {}), outputType: 'story', outputMode, language: genLanguage, captionSize: genCaptionSize, captionStyle: genCaptionStyle, captionFont: normalizeCaptionFont(genCaptionFont), hookOverlay: genHookOverlay, renderEngine: storyEngineNow, renderTemplate: 'story_animated', renderCaptionPreset: genRenderCaptionPreset, renderTheme: genRenderTheme, renderEmojis: 'on', presenter: normalizePresenter(genPresenter, { durationSeconds: Number(storyLength) || 60, format: storyFormat }), voiceover: voiceOverride || { enabled: !!storyVoiceEnabled, mode: storyVoiceMode || 'auto', voiceId: storyVoiceMode === 'manual' ? (storyVoiceId || '') : '', voiceName: '', mix: 'replace', volume: 1.0, language: 'same', gender: storyVoiceGender || 'all' }, story: storyOpts },
          error: null,
        }).eq('id', project.id);
      } else if (String(stage).startsWith('story_')) {
        // story_images / story_render / story_full / story_voice: persist current story choices
        const storyOpts = {
          angle: storyAngle,
          angleText: storyAngleText || '',
          tone: storyTone || 'cinematic',
          lengthSec: Number(storyLength) || 60,
          artStyle: storyArtStyle,
          artStyleText: storyArtText || '',
          format: storyFormat || '9:16',
          captions: !!storyCaptions,
          voiceMode: storyVoiceMode || 'auto',
          voiceId: storyVoiceMode === 'manual' ? (storyVoiceId || '') : '',
          voiceGender: storyVoiceGender || 'all',
          ideaText: storyIdeaText || (project?.options?.story?.ideaText || ''),
          captionSize: genCaptionSize || 'large',
          captionFont: normalizeCaptionFont(genCaptionFont),
          language: genLanguage || 'auto',
          voiceEnabled: !!storyVoiceEnabled,
          rightsOk: !!storyRightsOk,
          renderEngine: storyEngineNow,
          renderTemplate: 'story_animated',
          renderCaptionPreset: genRenderCaptionPreset,
          renderTheme: genRenderTheme,
          renderEmojis: 'on',
        };
        await supabase.from('projects').update({
          output_formats: [storyFormat || '9:16'],
          options: { ...(project?.options || {}), outputType: 'story', outputMode, language: genLanguage, captionSize: genCaptionSize, captionStyle: genCaptionStyle, captionFont: normalizeCaptionFont(genCaptionFont), hookOverlay: genHookOverlay, renderEngine: storyEngineNow, renderTemplate: 'story_animated', renderCaptionPreset: genRenderCaptionPreset, renderTheme: genRenderTheme, renderEmojis: 'on', presenter: normalizePresenter(genPresenter, { durationSeconds: Number(storyLength) || 60, format: storyFormat }), voiceover: voiceOverride || { enabled: !!storyVoiceEnabled, mode: storyVoiceMode || 'auto', voiceId: storyVoiceMode === 'manual' ? (storyVoiceId || '') : '', voiceName: (project?.options?.voiceover?.voiceName || ''), mix: 'replace', volume: 1.0, language: 'same', gender: storyVoiceGender || 'all' }, story: storyOpts },
          error: null,
        }).eq('id', project.id);
      } else {
        await supabase.from('projects').update({ status: 'queued', error: null }).eq('id', project.id);
      }
      const r = await fetch('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ projectId: project.id, jobId: j.id, stage }),
      });
      const jj = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (jj.code === 'job_running' && jj.jobId) setBlockedJob({ id: jj.jobId, runUrl: jj.runUrl || '' });
        throw new Error(jj.error || 'Start failed');
      }
      setBlockedJob(null);
      const isDub = genOutputType === 'dub' && stage === 'generate';
      const msg = stage === 'fetch' ? 'Fetch started'
        : stage === 'animation_script' ? 'Animation storyboard started'
        : stage === 'animation_voice' ? 'Animation voice started'
        : stage === 'animation_sfx' ? 'Animation sound effects started'
        : stage === 'render_animation' ? 'Animation render started'
        : stage === 'story_script' ? 'Storyboard writing started'
        : stage === 'story_images' ? 'Image generation started'
        : stage === 'story_render' || stage === 'story_full' ? 'Story render started'
        : (voiceoverOnly ? 'Voiceover rerun started' : (isDub ? ((typeof extra.dubTestMode === 'boolean' ? extra.dubTestMode : dubTestMode) ? 'Test dub started' : 'Dub started') : 'Generation started'));
      showToast(msg);
      await load();
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    setBusy(false);
  }

  function openVoiceSheet(target) {
    const vo = (project?.options && project.options.voiceover) || {};
    setVoiceDraft({
      mode: vo.mode === 'manual' ? 'manual' : 'auto',
      voiceId: vo.voiceId || '',
      gender: vo.gender || 'all',
      mix: vo.mix || (project?.options?.outputType === 'story' || project?.options?.outputType === 'animation' ? 'replace' : 'duck'),
      volume: Number(vo.volume ?? (project?.options?.outputType === 'story' || project?.options?.outputType === 'animation' ? 1 : 0.9)),
      language: vo.language || 'same',
    });
    setVoiceSheetFor(target || 'project');
    loadVoices();
  }

  async function submitVoice(settings) {
    if (!project) return;
    const vo = {
      ...((project.options && project.options.voiceover) || {}),
      ...voiceDraft,
      ...(settings || {}),
      enabled: true,
      lastError: null,
      lastErrorAt: null,
    };
    const { error } = await supabase.from('projects').update({options: {...(project.options || {}), voiceover: vo}}).eq('id', project.id);
    if (error) { setErr(error.message || String(error)); return; }
    setVoiceSheetFor(null);
    const type = project?.options?.outputType;
    if (type === 'animation') return startStage('animation_voice', {voiceoverOverride: vo});
    if (type === 'story') return startStage('story_voice_render', {voiceoverOverride: vo});
    setGenVoiceover(vo);
    return startStage('generate', {voiceoverOnly: true, voiceoverOverride: vo});
  }

  async function removeVoice() {
    if (!project) return;
    const vo = {...((project.options && project.options.voiceover) || {}), enabled: false, lastError: null, lastErrorAt: null};
    const patch = {options: {...(project.options || {}), voiceover: vo}, error: null};
    const isAnimation = project?.options?.outputType === 'animation';
    if (isAnimation && project?.storyboard && Array.isArray(project.storyboard.scenes)) {
      const scenes = project.storyboard.scenes.map((s) => ({...s, audio_path: null, mix_path: null, duration_actual: null, word_timings: []}));
      patch.storyboard = {...project.storyboard, scenes};
    }
    const { error } = await supabase.from('projects').update(patch).eq('id', project.id);
    if (error) { setErr(error.message || String(error)); return; }
    showToast('Voice removed. Re-rendering without voice...');
    await load();
    if (isAnimation) return startStage('render_animation');
    if (project?.options?.outputType === 'story') return startStage('story_render', {voiceoverOverride: vo});
    setGenVoiceover(vo);
    return startStage('generate', {voiceoverOverride: vo});
  }

  async function continueWithoutVoice() {
    if (!project) return;
    const hasFinished = (project.clips || []).some((c) => c.status === 'ready') || project.status === 'done';
    const nextStatus = project?.options?.outputType === 'animation' ? 'storyboard_ready' : (hasFinished ? 'done' : 'storyboard_ready');
    const vo = {...((project.options && project.options.voiceover) || {}), lastError: null, lastErrorAt: null};
    const { error } = await supabase.from('projects').update({status: nextStatus, error: null, options: {...(project.options || {}), voiceover: vo}}).eq('id', project.id);
    if (error) { setErr(error.message || String(error)); return; }
    showToast('Continued without voice. Your scenes are safe.');
    await load();
  }

  async function applyShortenedNarration(narrations) {
    if (!project || !Array.isArray(narrations)) return;
    const sbDoc = project.storyboard && typeof project.storyboard === 'object' ? {...project.storyboard} : {};
    const byId = new Map(narrations.map((n) => [String(n.id), String(n.narration || '')]));
    const scenes = (Array.isArray(sbDoc.scenes) ? sbDoc.scenes : []).map((s, i) => {
      const next = byId.get(String(s.id || 's' + (i + 1)));
      return next ? {...s, narration: next} : s;
    });
    const { error } = await supabase.from('projects').update({storyboard: {...sbDoc, scenes}}).eq('id', project.id);
    if (error) { setErr(error.message || String(error)); return; }
    showToast('Shortened narration saved. Review it before adding voice.');
    await load();
  }

  async function rerenderClip(clip, targetEngine) {
    if (!project || !clip) return;
    setBusy(true); setErr('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/clip/rerender', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
        body: JSON.stringify({ projectId: project.id, clipId: clip.id, engine: targetEngine }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not start re-render');
      showToast(targetEngine === 'remotion' ? 'Animated re-render started' : 'Fast re-render started');
      await load();
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    setBusy(false);
  }

  async function retry() {
    if (!project) return;
    const lastJob = [...(project.jobs || [])].sort((a,b)=> (a.created_at < b.created_at ? 1 : -1))[0];
    const isAnimation = project?.options?.outputType === 'animation' || (lastJob && lastJob.type === 'animation');
    if (isAnimation) {
      const jstage = String(lastJob?.stage || '').toLowerCase();
      if (project.status === 'failed') {
        if (jstage.includes('render')) return startStage('render_animation');
        if (jstage.includes('voice') || jstage.includes('mix')) return startStage('animation_voice');
        if (project?.storyboard?.scenes?.length) return startStage('animation_voice');
        return startStage('animation_script');
      }
      if (project.status === 'storyboard_ready') return startStage('animation_voice');
      if (project.status === 'voiced') return startStage('render_animation');
      if (project?.storyboard?.scenes?.length) return startStage('animation_voice');
      return startStage('animation_script');
    }
    const isStory = (lastJob && lastJob.type === 'story') || ['scripting','storyboard_ready','imaging','voicing'].includes(project.status) || (project?.options?.outputType === 'story');
    if (isStory) {
      const st = project.status;
      let stage = 'story_script';
      if (st === 'storyboard_ready') stage = 'story_images';
      else if (st === 'imaging') stage = 'story_images';
      else if (st === 'voicing') stage = 'story_render';
      else if (st === 'rendering') stage = 'story_render';
      else if (st === 'failed') {
        // infer from last job stage
        const jstage = String(lastJob?.stage || '').toLowerCase();
        const chs = project?.storyboard && Array.isArray(project.storyboard.chapters) ? project.storyboard.chapters : [];
        if (jstage.includes('image')) stage = 'story_images';
        else if (jstage.includes('voice')) stage = 'story_render';
        else if (jstage.includes('render') || jstage.includes('chapter')) stage = 'story_render';
        else if (chs.some((ch) => ch && ch.status === 'pending')) stage = 'story_script';
        else if (project.storyboard && Array.isArray(project.storyboard.scenes)) stage = 'story_images';
        else stage = 'story_script';
      }
      return startStage(stage);
    }
    const hasParts = Array.isArray(project.source_parts) && project.source_parts.length > 0;
    const stage = (lastJob && lastJob.type === 'fetch') ? 'fetch' : (!hasParts ? 'fetch' : 'generate');
    if (stage === 'generate' && !hasParts && project.source_type !== 'idea') {
      return startStage('fetch');
    }
    return startStage(stage);
  }

  async function cancelRunningJob(jobIdOverride = '') {
    const runJob = jobIdOverride ? { id: jobIdOverride } : [...(project?.jobs || [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
    if (!runJob?.id) { setErr('No running job to cancel.'); return; }
    setBusy(true); setErr('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/worker/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
        body: JSON.stringify({ jobId: runJob.id }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
      showToast(j.message || 'Job cancelled.');
      await load();
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    setBusy(false);
  }

  async function reuploadSourceFile(file) {
    if (!project || !file) return;
    setBusy(true); setErr('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user?.id) throw new Error('Not signed in.');
      const uid = session.user.id;
      const bucket = 'sources';
      const CHUNK = 64 * 1024 * 1024;
      const total = file.size || 0;
      const parts = [];
      let offset = 0;
      let index = 0;
      while (offset < total) {
        const end = Math.min(offset + CHUNK, total);
        const blob = file.slice(offset, end);
        const partPath = `${uid}/${project.id}/source_${String(index).padStart(4, '0')}.part`;
        const { error: upErr } = await supabase.storage.from(bucket).upload(partPath, blob, {
          upsert: true,
          contentType: 'application/octet-stream',
        });
        if (upErr) throw new Error('Upload failed: ' + (upErr.message || String(upErr)));
        parts.push({ path: partPath, size: end - offset });
        offset = end;
        index += 1;
      }
      if (!parts.length) throw new Error('Selected file is empty.');
      const { error: uErr } = await supabase.from('projects').update({
        source_parts: parts,
        source_size: total,
        source_blob_url: null,
        status: 'fetched',
        error: null,
      }).eq('id', project.id);
      if (uErr) throw new Error(uErr.message || 'Could not save uploaded source.');
      showToast('Source video uploaded. You can generate clips now.');
      await load();
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    setBusy(false);
  }

  async function doDeleteProject() {
    if (!project) return;
    setBusy(true); setErr(''); setDeleteError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ projectId: project.id }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        const msg = j.error || 'Delete failed';
        const extra = j.filesDeleted ? ` Removed ${j.filesDeleted} file${j.filesDeleted === 1 ? '' : 's'} first.` : '';
        setDeleteError(msg + extra);
        setBusy(false);
        return;
      }
      setDeleteResult(j);
    } catch (e) {
      setDeleteError((e && e.message) || String(e));
    }
    setBusy(false);
  }

  async function doFreeSpace() {
    if (!project) return;
    setBusy(true); setErr(''); setFreeError(''); setFreeResult(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ projectId: project.id, action: 'free_space' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        const msg = j.error || 'Free space failed';
        const extra = j.filesDeleted ? ` Removed ${j.filesDeleted} file${j.filesDeleted === 1 ? '' : 's'} first.` : '';
        setFreeError(msg + extra);
        setBusy(false);
        return;
      }
      setFreeResult(j);
      showToast(`Freed ${fmtBytes(j.bytesFreed) || '0 MB'} (${j.filesDeleted} file${j.filesDeleted === 1 ? '' : 's'})`);
      await load();
    } catch (e) {
      setFreeError((e && e.message) || String(e));
    }
    setBusy(false);
  }

  async function toggleKeepSource(next) {
    setKeepSource(next);
    try {
      const { error } = await supabase.from('projects').update({ keep_source: !!next }).eq('id', project.id);
      if (error) throw error;
      showToast(next ? 'Source will be kept for re-runs.' : 'Source parts will be deleted after the next successful generation.');
    } catch (e) {
      setKeepSource(!next);
      setErr((e && e.message) || String(e));
    }
  }

  function toggleGenFormat(f) {
    if (genOutputType === 'long_cut') return;
    setGenFormats((cur) => {
      if (cur.includes(f)) { const n = cur.filter(x => x !== f); return n.length ? n : cur; }
      return [...cur, f];
    });
  }

  const job = project ? [...(project.jobs || [])].sort((a,b)=> (a.created_at < b.created_at ? 1 : -1))[0] : null;
  runningRef.current = !!(job && (job.status === 'queued' || job.status === 'running'))
    || ['queued','fetching','downloading','transcribing','analyzing','rendering','scripting','imaging','voicing'].includes(String(project?.status || ''));
  const clips = project ? [...(project.clips || [])].sort((a,b)=> (b.score || 0) - (a.score || 0)) : [];
  const transcript = project ? (project.transcript || (Array.isArray(project.transcripts) ? project.transcripts[0] : (project.transcripts && project.transcripts.id ? project.transcripts : null))) : null;
  const readyClips = clips.filter((c) => c.status === 'ready').length;
  const stuck = job && (job.status === 'queued' || (job.status === 'running' && Date.now() - new Date(job.updated_at).getTime() > 20 * 60 * 1000));
  const action = project ? resolveProjectAction(project) : null;
  const activeRunUrl = job?.timings?.githubRunUrl || job?.timings?.workerRunUrl || '';
  const isFetched = project?.status === 'fetched';
  const hasSourceParts = Array.isArray(project?.source_parts) && project.source_parts.length > 0;
  const isLegacySource = !hasSourceParts && !!project?.source_blob_url;
  const missingSource = !hasSourceParts && project?.source_type !== 'idea';
  const resolution = (project?.source_width && project?.source_height) ? `${project.source_width}x${project.source_height}` : '';
  const chips = ['Funny moments', 'Key lessons', 'Emotional stories', 'Controversial takes', 'Best quotes', 'Beginner tips'];
  const formatOptions = [['9:16','9:16 Vertical'],['1:1','1:1 Square'],['4:5','4:5 Portrait'],['16:9','16:9 Landscape']];
  const dubResults = (project?.options?.dub?.results && typeof project.options.dub.results === 'object') ? project.options.dub.results : {};
  const dubEntries = Object.entries(dubResults).filter(([,v]) => v && typeof v === 'object');
  const voiceCfg = (project?.options?.voiceover && typeof project.options.voiceover === 'object') ? project.options.voiceover : {};
  const voiceLastError = String(voiceCfg.lastError || '');
  const voiceCharsUsed = Number(voiceCfg.lastCharsUsed || 0);
  const voiceName = String(voiceCfg.selectedVoiceName || voiceCfg.voiceName || '');
  const voiceScenes = project?.storyboard && Array.isArray(project.storyboard.scenes) ? project.storyboard.scenes : [];
  const voiceEstimateChars = voiceScenes.length
    ? estimateVoiceChars({scenes: voiceScenes})
    : Math.round((clips || []).reduce((n, c) => n + Math.max(0, (Number(c.end_seconds) || 0) - (Number(c.start_seconds) || 0)) * 12, 0));
  const voiceHasAudio = voiceScenes.some((s) => s && (s.audio_path || s.mix_path || (Array.isArray(s.word_timings) && s.word_timings.length > 0)));
  // The card reflects what actually exists (audio files and the render result),
  // never a stored "enabled" flag.
  const voiceRenderedClip = (clips || []).find((c) => c && c.breakdown && c.breakdown.hasAudio === true);
  const voiceStatus = voiceLastError ? 'failed' : ((voiceHasAudio || voiceRenderedClip) ? 'voiced' : 'none');
  const clipLenSecMap = { '15-30': 22.5, '30-60': 45, '60-90': 75, '90-180': 135 };
  const storyLenSec = Number(storyLength) || 60;
  const clipsAnimatedAvailable = genOutputType !== 'long_cut' && genOutputType !== 'dub' && !genVoiceover.enabled;
  const storyAnimatedAvailable = storyLenSec <= 180;
  const effectiveGenEngine = genOutputType === 'story'
    ? ((storyAnimatedAvailable && genRenderEngine === 'remotion') ? 'remotion' : 'ffmpeg')
    : ((clipsAnimatedAvailable && genRenderEngine === 'remotion') ? 'remotion' : 'ffmpeg');
  const genEstimateFormats = genOutputType === 'story' ? 1 : (genOutputType === 'long_cut' ? 1 : Math.max(1, (genFormats || []).length));
  const genEstimateText = genOutputType === 'story'
    ? remotionEstimateText({ durationSeconds: storyLenSec, clipCount: 1, formats: 1 })
    : remotionEstimateText({ durationSeconds: clipLenSecMap[genLen] || 45, clipCount: genOutputType === 'long_cut' ? 1 : (Number(genMax) || 5), formats: genEstimateFormats });
  const genDisabledReason = genOutputType === 'long_cut'
    ? 'Long cuts always use FFmpeg.'
    : genOutputType === 'dub'
      ? 'Dubs always use FFmpeg.'
      : genVoiceover.enabled
        ? 'Added voiceover is not available with Animated rendering; FFmpeg is used.'
        : (genOutputType === 'story' && storyLenSec > 180 ? 'Animated rendering is only available for stories up to 3 minutes.' : '');

  return (
    <ErrorBoundary onReset={() => { setErr(''); load(); }}>
    <>
      <div className='topbar'>
        <div className='brand'>
          <Link href='/' style={{ textDecoration: 'none' }}><div className='logo'>CLIPFLIX</div></Link>
        </div>
        <div className='top-actions'>
          <Link href='/' className='btn ghost small' style={{ textDecoration: 'none' }}>Library</Link>
        </div>
      </div>
      <main className='content'>
        {toast && <div className='toast-wrap'><div className='toast success'>{toast}</div></div>}
        <Link href='/' className='back-btn' style={{ textDecoration: 'none' }}>← Back</Link>

        {loading && <div className='card'><div className='skel' style={{ height: 120 }} /></div>}
        {!loading && !project && (
          <div className='empty'>
            <h3>Project not found</h3>
            <p>{err || 'This project may have been deleted, or part of its data could not be loaded.'}</p>
            <div style={{display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap', marginTop: 12}}>
              <Link href='/' className='btn small' style={{textDecoration: 'none'}}>Back to projects</Link>
              <button className='btn ghost small' onClick={() => { setLoading(true); load(); }}>Reload</button>
            </div>
          </div>
        )}

        {project && (
          <>
            <div className='card'>
              <div className='page-head'>
                <div className='thumb'>
                  <Thumb src={projectThumb(project)} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                    <span className={'badge ' + (project.status || '')}>{isFetched ? 'Ready' : project.status}</span>
                    {project.quality && <span className='pill'>{qLabel(project.quality)}</span>}
                    {project.clip_length && <span className='pill'>{project.clip_length}s clips</span>}
                  </div>
                  <h1 className='page-title'>{project.video_title || project.title || 'Untitled project'}</h1>
                  <div className='page-meta'>
                    {project.channel && <span>{project.channel}</span>}
                    {project.duration_seconds ? <span>{fmtDur(project.duration_seconds)}</span> : null}
                    {resolution && <span>{resolution}</span>}
                    {project.source_size ? <span>{fmtBytes(project.source_size)}</span> : null}
                    <span>{fmtDate(project.created_at)}</span>
                  </div>
                  <div className='stat-pills'>
                    <span className='pill'>{readyClips}/{clips.length} clips ready</span>
                    {job && <span className='pill'>{job.progress || 0}% processed</span>}
                  </div>
                </div>
              </div>

              {job && project.status !== 'done' && project.status !== 'failed' && project.status !== 'fetched' && (
                <div style={{ marginTop: 10 }}>
                  <div className='bar'><div style={{ width: (job.progress || 0) + '%' }} /></div>
                  <div className='muted' style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <span>{job.stage || job.status} - {job.progress || 0}%</span>
                    <span>{fmtEta(job)}</span>
                  </div>
                </div>
              )}
              {action && (
                <div style={{ marginTop: 10, padding: 12, background: '#101017', border: '1px solid var(--line)', borderRadius: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 800 }}>{action.label}</div>
                      <div className='tiny' style={{ marginTop: 3 }}>{action.explanation}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {action.canRetry
                        ? <button className='btn small' onClick={retry} disabled={busy}>Retry step</button>
                        : action.kind === 'generate_storyboard' || action.kind === 'generate_clips' || action.kind === 'generate_long_cut'
                          ? <button className='btn small' onClick={retry} disabled={busy}>{action.label}</button>
                          : action.kind === 'render_animation'
                            ? <button className='btn small' onClick={() => startStage('render_animation')} disabled={busy}>{action.label}</button>
                            : action.kind === 'render_story'
                              ? <button className='btn small' onClick={() => startStage('story_render')} disabled={busy}>{action.label}</button>
                              : <Link href={action.href} className='btn small' style={{ textDecoration: 'none' }}>{action.label}</Link>}
                      {action.canCancel && <button className='btn ghost small' onClick={() => cancelRunningJob()} disabled={busy}>Cancel job</button>}
                      {activeRunUrl && <a href={activeRunUrl} target='_blank' rel='noreferrer' className='btn ghost small' style={{ textDecoration: 'none' }}>Open GitHub run</a>}
                    </div>
                  </div>
                </div>
              )}
              {project.error && (
                <div className={project.status === 'failed' ? 'err' : 'warn'} style={{ marginTop: 10 }}>
                  <div>{friendlyErr(project.error)}</div>
                  <details style={{ marginTop: 6 }}>
                    <summary style={{ cursor: 'pointer', color: '#cfcfd6' }}>Show details</summary>
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 6, fontSize: 12, opacity: 0.9, wordBreak: 'break-word' }}>{String(project.error)}</div>
                  </details>
                </div>
              )}
              {err && <div className='err'>
                <div>{friendlyErr(err)}</div>
                {(blockedJob || /another job is already running/i.test(String(err))) && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    <button className='btn ghost small' onClick={() => cancelRunningJob(blockedJob?.id || '')} disabled={busy}>Cancel that job</button>
                    {(blockedJob?.runUrl) && <a href={blockedJob.runUrl} target='_blank' rel='noreferrer' className='btn ghost small' style={{ textDecoration: 'none' }}>Open GitHub run</a>}
                  </div>
                )}
                <details style={{ marginTop: 6 }}><summary style={{ cursor: 'pointer', color: '#cfcfd6' }}>Show details</summary><div style={{ whiteSpace: 'pre-wrap', marginTop: 6, fontSize: 12, opacity: 0.9, wordBreak: 'break-word' }}>{String(err)}</div></details></div>}
              {missingSource && !isLegacySource && project.source_type !== 'idea' && (project.status === 'failed' || project.status === 'done' || project.status === 'fetched' || stuck) && (
                <div className='warn' style={{ marginTop: 10 }}>
                  <div style={{ fontWeight: 700 }}>No uploaded source found. Please upload the video again.</div>
                  <div className='tiny' style={{ marginTop: 4 }}>Your clips and settings are kept. Upload the same or a new video to this project to generate new clips.</div>
                </div>
              )}
              <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(project.status === 'failed' || stuck) && !isLegacySource && !missingSource && <button className='btn small' onClick={retry} disabled={busy}>{busy ? 'Working...' : (((job && job.type === 'story') || ['scripting','storyboard_ready','imaging','voicing'].includes(project.status) || project?.options?.outputType === 'story') ? 'Retry' : (((job && job.type === 'fetch') || (!hasSourceParts && project.source_type !== 'idea')) ? 'Retry fetch' : 'Retry'))}</button>}
                {missingSource && !isLegacySource && project.source_type !== 'idea' && (
                  <label className={'btn small' + (busy ? ' disabled' : '')} style={{ cursor: busy ? 'default' : 'pointer' }}>
                    {busy ? 'Uploading…' : 'Upload the video again'}
                    <input
                      type='file'
                      accept='video/*'
                      style={{ display: 'none' }}
                      disabled={busy}
                      onChange={async (e) => {
                        const f = e.target.files && e.target.files[0];
                        e.target.value = '';
                        if (f) await reuploadSourceFile(f);
                      }}
                    />
                  </label>
                )}
                {isLegacySource && <div className='warn' style={{ marginTop: 4 }}>This old source was stored in the suspended Blob store, please upload it again.</div>}
                {isLegacySource && (
                  <label className={'btn small' + (busy ? ' disabled' : '')} style={{ cursor: busy ? 'default' : 'pointer' }}>
                    {busy ? 'Uploading…' : 'Upload the video again'}
                    <input
                      type='file'
                      accept='video/*'
                      style={{ display: 'none' }}
                      disabled={busy}
                      onChange={async (e) => {
                        const f = e.target.files && e.target.files[0];
                        e.target.value = '';
                        if (f) await reuploadSourceFile(f);
                      }}
                    />
                  </label>
                )}
                {project.status === 'failed' && !isLegacySource && !missingSource && project.source_type === 'youtube' && (
                  <span className='tiny' style={{ alignSelf: 'center' }}>Tip: use “Download on my phone” from the New project screen.</span>
                )}
                {hasSourceParts && <button className='btn ghost small' onClick={() => { setFreeResult(null); setFreeError(''); setConfirmAction('free_space'); }} disabled={busy}>Free space</button>}
                <button className='btn ghost small' onClick={() => { setDeleteResult(null); setDeleteError(''); setDeleteArmed(false); setConfirmAction('delete'); }} disabled={busy}>Delete</button>
              </div>
            </div>

            <div className='card voice-card'>
              <div className='voice-card-head'>
                <h2 className='section-title' style={{margin: 0}}>Voice</h2>
                <span className={'badge ' + (voiceStatus === 'failed' ? 'failed' : (voiceStatus === 'voiced' ? 'done' : ''))}>
                  {voiceStatus === 'none' ? 'No voice' : (voiceStatus === 'voiced' ? `Voiced${voiceName ? ' with ' + voiceName : ''}` : 'Failed')}
                </span>
              </div>
              <div className='tiny' style={{marginTop: 6}}>
                {voiceStatus === 'failed' ? `Failed: ${friendlyVoiceError(voiceLastError)}` : (voiceStatus === 'voiced' ? 'Voice is stored on this project.' : 'This project has no voice. You can add one at any time.')}
                {voiceCharsUsed ? ` · ${voiceCharsUsed.toLocaleString()} characters used` : ''}
              </div>
              <div className='voice-card-actions'>
                <button type='button' className='btn small' onClick={() => openVoiceSheet('project')} disabled={busy}>{voiceStatus === 'none' ? 'Add voice' : 'Change voice'}</button>
                {voiceStatus !== 'none' && <button type='button' className='btn ghost small' onClick={removeVoice} disabled={busy}>Remove voice</button>}
              </div>
            </div>

            {voiceLastError && (
              <div className='voice-banner'>
                <div style={{fontWeight: 700, overflowWrap: 'anywhere'}}>Voice not added: {friendlyVoiceError(voiceLastError)}. Your scenes are safe.</div>
                <div className='voice-banner-actions'>
                  <button type='button' className='btn small' disabled={busy} onClick={() => {
                    const type = project?.options?.outputType;
                    if (type === 'animation') return startStage('render_animation');
                    if (type === 'story') return startStage('story_render', {voiceoverOverride: {...voiceCfg, enabled: false}});
                    return startStage('generate', {voiceoverOverride: {...voiceCfg, enabled: false}});
                  }}>Render without voice</button>
                  <button type='button' className='btn ghost small' disabled={busy} onClick={() => openVoiceSheet('project')}>Retry voice</button>
                  <button type='button' className='btn ghost small' disabled={busy} onClick={() => openVoiceSheet('project')}>Choose another voice</button>
                  {project.status === 'failed' && project?.storyboard?.scenes?.length > 0 && (
                    <button type='button' className='btn ghost small' disabled={busy} onClick={continueWithoutVoice}>Continue without voice</button>
                  )}
                </div>
              </div>
            )}

            {project?.options?.outputType === 'animation' && project?.storyboard?.scenes?.length > 0 && (
              <AnimationStoryboard project={project} busy={busy} onStart={startStage} onReload={load} showToast={showToast} onOpenVoice={() => openVoiceSheet('storyboard')} onAddSfx={() => startStage('animation_sfx')} voiceStatus={voiceStatus} voiceName={voiceName} />
            )}

            {project?.options?.outputType !== 'animation' && project?.storyboard?.scenes?.length > 0 && (project?.options?.outputType === 'story' || project?.source_type === 'idea') && (
              <StoryboardPanel project={project} storyboard={project.storyboard} busy={busy} onStart={startStage} onReload={load} showToast={showToast} storyVoiceMode={storyVoiceMode} storyVoiceId={storyVoiceId} storyVoiceGender={storyVoiceGender} />
            )}

            {project?.options?.outputType !== 'animation' && !isLegacySource && ((isFetched && hasSourceParts) || (project.status === 'done' && hasSourceParts) || (project.source_type === 'idea' && project.status !== 'failed')) && (
              <div className='card'>
                <div className='stepper' style={{ marginBottom: 12 }}>
                  <span className={'step-pill ' + (hasSourceParts ? 'done' : 'active')}>1. Fetch</span>
                  <span className={'step-pill ' + (isFetched ? 'active' : (project.status === 'done' ? 'done' : ''))}>2. Choose options</span>
                  <span className={'step-pill ' + (project.status === 'done' ? 'active' : '')}>3. Generate</span>
                </div>
                <h2 className='section-title' style={{ marginBottom: 4 }}>{isFetched ? 'Ready to generate' : 'Re-run with new options'}</h2>
                <p className='muted' style={{ marginTop: 0 }}>{isFetched ? 'Source is ready. Choose your options, then generate clips.' : 'Uses the stored source and saved transcript. Only AI and rendering run again.'}</p>

                <div style={{ padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12, marginBottom: 14, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ width: 120, minWidth: 120, aspectRatio: '16/9', borderRadius: 10, overflow: 'hidden', background: '#1a1a20', position: 'relative' }}>
                    <Thumb src={projectThumb(project)} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 800, lineHeight: 1.3, wordBreak: 'break-word' }}>{project.video_title || project.title || 'Untitled project'}</div>
                    <div className='muted' style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {project.duration_seconds ? <span>{fmtDur(project.duration_seconds)}</span> : null}
                      {resolution && <span>{resolution}</span>}
                      {project.source_size ? <span>{fmtBytes(project.source_size)}</span> : null}
                      {project.source_type && <span>{project.source_type}</span>}
                    </div>
                  </div>
                </div>

                {genOutputType !== 'story' && (<>
                  <label>AI query (optional)</label>
                  <div className='input-wrap textarea'>
                    <textarea value={genQuery} onChange={(e) => setGenQuery(e.target.value)} placeholder='Example: Find funny moments about AI mistakes' rows={3} style={{ width: '100%', resize: 'vertical', minHeight: 96 }} />
                    {genQuery ? <button type='button' className='clear-btn' aria-label='Clear query' onClick={() => setGenQuery('')}>×</button> : null}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    {chips.map((c) => <button key={c} type='button' className='btn ghost small' onClick={() => setGenQuery(c)}>{c}</button>)}
                  </div>
                </>)}

                <div className='field-grid'>
                  <div>
                    <label>Output type</label>
                    <select value={genOutputType} onChange={(e) => {
                      const v = e.target.value;
                      const onLong = v === 'long_cut';
                      setGenOutputType(v === 'story' ? 'story' : (onLong ? 'long_cut' : (v === 'dub' ? 'dub' : 'shorts')));
                      if (onLong) { setGenLongLength('10-15'); setGenFormats(['16:9']); }
                      if (v === 'story') setGenFormats([storyFormat || '9:16']);
                    }}>
                      <option value='shorts'>Shorts (clips)</option>
                      <option value='long_cut'>Long form (10–15 min)</option>
                      <option value='dub'>Dub full video</option>
                      <option value='story'>Story video (AI pictures)</option>
                    </select>
                  </div>
                  <div>
                    <label>Quality</label>
                    <select value={genQuality} onChange={(e) => setGenQuality(e.target.value)} disabled={genOutputType === 'dub'}>
                      <option value='720'>720p</option>
                      <option value='1080'>1080p</option>
                      <option value='1440'>1440p</option>
                      <option value='2160'>4K</option>
                    </select>
                    {genOutputType === 'dub' && <p className='tiny' style={{ marginTop: 6 }}>Dub video is compressed to fit the Supabase file limit when needed.</p>}
                  </div>
                  <div>
                    <label>Output size</label>
                    <select value={outputMode} onChange={(e) => setOutputMode(e.target.value)}>
                      <option value='single'>Fit in one file (&lt; 48 MB)</option>
                      <option value='parts'>Split into parts</option>
                    </select>
                    <p className='tiny' style={{ marginTop: 6 }}>{outputMode === 'parts' ? 'Long videos are split into playable parts under 45 MB. The player advances to the next part automatically.' : 'Long videos are compressed to fit Supabase’s free 50 MB file limit, upgrade Supabase to remove the limit.'}</p>
                  </div>
                  <div>
                    <label>Keep source for re-runs</label>
                    <select value={keepSource ? 'on' : 'off'} onChange={(e) => toggleKeepSource(e.target.value === 'on')}>
                      <option value='on'>On</option>
                      <option value='off'>Off (delete after generation)</option>
                    </select>
                  </div>
                </div>

                {genOutputType === 'story' ? (
                  <div style={{ marginTop: 10 }}>
                    {project?.source_type === 'idea' ? (
                      <div style={{ marginBottom: 12, padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12 }}>
                        <div className='tiny' style={{ marginBottom: 6 }}>Topic / script (from your idea)</div>
                        <textarea value={storyIdeaText} onChange={(e) => setStoryIdeaText(e.target.value)} rows={4} style={{ width: '100%', resize: 'vertical', minHeight: 96 }} placeholder='Type a topic or paste a script...' />
                        <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>You can edit this before generating the storyboard.</p>
                      </div>
                    ) : (
                      <div className='card soft' style={{ padding: 12, marginBottom: 12 }}>
                        <div className='tlabel'>Uses this project's transcript</div>
                        <div className='tdesc'>Story video will be written from the saved transcript. If there is no transcript yet, ClipFlix will transcribe the video first.</div>
                      </div>
                    )}

                    <div className='field-grid'>
                      <div>
                        <label>Story angle</label>
                        <select value={storyAngle} onChange={(e) => setStoryAngle(e.target.value)}>
                          <option value='60s_story'>60 second story</option>
                          <option value='5_facts'>5 facts</option>
                          <option value='cliffhanger'>Cliffhanger version</option>
                          <option value='simple'>Explain it simply</option>
                          <option value='custom'>Custom instruction</option>
                        </select>
                      </div>
                      <div>
                        <label>Target length</label>
                        <select value={storyLength} onChange={(e) => setStoryLength(e.target.value)}>
                          {project?.source_type === 'idea' ? (<>
                            <option value='30'>30 seconds</option>
                            <option value='60'>60 seconds</option>
                            <option value='90'>90 seconds</option>
                            <option value='180'>3 minutes</option>
                            <option value='300'>5 minutes</option>
                            <option value='600'>10 minutes</option>
                          </>) : (<>
                            <option value='30'>30 seconds</option>
                            <option value='60'>60 seconds</option>
                            <option value='90'>90 seconds</option>
                            <option value='180'>180 seconds</option>
                          </>)}
                        </select>
                      </div>
                    </div>
                    {storyAngle === 'custom' && (
                      <div style={{ marginTop: 10 }}>
                        <label>Custom instruction</label>
                        <input value={storyAngleText} onChange={(e) => setStoryAngleText(e.target.value)} placeholder='e.g. Make it dramatic and mysterious, end with a question' />
                      </div>
                    )}

                    <div style={{ marginTop: 10 }}>
                      <label>Tone</label>
                      <select value={storyTone} onChange={(e) => setStoryTone(e.target.value)}>
                        <option value='cinematic'>Cinematic</option>
                        <option value='emotional'>Emotional</option>
                        <option value='funny'>Funny</option>
                        <option value='documentary'>Documentary</option>
                      </select>
                      <p className='tiny' style={{ marginTop: 6 }}>Controls the writing style and voice performance. Explainers never invent facts.</p>
                    </div>

                    <div className='field-grid' style={{ marginTop: 10 }}>
                      <div>
                        <label>Spoken language</label>
                        <select value={genLanguage} onChange={(e) => setGenLanguage(e.target.value)}>
                          <option value='auto'>Auto</option>
                          <option value='en'>English</option>
                          <option value='ar'>Arabic</option>
                          <option value='sw'>Swahili</option>
                          <option value='fr'>French</option>
                          <option value='es'>Spanish</option>
                          <option value='pt'>Portuguese</option>
                          <option value='hi'>Hindi</option>
                          <option value='tr'>Turkish</option>
                          <option value='ru'>Russian</option>
                          <option value='de'>German</option>
                          <option value='id'>Indonesian</option>
                          <option value='ja'>Japanese</option>
                          <option value='ko'>Korean</option>
                          <option value='zh'>Chinese</option>
                        </select>
                      </div>
                      <div>
                        <label>Art style</label>
                        <select value={storyArtStyle} onChange={(e) => setStoryArtStyle(e.target.value)}>
                          <option value='bold_cartoon'>Bold cartoon</option>
                          <option value='anime'>Anime</option>
                          <option value='comic'>Comic book</option>
                          <option value='watercolor'>Watercolor</option>
                          <option value='flat_vector'>Flat vector</option>
                          <option value='custom'>Custom</option>
                        </select>
                      </div>
                    </div>
                    {storyArtStyle === 'custom' && (
                      <div style={{ marginTop: 10 }}>
                        <label>Custom art style</label>
                        <input value={storyArtText} onChange={(e) => setStoryArtText(e.target.value)} placeholder='e.g. cinematic 3D, soft lighting, pastel colors' />
                      </div>
                    )}

                    <div className='field-grid' style={{ marginTop: 10 }}>
                      <div>
                        <label>Format</label>
                        <select value={storyFormat} onChange={(e) => { setStoryFormat(e.target.value); setGenFormats([e.target.value]); }}>
                          <option value='9:16'>9:16 Vertical</option>
                          <option value='16:9'>16:9 Landscape</option>
                          <option value='1:1'>1:1 Square</option>
                          <option value='4:5'>4:5 Portrait</option>
                        </select>
                      </div>
                      <div>
                        <label>Captions</label>
                        <select value={storyCaptions ? 'on' : 'off'} onChange={(e) => setStoryCaptions(e.target.value === 'on')}>
                          <option value='on'>On</option>
                          <option value='off'>Off</option>
                        </select>
                      </div>
                      {storyCaptions && (
                        <div>
                          <label>Caption font style</label>
                          <select value={normalizeCaptionFont(genCaptionFont)} onChange={(e) => setGenCaptionFont(e.target.value)}>
                            {CAPTION_FONT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </div>
                      )}
                    </div>
                    <RemotionOptions
                      inputName='project-story-engine'
                      engine={genRenderEngine}
                      setEngine={setGenRenderEngine}
                      template='story_animated'
                      setTemplate={() => {}}
                      captionPreset={genRenderCaptionPreset}
                      setCaptionPreset={setGenRenderCaptionPreset}
                      theme={genRenderTheme}
                      setTheme={setGenRenderTheme}
                      format={storyFormat}
                      captionSize={genCaptionSize}
                      captionFont={genCaptionFont}
                      language={genLanguage}
                      estimateText={genEstimateText}
                      animatedAvailable={storyAnimatedAvailable}
                      disabledReason={storyAnimatedAvailable ? '' : 'Animated rendering is only available for stories up to 3 minutes.'}
                      showCaptionPreset={storyCaptions}
                      showCaptions={storyCaptions}
                      templateOptions={[['story_animated', 'Story scenes + Ken Burns']]}
                      captionPositionY={overlayDefaults?.[storyFormat]?.captionY}
                      captionAnchor={overlayDefaults?.[storyFormat]?.anchor || 'video'}
                      titleDuration={overlayDefaults?.title?.duration || 'full'}
                      titlePosition={overlayDefaults?.title?.position || 'top'}
                      titleStyle={overlayDefaults?.title?.style || 'pill'}
                      presenter={genPresenter}
                      setPresenter={setGenPresenter}
                      durationSeconds={storyLenSec}
                    />
                    {storyCaptions && effectiveGenEngine === 'ffmpeg' && (
                      <div style={{ marginTop: 10 }}>
                        <CaptionFontPreviewBlock fontId={genCaptionFont} size={genCaptionSize} styleName={genCaptionStyle} format={storyFormat} />
                      </div>
                    )}

                    <div className='toggle-row' style={{marginTop: 12}}>
                      <div>
                        <div className='tlabel'>Add voice now</div>
                        <div className='tdesc'>Off by default. Add voice later from the Voice card or the storyboard.</div>
                      </div>
                      <label className='switch'>
                        <input type='checkbox' checked={storyVoiceEnabled} onChange={(e) => setStoryVoiceEnabled(e.target.checked)} />
                        <span className='slider' />
                      </label>
                    </div>

                    <div style={{ marginTop: 12, padding: 10, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 10 }}>
                      <div className='tiny'>Image generation uses Cloudflare Workers AI (FLUX.2 Klein 4B) at the selected aspect ratio ({storyImageEstimate(storyFormat).width}×{storyImageEstimate(storyFormat).height}, ~{Math.round(storyImageEstimate(storyFormat).neurons)} neurons/image). Free tier is 10,000 neurons/day (~{Math.floor(10000 / storyImageEstimate(storyFormat).neurons)} images). The storyboard screen shows your remaining budget for today.</div>
                    </div>
                    {project?.source_type === 'idea' && Number(storyLength) >= 180 && (() => {
                      const sec = Number(storyLength) || 180;
                      const chapters = Math.max(2, Math.ceil(sec / 100));
                      const images = chapters * 9;
                      const fmtEst = storyImageEstimate(storyFormat);
                      const neurons = Math.round(images * fmtEst.neurons);
                      const voiceChars = Math.round(sec * 14);
                      const cfRemainingImgs = Math.max(0, Math.floor((10000 - Number(usage.cfToday || 0)) / fmtEst.neurons));
                      const voiceRemaining = Math.max(0, 10000 - Number(usage.voiceMonth || 0));
                      const overImages = images > cfRemainingImgs;
                      const overVoice = storyVoiceEnabled && voiceChars > voiceRemaining;
                      return (
                        <div style={{ marginTop: 10, padding: 10, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 10 }}>
                          <div className='tlabel' style={{ marginBottom: 4 }}>Estimated usage for long video ({Math.round(sec / 60)} min, {chapters} chapters)</div>
                          <div className='tiny'>Images: <b style={{ color: overImages ? '#f6c36a' : '#ddd' }}>{images}</b> (~{neurons.toLocaleString()} Cloudflare neurons at {fmtEst.width}×{fmtEst.height}, ~{Math.round(fmtEst.neurons)} each) · about <b>{cfRemainingImgs}</b> images left today (10,000 neurons/day free).</div>
                          {storyVoiceEnabled ? (
                            <div className='tiny' style={{ marginTop: 4 }}>Voice: about <b style={{ color: overVoice ? '#f6c36a' : '#ddd' }}>{voiceChars.toLocaleString()}</b> ElevenLabs characters · <b>{voiceRemaining.toLocaleString()}</b> left this month (10,000/month free).</div>
                          ) : (
                            <div className='tiny' style={{ marginTop: 4 }}>Voice is off: captions only, 0 ElevenLabs characters.</div>
                          )}
                          {(overImages || overVoice) && <div className='warn' style={{ marginTop: 6, marginBottom: 0 }}>{overImages ? "Plan exceeds today's free image budget; progress is saved so you can resume tomorrow. " : ''}{overVoice ? 'Plan exceeds remaining monthly free voice characters; turn voice off (captions only) or shorten the video.' : ''}</div>}
                          <div className='tiny' style={{ marginTop: 6 }}>Long generated videos are built and rendered in chapters and save progress so they can resume.</div>
                        </div>
                      );
                    })()}

                    <div style={{ marginTop: 12, padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12 }}>
                      <div className='tlabel' style={{ marginBottom: 6 }}>Before you generate</div>
                      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 0, cursor: 'pointer' }}>
                        <input type='checkbox' checked={storyRightsOk} onChange={(e) => setStoryRightsOk(e.target.checked)} style={{ marginTop: 3 }} />
                        <span className='tiny' style={{ color: '#ddd' }}>This is my own content or I have the rights to use it.</span>
                      </label>
                      <p className='tiny' style={{ marginTop: 8, marginBottom: 0, color: '#f6c36a' }}>Story video makes an illustrated slideshow-style video with motion (not full animation). Mass-produced repetitive videos may not be monetized by YouTube — add a real new angle or value for each remix.</p>
                    </div>
                  </div>
                ) : genOutputType === 'long_cut' ? (
                  <div className='field-grid' style={{ marginTop: 10 }}>
                    <div>
                      <label>Long form length</label>
                      <select value={genLongLength} onChange={(e) => setGenLongLength(e.target.value)}>
                        <option value='10-15'>10–15 min</option>
                      </select>
                    </div>
                    <div>
                      <label>Long form mode</label>
                      <select value={genLongMode} onChange={(e) => setGenLongMode(e.target.value)}>
                        <option value='best_segment'>Best segment (continuous)</option>
                        <option value='highlights_reel'>Highlights reel (stitched)</option>
                      </select>
                    </div>
                    <p className='tiny' style={{ gridColumn: '1 / -1', margin: 0 }}>Long form is 16:9 only, limited to 3 outputs per run, and lasts 10–15 min.</p>
                  </div>
                ) : genOutputType === 'dub' ? (
                  <DubOptionsPanel
                    dubLangs={dubLangs} setDubLangs={setDubLangs}
                    dubVoices={dubVoices} setDubVoices={setDubVoices}
                    dubOriginalAudio={dubOriginalAudio} setDubOriginalAudio={setDubOriginalAudio}
                    dubBurnCaptions={dubBurnCaptions} setDubBurnCaptions={setDubBurnCaptions}
                    voices={voices} voicesLoading={voicesLoading} voicesError={voicesError}
                    onRetryVoices={() => loadVoices(true)} onToast={showToast}
                    project={project} onPlayPreview={(v) => {
                      if (!v?.preview_url) return;
                      try {
                        if (voiceAudioRef.current) { voiceAudioRef.current.pause(); voiceAudioRef.current = null; }
                        const a = new Audio(v.preview_url); voiceAudioRef.current = a; a.play().catch(()=>{});
                      } catch {}
                    }}
                  />
                ) : (
                  <div className='field-grid'>
                    <div>
                      <label>Clip length</label>
                      <select value={genLen} onChange={(e) => setGenLen(e.target.value)}>
                        <option value='15-30'>15-30 sec</option>
                        <option value='30-60'>30-60 sec</option>
                        <option value='60-90'>60-90 sec</option>
                        <option value='90-180'>90 sec–3 min</option>
                      </select>
                    </div>
                    <div>
                      <label>Clips per video</label>
                      <select value={genMax} onChange={(e) => setGenMax(Number(e.target.value))}>
                        {[1,3,5,8,10].map((n) => <option key={n} value={n}>{n + (n === 1 ? ' clip' : ' clips')}</option>)}
                      </select>
                    </div>
                  </div>
                )}

                {genOutputType === 'long_cut' && project?.duration_seconds && project.duration_seconds < 600 && <p className='warn' style={{ marginTop: 10 }}>Source is shorter than 10 minutes, so long form is unavailable.</p>}
                {genOutputType === 'long_cut' && <p className='warn' style={{ marginTop: 10 }}>Long form can take longer to render. Keep formats to 1–2 for best results.</p>}

                {genOutputType !== 'story' && (<>
                {genOutputType !== 'dub' && <div style={{ marginTop: 10 }}>
                  <label>Output formats</label>
                  <div className='format-grid'>
                    {formatOptions.map(([val, label]) => (
                      <label key={val} className={'format-card' + (genFormats.includes(val) ? ' active' : '')}>
                        <input type='checkbox' checked={genFormats.includes(val)} disabled={genOutputType === 'long_cut' && val !== '16:9'} onChange={() => toggleGenFormat(val)} />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  <p className='tiny' style={{ marginTop: 6 }}>Pick at least one format. More formats take longer to render.</p>
                </div>}
                <div className='field-grid'>
                  <div>
                    <label>Video language (spoken)</label>
                    <select value={genLanguage} onChange={(e) => setGenLanguage(e.target.value)}>
                      <option value='auto'>Auto (detect)</option>
                      <option value='en'>English</option>
                      <option value='ar'>Arabic</option>
                      <option value='sw'>Swahili</option>
                      <option value='fr'>French</option>
                      <option value='es'>Spanish</option>
                      <option value='pt'>Portuguese</option>
                      <option value='hi'>Hindi</option>
                      <option value='tr'>Turkish</option>
                      <option value='ru'>Russian</option>
                      <option value='de'>German</option>
                      <option value='id'>Indonesian</option>
                      <option value='ja'>Japanese</option>
                      <option value='ko'>Korean</option>
                      <option value='zh'>Chinese</option>
                    </select>
                  </div>
                  <div>
                    <label>Caption language</label>
                    <select value={genCaptionLang} onChange={(e) => { const v = e.target.value; setGenCaptionLang(v); if (v === 'en') setGenCopyLang('en'); }}>
                      <option value='original'>Original</option>
                      <option value='en'>English (translated)</option>
                    </select>
                  </div>
                </div>
                <div style={{ marginTop: 10 }}>
                  <label>Write titles, hooks, summary & post copy in</label>
                  <select value={genCopyLang} onChange={(e) => setGenCopyLang(e.target.value)}>
                    <option value='same'>Same as the video</option>
                    <option value='en'>English</option>
                  </select>
                </div>

                <div className='field-grid' style={{ marginTop: 10 }}>
                  <div>
                    <label>Caption size</label>
                    <select value={genCaptionSize} onChange={(e) => setGenCaptionSize(e.target.value)}>
                      <option value='small'>Small</option>
                      <option value='medium'>Medium</option>
                      <option value='large'>Large (default)</option>
                      <option value='xl'>XL</option>
                    </select>
                    <p className='tiny' style={{ marginTop: 6 }}>Controls how big captions look on the video. Large is best for most clips.</p>
                  </div>
                  <div>
                    <label>Caption font style</label>
                    <select value={normalizeCaptionFont(genCaptionFont)} onChange={(e) => setGenCaptionFont(e.target.value)}>
                      {CAPTION_FONT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                    <p className='tiny' style={{ marginTop: 6 }}>Used for burned-in captions, including dub captions when enabled.</p>
                  </div>
                  {effectiveGenEngine === 'ffmpeg' && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <CaptionFontPreviewBlock fontId={genCaptionFont} size={genCaptionSize} styleName={genCaptionStyle} format={(genFormats && genFormats[0]) || '9:16'} />
                    </div>
                  )}
                </div>
                <RemotionOptions
                  inputName='project-clip-engine'
                  engine={genRenderEngine}
                  setEngine={setGenRenderEngine}
                  template={genRenderTemplate}
                  setTemplate={setGenRenderTemplate}
                  captionPreset={genRenderCaptionPreset}
                  setCaptionPreset={setGenRenderCaptionPreset}
                  theme={genRenderTheme}
                  setTheme={setGenRenderTheme}
                  format={genOutputType === 'long_cut' ? '16:9' : ((genFormats && genFormats[0]) || '9:16')}
                  captionSize={genCaptionSize}
                  captionFont={genCaptionFont}
                  language={genLanguage}
                  estimateText={genEstimateText}
                  animatedAvailable={clipsAnimatedAvailable}
                  disabledReason={genDisabledReason}
                  showCaptionPreset={genCaptions}
                  showCaptions={genCaptions}
                  captionPositionY={overlayDefaults?.[(genFormats && genFormats[0]) || '9:16']?.captionY}
                  captionAnchor={overlayDefaults?.[(genFormats && genFormats[0]) || '9:16']?.anchor || 'video'}
                  titleDuration={overlayDefaults?.title?.duration || 'full'}
                  titlePosition={overlayDefaults?.title?.position || 'top'}
                  titleStyle={overlayDefaults?.title?.style || 'pill'}
                  presenter={genPresenter}
                  setPresenter={setGenPresenter}
                  durationSeconds={Number(String(genLen).split('-')[1]) || 45}
                />
                <ProjectOverlayDefaults
                  account={accountOverlay}
                  overrides={projectOverlay}
                  onChange={saveProjectOverlay}
                  saving={overlaySaving}
                  msg={overlayMsg}
                />
                {genOutputType !== 'dub' && (
                  <div className='toggle-row' style={{marginTop: 12}}>
                    <div>
                      <div className='tlabel'>Add voice now</div>
                      <div className='tdesc'>Off by default. Voice settings and credits live in the Add voice sheet after the render.</div>
                    </div>
                    <label className='switch'>
                      <input type='checkbox' checked={!!genVoiceover.enabled} onChange={(e) => setGenVoiceover((v) => ({...v, enabled: e.target.checked}))} />
                      <span className='slider' />
                    </label>
                  </div>
                )}

                <details className='advanced' style={{ marginTop: 10 }}>
                  <summary>Advanced options</summary>
                  <div className='advanced-body'>
                    <div className='toggle-row'><div><div className='tlabel'>Remove dead air</div><div className='tdesc'>Cut silences longer than 0.8s.</div></div><label className='switch'><input type='checkbox' checked={genJumpCuts} onChange={(e)=>setGenJumpCuts(e.target.checked)} /><span className='slider' /></label></div>
                    <div className='toggle-row'><div><div className='tlabel'>Hook overlay</div><div className='tdesc'>Show hook text at top for 3 seconds.</div></div><label className='switch'><input type='checkbox' checked={genHookOverlay} onChange={(e)=>setGenHookOverlay(e.target.checked)} /><span className='slider' /></label></div>
                    <div className='toggle-row'><div><div className='tlabel'>Smart reframe (face tracking)</div><div className='tdesc'>Follow the speaker; falls back to blurred background.</div></div><label className='switch'><input type='checkbox' checked={genSmartReframe} onChange={(e)=>setGenSmartReframe(e.target.checked)} /><span className='slider' /></label></div>
                    <div className='toggle-row'><div><div className='tlabel'>Burn-in captions</div><div className='tdesc'>Off = clips have no burned captions or post-text overlay text.</div></div><label className='switch'><input type='checkbox' checked={genCaptions} onChange={(e)=>setGenCaptions(e.target.checked)} /><span className='slider' /></label></div>
                    <div style={{ paddingTop: 10, borderTop: '1px solid #1f1f25' }}>
                      <label style={{ marginTop: 0 }}>Caption style</label>
                      <select value={genCaptionStyle} onChange={(e)=>setGenCaptionStyle(e.target.value)}>
                        <option value='bold'>Bold yellow (viral)</option>
                        <option value='clean'>White outline (clean)</option>
                        <option value='minimal'>Minimal</option>
                      </select>
                    </div>
                  </div>
                </details>
                </>)}
                <div className='sticky-actions'>
                  {genOutputType === 'dub' ? (
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button className='btn' style={{ flex: 1, minWidth: 220 }} onClick={() => startStage('generate', { dubTestMode: true })} disabled={busy || (dubLangs || []).length === 0}>
                        {busy ? 'Starting...' : 'Test dub (first 60 seconds)'}
                      </button>
                      <button className='btn ghost' style={{ flex: 1, minWidth: 220 }} onClick={() => setConfirmAction({ type: 'dub_full' })} disabled={busy || (dubLangs || []).length === 0}>
                        {busy ? 'Starting...' : 'Dub full video'}
                      </button>
                    </div>
                  ) : genOutputType === 'story' ? (
                    <div>
                      <button className='btn block' onClick={() => startStage('story_script')} disabled={busy || (project?.source_type !== 'idea' && !storyRightsOk) || (project?.source_type === 'idea' && !storyIdeaText.trim())}>{busy ? 'Starting...' : 'Create storyboard'}</button>
                      <p className='tiny' style={{ marginTop: 8 }}>Creates the script and scene plan first. You’ll review and edit scenes before images, voice, and final render.</p>
                    </div>
                  ) : (
                    <button className='btn block' onClick={() => startStage('generate')} disabled={busy || (genOutputType === 'long_cut' && !!(project?.duration_seconds && project.duration_seconds < 600))}>{busy ? 'Starting...' : (isFetched ? (genOutputType === 'long_cut' ? 'Generate long form' : 'Generate clips') : 'Re-run with new options')}</button>
                  )}
                  {genOutputType === 'dub' && <p className='tiny' style={{ marginTop: 8 }}>Test mode renders only the first 60 seconds so you can check voice and translation before spending more characters.</p>}
                </div>
              </div>
            )}

            <div className='seg'>
              {['clips','dubs','transcript','insights','activity'].filter((t) => t !== 'dubs' || dubEntries.length > 0 || genOutputType === 'dub').map((t) => (
                <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
              ))}
            </div>

            {tab === 'clips' && <ClipsTab clips={clips} onToast={showToast} onRerender={rerenderClip} busy={busy} onEdit={(c) => setEditingClip(c)} onAddVoice={() => openVoiceSheet('clip')} />}
            {tab === 'dubs' && <DubsTab dubEntries={dubEntries} project={project} onToast={showToast} onDeleteLang={(lang) => setConfirmAction({ type: 'delete_dub', lang })} />}
            {tab === 'transcript' && <TranscriptTab transcript={transcript} project={project} />}
            {tab === 'insights' && <InsightsTab project={project} />}
            {tab === 'activity' && <ActivityTab project={project} job={job} disabled={busy} onRetryStep={startStage} />}

            <AddVoiceSheet
              open={!!voiceSheetFor}
              onClose={() => setVoiceSheetFor(null)}
              voices={voices}
              voicesLoading={voicesLoading}
              voicesError={voicesError}
              onRetryVoices={() => loadVoices(true)}
              value={voiceDraft}
              onChange={(patch) => setVoiceDraft((v) => ({...v, ...patch}))}
              onSubmit={submitVoice}
              submitLabel={voiceStatus === 'failed' ? 'Retry voice' : (voiceStatus === 'voiced' ? 'Update voice' : 'Add voice')}
              estimatedChars={voiceEstimateChars}
              projectId={project.id}
              onToast={showToast}
              busy={busy}
              onRenderWithoutVoice={() => {
                setVoiceSheetFor(null);
                const type = project?.options?.outputType;
                if (type === 'animation') return startStage('render_animation');
                if (type === 'story') return startStage('story_render', {voiceoverOverride: {...voiceCfg, enabled: false}});
                return startStage('generate', {voiceoverOverride: {...voiceCfg, enabled: false}});
              }}
              onApplyShortened={applyShortenedNarration}
            />
          </>
        )}
        {confirmAction === 'delete' && (
          <ConfirmSheet
            title={deleteResult ? 'Project deleted' : (deleteArmed ? 'Delete permanently?' : 'Delete project?')}
            body={deleteResult
              ? `Freed ${fmtBytes(deleteResult.bytesFreed) || '0 MB'} (${deleteResult.filesDeleted} file${deleteResult.filesDeleted === 1 ? '' : 's'}). Every clip, source, dub, story file and database row for this project was removed.`
              : deleteArmed
                ? 'Last check: this cannot be undone. Every clip, thumbnail, dub, story file, stored source video and database row for this project will be removed.'
                : 'This permanently deletes this project from the database and removes every clip, thumbnail, dub, story file and stored source video from Supabase Storage. Nothing is kept.'}
            description={deleteResult || deleteArmed ? undefined : 'This permanently deletes this project from the database and removes every clip, thumbnail, dub, story file and stored source video from Supabase Storage. Nothing is kept.'}
            fileCount={!deleteResult && deletePreview ? deletePreview.fileCount : undefined}
            bytes={!deleteResult && deletePreview ? deletePreview.bytes : undefined}
            confirmLabel={deleteResult ? 'Done' : (deleteArmed ? 'Yes, delete everything' : 'Delete project')}
            danger={!deleteResult}
            busy={busy}
            error={deleteError}
            onRetry={deleteError ? doDeleteProject : undefined}
            onConfirm={deleteResult
              ? () => { window.location.href = '/'; }
              : (deleteArmed ? doDeleteProject : () => setDeleteArmed(true))}
            onCancel={() => {
              if (busy) return;
              if (deleteResult) { window.location.href = '/'; return; }
              setDeleteError(''); setDeleteArmed(false); setConfirmAction(null);
            }}
          />
        )}
        {confirmAction === 'free_space' && (
          <ConfirmSheet
            title={freeResult ? 'Space freed' : 'Free stored source video?'}
            description={freeResult
              ? `Freed ${fmtBytes(freeResult.bytesFreed) || '0 MB'} (${freeResult.filesDeleted} file${freeResult.filesDeleted === 1 ? '' : 's'}). Your clips and finished outputs are still here. Re-running will need the video uploaded again.`
              : 'Deletes the stored source video parts and working files (story scenes, chapters, caches) from Supabase Storage. Your generated clips and finished outputs stay. Warning: re-running this project will need the video uploaded again.'}
            fileCount={!freeResult && freePreview ? freePreview.fileCount : undefined}
            bytes={!freeResult && freePreview ? freePreview.bytes : undefined}
            confirmLabel={freeResult ? 'Done' : 'Free space'}
            danger={!freeResult}
            busy={busy}
            error={freeError}
            onRetry={freeError ? doFreeSpace : undefined}
            onConfirm={freeResult ? () => { setFreeResult(null); setConfirmAction(null); } : doFreeSpace}
            onCancel={() => {
              if (busy) return;
              if (freeResult) { setFreeResult(null); }
              setFreeError('');
              setConfirmAction(null);
            }}
          />
        )}
        {confirmAction && confirmAction.type === 'dub_full' && (
          <ConfirmSheet
            title='Dub the full video?'
            body='This will dub the full video into every selected language. It can use many ElevenLabs characters.'
            confirmLabel='Dub full video'
            busy={busy}
            onConfirm={async () => { setConfirmAction(null); await startStage('generate', { dubTestMode: false }); }}
            onCancel={() => !busy && setConfirmAction(null)}
          />
        )}
        {confirmAction && confirmAction.type === 'delete_dub' && (
          <ConfirmSheet
            title={'Delete ' + confirmAction.lang + ' dub?'}
            body={'This deletes the ' + confirmAction.lang + ' dubbed video, audio and subtitle files from Supabase Storage and removes it from this project.'}
            confirmLabel='Delete dub'
            danger
            busy={busy}
            onConfirm={async () => {
              if (!project) return;
              setBusy(true);
              try {
                const { data: { session } } = await supabase.auth.getSession();
                const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ projectId: project.id, action: 'delete_dub_lang', lang: confirmAction.lang }) });
                const j = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(j.error || 'Delete failed');
                showToast('Dub deleted');
                setConfirmAction(null);
                await load();
              } catch (e) { showToast(e?.message || String(e)); }
              setBusy(false);
            }}
            onCancel={() => !busy && setConfirmAction(null)}
          />
        )}
      </main>
      {editingClip && (
        <ClipEditor
          projectId={id}
          clip={editingClip}
          onClose={() => setEditingClip(null)}
          onChanged={() => { load(); }}
        />
      )}
    </>
    </ErrorBoundary>
  );
}

function ProjectOverlayDefaults({ account, overrides, onChange, saving, msg }) {
  const [fmt, setFmt] = useState('9:16');
  const eff = useMemo(() => mergeOverlay(account, overrides), [account, overrides]);
  const cfg = eff[fmt] || {};
  const title = eff.title || {};
  const setTitle = (key, value) => onChange({ ...(overrides || {}), title: { ...((overrides || {}).title || {}), [key]: value } });
  const setFormat = (key, value) => onChange({ ...(overrides || {}), [fmt]: { ...((overrides || {})[fmt] || {}), [key]: value } });
  return (
    <div className='card soft' style={{ marginTop: 14 }}>
      <div className='section-head'>
        <div>
          <h3 className='section-title' style={{ margin: 0 }}>Overlay defaults for this project</h3>
          <p className='muted' style={{ margin: '4px 0 0' }}>These override your Account defaults. Unchanged values keep following your account.</p>
        </div>
        <button className='btn ghost small' onClick={() => onChange({})} disabled={saving}>Use account defaults</button>
      </div>
      <div className='field-grid' style={{ marginTop: 0 }}>
        <div>
          <label>Title duration</label>
          <select value={title.duration || 'full'} onChange={(e) => setTitle('duration', e.target.value)}>
            <option value='full'>Whole video (default)</option><option value='3s'>First 3 seconds</option><option value='10s'>First 10 seconds</option>
          </select>
        </div>
        <div>
          <label>Title position</label>
          <select value={title.position || 'top'} onChange={(e) => setTitle('position', e.target.value)}>
            <option value='top'>Top safe area</option><option value='center'>Center</option><option value='bottom'>Bottom</option>
          </select>
        </div>
        <div>
          <label>Title style</label>
          <select value={title.style || 'pill'} onChange={(e) => setTitle('style', e.target.value)}>
            <option value='pill'>Pill</option><option value='banner'>Banner</option><option value='plain'>Plain bold</option>
          </select>
        </div>
      </div>
      <div className='grid-2' style={{ marginTop: 12 }}>
        <div>
          <div className='tiny' style={{ fontWeight: 800, marginBottom: 6 }}>Caption position preview</div>
          <div className='seg'>
            {['9:16','1:1','4:5','16:9'].map((f) => <button key={f} className={fmt === f ? 'active' : ''} onClick={() => setFmt(f)}>{f}</button>)}
          </div>
          <RemotionPreview
            format={fmt}
            captionPreset='pop'
            captionSize='large'
            theme='viral'
            font='anton'
            language='en'
            hookText='Your hook goes here'
            showHook
            showCaptions
            captionPositionY={cfg.captionY}
            captionAnchor={cfg.anchor || 'video'}
            titleDuration={title.duration || 'full'}
            titlePosition={title.position || 'top'}
            titleStyle={title.style || 'pill'}
          />
        </div>
        <div>
          <label>Position preset (percent from top)</label>
          <div className='seg'>
            {CAPTION_Y_PRESETS.map((p) => <button key={p.id} className={Number(cfg.captionY) === p.value ? 'active' : ''} onClick={() => setFormat('captionY', p.value)}>{p.label} {p.value}</button>)}
          </div>
          <label>Custom Y: {Math.round(Number(cfg.captionY) || 0)}%</label>
          <input type='range' min='5' max='95' step='1' value={Number(cfg.captionY) || 0} onChange={(e) => setFormat('captionY', Number(e.target.value))} aria-label='Caption vertical position' />
          <label>Anchor</label>
          <select value={cfg.anchor || 'video'} onChange={(e) => setFormat('anchor', e.target.value)}>
            <option value='video'>Anchor to visible video (recommended)</option>
            <option value='canvas'>Anchor to full canvas</option>
          </select>
          <p className='tiny' style={{ marginBottom: 0 }}>9:16 keeps captions out of the top 10% and bottom 18% safe areas.</p>
          <p className='tiny' style={{ marginBottom: 0, color: String(msg || '').startsWith('Save failed') ? '#f6c36a' : '#7ee2a0' }}>{saving ? 'Saving...' : (msg || '')}</p>
        </div>
      </div>
    </div>
  );
}

const DUB_LANG_OPTIONS = [
  ['en','English'],['es','Spanish'],['fr','French'],['de','German'],['pt','Portuguese'],
  ['ar','Arabic'],['hi','Hindi'],['ru','Russian'],['ja','Japanese'],['ko','Korean'],
  ['zh','Chinese'],['tr','Turkish'],['id','Indonesian'],['it','Italian'],['nl','Dutch'],
  ['pl','Polish'],['sv','Swedish'],['uk','Ukrainian'],['vi','Vietnamese'],['th','Thai'],
  ['sw','Swahili'],['ro','Romanian'],['el','Greek'],['cs','Czech'],['hu','Hungarian'],
];

function DubOptionsPanel({ dubLangs, setDubLangs, dubVoices, setDubVoices, dubOriginalAudio, setDubOriginalAudio, dubBurnCaptions, setDubBurnCaptions, voices, voicesLoading, voicesError, onRetryVoices, onToast, project, onPlayPreview }) {
  const [voiceQueryLocal, setVoiceQueryLocal] = useState({});
  const transcript = project ? (project.transcript || (Array.isArray(project.transcripts) ? project.transcripts[0] : null)) : null;
  const segs = Array.isArray(transcript?.segments) ? transcript.segments : [];
  const sourceChars = segs.reduce((sum, s) => sum + String((s?.t ?? s?.text) || '').trim().length, 0);
  const fallbackChars = Math.round((Number(project?.duration_seconds) || 0) * 12);
  const perLangChars = Math.round((sourceChars > 0 ? sourceChars : fallbackChars) * 1.15);
  const totalChars = perLangChars * Math.max(1, (dubLangs || []).length);
  const overPlan = totalChars > 10000;

  function toggleLang(code) {
    setDubLangs((cur) => {
      if (cur.includes(code)) {
        const next = cur.filter((x) => x !== code);
        return next.length ? next : cur;
      }
      if (cur.length >= 3) return cur;
      return [...cur, code];
    });
  }
  function setVoiceCfg(lang, patch) {
    setDubVoices((cur) => ({ ...(cur || {}), [lang]: { mode: 'auto', voiceId: '', voiceName: '', ...(cur || {})[lang], ...patch } }));
  }

  return (
    <div style={{ marginTop: 12, padding: 14, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12 }}>
      <div style={{ fontWeight: 800, marginBottom: 6 }}>Dub studio</div>
      <p className='muted' style={{ marginTop: 0 }}>Dub the full video into other languages. Your original video is kept; a new dubbed video and audio track are created.</p>

      <label>Target languages (up to 3)</label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {DUB_LANG_OPTIONS.map(([code, name]) => (
          <button key={code} type='button' className={'btn ghost small' + (dubLangs.includes(code) ? ' active' : '')} onClick={() => toggleLang(code)}>
            {name}
          </button>
        ))}
      </div>
      <p className='tiny' style={{ marginTop: -4 }}>Selected: {dubLangs.length ? dubLangs.join(', ') : 'none'}</p>

      {dubLangs.map((lang) => {
        const cfg = { mode: 'auto', voiceId: '', voiceName: '', gender: 'all', ...((dubVoices || {})[lang] || {}) };
        const selected = voices.find((v) => v.id === cfg.voiceId);
        const gender = cfg.gender || 'all';
        const changeGender = (g) => {
          const cur = voices.find((v) => v.id === cfg.voiceId);
          const ng = normalizeGender(g);
          if (cfg.mode === 'manual' && ng && cur && normalizeGender(cur.gender) !== ng) setVoiceCfg(lang, { gender: g, mode: 'auto', voiceId: '', voiceName: '' });
          else setVoiceCfg(lang, { gender: g });
        };
        return (
          <div key={lang} style={{ marginTop: 10, padding: 12, background: '#0d0d10', border: '1px solid #24242a', borderRadius: 10 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>{DUB_LANG_OPTIONS.find(([c]) => c === lang)?.[1] || lang} voice</div>
            <div className='tlabel' style={{ marginBottom: 6 }}>Voice gender</div>
            <div style={{ marginBottom: 8 }}>
              <GenderFilter value={gender} onChange={changeGender} />
            </div>
            <div className='choice-grid' style={{ marginBottom: 8 }}>
              <label className={'choice-card' + (cfg.mode !== 'manual' ? ' active' : '')}>
                <input type='radio' name={`dub-voice-mode-${lang}`} checked={cfg.mode !== 'manual'} onChange={() => setVoiceCfg(lang, { mode: 'auto' })} />
                <div className='choice-body'>
                  <div className='choice-title'>Auto (recommended{gender !== 'all' ? `, ${gender}` : ''})</div>
                  <div className='choice-desc'>ClipFlix picks a suitable ElevenLabs voice for this language{gender !== 'all' ? ` (${gender} only)` : ''}.</div>
                </div>
              </label>
              <label className={'choice-card' + (cfg.mode === 'manual' ? ' active' : '')}>
                <input type='radio' name={`dub-voice-mode-${lang}`} checked={cfg.mode === 'manual'} onChange={() => setVoiceCfg(lang, { mode: 'manual' })} />
                <div className='choice-body'>
                  <div className='choice-title'>Choose a voice</div>
                  <div className='choice-desc'>Pick a specific premade/account voice.</div>
                </div>
              </label>
            </div>
            {cfg.mode === 'manual' && (
              <div>
                <VoicePickerList
                  voices={voices}
                  value={cfg.voiceId || ''}
                  onSelect={(id) => { const v = voices.find((x) => x.id === id); setVoiceCfg(lang, { voiceId: id, voiceName: v ? v.name : '' }); }}
                  gender={gender}
                  onGenderChange={changeGender}
                  allowAuto={false}
                  loading={voicesLoading}
                  error={voicesError}
                  onRetry={onRetryVoices}
                  onToast={onToast}
                  maxHeight={220}
                />
                {selected && <p className='tiny' style={{ marginTop: 8 }}>Selected: <b>{selected.name}</b></p>}
              </div>
            )}
          </div>
        );
      })}

      <div className='field-grid' style={{ marginTop: 12 }}>
        <div>
          <label>Original audio</label>
          <select value={dubOriginalAudio} onChange={(e) => setDubOriginalAudio(e.target.value)}>
            <option value='keep'>Keep quietly in background (~12%)</option>
            <option value='replace'>Replace original audio</option>
          </select>
        </div>
        <div>
          <label>Burn-in captions (target language)</label>
          <select value={dubBurnCaptions ? 'yes' : 'no'} onChange={(e) => setDubBurnCaptions(e.target.value === 'yes')}>
            <option value='no'>Off (default)</option>
            <option value='yes'>On (burn subtitles into video)</option>
          </select>
        </div>
      </div>

      <div style={{ marginTop: 12, padding: 10, background: '#0b0b0d', border: '1px solid #2a2a2f', borderRadius: 10 }}>
        <div className='tiny'>Estimated characters (all selected languages): <b style={{ color: overPlan ? '#f6c36a' : '#ddd' }}>{totalChars.toLocaleString()}</b></div>
        <div className='tiny' style={{ marginTop: 4 }}>Estimate is approximate (translation may be slightly longer). Caching avoids re-spending for identical segments.</div>
        {overPlan && <div className='warn' style={{ marginTop: 8, marginBottom: 0 }}>This may exceed the ElevenLabs free plan limit (about 10,000 chars/month). Use a test dub or reduce languages.</div>}
      </div>

      <div style={{ marginTop: 12, padding: 10, background: '#111114', border: '1px solid #2a2a2f', borderRadius: 10 }}>
        <div className='tiny' style={{ fontWeight: 700, marginBottom: 6 }}>Limitations</div>
        <div className='tiny'>• One voice per language.</div>
        <div className='tiny'>• No lip sync.</div>
        <div className='tiny'>• Background sounds/music are kept only if “Keep original audio” is selected (at low volume).</div>
        <div className='tiny'>• Long videos are processed in chunks and may take several minutes.</div>
      </div>
    </div>
  );
}

function ScoreBars({ breakdown }) {
  const b = breakdown || {};
  const items = [
    ['Hook', b.hook],
    ['Emotion', b.emotion],
    ['Completeness', b.completeness],
    ['Shareability', b.shareability],
  ];
  const hasAny = items.some(([, v]) => Number.isFinite(Number(v)));
  if (!hasAny) return null;
  return (
    <div className='score-bars'>
      {items.map(([label, v]) => {
        const val = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
        return (
          <div key={label}>
            <div className='sbar-label'><span>{label}</span><span>{val}</span></div>
            <div className='sbar-track'><div className='sbar-fill' style={{ width: val + '%' }} /></div>
          </div>
        );
      })}
    </div>
  );
}

function CopyPost({ clip, onToast }) {
  const [open, setOpen] = useState(false);
  const pc = clip.post_copy || null;
  const platforms = [
    ['tiktok', 'TikTok'],
    ['youtube', 'YouTube Shorts'],
    ['instagram', 'Instagram Reels'],
  ];

  async function copy(platform) {
    const d = pc && pc[platform];
    if (!d) { onToast('Post copy not ready yet'); return; }
    const hashtags = Array.isArray(d.hashtags) ? d.hashtags.join(' ') : (d.hashtags || '');
    const text = [d.title, d.description, hashtags].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      onToast('Copied ' + platform + ' post text');
    } catch {
      // fallback
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
      onToast('Copied ' + platform + ' post text');
    }
    setOpen(false);
  }

  if (!pc) return <span className='tiny'>Post copy not ready</span>;
  return (
    <div style={{ position: 'relative' }}>
      <button className='btn ghost small' onClick={() => setOpen((v) => !v)}>Copy post text</button>
      {open && (
        <div className='copy-menu' style={{ marginTop: 8 }}>
          {platforms.map(([k, label]) => (
            <button key={k} className='btn ghost small' onClick={() => copy(k)}>{label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

async function resolveOutputUrl(ref, downloadName) {
  const urls = await resolveOutputRefs(ref, supabase, downloadName);
  return urls[0]?.url || '';
}

async function resolveOutputParts(ref, downloadName) {
  return resolveOutputRefs(ref, supabase, downloadName);
}

function ClipItem({ c, onToast, onRerender, onEdit, busy, onAddVoice }) {
  const [rerendering, setRerendering] = useState(false);
  const engineVal = c.engine === 'remotion' ? 'remotion' : 'ffmpeg';
  const rawOutputs = (c.outputs && typeof c.outputs === 'object' && Object.keys(c.outputs).length) ? c.outputs : (c.output_path ? { '9:16': c.output_path } : {});
  const outputs = rawOutputs;
  const formats = Object.keys(outputs);
  const preferred = outputs['9:16'] ? '9:16' : (formats[0] || '9:16');
  const formatMeta = { '9:16': '1080×1920', '16:9': '1920×1080', '1:1': '1080×1080', '4:5': '1080×1350' };
  const [fmt, setFmt] = useState(preferred);
  const [partsByFmt, setPartsByFmt] = useState({}); // fmt -> [{url, dlUrl, label}]
  const [partIndex, setPartIndex] = useState(0);
  const [poster, setPoster] = useState('');
  const [sharing, setSharing] = useState(false);
  const activeRef = outputs[fmt] || c.output_path || null;
  const refInfo = normalizeOutputRef(activeRef);
  const unavailable = isUnavailableOutput(activeRef);

  useEffect(() => { setFmt((prev) => (outputs[prev] ? prev : preferred)); }, [c.id, c.outputs, c.output_path]);
  useEffect(() => { setPartIndex(0); }, [fmt, c.id]);

  useEffect(() => {
    if (!c.thumbnail_path) return undefined;
    let off = false;
    (async () => {
      const a = await supabase.storage.from('clips').createSignedUrl(c.thumbnail_path, 3600);
      if (!off) setPoster(a.data?.signedUrl || '');
    })();
    return () => { off = true; };
  }, [c.thumbnail_path]);

  useEffect(() => {
    if (c.status !== 'ready' || !activeRef || unavailable) return undefined;
    if (partsByFmt[fmt]) return undefined;
    let off = false;
    (async () => {
      const dlName = (c.title || 'clip') + '_' + fmt.replace(':','x') + '.mp4';
      const views = await resolveOutputParts(activeRef);
      const dls = await resolveOutputParts(activeRef, dlName);
      const list = views.map((v, i) => ({ ...v, dlUrl: dls[i]?.url || v.url }));
      if (!off) setPartsByFmt((m) => ({ ...m, [fmt]: list }));
    })();
    return () => { off = true; };
  }, [c.status, activeRef, c.title, fmt, unavailable]);

  const parts = partsByFmt[fmt] || [];
  const currentPart = parts[Math.min(partIndex, Math.max(0, parts.length - 1))];
  const viewUrl = currentPart?.url || '';

  async function shareClip() {
    const viewUrl = currentPart?.url;
    if (!viewUrl) { onToast('Clip link not ready yet'); return; }
    const title = c.title || 'ClipFlix clip';
    const shareText = c.hook ? `${title} - ${c.hook}` : title;
    const fileName = (c.title || 'clip').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 60) + '_' + fmt.replace(':', 'x') + '.mp4';
    setSharing(true);
    try {
      if (navigator.share) {
        try {
          const resp = await fetch(viewUrl);
          if (resp.ok) {
            const blob = await resp.blob();
            const file = new File([blob], fileName, { type: blob.type || 'video/mp4' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
              await navigator.share({ title, text: shareText, files: [file] });
              setSharing(false);
              return;
            }
          }
        } catch {
          // fall back to link sharing
        }
        await navigator.share({ title, text: shareText, url: viewUrl });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(viewUrl);
        onToast('Clip link copied');
      } else {
        window.prompt('Copy this clip link:', viewUrl);
      }
    } catch (e) {
      if (!(e && e.name === 'AbortError')) {
        try {
          await navigator.clipboard.writeText(viewUrl);
          onToast('Clip link copied');
        } catch {
          onToast('Could not share this clip');
        }
      }
    }
    setSharing(false);
  }

  const dur = Math.max(0, Math.round((Number(c.end_seconds) || 0) - (Number(c.start_seconds) || 0)));
  const size = refInfo.size ? fmtBytes(refInfo.size) : '';
  const resolution = refInfo.resolution || '';
  const canRerender = !!onRerender && c.kind !== 'story';
  const animatedAllowed = engineVal === 'remotion' || dur <= 180;
  async function doRerender() {
    if (!canRerender || !animatedAllowed) return;
    setRerendering(true);
    try { await onRerender(c, engineVal === 'remotion' ? 'ffmpeg' : 'remotion'); } finally { setRerendering(false); }
  }
  return (
    <div className='clip-card'>
      <div className='clip-top'>
        <div className='score-ring' style={{ '--p': Math.max(0, Math.min(100, Number(c.score) || 0)) }}>
          <span>{Math.round(Number(c.score) || 0)}</span>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className='clip-title'>{c.title || 'Untitled clip'}</div>
            <span className='pill' style={{ padding: '3px 9px', fontSize: 11, fontWeight: 800, color: engineVal === 'remotion' ? '#c9b8ff' : '#9fe3b5' }}>
              {engineVal === 'remotion' ? 'Animated' : 'Fast'}
            </span>
            {(() => {
              const bd = c.breakdown && typeof c.breakdown === 'object' ? c.breakdown : {};
              const hasAudio = bd.hasAudio;
              const voiceName = bd.voiceName || '';
              if (hasAudio === true) return <span className='pill' style={{ padding: '3px 9px', fontSize: 11, fontWeight: 800, color: '#86efac' }}>Voice{voiceName ? `: ${voiceName}` : ''}</span>;
              if (hasAudio === false) return <span className='pill' style={{ padding: '3px 9px', fontSize: 11, fontWeight: 800, color: '#fca5a5' }}>No sound</span>;
              return null;
            })()}
            {(() => {
              const cap = c.breakdown && typeof c.breakdown === 'object' ? c.breakdown.captions : null;
              if (!cap) return null;
              if (cap.translated) return <span className='pill' style={{ padding: '3px 9px', fontSize: 11, fontWeight: 800, color: '#93c5fd' }}>Captions: {cap.language || cap.code}{cap.translatedFrom ? ` (translated from ${cap.translatedFrom})` : ''}</span>;
              if (cap.warning) return <span className='pill' style={{ padding: '3px 9px', fontSize: 11, fontWeight: 800, color: '#f6c36a' }}>Captions kept original: translation failed</span>;
              return null;
            })()}
          </div>
          <div className='muted'>{fmtClock(c.start_seconds)} - {fmtClock(c.end_seconds)} ({dur}s) · {c.status}{resolution ? ` · ${resolution}` : ''}{size ? ` · ${size}` : ''}</div>
        </div>
      </div>

      {c.hook && <div className='clip-hook'><b>Hook:</b> {c.hook}</div>}
      {c.reason && <div className='muted' style={{ marginTop: 8 }}>{c.reason}</div>}

      <ScoreBars breakdown={c.breakdown} />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0', alignItems: 'center' }}>
        <span className='tiny' style={{ fontWeight: 700 }}>Format:</span>
        {formats.map((f) => (
          <button key={f} className={'btn ghost small' + (fmt === f ? ' active' : '')} onClick={() => setFmt(f)}>{f}</button>
        ))}
        <span className='tiny'>{resolution || formatMeta[fmt] || ''}</span>
      </div>

      {unavailable && (
        <div className='warn' style={{ marginTop: 8 }}>
          This clip file is unavailable because it was stored in the old Blob store. Generate clips again to save it in Supabase Storage.
        </div>
      )}
      {!unavailable && viewUrl && (
        <video
          key={viewUrl}
          className='clip-video'
          src={viewUrl}
          controls
          playsInline
          preload='metadata'
          poster={poster || undefined}
          muted={c?.breakdown?.hasAudio === false}
          onEnded={() => { if (partIndex + 1 < parts.length) setPartIndex(partIndex + 1); }}
        />
      )}
      {parts.length > 1 && (
        <div className='tiny' style={{ marginTop: 6 }}>
          Playing Part {Math.min(partIndex + 1, parts.length)} of {parts.length} (advances automatically)
        </div>
      )}

      <div className='clip-actions'>
        {parts.length > 1 ? parts.map((p, i) => (
          <a key={p.url} className='btn small' href={p.dlUrl || p.url} style={{ textDecoration: 'none' }} target='_blank' rel='noreferrer'>Download Part {i + 1}</a>
        )) : (currentPart?.dlUrl && <a className='btn small' href={currentPart.dlUrl} style={{ textDecoration: 'none' }} target='_blank' rel='noreferrer'>Download {fmt}</a>)}
        {formats.filter((f) => f !== fmt).map((f) => (
          <DownloadFormatLink key={f} clip={c} fmt={f} />
        ))}
        <button className='btn ghost small' onClick={shareClip} disabled={sharing || !viewUrl}>{sharing ? 'Sharing...' : 'Share'}</button>
        <CopyPost clip={c} onToast={onToast} />
        {onAddVoice && c.status === 'ready' && (
          <button className='btn ghost small' onClick={() => onAddVoice(c)} disabled={busy}>Add voice</button>
        )}
        {onEdit && c.kind !== 'story' && (
          <button className='btn ghost small' onClick={() => onEdit(c)}>Edit</button>
        )}
        {c.status === 'upload_failed' && canRerender && (
          <button className='btn small' onClick={doRerender} disabled={rerendering || busy}>
            {rerendering ? 'Retrying upload...' : 'Retry upload'}
          </button>
        )}
        {canRerender && (
          <button
            className='btn ghost small'
            onClick={doRerender}
            disabled={rerendering || busy || c.status === 'rendering' || !animatedAllowed}
            title={!animatedAllowed ? 'Animated rendering is only available for clips up to 3 minutes.' : undefined}
          >
            {rerendering ? 'Starting...' : (c.status === 'rendering' ? 'Rendering...' : (engineVal === 'remotion' ? 'Re-render fast' : 'Re-render animated'))}
          </button>
        )}
      </div>
      {c.status === 'ready' && !unavailable && (
        <p className='tiny' style={{ marginTop: 8, marginBottom: 0 }}>Long cuts are compressed to fit Supabase’s free 50 MB file limit, upgrade Supabase to remove the limit.</p>
      )}
    </div>
  );
}

function DownloadFormatLink({ clip, fmt }) {
  const [href, setHref] = useState('');
  const ref = clip.outputs?.[fmt];
  useEffect(() => {
    if (!ref) return;
    let off = false;
    (async () => {
      const dlName = (clip.title || 'clip') + '_' + fmt.replace(':','x') + '.mp4';
      const u = await resolveOutputUrl(ref, dlName);
      if (!off) setHref(u || '');
    })();
    return () => { off = true; };
  }, [clip.id, fmt, ref, clip.title]);
  if (!href) return null;
  return <a className='btn ghost small' href={href} style={{ textDecoration: 'none' }} target='_blank' rel='noreferrer'>Download {fmt}</a>;
}

function StoryboardPanel({ project, storyboard, busy, onStart, onReload, showToast, storyVoiceMode, storyVoiceId, storyVoiceGender }) {
  const scenes = Array.isArray(storyboard?.scenes) ? storyboard.scenes : [];
  const [expanded, setExpanded] = useState(true);
  useBackLayer(expanded, () => setExpanded(false), { meta: { cfStoryboard: true } });
  const [localScenes, setLocalScenes] = useState(scenes);
  const [saving, setSaving] = useState(false);
  const [regenBusy, setRegenBusy] = useState('');
  const [neuronsUsed, setNeuronsUsed] = useState(null);
  const [pronText, setPronText] = useState('');
  const [savingPron, setSavingPron] = useState(false);
  const [previewBusy, setPreviewBusy] = useState('');
  const [playingPreview, setPlayingPreview] = useState('');
  const sceneAudioRef = useRef(null);
  const sceneAudioUrlRef = useRef('');
  const pronSignature = JSON.stringify(storyboard?.pronunciations || project?.options?.story?.pronunciations || []);

  const imageSignature = scenes.map((sc) => sc.image_path || sc.image_url || '').join('|');
  useEffect(() => {
    (async () => {
      try {
        const start = new Date(); start.setUTCHours(0,0,0,0);
        const { data } = await supabase.from('ai_logs').select('input_tokens,prompt_tokens,raw').in('model', STORY_CF_MODELS).gte('created_at', start.toISOString());
        const used = (data||[]).reduce((n,r)=>n + (Number(r.input_tokens != null ? r.input_tokens : ((r.raw && r.raw.neurons) || r.prompt_tokens))||0), 0);
        setNeuronsUsed(used);
      } catch {}
    })();
  }, [project?.id, project?.status, imageSignature]);

  useEffect(() => { setLocalScenes(Array.isArray(storyboard?.scenes) ? storyboard.scenes : []); }, [storyboard]);
  useEffect(() => {
    setPronText(pronunciationLines(storyboard?.pronunciations || project?.options?.story?.pronunciations || ''));
  }, [project?.id, pronSignature]);

  function stopScenePreview() {
    try { if (sceneAudioRef.current) { sceneAudioRef.current.pause(); sceneAudioRef.current = null; } } catch {}
    if (sceneAudioUrlRef.current) { try { URL.revokeObjectURL(sceneAudioUrlRef.current); } catch {} sceneAudioUrlRef.current = ''; }
    setPlayingPreview('');
  }

  useEffect(() => () => { try { if (sceneAudioRef.current) sceneAudioRef.current.pause(); } catch {} if (sceneAudioUrlRef.current) { try { URL.revokeObjectURL(sceneAudioUrlRef.current); } catch {} } }, []);

  async function savePronunciations() {
    setSavingPron(true);
    try {
      const list = parsePronunciationLines(pronText);
      const sbDoc = { ...(storyboard || {}), pronunciations: list };
      const { error } = await supabase.from('projects').update({ storyboard: sbDoc }).eq('id', project.id);
      if (error) throw error;
      showToast(list.length ? 'Pronunciation list saved' : 'Pronunciation list cleared');
      await onReload();
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
    setSavingPron(false);
  }

  async function previewSceneVoice(i) {
    const key = 'scene-' + i;
    if (playingPreview === key) { stopScenePreview(); return; }
    const scene = localScenes[i];
    if (!scene) return;
    setPreviewBusy(key);
    stopScenePreview();
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/story/voice-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
        body: JSON.stringify({
          projectId: project.id,
          sceneIndex: i,
          narration: scene.narration || '',
          voiceId: storyVoiceMode === 'manual' ? (storyVoiceId || '') : '',
          gender: storyVoiceGender || 'all',
          pronunciations: parsePronunciationLines(pronText),
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || 'Voice preview failed');
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      sceneAudioUrlRef.current = url;
      const a = new Audio(url);
      sceneAudioRef.current = a;
      a.onended = () => { if (sceneAudioUrlRef.current === url) { try { URL.revokeObjectURL(url); } catch {} sceneAudioUrlRef.current = ''; } setPlayingPreview((cur) => cur === key ? '' : cur); };
      a.onerror = () => { setPlayingPreview((cur) => cur === key ? '' : cur); showToast('Could not play preview'); };
      setPlayingPreview(key);
      await a.play();
    } catch (e) {
      showToast((e && e.message) || String(e));
      setPlayingPreview('');
    }
    setPreviewBusy('');
  }

  async function saveScenes(nextScenes, msg) {
    setSaving(true);
    try {
      const sbDoc = { ...(storyboard || {}), scenes: nextScenes };
      const { error } = await supabase.from('projects').update({ storyboard: sbDoc }).eq('id', project.id);
      if (error) throw error;
      setLocalScenes(nextScenes);
      if (msg) showToast(msg);
      await onReload();
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
    setSaving(false);
  }

  function updateScene(i, patch) {
    const next = localScenes.map((s, idx) => idx === i ? { ...s, ...patch } : s);
    setLocalScenes(next);
  }

  async function persistScene(i) {
    await saveScenes(localScenes, 'Scene saved');
  }

  const [sceneToDelete, setSceneToDelete] = useState(null);
  async function deleteScene(i) {
    setSceneToDelete(i);
  }
  async function confirmDeleteScene() {
    if (sceneToDelete == null) return;
    const idx = sceneToDelete;
    setSceneToDelete(null);
    const next = localScenes.filter((_, i) => i !== idx);
    await saveScenes(next, 'Scene deleted');
  }

  async function addScene() {
    const next = [...localScenes, { id: 's' + (Date.now()), narration: 'New scene narration...', image_prompt: (storyboard?.style_bible ? (storyboard.style_bible.art_style + '. ' + storyboard.style_bible.characters + '. ') : '') + 'Describe the scene here.', duration_est: 4, image_path: null, image_url: null }];
    await saveScenes(next, 'Scene added');
  }

  async function regenImage(i) {
    const scene = localScenes[i];
    if (!scene) return;
    setRegenBusy('img-' + i);
    try {
      await saveScenes(localScenes); // save edits first
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/story/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
        body: JSON.stringify({ projectId: project.id, sceneIndex: i }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Image regeneration failed');
      showToast('Image regenerated');
      await onReload();
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
    setRegenBusy('');
  }

  async function regenNarration(i) {
    const scene = localScenes[i];
    if (!scene) return;
    setRegenBusy('txt-' + i);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch('/api/story/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
        body: JSON.stringify({ projectId: project.id, sceneIndex: i, action: 'regen_narration' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Narration regeneration failed');
      showToast('Narration regenerated');
      await onReload();
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
    setRegenBusy('');
  }

  const canContinue = project?.status === 'storyboard_ready';
  const isBusyStatus = ['scripting','imaging','voicing','rendering','queued','downloading','transcribing','analyzing'].includes(project?.status);

  if (!expanded) {
    return (
      <div className='card'>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <h2 className='section-title' style={{ marginBottom: 4 }}>Storyboard</h2>
            <p className='muted' style={{ margin: '0' }}>{localScenes.length} scene{localScenes.length === 1 ? '' : 's'} ready for review.</p>
          </div>
          <button className='btn ghost small' onClick={() => setExpanded(true)}>Open storyboard</button>
        </div>
      </div>
    );
  }

  return (
    <div className='card'>
      <button type='button' className='back-btn' onClick={() => setExpanded(false)}>← Back</button>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <h2 className='section-title' style={{ marginBottom: 4 }}>Storyboard</h2>
          <p className='muted' style={{ marginTop: 0 }}>Review and edit scenes. Nothing expensive (voice, final render) starts until you tap Continue.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className='btn ghost small' onClick={addScene} disabled={saving || isBusyStatus}>+ Add scene</button>
        </div>
      </div>

      {storyboard?.style_bible && (
        <div style={{ padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12, marginBottom: 12 }}>
          <div className='tiny' style={{ marginBottom: 4 }}>Style bible (used for consistency)</div>
          <div className='tiny' style={{ color: '#ddd', lineHeight: 1.5 }}>
            <b>Style:</b> {storyboard.style_bible.art_style || '—'} · <b>Mood:</b> {storyboard.style_bible.mood || '—'} · <b>Palette:</b> {storyboard.style_bible.color_palette || '—'}
            {(storyboard.meta?.tone || project?.options?.story?.tone) ? <> · <b>Tone:</b> {storyboard.meta?.tone || project?.options?.story?.tone}</> : null}
            {storyboard.style_bible.characters ? <><br /><b>Characters:</b> {storyboard.style_bible.characters}</> : null}
            {storyboard.meta?.scriptReview ? <><br /><b>Script check:</b> {Object.entries(storyboard.meta.scriptReview).filter(([,v]) => v !== undefined && v !== null && v !== '').map(([k,v]) => `${k.replace('_score','')} ${v}`).join(' · ')}</> : null}
          </div>
        </div>
      )}

      <div style={{ padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12, marginBottom: 12 }}>
        <div className='tlabel' style={{ marginBottom: 4 }}>Pronunciation list (optional)</div>
        <p className='tiny' style={{ margin: '0 0 8px' }}>One pair per line: <b>term = spoken form</b>. Applied before each scene is voiced and to scene voice previews. Numbers, dates, symbols and abbreviations are normalized automatically for the spoken language.</p>
        <textarea value={pronText} onChange={(e) => setPronText(e.target.value)} rows={3} style={{ width: '100%', resize: 'vertical', minHeight: 72 }} placeholder={'ElevenLabs = eleven labs\nDr. Okafor = Doctor Okafor\nNASA = N A S A'} />
        <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type='button' className='btn ghost small' onClick={savePronunciations} disabled={savingPron || isBusyStatus}>{savingPron ? 'Saving...' : 'Save pronunciation list'}</button>
          <span className='tiny'>Preview uses the current edited pronunciation list even before saving.</span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {localScenes.map((scene, i) => {
          const imgUrl = scene.image_url || (scene.image_path ? publicClipUrl(scene.image_path) : '');
          return (
            <div key={scene.id || i} className='scene-card'>
              <div className='scene-image' style={storyAspectStyle(project, storyboard)}>
                {imgUrl ? <img src={imgUrl} alt={'Scene ' + (i+1)} style={{ objectFit: 'contain' }} /> : <div className='thumb-fallback'>{isBusyStatus && project.status === 'imaging' ? '...' : 'No image'}</div>}
              </div>
              <div className='scene-body'>
                <div className='scene-head'>
                  <div style={{ fontWeight: 800 }}>Scene {i + 1}</div>
                  <div className='tiny'>{scene.duration_est ? `~${Math.round(scene.duration_est)}s` : ''}</div>
                </div>
                <label style={{ marginTop: 0 }}>Narration</label>
                <textarea value={scene.narration || ''} onChange={(e) => updateScene(i, { narration: e.target.value })} rows={3} style={{ width: '100%', resize: 'vertical', minHeight: 72 }} />
                <div className='scene-actions'>
                  <button className='btn ghost small' onClick={() => persistScene(i)} disabled={saving || busy}>{saving ? 'Saving...' : 'Save text'}</button>
                  <button className='btn ghost small' onClick={() => regenNarration(i)} disabled={!!regenBusy || busy || isBusyStatus}>{regenBusy === 'txt-'+i ? 'Working...' : 'Regenerate narration'}</button>
                  <button className='btn ghost small' onClick={() => previewSceneVoice(i)} disabled={previewBusy === 'scene-'+i || busy || !String(scene.narration || '').trim()}>{previewBusy === 'scene-'+i ? 'Generating...' : (playingPreview === 'scene-'+i ? 'Stop preview' : 'Preview voice')}</button>
                  <button className='btn ghost small' onClick={() => regenImage(i)} disabled={!!regenBusy || busy || isBusyStatus}>{regenBusy === 'img-'+i ? 'Working...' : (imgUrl ? 'Regenerate image' : 'Generate image')}</button>
                  <button className='btn ghost small' onClick={() => deleteScene(i)} disabled={saving || busy || isBusyStatus || localScenes.length <= 1}>Delete</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 14, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {canContinue && !localScenes.some(sc => sc.image_path || sc.image_url) && <button className='btn' onClick={async () => { await saveScenes(localScenes); await onStart('story_images'); }} disabled={busy || saving}>Continue: generate preview images</button>}
        {canContinue && localScenes.some(sc => sc.image_path || sc.image_url) && <button className='btn' onClick={async () => { await saveScenes(localScenes); await onStart('story_voice_render'); }} disabled={busy || saving}>Continue: create voice & final video</button>}
        {canContinue && localScenes.some(sc => sc.image_path || sc.image_url) && <button className='btn ghost' onClick={async () => { await saveScenes(localScenes); await onStart('story_images'); }} disabled={busy || saving}>Regenerate all images</button>}
        {project?.status === 'failed' && storyboard?.scenes?.length > 0 && <button className='btn' onClick={async () => { await saveScenes(localScenes); await onStart(localScenes.some(sc=>sc.image_path||sc.image_url) ? 'story_voice_render' : 'story_images'); }} disabled={busy || saving}>Resume / retry</button>}
        {project?.status === 'failed' && String(project?.error || '').toLowerCase().includes('voice') && localScenes.some(sc => sc.image_path || sc.image_url) && <button className='btn ghost' onClick={async () => { await saveScenes(localScenes); await onStart('story_voice'); }} disabled={busy || saving}>Retry voice only</button>}
        {project?.status === 'done' && localScenes.some(sc => sc.image_path || sc.image_url) && <button className='btn ghost' onClick={async () => { await saveScenes(localScenes); await onStart('story_voice_render'); }} disabled={busy || saving}>Add voice and re-render</button>}
        {isBusyStatus && <span className='muted'>Working... {project?.status}</span>}
      </div>
      {(() => {
        const used = Number(neuronsUsed || 0);
        const remaining = Math.max(0, 10000 - used);
        const fmt = storyFormatOf(project, storyboard);
        const est = storyImageEstimate(fmt);
        const estPerImage = est.neurons;
        const remainingImages = Math.floor(remaining / estPerImage);
        const needed = localScenes.filter(sc => !(sc.image_path || sc.image_url)).length;
        const plan = needed * estPerImage;
        return (
          <div style={{ marginTop: 10, padding: 10, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 10 }}>
            <div className='tiny'>Image budget today (Cloudflare FLUX.2 Klein 4B, {fmt} = {est.width}×{est.height}, {est.tiles} tiles): <b style={{ color: '#ddd' }}>{Math.round(used).toLocaleString()}</b> / 10,000 neurons used · about <b style={{ color: remainingImages < 10 ? '#f6c36a' : '#7ee2a0' }}>{remainingImages}</b> images left today.</div>
            {needed > 0 && plan > remaining && <div className='warn' style={{ marginTop: 6, marginBottom: 0 }}>This storyboard needs about {needed} more image(s) (~{Math.round(plan)} neurons) but only ~{Math.round(remaining)} neurons remain today. You can continue anyway and retry tomorrow (saved scenes will be kept).</div>}
            <div className='tiny' style={{ marginTop: 6 }}>Estimate: ~{Math.round(estPerImage)} neurons/image ({est.tiles} output tiles × {STORY_NEURONS_PER_TILE} neurons; FLUX.2 Klein 4B, 4 fixed steps, native {fmt} size). Actual usage may vary.</div>
          </div>
        );
      })()}
      <p className='tiny' style={{ marginTop: 10 }}>Preview images are generated at low step count first. Voice and final render only start when you press "Create voice & final video". If generation stops, retry resumes from saved scenes.</p>
      {localScenes.some(sc => sc?.narration) && (() => {
        const chars = localScenes.reduce((n, sc) => n + String(sc?.narration || '').trim().length, 0);
        const over = chars > 10000;
        return <div className='tiny' style={{ marginTop: 6, color: over ? '#f6c36a' : 'var(--muted)' }}>Estimated voiceover: about <b style={{ color: over ? '#f6c36a' : '#ddd' }}>{chars.toLocaleString()}</b> ElevenLabs characters{over ? ' — this may be larger than the free plan limit (~10,000 characters/month).' : ' (free plan is ~10,000 characters/month).'}</div>;
      })()}

      {(project?.status === 'done' || localScenes.some(sc => sc.image_url || sc.image_path)) && (
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid #2a2a2f' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <button className='btn ghost small' onClick={async () => {
              const lines = localScenes.map((sc,i)=>`Scene ${i+1}: ${sc.narration || ''}`).join('\n\n');
              try { await navigator.clipboard.writeText(lines); showToast('Script copied'); } catch { showToast('Could not copy'); }
            }}>Copy full script</button>
            <button className='btn ghost small' onClick={async () => {
              try {
                await supabase.from('projects').update({ status: 'fetched', error: null }).eq('id', project.id);
                showToast('Ready to re-run. Change angle/style below.');
                await onReload();
              } catch (e) { showToast((e && e.message) || String(e)); }
            }}>Re-run with different angle/style</button>
          </div>
          <details>
            <summary style={{ cursor: 'pointer', color: '#cfcfd6', fontSize: 14, fontWeight: 700 }}>Full script & image downloads</summary>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {localScenes.map((sc, i) => {
                const imgUrl = sc.image_url || (sc.image_path ? publicClipUrl(sc.image_path) : '');
                return (
                  <div key={sc.id || i} style={{ padding: 10, background: '#0d0d10', borderRadius: 10, border: '1px solid #222' }}>
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>Scene {i+1}</div>
                    <div className='tiny' style={{ color: '#ddd', whiteSpace: 'pre-wrap' }}>{sc.narration || ''}</div>
                    {imgUrl && <div style={{ marginTop: 6 }}><a href={imgUrl} target='_blank' rel='noreferrer' className='btn ghost small' style={{ textDecoration: 'none', display: 'inline-block' }}>Download image</a></div>}
                  </div>
                );
              })}
            </div>
          </details>
        </div>
      )}
      {sceneToDelete != null && (
        <ConfirmSheet
          title={'Delete scene ' + (sceneToDelete + 1) + '?'}
          body='This removes the scene from your storyboard. Its generated image stays in storage until the project is deleted or storage is cleaned up.'
          confirmLabel='Delete scene'
          danger
          busy={saving}
          onConfirm={confirmDeleteScene}
          onCancel={() => !saving && setSceneToDelete(null)}
        />
      )}
    </div>
  );
}

function ClipsTab({ clips, onToast, onRerender, busy, onEdit, onAddVoice }) {
  if (!clips.length) return <div className='empty'><div className='big'>✂️</div><h3>No clips yet</h3><p>Clips will appear here when processing finishes.</p></div>;
  return <div>{clips.map((c) => <ClipItem key={c.id} c={c} onToast={onToast} onRerender={onRerender} busy={busy} onEdit={onEdit} onAddVoice={onAddVoice} />)}</div>;
}
function srtTime(t) {
  const n = Math.max(0, Number(t) || 0);
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = Math.floor(n % 60);
  const ms = Math.round((n - Math.floor(n)) * 1000);
  return String(h).padStart(2,'0') + ':' + String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0') + ',' + String(ms).padStart(3,'0');
}

function downloadBlob(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function DubsTab({ dubEntries, project, onToast, onDeleteLang }) {
  if (!dubEntries || dubEntries.length === 0) {
    return <div className='empty'><div className='big'>🌍</div><h3>No dubs yet</h3><p>Choose <b>Dub full video</b> on the Ready screen, then run a test dub.</p></div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {dubEntries.map(([lang, r]) => <DubCard key={lang} lang={lang} r={r} onToast={onToast} onDeleteLang={onDeleteLang} />)}
    </div>
  );
}

function DubCard({ lang, r, onToast, onDeleteLang }) {
  const [videoParts, setVideoParts] = useState([]);
  const [partIndex, setPartIndex] = useState(0);
  const [audioUrl, setAudioUrl] = useState('');
  const [srtUrl, setSrtUrl] = useState('');
  const [vttUrl, setVttUrl] = useState('');
  const videoUnavailable = isUnavailableOutput(r?.video);
  const videoInfo = normalizeOutputRef(r?.video);
  useEffect(() => {
    let off = false;
    (async () => {
      setPartIndex(0);
      if (r?.video && !videoUnavailable) {
        const views = await resolveOutputParts(r.video);
        const dls = await resolveOutputParts(r.video, `dub_${lang}.mp4`);
        if (!off) setVideoParts(views.map((v, i) => ({ ...v, dlUrl: dls[i]?.url || v.url })));
      } else if (!off) setVideoParts([]);
      if (r?.audio) { const u = await resolveOutputUrl(r.audio, `dub_${lang}.m4a`); if (!off) setAudioUrl(u || ''); }
      if (r?.srt) { const u = await resolveOutputUrl(r.srt, `dub_${lang}.srt`); if (!off) setSrtUrl(u || ''); }
      if (r?.vtt) { const u = await resolveOutputUrl(r.vtt, `dub_${lang}.vtt`); if (!off) setVttUrl(u || ''); }
    })();
    return () => { off = true; };
  }, [lang, r?.video, r?.audio, r?.srt, r?.vtt, videoUnavailable]);

  const name = r?.languageName || DUB_LANG_OPTIONS.find(([c]) => c === lang)?.[1] || lang;
  const status = r?.status || 'unknown';
  const currentPart = videoParts[Math.min(partIndex, Math.max(0, videoParts.length - 1))];
  const videoUrl = currentPart?.url || '';
  return (
    <div className='card' style={{ marginBottom: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 18 }}>{name} dub</h3>
            <span className={'badge ' + (status === 'ready' ? 'done' : status)}>{status}</span>
            {r?.testMode && <span className='pill'>Test (60s)</span>}
            {r?.keptOriginalAudio ? <span className='pill'>Original audio kept</span> : <span className='pill'>Audio replaced</span>}
            {videoInfo?.resolution && <span className='pill'>{videoInfo.resolution}</span>}
          </div>
          <div className='muted' style={{ marginTop: 6, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {r?.voiceName && <span>Voice: {r.voiceName}</span>}
            {typeof r?.charsUsed === 'number' && <span>{Number(r.charsUsed).toLocaleString()} chars</span>}
            {typeof r?.segments === 'number' && <span>{r.segments} segments</span>}
            {r?.durationSeconds ? <span>{fmtDur(r.durationSeconds)}</span> : null}
          </div>
          {r?.voiceReason && <div className='tiny' style={{ marginTop: 6 }}>Voice pick: {r.voiceReason}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {status === 'ready' && !videoUnavailable && (videoParts.length > 1
            ? videoParts.map((p, i) => <a key={p.url} className='btn small' href={p.dlUrl || p.url} target='_blank' rel='noreferrer' style={{ textDecoration: 'none' }}>Download Part {i + 1}</a>)
            : (currentPart?.dlUrl && <a className='btn small' href={currentPart.dlUrl} target='_blank' rel='noreferrer' style={{ textDecoration: 'none' }}>Download video</a>))}
          {status === 'ready' && audioUrl && <a className='btn ghost small' href={audioUrl} target='_blank' rel='noreferrer' style={{ textDecoration: 'none' }}>Download audio</a>}
          {status === 'ready' && srtUrl && <a className='btn ghost small' href={srtUrl} target='_blank' rel='noreferrer' style={{ textDecoration: 'none' }}>Download SRT</a>}
          {status === 'ready' && vttUrl && <a className='btn ghost small' href={vttUrl} target='_blank' rel='noreferrer' style={{ textDecoration: 'none' }}>Download VTT</a>}
          <button className='btn ghost small' onClick={() => onDeleteLang(lang)}>Delete</button>
        </div>
      </div>
      {r?.error && <div className='err' style={{ marginTop: 10 }}>{r.error}</div>}
      {videoUnavailable && status === 'ready' && <div className='warn' style={{ marginTop: 10 }}>This dubbed video is unavailable because it was stored in the old Blob store. Run the dub again to save it in Supabase Storage.</div>}
      {Array.isArray(r?.warnings) && r.warnings.length > 0 && <div className='warn' style={{ marginTop: 10 }}>{r.warnings.slice(0,3).join(' ')}</div>}
      {status === 'ready' && videoUrl && (
        <video
          key={videoUrl}
          className='clip-video'
          style={{ marginTop: 12 }}
          src={videoUrl}
          controls
          playsInline
          preload='metadata'
          onEnded={() => { if (partIndex + 1 < videoParts.length) setPartIndex(partIndex + 1); }}
        />
      )}
      {videoParts.length > 1 && <div className='tiny' style={{ marginTop: 6 }}>Playing Part {Math.min(partIndex + 1, videoParts.length)} of {videoParts.length} (advances automatically)</div>}
      {status === 'ready' && !videoUnavailable && (
        <p className='tiny' style={{ marginTop: 8, marginBottom: 0 }}>Long cuts are compressed to fit Supabase’s free 50 MB file limit, upgrade Supabase to remove the limit.</p>
      )}
    </div>
  );
}

function TranscriptTab({ transcript, project }) {
  const [q, setQ] = useState('');
  const [focus, setFocus] = useState(null);
  const segs = useMemo(() => {
    const raw = transcript?.segments;
    const arr = Array.isArray(raw) ? raw : [];
    return arr.map((s) => ({
      start: Number(s.start ?? s.s ?? 0),
      end: Number(s.end ?? s.e ?? 0),
      text: String(s.text ?? s.t ?? '').trim(),
    })).filter((s) => s.text);
  }, [transcript]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return segs;
    return segs.filter((s) => s.text.toLowerCase().includes(needle) || fmtClock(s.start).includes(needle));
  }, [segs, q]);

  function downloadTxt() {
    const name = (project?.video_title || project?.title || 'transcript').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
    const text = segs.map((s) => `[${fmtClock(s.start)}] ${s.text}`).join('\n');
    downloadBlob(name + '.txt', text || transcript?.full_text || '', 'text/plain;charset=utf-8');
  }
  function downloadSrt() {
    const name = (project?.video_title || project?.title || 'transcript').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
    const body = segs.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end || s.start + 2)}\n${s.text}\n`).join('\n');
    downloadBlob(name + '.srt', body, 'text/plain;charset=utf-8');
  }

  if (!transcript) return <div className='empty'><div className='big'>📝</div><h3>No transcript yet</h3><p>The transcript will appear after the video is processed.</p></div>;

  const hasSegments = segs.length > 0;
  return (
    <div className='card'>
      <div className='row' style={{ marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 18 }}>Transcript</h3>
          <p className='muted' style={{ margin: '4px 0 0' }}>{hasSegments ? `${segs.length} segments` : 'Full transcript'}{transcript.language ? ` · ${transcript.language}` : ''}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className='btn ghost small' onClick={downloadTxt}>Download .txt</button>
          <button className='btn ghost small' onClick={downloadSrt} disabled={!hasSegments}>Download .srt</button>
        </div>
      </div>

      <div className='input-wrap' style={{ marginBottom: 12 }}>
        <input className='search-input' placeholder='Search transcript...' value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 0 }} />
        {q ? <button type='button' className='clear-btn' aria-label='Clear search' onClick={() => setQ('')}>×</button> : null}
      </div>

      {focus && (
        <div style={{ marginBottom: 12, padding: 12, background: '#1a1a20', borderRadius: 10, border: '1px solid #333' }}>
          <div className='tiny' style={{ marginBottom: 4 }}>Context around {fmtClock(focus.start)}</div>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            {segs.filter((s) => Math.abs(s.start - focus.start) <= 45).map((s) => (
              <span key={s.start + '-' + s.text.slice(0,10)} style={{ background: s === focus ? 'var(--accent-glow2)' : 'transparent', padding: '2px 0' }}>{s.text} </span>
            ))}
          </div>
          <button className='btn ghost small' style={{ marginTop: 8 }} onClick={() => setFocus(null)}>Close</button>
        </div>
      )}

      {!hasSegments && transcript.full_text ? (
        <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7, fontSize: 14 }}>
          {q.trim() ? (String(transcript.full_text).toLowerCase().includes(q.trim().toLowerCase()) ? transcript.full_text : 'No matching text.') : transcript.full_text}
        </div>
      ) : (
        <div className='transcript-list'>
          {filtered.length === 0 && <p className='muted'>No matching lines.</p>}
          {filtered.map((s, i) => (
            <div key={i + '-' + s.start} className='t-line' onClick={() => setFocus(s)}>
              <div className='t-time'>{fmtClock(s.start)}</div>
              <div className='t-text'>{s.text}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InsightsTab({ project }) {
  const chapters = Array.isArray(project?.chapters) ? project.chapters : [];
  const topics = Array.isArray(project?.topics) ? project.topics : [];
  const logs = Array.isArray(project?.ai_logs) ? project.ai_logs : [];
  const usedModels = [...new Set(logs.filter((l) => l.success && l.model).map((l) => l.model))];

  return (
    <div className='card'>
      {project?.ai_query && (
        <div className='insight-block'>
          <h3>AI query</h3>
          <p style={{ margin: 0, lineHeight: 1.7, color: '#e5e5ea' }}>{project.ai_query}</p>
        </div>
      )}
      <div className='insight-block'>
        <h3>Summary</h3>
        {project?.summary ? <p style={{ margin: 0, lineHeight: 1.7, color: '#e5e5ea' }}>{project.summary}</p> : <p className='muted' style={{ margin: 0 }}>Summary will appear after processing.</p>}
      </div>

      <div className='insight-block'>
        <h3>Chapters</h3>
        {chapters.length === 0 ? <p className='muted' style={{ margin: 0 }}>No chapters yet.</p> : (
          <div>
            {chapters.map((c, i) => (
              <div key={i} className='chapter'>
                <div className='chapter-time'>{fmtClock(c.start)}</div>
                <div style={{ fontSize: 14 }}>{c.title || 'Chapter'}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className='insight-block'>
        <h3>Topics</h3>
        {topics.length === 0 ? <p className='muted' style={{ margin: 0 }}>No topics yet.</p> : (
          <div className='topic-pills'>{topics.map((t, i) => <span key={i} className='topic'>{t}</span>)}</div>
        )}
      </div>

      <div className='insight-block' style={{ marginBottom: 0 }}>
        <h3>AI models used</h3>
        {usedModels.length === 0 ? <p className='muted' style={{ margin: 0 }}>No model logs yet.</p> : (
          <div className='topic-pills'>{usedModels.map((m) => <span key={m} className='topic' style={{ fontSize: 12 }}>{m}</span>)}</div>
        )}
      </div>
    </div>
  );
}

function fmtMs(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1000) return `${n} ms`;
  if (n < 60000) return `${(n/1000).toFixed(1)} s`;
  return `${(n/60000).toFixed(1)} min`;
}

function retryStageForError(error, project) {
  const e = String(error || '').toLowerCase();
  const type = project?.options?.outputType;
  if (/download|fetch|source/.test(e)) return 'fetch';
  if (/voice|elevenlabs|tts/.test(e)) return type === 'animation' ? 'animation_voice' : (type === 'story' ? 'story_voice' : 'generate');
  if (/render/.test(e)) return type === 'animation' ? 'render_animation' : (type === 'story' ? 'story_render' : 'generate');
  if (/upload|storage/.test(e)) return type === 'animation' ? 'render_animation' : (type === 'story' ? 'story_render' : 'generate');
  if (/transcri|ai|llm|model|json/.test(e)) return 'generate';
  return null;
}

function ActivityTab({ project, job, disabled, onRetryStep }) {
  const logs = Array.isArray(project?.ai_logs) ? [...project.ai_logs].sort((a,b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))) : [];
  const clips = Array.isArray(project?.clips) ? project.clips : [];
  const failedClips = clips.filter((c) => c.status === 'failed' && c.error);
  const activityError = project?.error || job?.error || (failedClips[0] && failedClips[0].error) || '';
  const hasError = !!activityError;
  const retryStage = retryStageForError(activityError, project);
  const timings = job?.timings || {};
  const githubRunUrl = timings.githubRunUrl || timings.workerRunUrl || '';
  const animCaption = project?.storyboard?.meta?.captionTranslation;

  return (
    <div className='card'>
      <h3 style={{ margin: '0 0 14px', fontSize: 18 }}>Activity</h3>

      <div className='timeline'>
        <div className='tl-item'>
          <div className={'tl-dot ' + (project ? 'ok' : '')} /><div className='tl-line' />
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Project created</div>
            <div className='tiny'>{fmtDate(project?.created_at)}</div>
          </div>
        </div>

        {job && (
          <div className='tl-item'>
            <div className={'tl-dot ' + (job.status === 'done' ? 'ok' : job.status === 'failed' ? 'err' : 'run')} /><div className='tl-line' />
            <div>
              <div style={{ fontWeight: 700, fontSize: 14 }}>Processing: {job.stage || job.status}</div>
              <div className='tiny'>{job.progress || 0}% · {job.status}{job.updated_at ? ` · ${fmtDate(job.updated_at)}` : ''}</div>
              {githubRunUrl && <div className='tiny' style={{marginTop: 3}}><a href={githubRunUrl} target='_blank' rel='noreferrer'>Open GitHub run</a></div>}
            </div>
          </div>
        )}

        {clips.length > 0 && (
          <div className='tl-item'>
            <div className={'tl-dot ' + (clips.some(c => c.status === 'ready') ? 'ok' : '')} /><div className='tl-line' />
            <div>
              <div style={{ fontWeight: 700, fontSize: 14 }}>Clips</div>
              <div className='tiny'>{clips.filter(c=>c.status==='ready').length} ready · {clips.filter(c=>c.status==='failed').length} failed · {clips.length} total</div>
            </div>
          </div>
        )}

        {logs.length > 0 && (
          <div className='tl-item'>
            <div className='tl-dot ok' /><div className='tl-line' />
            <div>
              <div style={{ fontWeight: 700, fontSize: 14 }}>AI calls</div>
              <div className='tiny'>{logs.filter(l=>l.success).length} succeeded · {logs.filter(l=>!l.success).length} failed</div>
            </div>
          </div>
        )}

        <div className='tl-item'>
          <div className={'tl-dot ' + (project?.status === 'done' ? 'ok' : project?.status === 'failed' ? 'err' : 'run')} /><div className='tl-line' />
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Status: {project?.status || 'unknown'}</div>
            <div className='tiny'>{project?.updated_at ? fmtDate(project.updated_at) : ''}</div>
          </div>
        </div>
      </div>

      {(timings && (timings.download_ms || timings.transcription_ms || timings.ai_ms || timings.fetch_download_ms || timings.queue_wait_ms || timings.sandbox_start_ms || timings.audio_extract_ms || timings.upload_ms || (timings.renders && timings.renders.length) || (timings.ai_calls && timings.ai_calls.length) || (timings.groq_chunks && timings.groq_chunks.length))) && (
        <div style={{ marginTop: 16, padding: 12, background: '#111114', border: '1px solid #2a2a2f', borderRadius: 10 }}>
          <h4 style={{ margin: '0 0 10px', fontSize: 14 }}>Timings</h4>
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            {typeof timings.queue_wait_ms === 'number' && <div>Queue wait: <b>{fmtMs(timings.queue_wait_ms)}</b></div>}
            {typeof timings.githubRunnerWaitMs === 'number' && <div>GitHub runner wait: <b>{fmtMs(timings.githubRunnerWaitMs)}</b></div>}
            {typeof timings.workerStartedAt === 'number' && <div>Worker started: <b>{fmtDate(timings.workerStartedAt)}</b>{timings.workerVcpus ? ` · ${timings.workerVcpus} vCPU` : ''}</div>}
            {typeof timings.sandbox_start_ms === 'number' && <div>Sandbox start: <b>{fmtMs(timings.sandbox_start_ms)}</b></div>}
            {typeof timings.dependency_setup_ms === 'number' && <div>Dependency setup: <b>{fmtMs(timings.dependency_setup_ms)}</b></div>}
            {typeof timings.download_ms === 'number' && <div>Download (source): <b>{fmtMs(timings.download_ms)}</b></div>}
            {typeof timings.source_download_ms === 'number' && <div>Source parts download: <b>{fmtMs(timings.source_download_ms)}</b>{timings.source_download_parts ? ` · ${timings.source_download_parts} parts` : ''}</div>}
            {typeof timings.fetch_download_ms === 'number' && <div>Fetch download (YouTube/URL): <b>{fmtMs(timings.fetch_download_ms)}</b></div>}
            {typeof timings.fetch_upload_ms === 'number' && <div>Fetch upload (to storage): <b>{fmtMs(timings.fetch_upload_ms)}</b></div>}
            {typeof timings.audio_extract_ms === 'number' && <div>Audio extract: <b>{fmtMs(timings.audio_extract_ms)}</b></div>}
            {typeof timings.transcription_ms === 'number' && <div>Transcription: <b>{fmtMs(timings.transcription_ms)}{timings.transcription_reused ? ' (reused)' : ''}</b></div>}
            {typeof timings.ai_ms === 'number' && <div>AI (insights + selection + post copy): <b>{fmtMs(timings.ai_ms)}</b></div>}
            {typeof timings.upload_ms === 'number' && <div>Uploads (total): <b>{fmtMs(timings.upload_ms)}</b></div>}
            {Array.isArray(timings.groq_chunks) && timings.groq_chunks.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>Groq chunks</div>
                {timings.groq_chunks.map((r, idx) => <div key={idx} className='tiny' style={{ paddingLeft: 8 }}>Chunk {r.part}/{r.parts}: {fmtMs(r.ms)}</div>)}
              </div>
            )}
            {Array.isArray(timings.ai_calls) && timings.ai_calls.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>AI calls</div>
                {timings.ai_calls.map((r, idx) => <div key={idx} className='tiny' style={{ paddingLeft: 8 }}>{r.tag || 'llm'} {r.model ? `(${r.model})` : ''}: {fmtMs(r.ms)}{r.ok === false ? ' · failed' : ''}</div>)}
              </div>
            )}
            {Array.isArray(timings.renders) && timings.renders.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>Renders per clip</div>
                {timings.renders.map((r, idx) => (
                  <div key={idx} className='tiny' style={{ paddingLeft: 8 }}>
                    Clip {r.clip}: render {fmtMs(r.render_ms)}, upload {fmtMs(r.upload_ms)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {hasError && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Error details</h4>
          <div className='err' style={{ padding: 12, background: '#1a1010', borderRadius: 10, border: '1px solid #3a1a1a' }}>
            <div>{String(activityError).split(' | detail:')[0]}</div>
            {retryStage && onRetryStep && (
              <button className='btn small' style={{ marginTop: 8 }} disabled={disabled} onClick={() => onRetryStep(retryStage)}>
                Retry this step ({retryStage.replace(/_/g, ' ')})
              </button>
            )}
            {String(activityError).includes(' | detail:') && (
              <details style={{ marginTop: 6 }}>
                <summary style={{ cursor: 'pointer' }}>Details</summary>
                <div style={{ whiteSpace: 'pre-wrap', marginTop: 6, fontSize: 12, opacity: 0.9 }}>
                  {String(activityError).split(' | detail:').slice(1).join(' | detail:')}
                </div>
              </details>
            )}
          </div>
        </div>
      )}

      {failedClips.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Failed clips</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {failedClips.slice(-8).map((c) => (
              <div key={c.id || c.start_seconds} style={{ padding: 10, background: '#1a1010', borderRadius: 8, border: '1px solid #3a1a1a' }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>{c.title || 'Untitled clip'}</div>
                <div className='tiny' style={{ marginTop: 4, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{String(c.error)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(clips.filter((c) => c && c.breakdown && c.breakdown.captions).length > 0 || animCaption) && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Caption translation</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {animCaption && (
              <div style={{ padding: 10, background: animCaption.translated ? '#101a14' : '#1a1010', borderRadius: 8, border: '1px solid ' + (animCaption.translated ? '#1d3a2a' : '#3a1a1a') }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>Animation captions</div>
                <div className='tiny' style={{ marginTop: 4 }}>
                  {animCaption.translated
                    ? `Captions: ${animCaption.language}${animCaption.translatedFrom ? ` (translated from ${animCaption.translatedFrom})` : ''} · ${animCaption.scenes || 0} scenes`
                    : String(animCaption.warning || 'Caption translation failed; the original text was kept.')}
                </div>
              </div>
            )}
            {clips.filter((c) => c && c.breakdown && c.breakdown.captions).slice(-10).map((c) => {
              const cap = c.breakdown.captions;
              return (
                <div key={c.id} style={{ padding: 10, background: cap.translated ? '#101a14' : '#1a1010', borderRadius: 8, border: '1px solid ' + (cap.translated ? '#1d3a2a' : '#3a1a1a') }}>
                  <div style={{ fontSize: 12, fontWeight: 700 }}>{c.title || 'Untitled clip'}</div>
                  <div className='tiny' style={{ marginTop: 4 }}>
                    {cap.translated
                      ? `Captions: ${cap.language || cap.code}${cap.translatedFrom ? ` (translated from ${cap.translatedFrom})` : ''}`
                      : String(cap.warning || 'Caption translation failed; the original text was kept.')}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {logs.filter(l => !l.success).length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Failed AI calls</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {logs.filter(l => !l.success).slice(-8).map((l) => (
              <div key={l.id} style={{ padding: 10, background: '#141416', borderRadius: 8, border: '1px solid #2a2a2a' }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>{l.model || 'unknown model'}</div>
                <div className='tiny' style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{String(l.error || '').slice(0, 300)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
