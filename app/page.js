'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { supabase } from '../lib/supabase';
import { getStorageUsage, invalidateStorageUsage, uploadSourceParts, SOURCE_PART_BYTES, STORAGE_LIMIT_BYTES, STORAGE_WARN_BYTES } from '../lib/storage';
import { getOrphanObjects, removeOrphanObjects } from '../lib/storageDelete';
import { THEMES, DEFAULT_THEME, getStoredTheme, applyTheme, THEME_KEY } from '../lib/theme';
import { CaptionFontPreviewBlock } from './components/CaptionPreview';
import RemotionOptions, { remotionEstimateText } from './components/RemotionOptions';
import { CAPTION_FONT_OPTIONS, normalizeCaptionFont } from '../lib/captionFonts';
import { PREMADE_VOICES, mergeVoices, getCachedVoiceList, fetchVoicesWithRetry } from '../lib/voices';
import { useBackLayer, backOne, pushSameLayerState } from '../lib/back';
import { AppShell } from './components/AppShell';
import { PageHeader, StatCard, SectionHead, DemoTag, ProgressBar } from './components/ui';
import { ConfirmSheet } from './components/ConfirmSheet';
import { StorageMeter } from './components/StorageMeter';
import AnimationStudioCard from './components/AnimationStudio';
import { resolveProjectAction, latestJob } from '../lib/projectAction.mjs';

function fmtDur(s) {
  const n = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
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

function fmtEta(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function normalizeOutputSize(ref) {
  if (!ref) return 0;
  if (typeof ref === 'string') return 0;
  if (typeof ref === 'object') {
    if (Number(ref.size)) return Number(ref.size);
    if (Array.isArray(ref.parts)) return ref.parts.reduce((n, p) => n + Number(p?.size || 0), 0);
  }
  return 0;
}

function publicClipUrl(path) {
  if (!path) return '';
  try {
    const { data } = supabase.storage.from('clips').getPublicUrl(path);
    return data?.publicUrl || '';
  } catch {
    return '';
  }
}

function projectThumb(p) {
  if (p?.thumbnail_url) return p.thumbnail_url;
  const clips = [...(p?.clips || [])].sort((a,b)=> (b.score||0)-(a.score||0));
  for (const c of clips) {
    if (c.thumbnail_path) {
      const u = publicClipUrl(c.thumbnail_path);
      if (u) return u;
    }
  }
  return '';
}

function Thumb({ src, alt = '', loading }) {
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [src]);
  if (!src || bad) return <div className='thumb-fallback'>CF</div>;
  return <img src={src} alt={alt} loading={loading} onError={() => setBad(true)} />;
}

function friendlyErr(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Something went wrong. Please try again.';
  const lower = s.toLowerCase();
  if (lower.includes('unsupported language') || lower.includes('invalid language')) return 'The selected language was not supported. We fixed this — please retry.';
  if (lower.includes('groq') && lower.includes('429')) return 'Transcription is busy right now. Please retry in a moment.';
  if (lower.includes('groq') && lower.includes('401')) return 'Transcription key is invalid. Check GROQ_API_KEY.';
  if (lower.includes('youtube blocked')) return 'YouTube blocked the cloud download. Use “Download on my phone” instead.';
  if (lower.includes('not signed in')) return 'Your session expired. Please sign in again.';
  if (lower.includes('not enough storage')) return 'There is not enough storage to save this video. Use Clean up storage or Free space in Library and try again.';
  if (lower.includes('could not check storage')) return 'Could not check storage right now. Please try again.';
  if (lower.includes('old source') || lower.includes('suspended blob')) return 'This old source was stored in the suspended Blob store, please upload it again.';
  if (lower.includes('another job is already running')) return 'Another job is already running. Wait for it to finish, then retry.';
  if (lower.includes('missing groq_api_key')) return 'Missing GROQ_API_KEY in Vercel settings.';
  if (lower.includes('missing openrouter') || lower.includes('deepseek_api_key')) return 'Missing AI key in Vercel settings (OPENROUTER_API_KEY or DEEPSEEK_API_KEY).';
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
  // strip noisy detail suffix
  const main = s.split(' | detail:')[0].trim();
  // avoid dumping raw JSON blobs
  if ((main.startsWith('{') || main.startsWith('[')) && main.length > 140) return 'Something went wrong while processing this project. Tap Show details on the project page.';
  return main.length > 180 ? main.slice(0, 177) + '...' : main;
}

function Toasts({ items }) {
  return (
    <div className='toast-wrap'>
      {items.map((t) => <div key={t.id} className={'toast ' + (t.type || '')}>{t.msg}</div>)}
    </div>
  );
}

function useToasts() {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, type = '') => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, msg, type }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 3200);
  }, []);
  return { items, push };
}

export default function Home() {
  const [session, setSession] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; setReady(true); }
    }, 3000);
    supabase.auth.getSession().then(({ data }) => {
      if (done) { setSession(data.session); return; }
      done = true; clearTimeout(timer); setSession(data.session); setReady(true);
    }).catch(() => {
      if (!done) { done = true; clearTimeout(timer); setReady(true); }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => { clearTimeout(timer); sub.subscription.unsubscribe(); };
  }, []);

  if (!ready) {
    return (
      <main className='auth-wrap'>
        <div className='auth-brand'><div className='logo'>CLIPFLIX</div><p>Loading...</p></div>
        <div className='card'><div className='skel' style={{ height: 14, width: '50%', marginBottom: 12 }} /><div className='skel' style={{ height: 48, marginBottom: 10 }} /><div className='skel' style={{ height: 48 }} /></div>
      </main>
    );
  }
  return session ? <Dashboard /> : <Auth />;
}

function Auth() {
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e && e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const fn = mode === 'signin' ? supabase.auth.signInWithPassword : supabase.auth.signUp;
      const { error } = await fn.call(supabase.auth, { email, password });
      if (error) {
        const m = error.message || String(error);
        setMsg(/failed to fetch|network|load failed/i.test(m) ? 'Cannot reach the server. Check your connection and try again.' : m);
      } else if (mode === 'signup') {
        setMsg('Account created. If email confirmation is on, check your inbox, then sign in.');
      }
    } catch (e2) {
      const m = (e2 && e2.message) || String(e2);
      setMsg(/failed to fetch|network|load failed/i.test(m) ? 'Cannot reach the server. Check your connection and try again.' : m);
    }
    setBusy(false);
  }

  return (
    <main className='auth-wrap'>
      <div className='auth-brand'>
        <div className='logo'>CLIPFLIX</div>
        <p>Turn long videos into viral shorts.</p>
      </div>
      <div className='card'>
        <h2 className='section-title'>{mode === 'signin' ? 'Sign in' : 'Create account'}</h2>
        <form onSubmit={submit}>
          <label>Email</label>
          <input type='email' placeholder='you@example.com' value={email} onChange={(e) => setEmail(e.target.value)} autoComplete='email' />
          <label>Password</label>
          <input type='password' placeholder='Password (min 6 characters)' value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />
          <div style={{ height: 10 }} />
          <button className='btn block' type='submit' disabled={busy || !email || password.length < 6}>
            {busy ? 'Please wait...' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        {msg && <p className={/created/i.test(msg) ? 'ok' : 'warn'} style={{ marginTop: 12 }}>{msg}</p>}
        <p className='muted' style={{ marginTop: 16, cursor: 'pointer', textAlign: 'center' }} onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setMsg(''); }}>
          {mode === 'signin' ? "No account? Sign up" : 'Have an account? Sign in'}
        </p>
      </div>
    </main>
  );
}

async function fetchWithRetry(url, opts, retries = 2) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetch(url, opts);
    } catch (e) {
      last = e;
      const msg = String(e && e.message || e);
      const retryable = e instanceof TypeError || /failed to fetch|network|load failed/i.test(msg);
      if (!retryable || i === retries) throw e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw last;
}

async function startJob(projectId, jobId, stage) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetchWithRetry('/api/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: JSON.stringify({ projectId, jobId, stage }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Start failed (' + r.status + ')');
  return j;
}

async function authedPost(url, body) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(j.error || 'Request failed (' + r.status + ')');
    err.data = j;
    throw err;
  }
  return j;
}
function Dashboard() {
  const [tab, setTab] = useState('home');
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState(null);
  const [storageUsage, setStorageUsage] = useState(null);
  const [email, setEmail] = useState(null);
  const [confirm, setConfirm] = useState(null); // {type, project}
  const [busyAction, setBusyAction] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [cleanup, setCleanup] = useState(null);
  const { items: toasts, push: toast } = useToasts();

  // Deep links used by the layout checker (and shareable tabs): /?tab=create
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && ['home', 'create', 'projects', 'templates', 'account', 'processing', 'notifications'].includes(t)) setTab(t);
    } catch { /* ignore */ }
  }, []);

  useBackLayer(tab !== 'home', (state) => {
    setTab((state && state.cfTab) || 'home');
  }, {
    meta: { cfTab: tab },
    onState: (state) => { if (state && state.cfTab) setTab(state.cfTab); },
  });

  function goTab(next) {
    if (!next || next === tab) return;
    // map legacy names
    const map = { library: 'projects', new: 'create' };
    next = map[next] || next;
    if (tab === 'home') { setTab(next); return; }
    if (next === 'home') { setTab('home'); return; }
    pushSameLayerState({ cfTab: next });
    setTab(next);
  }

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('projects')
      .select('*, jobs(*), clips(*)')
      .order('created_at', { ascending: false });
    if (!error) setProjects(data || []);
    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id || '';
    setEmail(authData?.user?.email || '');
    setStorageUsage(await getStorageUsage(supabase, uid));
    setLoading(false);
  }, []);

  const activeRef = useRef(false);
  activeRef.current = projects.some((p) => ['queued','fetching','downloading','transcribing','analyzing','rendering','scripting','imaging','voicing'].includes(String(p.status || ''))
    || (Array.isArray(p.jobs) ? p.jobs : []).some((j) => j && (j.status === 'queued' || j.status === 'running')));

  useEffect(() => {
    load();
    fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ groq: false, openrouter: false }));
    const onEvent = () => { if (!document.hidden) load(); };
    const ch = supabase
      .channel('clipflix-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, onEvent)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, onEvent)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clips' }, onEvent)
      .subscribe();
    // One 15 second fallback poll, only while a job is running and only when
    // the tab is visible. Realtime does the rest.
    const tick = () => {
      if (document.hidden || !activeRef.current) return;
      load();
    };
    const t = setInterval(tick, 15000);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { supabase.removeChannel(ch); clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  // Server watcher for GitHub worker jobs: every 15 seconds while a job is
  // queued or running. The route checks the run and records a clear reason.
  useEffect(() => {
    const tick = async () => {
      if (document.hidden) return;
      const activeJobs = [];
      for (const p of projects) for (const j of (p.jobs || [])) if (j && (j.status === 'queued' || j.status === 'running')) activeJobs.push(j);
      for (const j of activeJobs.slice(0, 3)) {
        try { await authedPost('/api/worker/status', { jobId: j.id }); } catch { /* best effort */ }
      }
    };
    const t = setInterval(tick, 15000);
    return () => clearInterval(t);
  }, [projects]);

  useEffect(() => {
    if (!confirm) return undefined;
    if (confirm.type === 'delete_project' && !confirm.preview) {
      let off = false;
      authedPost('/api/delete', { projectId: confirm.project.id, action: 'preview' }).then((r) => {
        if (!off) setConfirm((c) => (c && c.type === 'delete_project' && c.project.id === confirm.project.id ? { ...c, preview: { fileCount: r.fileCount || 0, bytes: r.bytes || 0 } } : c));
      }).catch(() => {});
      return () => { off = true; };
    }
    if (confirm.type === 'free_space' && !confirm.preview) {
      const targets = projects.filter((p) => Array.isArray(p.source_parts) && p.source_parts.length);
      let fileCount = 0; let bytes = 0;
      for (const p of targets) {
        fileCount += p.source_parts.length;
        bytes += Number(p.source_size || 0);
      }
      setConfirm((c) => (c && c.type === 'free_space' ? { ...c, preview: { fileCount, bytes } } : c));
    }
    if (confirm.type === 'delete_failed' && !confirm.preview) {
      const targets = projects.filter((p) => p.status === 'failed');
      let fileCount = 0; let bytes = 0;
      for (const p of targets) {
        fileCount += Array.isArray(p.source_parts) ? p.source_parts.length : 0;
        bytes += Number(p.source_size || 0);
        for (const c of (p.clips || [])) {
          fileCount += 1;
          if (c.output_path) {
            const r = normalizeOutputSize(c.outputs?.['9:16'] || c.output_path);
            bytes += r;
          }
        }
      }
      setConfirm((c) => (c && c.type === 'delete_failed' ? { ...c, preview: { fileCount, bytes, projects: targets.length } } : c));
    }
    return undefined;
  }, [confirm?.type, confirm?.project?.id, confirm?.preview, projects]);

  const recent = projects.slice(0, 4);
  const activeCount = projects.filter((p) => !['done', 'failed', 'fetched'].includes(p.status)).length;
  const localBytes = projects.reduce((n, p) => n + (Array.isArray(p.source_parts) && p.source_parts.length && p.source_size ? Number(p.source_size) : 0), 0);
  const storageBytes = storageUsage ? storageUsage.userBytes : localBytes;
  const storageLimitBytes = storageUsage ? storageUsage.limitBytes : STORAGE_LIMIT_BYTES;

  async function openCleanup() {
    try {
      const items = await getOrphanObjects(supabase);
      const bytes = items.reduce((n, f) => n + Number(f.size || 0), 0);
      if (!items.length) {
        toast('No unused files to clean up', 'success');
        return;
      }
      setCleanup({ items, count: items.length, bytes, busy: false, progress: null, error: '', remaining: null, removedCount: 0, removedBytes: 0, failed: [] });
    } catch (e) {
      toast('Could not scan storage: ' + ((e && e.message) || String(e)), 'error');
    }
  }

  async function runCleanup(items) {
    setCleanup((c) => (c ? { ...c, busy: true, error: '', progress: { percent: 0, label: 'Starting cleanup...' }, remaining: null } : c));
    try {
      const initialBytes = items.reduce((n, f) => n + Number(f.size || 0), 0);
      const res = await removeOrphanObjects(supabase, items, {
        onProgress: (p) => setCleanup((c) => (c ? { ...c, progress: { percent: p.percent || 0, label: `Removing ${p.done || 0} of ${p.total || items.length} files...` } } : c)),
      });
      const left = await getOrphanObjects(supabase);
      const leftKey = new Set(left.map((f) => f.bucket_id + ':' + f.name));
      let stillThereBytes = 0;
      let stillThereCount = 0;
      for (const f of items) {
        if (leftKey.has(f.bucket_id + ':' + f.name)) { stillThereBytes += Number(f.size || 0); stillThereCount += 1; }
      }
      setCleanup((c) => (c ? {
        ...c,
        busy: false,
        progress: null,
        remaining: left,
        removedCount: Math.max(0, items.length - stillThereCount),
        removedBytes: Math.max(0, initialBytes - stillThereBytes),
        failed: res.failed || [],
      } : c));
      await load();
    } catch (e) {
      const msg = (e && e.message) || String(e);
      setCleanup((c) => (c ? { ...c, busy: false, progress: null, error: msg } : c));
      toast(msg, 'error');
    }
  }

  async function retryProject(p) {
    try {
      const lastJob = [...(p.jobs || [])].sort((a,b)=> (a.created_at < b.created_at ? 1 : -1))[0];
      const isAnimation = p?.options?.outputType === 'animation' || lastJob?.type === 'animation';
      const isStory = !isAnimation && (p.source_type === 'idea' || p?.options?.outputType === 'story' || lastJob?.type === 'story');
      const hasSource = Array.isArray(p.source_parts) && p.source_parts.length > 0;
      let stage = (lastJob && lastJob.type === 'fetch') ? 'fetch' : (!hasSource ? 'fetch' : 'generate');
      if (isAnimation) {
        const jstage = String(lastJob?.stage || '').toLowerCase();
        if (jstage.includes('render')) stage = 'render_animation';
        else if (jstage.includes('voice') || jstage.includes('mix')) stage = 'animation_voice';
        else if (p?.storyboard?.scenes?.length) stage = 'animation_voice';
        else stage = 'animation_script';
        if (stage === 'render_animation') {
          const opts = { ...(p.options || {}), animationRender: { kind: 'animation' } };
          await supabase.from('projects').update({ options: opts }).eq('id', p.id);
        }
      } else if (isStory) {
        const st = p.status;
        const jstage = String(lastJob?.stage || '').toLowerCase();
        const chs = p?.storyboard && Array.isArray(p.storyboard.chapters) ? p.storyboard.chapters : [];
        if (st === 'storyboard_ready' || st === 'imaging' || jstage.includes('image')) stage = 'story_images';
        else if (st === 'voicing' || st === 'rendering' || jstage.includes('voice') || jstage.includes('render') || jstage.includes('chapter')) stage = 'story_render';
        else if (jstage.includes('script') || chs.some((c) => c && c.status === 'pending')) stage = 'story_script';
        else if (p?.storyboard && Array.isArray(p.storyboard.scenes) && p.storyboard.scenes.length) stage = 'story_images';
        else stage = 'story_script';
      }
      const isAnimStage = String(stage).startsWith('animation_') || stage === 'render_animation';
      const jobType = stage === 'fetch' ? 'fetch' : (String(stage).startsWith('story_') ? 'story' : (isAnimStage ? 'animation' : 'process_video'));
      const { data: j, error: je } = await supabase.from('jobs').insert({ project_id: p.id, type: jobType }).select().single();
      if (je) throw je;
      await supabase.from('projects').update({ status: 'queued', error: null }).eq('id', p.id);
      toast(stage === 'fetch' ? 'Retrying fetch...' : (isAnimStage ? 'Retrying animation...' : (String(stage).startsWith('story_') ? 'Retrying story job...' : 'Retrying generation...')), 'success');
      await startJob(p.id, j.id, stage);
      await load();
    } catch (e) {
      toast(friendlyErr((e && e.message) || String(e)), 'error');
    }
  }

  async function cancelJob(p) {
    const job = latestJob(p);
    if (!job?.id) { toast('No running job to cancel.', 'error'); return; }
    try {
      const r = await authedPost('/api/worker/cancel', { jobId: job.id });
      toast(r.message || 'Job cancelled.', 'success');
      await load();
    } catch (e) {
      toast(friendlyErr((e && e.message) || String(e)), 'error');
    }
  }

  async function doConfirm() {
    if (!confirm) return;
    setBusyAction(true);
    setConfirmError('');
    try {
      if (confirm.type === 'delete_project') {
        const r = await authedPost('/api/delete', { projectId: confirm.project.id });
        toast(`Freed ${fmtBytes(r.bytesFreed) || '0 MB'} (${r.filesDeleted || 0} file${r.filesDeleted === 1 ? '' : 's'}) · Project deleted`, 'success');
      } else if (confirm.type === 'delete_failed') {
        const r = await authedPost('/api/delete', { action: 'delete_failed' });
        if (!r.ok) throw Object.assign(new Error(r.error || 'Some projects could not be deleted.'), { data: r });
        toast(`Deleted ${r.deleted || 0} failed project(s) · Freed ${fmtBytes(r.bytesFreed) || '0 MB'} (${r.filesDeleted || 0} files)`, 'success');
      } else if (confirm.type === 'free_space') {
        // Free space for all projects that have stored source
        const targets = projects.filter((p) => Array.isArray(p.source_parts) && p.source_parts.length);
        let filesDeleted = 0; let bytesFreed = 0;
        for (const p of targets) {
          const r = await authedPost('/api/delete', { projectId: p.id, action: 'free_space' });
          filesDeleted += r.filesDeleted || 0;
          bytesFreed += r.bytesFreed || 0;
        }
        toast(`Freed ${fmtBytes(bytesFreed) || '0 MB'} (${filesDeleted} file${filesDeleted === 1 ? '' : 's'})`, 'success');
      } else if (confirm.type === 'sign_out') {
        await supabase.auth.signOut();
        setConfirm(null);
        setBusyAction(false);
        return;
      }
      setConfirm(null);
      setConfirmError('');
      invalidateStorageUsage();
      await load();
    } catch (e) {
      const msg = (e && e.message) || String(e);
      setConfirmError(msg);
      toast(msg, 'error');
    }
    setBusyAction(false);
  }

  const avatarLetter = email && email.trim() ? email.trim().charAt(0).toUpperCase() : '?';
  const topRight = (
    <>
      <button className='btn ghost small hidden-mobile' onClick={() => goTab('create')}>+ New project</button>
      <button className='btn ghost small' aria-label='Notifications' title='Notifications' onClick={() => goTab('notifications')} style={{ minWidth: 44, padding: '9px 10px' }}>
        <span aria-hidden='true'>◌</span>
      </button>
      <button type='button' className='avatar-btn' aria-label='Open account' title={email || 'Account'} onClick={() => goTab('account')}>
        {avatarLetter}
      </button>
    </>
  );

  return (
    <AppShell tab={tab} onTab={goTab} activeCount={activeCount} notifCount={activeCount} topRight={topRight}>
      <Toasts items={toasts} />

      {health && (!health.groq || !health.openrouter) && (
        <div className='card' style={{ borderColor: '#5a3a12' }}>
          <p className='warn' style={{ margin: 0 }}>
            Missing env var{!health.groq && !health.openrouter ? 's' : ''}: {!health.groq ? 'GROQ_API_KEY' : ''}{!health.groq && !health.openrouter ? ' and ' : ''}{!health.openrouter ? 'OPENROUTER_API_KEY' : ''}.
            {' '}Set them in Vercel. (DEEPSEEK_API_KEY is optional.)
          </p>
        </div>
      )}

      {tab === 'home' && <HomeTab projects={recent} all={projects} loading={loading} onNew={() => goTab('create')} onSeeAll={() => goTab('projects')} onDelete={(p) => { setConfirmError(''); setConfirm({ type: 'delete_project', project: p }); }} onRetry={retryProject} onCancel={cancelJob} onOpenProcessing={() => goTab('processing')} onOpenTemplates={() => goTab('templates')} />}
      {tab === 'create' && <NewProjectTab toast={toast} projects={projects} storageUsage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onFreeSpace={() => { setConfirmError(''); setConfirm({ type: 'free_space' }); }} onCleanup={openCleanup} onBack={() => backOne(() => setTab('home'))} onCreated={() => { goTab('projects'); load(); }} onGoLibrary={() => goTab('projects')} />}
      {tab === 'processing' && <ProcessingPage projects={projects} loading={loading} onBack={() => backOne(() => setTab('home'))} onOpenProject={(id) => window.location.assign('/project/' + id)} />}
      {tab === 'projects' && <LibraryTab projects={projects} loading={loading} onBack={() => backOne(() => setTab('home'))} onNew={() => goTab('create')} onDelete={(p) => { setConfirmError(''); setConfirm({ type: 'delete_project', project: p }); }} onDeleteFailed={() => { setConfirmError(''); setConfirm({ type: 'delete_failed' }); }} onFreeSpace={() => { setConfirmError(''); setConfirm({ type: 'free_space' }); }} storageUsage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onRetry={retryProject} onCancel={cancelJob} onCleanup={openCleanup} />}
      {tab === 'templates' && <TemplatesPage onUse={(mode) => { goTab('create'); toast(mode + ' selected. Configure it in Create.', 'success'); }} onBack={() => backOne(() => setTab('home'))} />}
      {tab === 'analytics' && <AnalyticsPage projects={projects} loading={loading} onBack={() => backOne(() => setTab('home'))} />}
      {tab === 'notifications' && <NotificationsPage projects={projects} loading={loading} onBack={() => backOne(() => setTab('home'))} />}
      {tab === 'plans' && <PlansPage onBack={() => backOne(() => setTab('home'))} />}
      {tab === 'account' && <AccountTab projects={projects} storageUsage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onFreeSpace={() => { setConfirmError(''); setConfirm({ type: 'free_space' }); }} onCleanup={openCleanup} onBack={() => backOne(() => setTab('home'))} onSignOut={() => setConfirm({ type: 'sign_out' })} />}

      {confirm && confirm.type === 'delete_project' && (
        <ConfirmSheet
          title='Delete project?'
          description={`This permanently deletes "${confirm.project.video_title || confirm.project.title || 'this project'}", its clips, transcript, dubs and story files, and its stored source video from the database and Supabase Storage. Nothing is kept.`}
          fileCount={confirm.preview ? confirm.preview.fileCount : undefined}
          bytes={confirm.preview ? confirm.preview.bytes : undefined}
          confirmLabel='Delete project'
          danger
          busy={busyAction}
          error={confirmError}
          onRetry={confirmError ? doConfirm : undefined}
          onConfirm={doConfirm}
          onCancel={() => { if (!busyAction) { setConfirmError(''); setConfirm(null); } }}
        />
      )}
      {confirm && confirm.type === 'delete_failed' && (
        <ConfirmSheet
          title={'Delete all failed projects' + (confirm.preview?.projects ? ` (${confirm.preview.projects})` : '') + '?'}
          description='This permanently deletes every failed project, including their clips, thumbnails, dubs, story files and stored source videos from the database and Supabase Storage. A project is only removed when every file is verified deleted.'
          fileCount={confirm.preview ? confirm.preview.fileCount : undefined}
          bytes={confirm.preview ? confirm.preview.bytes : undefined}
          confirmLabel='Delete failed'
          danger
          busy={busyAction}
          error={confirmError}
          onRetry={confirmError ? doConfirm : undefined}
          onConfirm={doConfirm}
          onCancel={() => { if (!busyAction) { setConfirmError(''); setConfirm(null); } }}
        />
      )}
      {confirm && confirm.type === 'free_space' && (
        <ConfirmSheet
          title='Free stored source videos?'
          description='This deletes the uploaded source video. You can keep your clips, but you must upload the video again to make new clips.'
          fileCount={confirm.preview ? confirm.preview.fileCount : undefined}
          bytes={confirm.preview ? confirm.preview.bytes : undefined}
          confirmLabel='Free space'
          danger
          busy={busyAction}
          error={confirmError}
          onRetry={confirmError ? doConfirm : undefined}
          onConfirm={doConfirm}
          onCancel={() => { if (!busyAction) { setConfirmError(''); setConfirm(null); } }}
        />
      )}
      {cleanup && cleanup.remaining && cleanup.remaining.length === 0 && (
        <ConfirmSheet
          title='Storage cleaned'
          description={`Freed ${fmtBytes(cleanup.removedBytes) || '0 MB'}, 0 files left.`}
          confirmLabel='Done'
          onConfirm={() => setCleanup(null)}
          onCancel={() => setCleanup(null)}
        />
      )}
      {cleanup && cleanup.remaining && cleanup.remaining.length > 0 && (
        <ConfirmSheet
          title='Some files could not be removed'
          description={`Freed ${fmtBytes(cleanup.removedBytes) || '0 MB'}, ${cleanup.remaining.length} file${cleanup.remaining.length === 1 ? '' : 's'} left.`}
          details={(
            <div style={{ maxHeight: 180, overflow: 'auto', fontSize: 12 }}>
              {cleanup.remaining.slice(0, 50).map((f) => (
                <div key={f.bucket_id + ':' + f.name} style={{ padding: '3px 0', overflowWrap: 'anywhere' }}>{f.bucket_id}/{f.name}</div>
              ))}
              {cleanup.remaining.length > 50 ? <div>…and {cleanup.remaining.length - 50} more</div> : null}
            </div>
          )}
          confirmLabel='Close'
          busy={cleanup.busy}
          progress={cleanup.progress}
          error={cleanup.error || 'Unused files are still present in storage.'}
          onRetry={() => runCleanup(cleanup.remaining)}
          onConfirm={() => setCleanup(null)}
          onCancel={() => !cleanup.busy && setCleanup(null)}
        />
      )}
      {cleanup && !cleanup.remaining && (
        <ConfirmSheet
          title='Clean up storage?'
          description='These files are in Supabase Storage but no clip or project references them. They will be removed through the Storage API in batches and verified afterwards.'
          fileCount={cleanup.count}
          bytes={cleanup.bytes}
          confirmLabel='Clean up'
          danger
          busy={cleanup.busy}
          progress={cleanup.progress}
          error={cleanup.error}
          onRetry={cleanup.error ? () => runCleanup(cleanup.items) : undefined}
          onConfirm={() => runCleanup(cleanup.items)}
          onCancel={() => !cleanup.busy && setCleanup(null)}
        />
      )}
      {confirm && confirm.type === 'sign_out' && (
        <ConfirmSheet title='Sign out?' body='You will need to sign in again to access your projects.' confirmLabel='Sign out' busy={busyAction} onConfirm={doConfirm} onCancel={() => !busyAction && setConfirm(null)} />
      )}
    </AppShell>
  );
}
function ProjectCard({ p, onDelete, onRetry, onCancel }) {
  const clips = p.clips || [];
  const ready = clips.filter((c) => c.status === 'ready').length;
  const job = latestJob(p);
  const prog = job ? (job.progress || 0) : 0;
  const active = !['done', 'failed', 'fetched'].includes(p.status);
  const isFetched = p.status === 'fetched';
  const isFailed = p.status === 'failed';
  const resolution = (p.source_width && p.source_height) ? `${p.source_width}x${p.source_height}` : '';
  const action = resolveProjectAction(p);
  const runUrl = job?.timings?.githubRunUrl || job?.timings?.workerRunUrl || '';
  return (
    <div className='pcard' style={{ display: 'block' }}>
      <Link href={'/project/' + p.id} style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
        <div className='thumb'>
          <Thumb src={projectThumb(p)} loading='lazy' />
          <span className={'badge ' + (p.status || '')}>{isFetched ? 'Ready' : (p.status || 'queued')}</span>
        </div>
      </Link>
      <div className='pcard-body'>
        <Link href={'/project/' + p.id} style={{ textDecoration: 'none', color: 'inherit' }}>
          <div className='pcard-title'>{p.video_title || p.title || 'Untitled project'}</div>
          <div className='pcard-meta'>
            {p.channel && <span>{p.channel}</span>}
            {p.duration_seconds ? <span>{fmtDur(p.duration_seconds)}</span> : null}
            {resolution && <span>{resolution}</span>}
            {p.source_size ? <span>{fmtBytes(p.source_size)}</span> : null}
            {!isFetched && <span>{qLabel(p.quality)}</span>}
          </div>
        </Link>
        <div className='pcard-footer'>
          <div className='mini-stats'>
            <span>{ready}/{clips.length || 0} clips</span>
            <span>{fmtDate(p.created_at)}</span>
          </div>
          {active && (
            <div className='ring' style={{ '--p': prog }} aria-label={`Progress ${prog}%`}>
              <span>{prog}%</span>
            </div>
          )}
        </div>
        {active && <div className='bar'><div style={{ width: prog + '%' }} /></div>}
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {action.canRetry && onRetry
            ? <button className='btn small' onClick={(e) => { e.preventDefault(); e.stopPropagation(); onRetry(p); }}>{action.label}</button>
            : action.label
              ? <Link href={action.href || ('/project/' + p.id)} className={'btn small' + (action.tone === 'muted' ? ' ghost' : '')} style={{ textDecoration: 'none' }}>{action.label}</Link>
              : null}
          {action.canCancel && onCancel && <button className='btn ghost small' onClick={(e) => { e.preventDefault(); e.stopPropagation(); onCancel(p); }}>Cancel</button>}
          {onDelete && <button className='btn ghost small' onClick={(e) => { e.preventDefault(); e.stopPropagation(); onDelete(p); }}>Delete</button>}
        </div>
        <p className='tiny' style={{ marginTop: 8, lineHeight: 1.4, color: action.tone === 'err' ? '#f3a6a6' : 'var(--muted)' }}>{action.explanation}</p>
        {runUrl && active && (
          <p className='tiny' style={{ marginTop: 4 }}>
            <a href={runUrl} target='_blank' rel='noreferrer'>Open GitHub run</a>
          </p>
        )}
        {isFailed && p.error && (
          <p className='tiny' style={{ marginTop: 8, color: '#f3a6a6', lineHeight: 1.4 }}>{friendlyErr(p.error)}</p>
        )}
        {p.status === 'failed' && p.error && /Download on my phone/i.test(String(p.error)) && (
          <p className='tiny' style={{ marginTop: 8, color: '#f6c36a' }}>Cloud download blocked. Open project for the phone download command.</p>
        )}
      </div>
    </div>
  );
}


function SkeletonGrid({ n = 4 }) {
  return (
    <div className='grid'>
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className='skel-card'>
          <div className='skel skel-thumb' />
          <div className='skel skel-line' />
          <div className='skel skel-line sm' />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ icon = '🎬', title, body, action, onAction }) {
  return (
    <div className='empty'>
      <div className='big'>{icon}</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action && <div style={{ marginTop: 16 }}><button className='btn' onClick={onAction}>{action}</button></div>}
    </div>
  );
}

function fmtStatus(s) { return s === 'fetched' ? 'Ready' : String(s || 'queued').replace(/_/g, ' '); }

function HomeTab({ projects, all, loading, onNew, onSeeAll, onDelete, onRetry, onCancel, onOpenProcessing, onOpenTemplates }) {
  const done = all.filter((p) => p.status === 'done').length;
  const clips = all.reduce((n, p) => n + (p.clips || []).filter((c) => c.status === 'ready').length, 0);
  const active = all.filter((p) => !['done', 'failed', 'fetched'].includes(p.status));
  const failed = all.filter((p) => p.status === 'failed').length;
  return (
    <>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Dashboard</div>
          <h1>Make shorts that hit.</h1>
          <p>Turn long videos into viral-ready clips, captions, and post copy from one workspace.</p>
        </div>
        <div className='page-header-actions'>
          <button className='btn' onClick={onNew}>+ New project</button>
        </div>
      </div>

      <div className='grid-4' style={{ marginBottom: 16 }}>
        <StatCard icon='▦' label='Projects' value={all.length} meta={`${done} completed`} />
        <StatCard icon='✂' label='Clips ready' value={clips} meta='Generated outputs' />
        <StatCard icon='◔' label='In progress' value={active.length} meta={active.length ? 'Processing now' : 'All caught up'} />
        <StatCard icon='!' label='Needs attention' value={failed} meta={failed ? 'Retry from Projects' : 'No failed jobs'} />
      </div>

      <div className='grid-2' style={{ marginBottom: 16 }}>
        <div className='card glow' style={{ marginBottom: 0 }}>
          <div className='section-head'>
            <div>
              <h2 className='section-title'>Quick actions</h2>
              <div className='muted'>Jump into the most common workflows.</div>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10 }}>
            {[
              ['＋', 'New project', 'Upload or paste a link', onNew],
              ['◔', 'Processing', 'See live stages', onOpenProcessing],
              ['✦', 'Templates', 'Start from a preset', onOpenTemplates],
              ['▦', 'All projects', 'Search and manage', onSeeAll],
            ].map(([ico, title, desc, fn]) => (
              <button key={title} className='choice-card' style={{ textAlign: 'left', width: '100%' }} onClick={fn}>
                <div className='stat-icon' style={{ marginBottom: 0, width: 38, height: 38, fontSize: 16 }}>{ico}</div>
                <div className='choice-body'>
                  <div className='choice-title'>{title}</div>
                  <div className='choice-desc'>{desc}</div>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className='card' style={{ marginBottom: 0 }}>
          <div className='section-head'>
            <div>
              <h2 className='section-title'>Activity</h2>
              <div className='muted'>Recent project updates.</div>
            </div>
          </div>
          {loading ? <div className='muted'>Loading activity...</div> : all.length === 0 ? <div className='muted'>No activity yet. Create your first project.</div> : (
            <div className='timeline'>
              {all.slice(0, 5).map((p, i, arr) => {
                const ok = p.status === 'done' || p.status === 'fetched';
                const err = p.status === 'failed';
                const j = latestJob(p);
                const runUrl = j?.timings?.githubRunUrl || j?.timings?.workerRunUrl || '';
                return (
                  <div key={p.id} className='tl-item'>
                    <div className={'tl-dot ' + (ok ? 'ok' : err ? 'err' : 'run')} />
                    {i < arr.length - 1 ? <div className='tl-line' /> : null}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.video_title || p.title || 'Untitled project'}</div>
                      <div className='tiny' style={{ marginTop: 2 }}>{fmtStatus(p.status)} · {j?.stage ? j.stage + ' · ' : ''}{fmtDate(p.updated_at || p.created_at)}</div>
                      {runUrl && <div className='tiny' style={{ marginTop: 2 }}><a href={runUrl} target='_blank' rel='noreferrer'>Open GitHub run</a></div>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className='section-head'>
        <div>
          <h2 className='section-title'>Recent projects</h2>
          <div className='muted'>Pick up where you left off.</div>
        </div>
        {all.length > 0 && <button className='btn ghost small' onClick={onSeeAll}>See all</button>}
      </div>

      {loading ? <SkeletonGrid n={4} /> :
        projects.length === 0 ? <EmptyState title='No projects yet' body='Create your first project and turn a long video into shorts.' action='Create a project' onAction={onNew} /> :
        <div className='grid'>{projects.map((p) => <ProjectCard key={p.id} p={p} onDelete={onDelete} onRetry={onRetry} onCancel={onCancel} />)}</div>}
    </>
  );
}

function LibraryTab({ projects, loading, onBack, onNew, onDelete, onDeleteFailed, onFreeSpace, storageUsage, storageBytes, storageLimitBytes, onRetry, onCancel, onCleanup }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('grid');
  const failed = projects.filter((p) => p.status === 'failed').length;
  const used = Number(storageBytes || 0);
  const limit = Number(storageLimitBytes || STORAGE_LIMIT_BYTES);
  const warn = used >= 900 * 1024 * 1024 || used > limit * 0.9;
  const filtered = projects.filter((p) => {
    const q = query.trim().toLowerCase();
    if (q) {
      const hay = `${p.video_title || ''} ${p.title || ''} ${p.channel || ''} ${p.source_type || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filter === 'active') return !['done', 'failed', 'fetched'].includes(p.status);
    if (filter === 'done') return p.status === 'done';
    if (filter === 'failed') return p.status === 'failed';
    if (filter === 'ready') return p.status === 'fetched';
    return true;
  });
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Library</div>
          <h1>Projects</h1>
          <p>All your projects, clips, and source videos in one place.</p>
        </div>
        <div className='page-header-actions'>
          <button className='btn small' onClick={onNew}>+ New</button>
        </div>
      </div>

      <StorageMeter usage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onCleanup={onCleanup} onFreeSpace={onFreeSpace} />
      {failed > 0 && <div className='card' style={{ marginBottom: 14, padding: 14 }}><button className='btn ghost small' onClick={onDeleteFailed}>Delete failed ({failed})</button></div>}

      <div className='toolbar'>
        <div className='search input-wrap'>
          <input placeholder='Search projects...' value={query} onChange={(e) => setQuery(e.target.value)} />
          {query ? <button type='button' className='clear-btn' onClick={() => setQuery('')}>×</button> : null}
        </div>
        <div className='filters'>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 'auto', minWidth: 150 }}>
            <option value='all'>All statuses</option>
            <option value='active'>In progress</option>
            <option value='ready'>Fetched</option>
            <option value='done'>Done</option>
            <option value='failed'>Failed</option>
          </select>
          <div className='seg' style={{ marginBottom: 0 }}>
            <button type='button' className={view === 'grid' ? 'active' : ''} onClick={() => setView('grid')}>Grid</button>
            <button type='button' className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>List</button>
          </div>
        </div>
      </div>

      {loading ? <SkeletonGrid n={6} /> :
        filtered.length === 0 ? <EmptyState title={projects.length ? 'No matching projects' : 'Your library is empty'} body={projects.length ? 'Try a different search or filter.' : 'Projects you create will show up here.'} action={projects.length ? null : 'Create a project'} onAction={projects.length ? null : onNew} /> :
        view === 'list' ? (
          <div className='card' style={{ padding: 0 }}>
            {filtered.map((p) => {
              const clips = p.clips || [];
              const ready = clips.filter((c) => c.status === 'ready').length;
              return (
                <div key={p.id} className='list-row' style={{ padding: '12px 14px' }}>
                  <div style={{ width: 72, minWidth: 72 }}><div className='thumb' style={{ borderRadius: 10 }}><Thumb src={projectThumb(p)} loading='lazy' /></div></div>
                  <div className='list-row-main'>
                    <Link href={'/project/' + p.id} style={{ textDecoration: 'none', color: 'inherit' }}>
                      <div className='list-row-title'>{p.video_title || p.title || 'Untitled project'}</div>
                    </Link>
                    <div className='list-row-sub'>{fmtStatus(p.status)} · {ready}/{clips.length || 0} clips · {fmtDate(p.created_at)}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {p.status === 'failed' && onRetry && <button className='btn ghost small' onClick={() => onRetry(p)}>Retry</button>}
                    {onDelete && <button className='btn ghost small' onClick={() => onDelete(p)}>Delete</button>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className='grid'>{filtered.map((p) => <ProjectCard key={p.id} p={p} onDelete={onDelete} onRetry={onRetry} onCancel={onCancel} />)}</div>
        )}
    </>
  );
}

function ProcessingPage({ projects, loading, onBack }) {
  const active = projects.filter((p) => !['done', 'failed', 'fetched'].includes(p.status));
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Processing</div>
          <h1>Live progress</h1>
          <p>Track real project stages and jump back into a job when it finishes.</p>
        </div>
      </div>
      {loading ? <SkeletonGrid n={2} /> : active.length === 0 ? <EmptyState icon='◔' title='Nothing processing right now' body='When you start a project, real progress and stages will appear here.' /> : (
        <div className='stack'>
          {active.map((p) => {
            const job = [...(p.jobs || [])].sort((a,b)=> (a.created_at < b.created_at ? 1 : -1))[0];
            const prog = job ? (job.progress || 0) : 0;
            const stage = job?.stage || p.status || 'queued';
            return (
              <div key={p.id} className='card' style={{ marginBottom: 0 }}>
                <div className='row' style={{ alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 16 }}>{p.video_title || p.title || 'Untitled project'}</div>
                    <div className='muted' style={{ marginTop: 4 }}>Stage: {fmtStatus(stage)}</div>
                  </div>
                  <span className={'badge ' + (p.status || '')}>{fmtStatus(p.status)}</span>
                </div>
                <div className='bar' style={{ marginTop: 14 }}><div style={{ width: prog + '%' }} /></div>
                <div className='row' style={{ marginTop: 6 }}>
                  <span className='tiny'>{prog}% complete</span>
                  <Link href={'/project/' + p.id} className='btn ghost small' style={{ textDecoration: 'none' }}>Open project</Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function TemplatesPage({ onUse, onBack }) {
  const items = [
    ['Viral Shorts', 'Find punchy moments and render vertical clips with captions.'],
    ['Podcast Highlights', 'Pull quotable moments from long conversations.'],
    ['Story Video', 'Turn an idea into a narrated, captioned story.'],
    ['Captioned Clip', 'Single clip with strong subtitle styling.'],
    ['Talking Head Reframe', 'Face-aware crop for vertical platforms.'],
    ['B-roll + Captions', 'Simple cut with readable captions.'],
  ];
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Templates</div>
          <h1>Start from a template</h1>
          <p>Templates pre-select a workflow. You can still adjust every setting in Create.</p>
        </div>
      </div>
      <div className='grid-3'>
        {items.map(([title, desc]) => (
          <div key={title} className='card' style={{ marginBottom: 0 }}>
            <div className='stat-icon'>✦</div>
            <div style={{ fontWeight: 800, fontSize: 16 }}>{title}</div>
            <p className='muted' style={{ marginTop: 8, marginBottom: 14, lineHeight: 1.55 }}>{desc}</p>
            <button className='btn secondary small' onClick={() => onUse(title)}>Use template</button>
          </div>
        ))}
      </div>
    </>
  );
}

function AnalyticsPage({ projects, loading, onBack }) {
  const done = projects.filter((p) => p.status === 'done').length;
  const failed = projects.filter((p) => p.status === 'failed').length;
  const clips = projects.reduce((n, p) => n + (p.clips || []).filter((c) => c.status === 'ready').length, 0);
  const avgScore = (() => {
    const scores = [];
    for (const p of projects) for (const c of (p.clips || [])) if (c.status === 'ready' && c.score != null) scores.push(Number(c.score) || 0);
    if (!scores.length) return 0;
    return Math.round(scores.reduce((a,b)=>a+b,0) / scores.length);
  })();
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Analytics</div>
          <h1>Performance overview</h1>
          <p>Real project stats from your workspace. External platform analytics are not connected.</p>
        </div>
        <DemoTag />
      </div>
      <div className='grid-4' style={{ marginBottom: 16 }}>
        <StatCard icon='▦' label='Total projects' value={loading ? '—' : projects.length} meta='All time' />
        <StatCard icon='✓' label='Completed' value={loading ? '—' : done} meta={`${failed} failed`} />
        <StatCard icon='✂' label='Clips ready' value={loading ? '—' : clips} meta='Rendered outputs' />
        <StatCard icon='★' label='Avg clip score' value={loading ? '—' : (avgScore || '—')} meta='From AI scoring' />
      </div>
      <div className='card'>
        <div className='section-head'>
          <div>
            <h2 className='section-title'>Project outcomes</h2>
            <div className='muted'>Based on real project statuses in your account.</div>
          </div>
        </div>
        {loading ? <div className='muted'>Loading...</div> : (
          <div className='stack'>
            {[['Done', done, 'var(--ok)'], ['In progress', projects.filter(p => !['done','failed','fetched'].includes(p.status)).length, 'var(--accent)'], ['Fetched / ready to generate', projects.filter(p=>p.status==='fetched').length, 'var(--accent)'], ['Failed', failed, 'var(--danger)']].map(([label, val, color]) => {
              const pct = projects.length ? Math.round((val / projects.length) * 100) : 0;
              return (
                <div key={label}>
                  <div className='sbar-label'><span>{label}</span><span>{val}</span></div>
                  <div className='sbar-track'><div className='sbar-fill' style={{ width: pct + '%', background: color }} /></div>
                </div>
              );
            })}
          </div>
        )}
        <p className='tiny' style={{ marginTop: 14, marginBottom: 0 }}>Views, watch time, and social performance are marked as demo until platform integrations exist.</p>
      </div>
    </>
  );
}

function NotificationsPage({ projects, loading, onBack }) {
  const items = [];
  for (const p of projects.slice(0, 20)) {
    const name = p.video_title || p.title || 'Untitled project';
    if (p.status === 'failed') items.push({ id: p.id + '-f', tone: 'err', title: 'Project failed', body: name + ' needs attention.', when: p.updated_at || p.created_at, href: '/project/' + p.id });
    else if (p.status === 'done') items.push({ id: p.id + '-d', tone: 'ok', title: 'Project completed', body: name + ' is ready to review.', when: p.updated_at || p.created_at, href: '/project/' + p.id });
    else if (p.status === 'fetched') items.push({ id: p.id + '-r', tone: 'run', title: 'Source ready', body: name + ' is fetched and ready to generate.', when: p.updated_at || p.created_at, href: '/project/' + p.id });
    else items.push({ id: p.id + '-p', tone: 'run', title: 'Processing update', body: name + ' is ' + fmtStatus(p.status) + '.', when: p.updated_at || p.created_at, href: '/project/' + p.id });
  }
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Notifications</div>
          <h1>Updates</h1>
          <p>Real project status updates from your account.</p>
        </div>
      </div>
      <div className='card'>
        {loading ? <div className='muted'>Loading...</div> : items.length === 0 ? <EmptyState icon='◌' title='No notifications yet' body='Project updates will appear here as you create and process videos.' /> : (
          <div className='timeline'>
            {items.map((n, i) => (
              <div key={n.id} className='tl-item'>
                <div className={'tl-dot ' + (n.tone || '')} />
                {i < items.length - 1 ? <div className='tl-line' /> : null}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className='row' style={{ alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>{n.title}</div>
                      <div className='muted' style={{ marginTop: 3 }}>{n.body}</div>
                    </div>
                    <div className='tiny' style={{ flexShrink: 0 }}>{fmtDate(n.when)}</div>
                  </div>
                  <div style={{ marginTop: 8 }}><Link href={n.href} className='link-muted'>Open project →</Link></div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function PlansPage({ onBack }) {
  const plans = [
    { name: 'Free', price: '$0', note: 'For trying ClipFlix', features: ['Real project creation', 'Existing AI pipeline', 'Local theme/settings', 'Community support'], cta: 'Current plan', primary: false },
    { name: 'Pro', price: '$—', note: 'Demo pricing', features: ['More generation capacity', 'Priority processing', 'Advanced exports', 'Team features (coming soon)'], cta: 'Coming soon', primary: true },
    { name: 'Studio', price: '$—', note: 'Demo pricing', features: ['Highest limits', 'Workspace controls', 'API access (coming soon)', 'Dedicated support (coming soon)'], cta: 'Coming soon', primary: false },
  ];
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Plans</div>
          <h1>Simple plans</h1>
          <p>Billing is not connected. These plans are shown as a demo and no payments are processed.</p>
        </div>
        <DemoTag />
      </div>
      <div className='grid-3'>
        {plans.map((plan) => (
          <div key={plan.name} className='card' style={{ marginBottom: 0, borderColor: plan.primary ? 'color-mix(in srgb, var(--accent) 40%, #2a2a38)' : undefined, boxShadow: plan.primary ? '0 0 0 1px var(--accent-glow2), var(--shadow-soft)' : undefined }}>
            {plan.primary ? <div className='tiny' style={{ color: 'var(--accent2)', fontWeight: 800, marginBottom: 8 }}>RECOMMENDED</div> : null}
            <div style={{ fontWeight: 850, fontSize: 22 }}>{plan.name}</div>
            <div style={{ fontSize: 32, fontWeight: 900, marginTop: 8, letterSpacing: '-.5px' }}>{plan.price}<span className='muted' style={{ fontSize: 14, fontWeight: 600 }}>{plan.price === '$0' ? ' / forever' : ' / month'}</span></div>
            <p className='muted' style={{ marginTop: 8 }}>{plan.note}</p>
            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {plan.features.map((f) => <div key={f} className='tiny' style={{ color: '#d8d8e2' }}>✓ {f}</div>)}
            </div>
            <button className={'btn block ' + (plan.primary ? '' : 'ghost')} style={{ marginTop: 18 }} disabled={plan.cta !== 'Current plan'}>{plan.cta}</button>
          </div>
        ))}
      </div>
    </>
  );
}

function fmtRenderSeconds(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}m ${r}s` : `${m}m`;
}

function VoiceTestCard() {
  const [voices, setVoices] = useState([]);
  const [voiceId, setVoiceId] = useState('21m00Tcm4TlvDq8ikWAM');
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [voicesError, setVoicesError] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState({ status: 'idle', message: '', env: '' });
  const [credit, setCredit] = useState(null);
  const [creditLoading, setCreditLoading] = useState(false);
  const audioRef = useRef(null);

  async function loadCredit() {
    setCreditLoading(true);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) { setCredit({available: false, error: 'Not signed in.'}); return; }
      const r = await fetch('/api/voices/credits', {headers: {Authorization: 'Bearer ' + token}});
      const j = await r.json().catch(() => ({}));
      setCredit(j && typeof j === 'object' ? j : {available: false, error: 'Could not read credits.'});
    } catch (e) {
      setCredit({available: false, error: String(e?.message || e)});
    } finally {
      setCreditLoading(false);
    }
  }

  async function loadVoices() {
    setLoadingVoices(true); setVoicesError('');
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) { setVoicesError('Not signed in.'); return; }
      const res = await fetch('/api/voices', { headers: { Authorization: 'Bearer ' + token } });
      const j = await res.json().catch(() => ({}));
      const list = Array.isArray(j?.voices) ? j.voices : [];
      setVoices(list);
      if (j?.error) setVoicesError(String(j.error));
      if (!voiceId && list[0]?.id) setVoiceId(list[0].id);
    } catch (e) {
      setVoicesError(String(e?.message || e));
    } finally {
      setLoadingVoices(false);
    }
  }

  useEffect(() => { loadVoices(); loadCredit(); }, []);

  async function testVoice() {
    setTesting(true);
    setResult({ status: 'running', message: 'Checking ElevenLabs key and generating "Hello"...', env: '' });
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) { setResult({ status: 'error', message: 'Not signed in.', env: '' }); return; }
      const v = voices.find((x) => x.id === voiceId);
      const res = await fetch('/api/voices/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ voiceId, voiceName: v?.name || '', gender: v?.gender || '' }),
      });
      const ct = String(res.headers.get('content-type') || '');
      const env = res.headers.get('x-vercel-env') || '';
      if (res.ok && ct.includes('audio')) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        if (audioRef.current) { audioRef.current.src = url; await audioRef.current.play().catch(() => {}); }
        else { new Audio(url).play().catch(() => {}); }
        setResult({ status: 'ok', message: `Voice test OK${v?.name ? ` (${v.name})` : ''}.`, env });
      } else {
        const j = await res.json().catch(() => ({}));
        setResult({ status: 'error', message: String(j?.error || `Voice test failed (HTTP ${res.status})`), env: j?.vercelEnv || env });
      }
    } catch (e) {
      setResult({ status: 'error', message: String(e?.message || e), env: '' });
    } finally {
      setTesting(false);
    }
  }

  const selected = voices.find((v) => v.id === voiceId);
  return (
    <div className='card' style={{ marginBottom: 0 }}>
      <h2 className='section-title'>Voice (ElevenLabs)</h2>
      <p className='muted' style={{ marginTop: 0 }}>Test your ElevenLabs key and hear the selected voice. This makes a real "Hello" request.</p>
      <div className='voice-credit-card' style={{marginBottom: 10}}>
        <div className='voice-credit-head'>
          <b>ElevenLabs credits</b>
          <button type='button' className='btn ghost small' onClick={loadCredit} disabled={creditLoading}>{creditLoading ? 'Checking…' : 'Refresh'}</button>
        </div>
        {credit ? (credit.available === false
          ? <div className='tiny'>{credit.error || 'Could not check ElevenLabs credits.'}</div>
          : <div className='tiny'>
              {Math.max(0, Number(credit.remaining) || 0).toLocaleString()} of {Number(credit.limit || 0).toLocaleString()} characters left
              {credit.resetAt ? ` · resets ${new Date(credit.resetAt).toLocaleDateString()}` : ''}
              {credit.tier ? ` · ${credit.tier} plan` : ''}
            </div>)
          : <div className='tiny'>{creditLoading ? 'Checking your ElevenLabs plan…' : 'Credits not checked yet.'}</div>}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select className='input' value={voiceId} onChange={(e) => setVoiceId(e.target.value)} style={{ minWidth: 220, flex: 1 }}>
          {(voices.length ? voices : [{ id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' }]).map((v) => (
            <option key={v.id} value={v.id}>{v.name || v.id}{v.gender ? ` (${v.gender})` : ''}</option>
          ))}
        </select>
        <button type='button' className='btn-secondary' onClick={loadVoices} disabled={loadingVoices}>{loadingVoices ? 'Loading…' : 'Reload voices'}</button>
        <button type='button' className='btn-primary' onClick={testVoice} disabled={testing}>{testing ? 'Testing…' : 'Test voice'}</button>
      </div>
      {voicesError ? <div className='tiny' style={{ marginTop: 8, color: '#fbbf24' }}>Voice list: {voicesError}</div> : null}
      {result.message ? (
        <div style={{ marginTop: 10, padding: 12, borderRadius: 10, border: '1px solid var(--line)', background: '#101017', color: result.status === 'error' ? '#fca5a5' : (result.status === 'ok' ? '#86efac' : 'var(--muted)') }}>
          <div>{result.message}</div>
          {result.env ? <div className='tiny' style={{ marginTop: 6, color: 'var(--muted)' }}>Vercel environment: {result.env}</div> : null}
        </div>
      ) : null}
      <audio ref={audioRef} controls style={{ marginTop: 10, width: '100%', display: result.status === 'ok' ? 'block' : 'none' }} />
      <div className='tiny' style={{ marginTop: 8, color: 'var(--muted)' }}>Selected: {selected?.name || voiceId}</div>
    </div>
  );
}

function AccountTab({ projects, storageUsage, storageBytes, storageLimitBytes, onFreeSpace, onCleanup, onBack, onSignOut }) {
  const [email, setEmail] = useState('');
  const [theme, setTheme] = useState(DEFAULT_THEME);
  const [health, setHealth] = useState(null);
  const [remotionTest, setRemotionTest] = useState({ status: 'idle', message: '' });
  const [threeDTest, setThreeDTest] = useState({ status: 'idle' });
  const [fastWorker, setFastWorker] = useState({ status: 'idle', message: '', snapshotId: '', version: '' });
  const [ghTest, setGhTest] = useState({ status: 'idle', message: '', runUrl: '', missingSecrets: [], result: '', vcpus: '', supabaseMs: '', tools: {} });
  const ghPollRef = useRef(null);
  useEffect(() => () => { if (ghPollRef.current) clearInterval(ghPollRef.current); }, []);
  const runGithubWorkerTest = async () => {
    setGhTest({ status: 'running', message: 'Dispatching a test run…', runUrl: '', missingSecrets: [], result: '', vcpus: '', supabaseMs: '', tools: {} });
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) throw new Error('Not signed in.');
      const res = await fetch('/api/worker/test', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      setGhTest({ status: 'running', message: j.message || 'Test run dispatched. Waiting for the runner…', runUrl: j.runUrl || '', missingSecrets: [], result: '', vcpus: '', supabaseMs: '', tools: {} });
      if (ghPollRef.current) clearInterval(ghPollRef.current);
      if (!j.runId) return;
      ghPollRef.current = setInterval(async () => {
        try {
          const r = await fetch('/api/worker/test?runId=' + encodeURIComponent(j.runId), { headers: { Authorization: 'Bearer ' + token } });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) return;
          const done = String(d.run?.status || '') === 'completed';
          const passed = /^PASS/i.test(String(d.result || ''));
          setGhTest({
            status: done ? (passed ? 'ok' : 'error') : 'running',
            message: done ? (d.result || ('Run finished: ' + (d.run?.conclusion || ''))) : ('Run ' + (d.run?.status || 'queued') + '…'),
            runUrl: d.run?.url || j.runUrl || '',
            missingSecrets: d.missingSecrets || [],
            result: d.result || '',
            vcpus: d.vcpus || '',
            supabaseMs: d.supabaseMs || '',
            tools: d.tools || {},
          });
          if (done && ghPollRef.current) { clearInterval(ghPollRef.current); ghPollRef.current = null; }
        } catch { /* keep polling */ }
      }, 15000);
    } catch (e) {
      setGhTest({ status: 'error', message: (e && e.message) || String(e), runUrl: '', missingSecrets: [], result: '', vcpus: '', supabaseMs: '', tools: {} });
    }
  };
  const prepareFastWorker = async () => {
    setFastWorker({ status: 'running', message: 'Building the worker snapshot. This can take a few minutes…', snapshotId: '', version: '' });
    try {
      const r = await authedPost('/api/snapshot/prepare', {});
      setFastWorker({ status: 'ok', message: 'Snapshot ready. Set these in Vercel, then redeploy.', snapshotId: r.snapshotId || '', version: r.version || '' });
    } catch (e) {
      setFastWorker({ status: 'error', message: (e && e.message) || String(e), snapshotId: '', version: '' });
    }
  };
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('clipflix:animation3d');
      if (raw) setThreeDTest(JSON.parse(raw));
    } catch {}
  }, []);
  const [overlayDefaults, setOverlayDefaults] = useState({ '9:16': { captionY: 58, anchor: 'video' }, '1:1': { captionY: 70, anchor: 'video' }, '4:5': { captionY: 68, anchor: 'video' }, '16:9': { captionY: 72, anchor: 'video' }, title: { duration: 'full', position: 'top', style: 'pill' } });
  const [overlaySaving, setOverlaySaving] = useState(false);
  const [overlayMsg, setOverlayMsg] = useState('');
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data?.user?.email || ''));
    setTheme(getStoredTheme());
    fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth(null));
    (async () => {
      try {
        const { data: ud } = await supabase.auth.getUser();
        const uid = ud?.user?.id;
        if (!uid) return;
        const { data } = await supabase.from('settings').select('overlay_defaults').eq('user_id', uid).maybeSingle();
        if (data && data.overlay_defaults && typeof data.overlay_defaults === 'object') {
          setOverlayDefaults((prev) => ({ ...prev, ...data.overlay_defaults,
            '9:16': { ...prev['9:16'], ...(data.overlay_defaults['9:16'] || {}) },
            '1:1': { ...prev['1:1'], ...(data.overlay_defaults['1:1'] || {}) },
            '4:5': { ...prev['4:5'], ...(data.overlay_defaults['4:5'] || {}) },
            '16:9': { ...prev['16:9'], ...(data.overlay_defaults['16:9'] || {}) },
            title: { ...prev.title, ...(data.overlay_defaults.title || {}) },
          }));
        }
      } catch {}
    })();
  }, []);

  async function saveOverlayDefaults(next) {
    setOverlayDefaults(next);
    setOverlaySaving(true);
    setOverlayMsg('');
    try {
      const { data: ud } = await supabase.auth.getUser();
      const uid = ud?.user?.id;
      if (!uid) throw new Error('Not signed in');
      const { error } = await supabase.from('settings').upsert({ user_id: uid, overlay_defaults: next }, { onConflict: 'user_id' });
      if (error) throw error;
      setOverlayMsg('Saved.');
    } catch (e) {
      setOverlayMsg('Save failed: ' + (e?.message || String(e)));
    } finally {
      setOverlaySaving(false);
      setTimeout(() => setOverlayMsg(''), 2500);
    }
  }

  async function runRemotionTest() {
    setRemotionTest({ status: 'running', message: 'Testing animated engine… this can take a minute.' });
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) { setRemotionTest({ status: 'error', message: 'Not signed in.' }); return; }
      const res = await fetch('/api/remotion/self-test', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) {
        setRemotionTest({ status: 'ok', message: 'Animated engine: working' });
      } else {
        const reason = j.error || j.message || ('HTTP ' + res.status);
        setRemotionTest({ status: 'error', message: 'Animated engine: ' + String(reason) });
      }
    } catch (e) {
      setRemotionTest({ status: 'error', message: 'Animated engine: ' + String(e?.message || e) });
    }
  }

  async function run3DTest() {
    setThreeDTest({ status: 'running', message: 'Running the 3D benchmark…' });
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) { setThreeDTest({ status: 'error', message: 'Not signed in.' }); return; }
      const res = await fetch('/api/animation/3d-test', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      const j = await res.json().catch(() => ({}));
      const result = { ...j, status: j.ok ? 'ok' : 'unavailable', at: Date.now() };
      setThreeDTest(result);
      try { window.localStorage.setItem('clipflix:animation3d', JSON.stringify(result)); } catch {}
    } catch (e) {
      setThreeDTest({ status: 'error', message: String(e?.message || e) });
    }
  }

  function pickTheme(id) {
    const next = applyTheme(id);
    setTheme(next);
    try { window.localStorage.setItem(THEME_KEY, next); } catch {}
  }
  const totalProjects = projects.length;
  const totalClips = projects.reduce((n, p) => n + (p.clips || []).filter((c) => c.status === 'ready').length, 0);
  const done = projects.filter((p) => p.status === 'done').length;
  const failed = projects.filter((p) => p.status === 'failed').length;
  const nowMonth = new Date();
  const monthStartMs = new Date(Date.UTC(nowMonth.getUTCFullYear(), nowMonth.getUTCMonth(), 1)).getTime();
  let remotionSecondsMonth = 0;
  let remotionJobsMonth = 0;
  for (const p of projects) {
    for (const j of (p.jobs || [])) {
      if (new Date(j?.created_at || 0).getTime() < monthStartMs) continue;
      const sec = Number(j?.timings?.remotionSeconds) || 0;
      if (sec > 0) { remotionSecondsMonth += sec; remotionJobsMonth += 1; }
    }
  }
  return (
    <>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='page-header'>
        <div>
          <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Account & Settings</div>
          <h1>Your account</h1>
          <p>Manage your profile, preferences, theme, and connected keys.</p>
        </div>
      </div>

      <div className='grid-2'>
        <div className='card' style={{ marginBottom: 0 }}>
          <h2 className='section-title'>Profile</h2>
          <div style={{ marginTop: 10, padding: 14, background: '#101017', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny' style={{ marginBottom: 4 }}>Email</div>
            <div style={{ fontSize: 15, fontWeight: 700, wordBreak: 'break-word' }}>{email || '—'}</div>
          </div>
          <div style={{ marginTop: 10, padding: 14, background: '#101017', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny' style={{ marginBottom: 4 }}>Password</div>
            <div className='muted'>Managed by Supabase Auth. Use the sign-in flow to reset.</div>
          </div>
        </div>

        <div className='card' style={{ marginBottom: 0 }}>
          <h2 className='section-title'>Preferences</h2>
          <p className='muted' style={{ marginTop: 0 }}>Theme is saved on this device.</p>
          <div className='theme-grid'>
            {THEMES.map((t) => (
              <button key={t.id} type='button' className={'theme-card' + (theme === t.id ? ' active' : '')} onClick={() => pickTheme(t.id)} aria-pressed={theme === t.id}>
                <span className='theme-dot' style={{ background: t.accent }} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className='grid-2' style={{ marginTop: 14 }}>
        <div className='card' style={{ marginBottom: 0 }}>
          <h2 className='section-title'>Usage</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
            {[['Projects', totalProjects], ['Clips ready', totalClips], ['Completed', done], ['Storage used', fmtBytes(storageBytes) || '0 MB']].map(([label, val]) => (
              <div key={label} style={{ padding: 14, background: '#101017', border: '1px solid var(--line)', borderRadius: 12 }}>
                <div className='tiny'>{label}</div>
                <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{val}</div>
              </div>
            ))}
          </div>
          {failed > 0 && <p className='warn' style={{ marginTop: 12, marginBottom: 0 }}>{failed} failed project{failed === 1 ? '' : 's'} — retry from Projects.</p>}
          <div style={{ marginTop: 10, padding: 14, background: '#101017', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny'>Remotion render time this month</div>
            <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{fmtRenderSeconds(remotionSecondsMonth)}</div>
            <div className='tiny' style={{ marginTop: 4 }}>{remotionJobsMonth} animated render job{remotionJobsMonth === 1 ? '' : 's'} · logged from sandbox render time in jobs.timings</div>
          </div>
        </div>

        <div className='card' style={{ marginBottom: 0 }}>
          <h2 className='section-title'>Connected keys / services</h2>
          <p className='muted' style={{ marginTop: 0 }}>Server-side status only (values are never shown).</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[['GROQ_API_KEY', health?.groq], ['OPENROUTER_API_KEY', health?.openrouter], ['ELEVENLABS_API_KEY', health?.elevenlabs], ['CLOUDFLARE (images)', health?.cloudflare]].map(([name, ok]) => (
              <div key={name} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 12px', background: '#101017', border: '1px solid #2a2a38', borderRadius: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word' }}>{name}</span>
                <span className='tiny' style={{ color: ok ? '#7ee2a0' : '#f6c36a', fontWeight: 700, flexShrink: 0 }}>{ok ? 'Configured' : 'Missing'}</span>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 14, padding: 14, background: '#101017', border: '1px solid #2a2a38', borderRadius: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 800 }}>Animated engine (Remotion)</div>
                <div className='tiny' style={{ marginTop: 4, color: remotionTest.status === 'ok' ? '#7ee2a0' : (remotionTest.status === 'error' ? '#f6c36a' : '#cfcfd8') }}>
                  {remotionTest.status === 'idle' ? 'Not tested yet.' : remotionTest.message}
                </div>
              </div>
              <button type='button' className='btn ghost sm' onClick={runRemotionTest} disabled={remotionTest.status === 'running'}>
                {remotionTest.status === 'running' ? 'Testing…' : 'Test now'}
              </button>
            </div>
          </div>
          <div style={{ marginTop: 14, padding: 14, background: '#101017', border: '1px solid #2a2a38', borderRadius: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 800 }}>3D animation beta</div>
                <div className='tiny' style={{ marginTop: 4, color: threeDTest.status === 'ok' ? '#7ee2a0' : (threeDTest.status === 'unavailable' || threeDTest.status === 'error' ? '#f6c36a' : '#cfcfd8') }}>
                  {threeDTest.status === 'idle' ? 'Not tested yet. 3D is hidden in Create until this passes.' : (threeDTest.reason || threeDTest.message || (threeDTest.ok ? `Benchmark OK · ${Number(threeDTest.fps || 0).toFixed(1)} fps · 60s estimate ${Math.round(Number(threeDTest.estimate60Seconds || 0))}s` : 'Unavailable.'))}
                </div>
                {threeDTest.status === 'ok' && <div className='tiny' style={{ marginTop: 4 }}>fps {Number(threeDTest.fps || 0).toFixed(1)} · frames {threeDTest.frames || 0} · render {Number(threeDTest.renderSeconds || 0).toFixed(1)}s · 60s estimate {Math.round(Number(threeDTest.estimate60Seconds || 0))}s (limit 900s)</div>}
              </div>
              <button type='button' className='btn ghost sm' onClick={run3DTest} disabled={threeDTest.status === 'running'}>
                {threeDTest.status === 'running' ? 'Testing…' : 'Test 3D'}
              </button>
            </div>
          </div>
          <div style={{ marginTop: 14, padding: 14, background: '#101017', border: '1px solid #2a2a38', borderRadius: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 800 }}>Fast worker snapshot</div>
                <div className='tiny' style={{ marginTop: 4, color: fastWorker.status === 'ok' ? '#7ee2a0' : (fastWorker.status === 'error' ? '#f6c36a' : '#cfcfd8') }}>
                  {fastWorker.status === 'idle' ? 'Install dependencies, fonts and the renderer once so new jobs start faster.' : fastWorker.message}
                </div>
                {fastWorker.snapshotId && <div className='tiny' style={{ marginTop: 6 }}>SANDBOX_SNAPSHOT_ID=<b>{fastWorker.snapshotId}</b><br />SANDBOX_SNAPSHOT_VERSION=<b>{fastWorker.version}</b></div>}
              </div>
              <button type='button' className='btn ghost sm' onClick={prepareFastWorker} disabled={fastWorker.status === 'running'}>
                {fastWorker.status === 'running' ? 'Preparing…' : 'Prepare fast worker'}
              </button>
            </div>
          </div>
          <div style={{ marginTop: 14, padding: 14, background: '#101017', border: '1px solid #2a2a38', borderRadius: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 800 }}>GitHub worker</div>
                <div className='tiny' style={{ marginTop: 4, color: ghTest.status === 'ok' ? '#7ee2a0' : (ghTest.status === 'error' ? '#f6c36a' : '#cfcfd8'), wordBreak: 'break-word' }}>
                  {ghTest.status === 'idle' ? 'Checks secret names (never values), Python, Node, FFmpeg, Chrome and Supabase writes on the runner.' : ghTest.message}
                </div>
                {(ghTest.vcpus || ghTest.supabaseMs) && <div className='tiny' style={{ marginTop: 4 }}>vCPUs: {ghTest.vcpus || '?'} · Supabase write: {ghTest.supabaseMs ? ghTest.supabaseMs + ' ms' : 'n/a'}{Object.keys(ghTest.tools || {}).length ? ' · ' + Object.entries(ghTest.tools).map(([k, v]) => k + '=' + v).join(' ') : ''}</div>}
                {ghTest.missingSecrets?.length > 0 && <div className='tiny' style={{ marginTop: 4, color: '#f6c36a' }}>Missing secrets: {ghTest.missingSecrets.join(', ')}</div>}
                {ghTest.runUrl && <div className='tiny' style={{ marginTop: 4 }}><a href={ghTest.runUrl} target='_blank' rel='noreferrer'>Open GitHub run</a></div>}
              </div>
              <button type='button' className='btn ghost sm' onClick={runGithubWorkerTest} disabled={ghTest.status === 'running'}>
                {ghTest.status === 'running' ? 'Testing…' : 'Test GitHub worker'}
              </button>
            </div>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <StorageMeter usage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onCleanup={onCleanup} onFreeSpace={onFreeSpace} />
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <VoiceTestCard />
      </div>

      <div className='card' style={{ marginTop: 14 }}>
        <h2 className='section-title'>Overlay defaults</h2>
        <p className='muted' style={{ marginTop: 0 }}>Default caption position and title style for new renders. You can still override per project / per clip.</p>
        <div className='field-grid' style={{ marginTop: 0 }}>
          <div>
            <label style={{ marginTop: 0 }}>Title duration</label>
            <select value={overlayDefaults?.title?.duration || 'full'} onChange={(e) => { const next = { ...overlayDefaults, title: { ...(overlayDefaults.title || {}), duration: e.target.value } }; saveOverlayDefaults(next); }}>
              <option value='full'>Whole video (default)</option>
              <option value='3s'>First 3 seconds</option>
              <option value='10s'>First 10 seconds</option>
            </select>
          </div>
          <div>
            <label style={{ marginTop: 0 }}>Title position</label>
            <select value={overlayDefaults?.title?.position || 'top'} onChange={(e) => { const next = { ...overlayDefaults, title: { ...(overlayDefaults.title || {}), position: e.target.value } }; saveOverlayDefaults(next); }}>
              <option value='top'>Top safe area</option>
              <option value='center'>Center</option>
              <option value='bottom'>Bottom</option>
            </select>
          </div>
          <div>
            <label style={{ marginTop: 0 }}>Title style</label>
            <select value={overlayDefaults?.title?.style || 'pill'} onChange={(e) => { const next = { ...overlayDefaults, title: { ...(overlayDefaults.title || {}), style: e.target.value } }; saveOverlayDefaults(next); }}>
              <option value='pill'>Pill</option>
              <option value='banner'>Banner</option>
              <option value='plain'>Plain bold</option>
            </select>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <div className='tiny' style={{ fontWeight: 800, marginBottom: 8 }}>Caption position per format (percent from top)</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {['9:16','1:1','4:5','16:9'].map((fmt) => {
              const cfg = overlayDefaults?.[fmt] || {};
              const y = Number(cfg.captionY ?? ({'9:16':58,'1:1':70,'4:5':68,'16:9':72}[fmt]));
              const anchor = cfg.anchor || 'video';
              const spec = fmt === '16:9' ? { w: 1920, h: 1080, ar: '16 / 9', label: '16:9 YouTube' } : fmt === '1:1' ? { w: 1080, h: 1080, ar: '1 / 1', label: '1:1 Square' } : fmt === '4:5' ? { w: 1080, h: 1350, ar: '4 / 5', label: '4:5' } : { w: 1080, h: 1920, ar: '9 / 16', label: '9:16 Vertical' };
              const previewW = fmt === '16:9' ? 220 : 120;
              const previewH = Math.round(previewW * spec.h / spec.w);
              const safeTop = fmt === '9:16' ? 10 : fmt === '4:5' ? 8 : fmt === '1:1' ? 8 : 6;
              const safeBottom = fmt === '9:16' ? 18 : fmt === '4:5' ? 14 : fmt === '1:1' ? 10 : 10;
              const capTop = Math.max(safeTop, Math.min(100 - safeBottom - 8, y));
              return (
                <div key={fmt} style={{ padding: 12, background: '#101017', border: '1px solid #2a2a38', borderRadius: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 8 }}>{spec.label}</div>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                    <div style={{ width: previewW, minWidth: previewW, height: previewH, border: '1px solid #444', borderRadius: 10, background: 'linear-gradient(180deg,#2a2a2f,#101013)', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', inset: 0, opacity: 0.25, background: 'radial-gradient(circle at 50% 35%, #666, transparent 55%)' }} />
                      {/* safe areas */}
                      <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: safeTop + '%', background: 'rgba(255,80,80,0.06)', borderBottom: '1px dashed rgba(255,120,120,0.25)' }} />
                      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: safeBottom + '%', background: 'rgba(255,80,80,0.06)', borderTop: '1px dashed rgba(255,120,120,0.25)' }} />
                      {/* title marker */}
                      <div style={{ position: 'absolute', left: '10%', right: '10%', top: (safeTop + 2) + '%', height: 10, borderRadius: 6, background: 'rgba(255,212,0,0.75)' }} />
                      {/* caption marker */}
                      <div style={{ position: 'absolute', left: '12%', right: '12%', top: capTop + '%', height: 14, borderRadius: 4, background: 'rgba(255,255,255,0.9)', boxShadow: '0 1px 4px rgba(0,0,0,.6)' }} />
                      <div style={{ position: 'absolute', left: '18%', right: '18%', top: `calc(${capTop}% + 16px)`, height: 8, borderRadius: 3, background: 'rgba(255,255,255,0.55)' }} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <label style={{ marginTop: 0 }}>Preset</label>
                      <select value={String(y)} onChange={(e) => { const nextY = Number(e.target.value); const next = { ...overlayDefaults, [fmt]: { ...(overlayDefaults[fmt] || {}), captionY: nextY } }; saveOverlayDefaults(next); }}>
                        <option value='12'>Top (12%)</option>
                        <option value='30'>Upper (30%)</option>
                        <option value='50'>Middle (50%)</option>
                        <option value='66'>Lower (66%)</option>
                        <option value='82'>Bottom (82%)</option>
                        {!([12,30,50,66,82].includes(y)) && <option value={String(y)}>Custom ({y}%)</option>}
                      </select>
                      <label>Position Y (%)</label>
                      <input type='number' min={5} max={95} value={y} onChange={(e) => { const nextY = Math.max(5, Math.min(95, Number(e.target.value) || 0)); const next = { ...overlayDefaults, [fmt]: { ...(overlayDefaults[fmt] || {}), captionY: nextY } }; setOverlayDefaults(next); }} onBlur={() => saveOverlayDefaults(overlayDefaults)} />
                      <label>Anchor</label>
                      <select value={anchor} onChange={(e) => { const next = { ...overlayDefaults, [fmt]: { ...(overlayDefaults[fmt] || {}), anchor: e.target.value } }; saveOverlayDefaults(next); }}>
                        <option value='video'>Anchor to video (recommended)</option>
                        <option value='canvas'>Anchor to canvas</option>
                      </select>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <p className='tiny' style={{ marginTop: 8, marginBottom: 0 }}>Preview shows title (yellow) and caption (white) placement. Captions avoid safe areas automatically.</p>
          {overlayMsg && <p className='tiny' style={{ marginTop: 8, marginBottom: 0, color: overlayMsg.startsWith('Save failed') ? '#f6c36a' : '#7ee2a0' }}>{overlaySaving ? 'Saving…' : overlayMsg}</p>}
        </div>
      </div>

      <div className='card' style={{ marginTop: 14 }}>
        <h2 className='section-title'>Session</h2>
        <p className='muted' style={{ marginTop: 0 }}>Sign out of ClipFlix on this device.</p>
        <button className='btn danger' onClick={onSignOut}>Sign out</button>
      </div>
    </>
  );
}
const QUALITY_OPTIONS = [['720', '720p'], ['1080', '1080p'], ['1440', '1440p'], ['2160', '4K']];
const CLIPS_OPTIONS = [[1, '1 clip'], [3, '3 clips'], [5, '5 clips'], [8, '8 clips'], [10, '10 clips']];
const CAPTION_SIZE_OPTIONS = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['xl', 'XL']];
const POST_LANG_OPTIONS = [['same', 'Same as video'], ['en', 'English']];
const LONG_MODE_OPTIONS = [['best_segment', 'Best segment (one continuous stretch)'], ['highlights_reel', 'Highlights reel (stitched moments)']];
const ONOFF_OPTIONS = [['on', 'On'], ['off', 'Off']];
const STORY_ANGLE_OPTIONS = [['60s_story', '60 second story'], ['5_facts', '5 facts'], ['cliffhanger', 'Cliffhanger version'], ['simple', 'Explain it simply'], ['custom', 'Custom instruction']];
const STORY_TONE_OPTIONS = [['cinematic', 'Cinematic'], ['emotional', 'Emotional'], ['funny', 'Funny'], ['documentary', 'Documentary']];
const STORY_LENGTH_OPTIONS = [['30', '30 seconds'], ['60', '60 seconds'], ['90', '90 seconds'], ['180', '180 seconds (3 min)']];
const IDEA_LENGTH_OPTIONS = [['short', 'Short'], ['long', 'Long']];
const IDEA_SHORT_OPTIONS = [['30', '30 seconds'], ['60', '60 seconds'], ['90', '90 seconds']];
const IDEA_LONG_OPTIONS = [['180', '3 minutes'], ['300', '5 minutes'], ['600', '10 minutes']];

function labelFor(options, value) {
  const hit = (options || []).find(([v]) => String(v) === String(value));
  return hit ? hit[1] : String(value ?? '');
}

function OptionRow({ label, value, onClick, disabled }) {
  return (
    <button type='button' className='option-row' onClick={onClick} disabled={disabled}>
      <span className='option-label'>{label}</span>
      <span className='option-value'>{value}<span className='option-chev' aria-hidden='true'>›</span></span>
    </button>
  );
}

function PickerSheet({ sheet, onClose }) {
  useBackLayer(!!sheet, () => { if (onClose) onClose(); });
  if (!sheet) return null;
  const { title, options, value, onSelect } = sheet;
  return (
    <div className='sheet-overlay' onClick={onClose}>
      <div className='sheet' onClick={(e) => e.stopPropagation()} role='dialog' aria-modal='true' aria-label={title}>
        <div className='sheet-head'>
          <button type='button' className='back-btn' style={{ marginTop: 0, marginBottom: 0 }} onClick={onClose}>← Back</button>
          <div className='sheet-title' style={{ flex: 1 }}>{title}</div>
          <button type='button' className='sheet-close' onClick={onClose} aria-label='Close'>×</button>
        </div>
        <div className='sheet-list'>
          {(options || []).map(([v, l]) => {
            const active = String(v) === String(value);
            return (
              <button key={String(v)} type='button' className={'sheet-option' + (active ? ' active' : '')} onClick={() => { onSelect(v); onClose(); }}>
                <span>{l}</span>
                {active ? <span className='sheet-check'>✓</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SourceFields({ source, setSource }) {
  const s = source || {};
  const upd = (patch) => setSource({ ...s, ...patch });
  const tab = s.tab || 'youtube';
  const [sheet, setSheet] = useState(null);
  return (
    <div>
      <div className='seg' style={{ marginBottom: 8 }}>
        <button type='button' className={tab === 'youtube' ? 'active' : ''} onClick={() => upd({ tab: 'youtube' })}>YouTube</button>
        <button type='button' className={tab === 'upload' ? 'active' : ''} onClick={() => upd({ tab: 'upload' })}>Upload</button>
        <button type='button' className={tab === 'link' ? 'active' : ''} onClick={() => upd({ tab: 'link' })}>Link</button>
      </div>
      {tab === 'youtube' && (
        <div>
          <label style={{ marginTop: 0 }}>YouTube link</label>
          <input placeholder='https://www.youtube.com/watch?v=...' value={s.yt || ''} onChange={(e) => upd({ yt: e.target.value })} inputMode='url' />
        </div>
      )}
      {tab === 'upload' && (
        <div>
          <label style={{ marginTop: 0 }}>Video file</label>
          <input type='file' accept='video/*,audio/*' onChange={(e) => upd({ file: e.target.files && e.target.files[0] ? e.target.files[0] : null })} />
          {s.file ? (
            <div className='file-meta'>
              <span className='file-meta-name'>{s.file.name}</span>
              <span className='file-meta-size'>{fmtBytes(s.file.size) || '0 KB'}</span>
            </div>
          ) : <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Choose a video or audio file to upload.</p>}
        </div>
      )}
      {tab === 'link' && (
        <div>
          <label style={{ marginTop: 0 }}>Direct video link</label>
          <input placeholder='https://... direct video URL' value={s.link || ''} onChange={(e) => upd({ link: e.target.value })} inputMode='url' />
        </div>
      )}
      <div className='option-list' style={{ marginTop: 10 }}>
        <OptionRow
          label='Quality'
          value={labelFor(QUALITY_OPTIONS, s.quality || '1080')}
          onClick={() => setSheet({ title: 'Quality', options: QUALITY_OPTIONS, value: s.quality || '1080', onSelect: (v) => upd({ quality: v }) })}
        />
      </div>
      <PickerSheet sheet={sheet} onClose={() => setSheet(null)} />
    </div>
  );
}

function ModeCard({ title, desc, children, onStart, busy, disabled, error }) {
  return (
    <div className='mode-card'>
      <div className='mode-title'>{title}</div>
      <div className='mode-desc'>{desc}</div>
      <div style={{ marginTop: 10 }}>{children}</div>
      {error && <p className='err' style={{ marginTop: 8, marginBottom: 0 }}>{error}</p>}
      <button className='btn block' style={{ marginTop: 12 }} onClick={onStart} disabled={busy || disabled}>{busy ? 'Starting...' : 'Start'}</button>
    </div>
  );
}

const LANG_OPTIONS = [['auto', 'Auto'], ['en', 'English'], ['ar', 'Arabic'], ['sw', 'Swahili'], ['fr', 'French'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['ru', 'Russian'], ['de', 'German'], ['id', 'Indonesian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese']];
const STYLE_OPTIONS = [['bold_cartoon', 'Bold cartoon'], ['anime', 'Anime'], ['comic', 'Comic book'], ['watercolor', 'Watercolor'], ['flat_vector', 'Flat vector'], ['custom', 'Custom']];
const CLIP_LEN_OPTIONS = [['15-30', '15-30 sec'], ['30-60', '30-60 sec'], ['60-90', '60-90 sec'], ['90-180', '90 sec–3 min']];
const FORMAT_OPTIONS = [['9:16', '9:16 Vertical'], ['16:9', '16:9 Landscape'], ['1:1', '1:1 Square'], ['4:5', '4:5 Portrait']];

function emptySource() {
  return { tab: 'youtube', yt: '', link: '', file: null, quality: '1080' };
}

async function resolveSourceInput(source) {
  const s = source || {};
  const tab = s.tab || 'youtube';
  const ytRe = /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i;
  if (tab === 'upload') {
    if (!s.file) throw new Error('Pick a video file first.');
    if (!s.file.size) throw new Error('This file is empty.');
    return { type: 'upload', url: null, file: s.file, title: s.file.name, quality: s.quality || '1080' };
  }
  if (tab === 'link') {
    const v = (s.link || '').trim();
    if (!/^https?:\/\//i.test(v)) throw new Error('Paste a valid video link.');
    return { type: ytRe.test(v) ? 'youtube' : 'url', url: v, title: v, quality: s.quality || '1080' };
  }
  const v = (s.yt || '').trim();
  if (!ytRe.test(v)) throw new Error('Paste a valid YouTube link (youtube.com or youtu.be).');
  return { type: 'youtube', url: v, title: v, quality: s.quality || '1080' };
}

async function createVideoProject({ source, clipLength, options, outputFormats, keepSource, existingProjectId, onUploadProgress }) {
  const r = await resolveSourceInput(source);
  let session = null;
  if (r.file) {
    const got = await supabase.auth.getSession();
    session = got.data?.session || null;
    if (!session) throw new Error('You are not signed in.');
  }
  let p = null;
  if (existingProjectId) {
    const { data: existing } = await supabase.from('projects').select('*').eq('id', existingProjectId).maybeSingle();
    p = existing || null;
  }
  if (!p) {
    const { data, error } = await supabase.from('projects').insert({
      source_type: r.type,
      source_url: r.url,
      title: r.title,
      clip_length: clipLength || '30-60',
      quality: String(r.quality || '1080'),
      options,
      output_formats: outputFormats || ['9:16'],
      source_size: r.file ? r.file.size : null,
      keep_source: keepSource !== false,
      status: 'queued',
    }).select().single();
    if (error) throw error;
    p = data;
  }

  if (r.file) {
    try {
      const up = await uploadSourceParts({
        client: supabase,
        session,
        projectId: p.id,
        file: r.file,
        onProgress: onUploadProgress,
      });
      const { error: upErr } = await supabase.from('projects').update({
        source_parts: up.parts,
        source_size: up.size,
        status: 'fetched',
        error: null,
      }).eq('id', p.id);
      if (upErr) throw upErr;
    } catch (e) {
      // Keep the same project so pressing Start again resumes and skips parts already uploaded.
      try { await supabase.from('projects').update({ status: 'failed', error: (e && e.message) || String(e) }).eq('id', p.id); } catch {}
      if (e && typeof e === 'object') e.projectId = p.id;
      throw e;
    }
  }

  const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id, type: 'fetch' }).select().single();
  if (e2) throw e2;
  await startJob(p.id, j.id, 'fetch');
  return p;
}

async function createIdeaProject({ title, options, outputFormats }) {
  const { data: p, error } = await supabase.from('projects').insert({
    source_type: 'idea',
    source_url: null,
    title: title || 'Story video',
    clip_length: '30-60',
    quality: '1080',
    options: { ...options, outputType: 'story' },
    output_formats: outputFormats || ['9:16'],
    status: 'fetched',
  }).select().single();
  if (error) throw error;
  const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id, type: 'story' }).select().single();
  if (e2) throw e2;
  await startJob(p.id, j.id, 'story_script');
  return p;
}

const STORY_CF_MODELS = ['cloudflare-flux-2-klein-4b', 'cloudflare-flux-1-schnell'];
const STORY_CF_MODEL = 'cloudflare-flux-2-klein-4b';
const STORY_NEURONS_PER_TILE = 26.05;
const STORY_IMAGE_DIMS = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [1024, 1024], '4:5': [864, 1080] };

function storyImageEstimate(format) {
  const [w, h] = STORY_IMAGE_DIMS[format] || STORY_IMAGE_DIMS['9:16'];
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  return { width: w, height: h, tiles, neurons: tiles * STORY_NEURONS_PER_TILE };
}

function storyEstimate(lengthSec, format = '9:16') {
  const sec = Math.max(0, Number(lengthSec) || 0);
  const chapters = sec >= 180 ? Math.max(2, Math.ceil(sec / 100)) : 1;
  const images = sec >= 180 ? chapters * 9 : Math.max(6, Math.round(sec / 8));
  const perImage = storyImageEstimate(format);
  const neurons = images * perImage.neurons;
  const voiceChars = Math.round(sec * 14);
  return { chapters, images, neurons: Math.round(neurons), voiceChars, perImage };
}

function VideoModeCard({ mode, toast, voices, voicesLoading, voicesError, onRetryVoices, onDone, selectedMode, onOpen, onBack }) {
  const [source, setSource] = useState(emptySource());
  const [clipLen, setClipLen] = useState('30-60');
  const [maxClips, setMaxClips] = useState(5);
  const [keepSource, setKeepSource] = useState(true);
  const [format, setFormat] = useState('9:16');
  const [captionSize, setCaptionSize] = useState('large');
  const [captionFont, setCaptionFont] = useState('anton');
  const [renderEngine, setRenderEngine] = useState('ffmpeg');
  const [renderTemplate, setRenderTemplate] = useState('clip_modern');
  const [renderCaptionPreset, setRenderCaptionPreset] = useState('pop');
  const [renderTheme, setRenderTheme] = useState('viral');
  const [copyLang, setCopyLang] = useState('same');
  const [longMode, setLongMode] = useState('best_segment');
  const [storyAngle, setStoryAngle] = useState('60s_story');
  const [storyAngleText, setStoryAngleText] = useState('');
  const [storyTone, setStoryTone] = useState('cinematic');
  const [storyLen, setStoryLen] = useState('60');
  const [language, setLanguage] = useState('auto');
  const [artStyle, setArtStyle] = useState('bold_cartoon');
  const [artStyleText, setArtStyleText] = useState('');
  const [storyFormat, setStoryFormat] = useState('9:16');
  const [storyCaptions, setStoryCaptions] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uploadProgress, setUploadProgress] = useState(null);
  const [sheet, setSheet] = useState(null);
  const pendingUploadRef = useRef(null);

  const needsRights = mode === 'story';
  const meta = {
    captions: { title: 'Clips + Captions', desc: 'Best moments from your video with burned-in captions.', icon: '💬' },
    post: { title: 'Clips + Post Text', desc: 'Clips with titles and post copy, no captions.', icon: '📝' },
    voiceover: { title: 'Clips + AI Voiceover', desc: 'Clips with an AI narrator voiceover.', icon: '🎙️' },
    long: { title: 'Long Video', desc: 'One 10–15 minute cut from your video.', icon: '🎬' },
    story: { title: 'Story Video', desc: 'Your video retold with AI pictures, voice and captions.', icon: '🖼️' },
  }[mode];

  async function start() {
    setBusy(true); setError(''); setUploadProgress(null);
    try {
      const storySec = Number(storyLen) || 60;
      const animatedAvailable = mode !== 'long' && mode !== 'voiceover' && (mode !== 'story' || storySec <= 180);
      const effectiveEngine = (animatedAvailable && renderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
      const renderOpts = {
        renderEngine: effectiveEngine,
        renderTemplate: mode === 'story' ? 'story_animated' : renderTemplate,
        renderCaptionPreset,
        renderTheme,
        renderEmojis: 'on',
      };
      const base = {
        jumpCuts: false, hookOverlay: mode === 'post' ? false : true, smartReframe: true,
        captionStyle: 'bold', captionFont: normalizeCaptionFont(captionFont), language: 'auto', captionLanguage: 'original', copyLanguage: mode === 'post' ? copyLang : 'same',
        outputType: 'shorts', outputMode: 'single', captionSize,
        voiceover: { enabled: false, mode: 'auto', voiceId: '', voiceName: '', mix: 'duck', volume: 0.9, language: 'same', gender: 'all' },
        ...renderOpts,
      };
      let options = base;
      let outputFormats = [format];
      if (mode === 'captions') {
        options = { ...base, captions: true, outputType: 'shorts', maxClips: Number(maxClips), autoStartStage: 'generate' };
      } else if (mode === 'post') {
        options = { ...base, captions: false, outputType: 'shorts', maxClips: Number(maxClips), copyLanguage: copyLang, autoStartStage: 'generate' };
      } else if (mode === 'voiceover') {
        options = {
          ...base, captions: true, outputType: 'shorts', maxClips: Number(maxClips),
          voiceover: { enabled: !!voiceEnabled, mode: 'auto', voiceId: '', voiceName: '', mix: 'duck', volume: 0.9, language: 'same', gender: 'all' },
          autoStartStage: 'generate',
        };
      } else if (mode === 'long') {
        options = { ...base, captions: true, hookOverlay: false, outputType: 'long_cut', longLength: '10-15', longMode, maxClips: 1, autoStartStage: 'generate' };
        outputFormats = ['16:9'];
      } else if (mode === 'story') {
        if (!rights) throw new Error('Please confirm you own this content or have the rights before generating.');
        const story = {
          angle: storyAngle, angleText: storyAngleText || '', tone: storyTone || 'cinematic', lengthSec: storySec,
          artStyle, artStyleText: artStyleText || '', format: storyFormat || '9:16',
          captions: !!storyCaptions, voiceEnabled: !!voiceEnabled, voiceMode: 'auto',
          voiceId: '', voiceGender: 'all', ideaText: '',
          captionSize: 'large', captionFont: normalizeCaptionFont(captionFont), language: language || 'auto', rightsOk: true,
          ...renderOpts,
        };
        options = {
          outputType: 'story', language: language || 'auto', captionSize: 'large', captionFont: normalizeCaptionFont(captionFont), captionStyle: 'bold', hookOverlay: false,
          voiceover: { enabled: !!voiceEnabled, mode: 'auto', voiceId: '', voiceName: '', mix: 'replace', volume: 1.0, language: 'same', gender: 'all' },
          story, autoStartStage: 'story_script',
          ...renderOpts,
        };
        outputFormats = [storyFormat || '9:16'];
      }
      const srcKey = (source.tab === 'upload' && source.file) ? `${source.file.name}:${source.file.size}:${source.file.lastModified}` : '';
      const pending = pendingUploadRef.current && pendingUploadRef.current.key === srcKey ? pendingUploadRef.current.id : null;
      const p = await createVideoProject({
        source,
        clipLength: clipLen,
        options,
        outputFormats,
        keepSource,
        existingProjectId: pending,
        onUploadProgress: (p) => setUploadProgress(p),
      });
      pendingUploadRef.current = null;
      toast('Project created. Starting automatically...', 'success');
      if (onDone) onDone(p);
      window.location.href = '/project/' + p.id;
    } catch (e) {
      const m = (e && e.message) || String(e);
      if (e && e.projectId && source.tab === 'upload' && source.file) {
        pendingUploadRef.current = { id: e.projectId, key: `${source.file.name}:${source.file.size}:${source.file.lastModified}` };
      }
      setError(friendlyErr(m));
    }
    setBusy(false);
  }

  if (selectedMode === null) {
    return (
      <button type='button' className={'mode-card mode-card-btn' + (selectedMode === mode ? ' selected' : '')} onClick={onOpen} aria-label={meta.title + ': ' + meta.desc}>
        <span className='mode-icon' aria-hidden='true'>{meta.icon}</span>
        <span className='mode-text'>
          <span className='mode-title'>{meta.title}</span>
          <span className='mode-desc'>{meta.desc}</span>
        </span>
        <span className='mode-chev' aria-hidden='true'>›</span>
      </button>
    );
  }
  if (selectedMode !== mode) return null;

  const clipLenSecMap = { '15-30': 22.5, '30-60': 45, '60-90': 75, '90-180': 135 };
  const storySec = Number(storyLen) || 60;
  const animatedAvailable = mode !== 'long' && mode !== 'voiceover' && (mode !== 'story' || storySec <= 180);
  const effectiveEngine = (animatedAvailable && renderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
  const engineFormat = mode === 'long' ? '16:9' : (mode === 'story' ? (storyFormat || '9:16') : format);
  const engineEstimate = mode === 'story'
    ? remotionEstimateText({ durationSeconds: storySec, clipCount: 1, formats: 1 })
    : remotionEstimateText({ durationSeconds: clipLenSecMap[clipLen] || 45, clipCount: Number(maxClips) || 5, formats: 1 });
  const engineDisabledReason = mode === 'long'
    ? 'Long cuts always use FFmpeg.'
    : mode === 'voiceover'
      ? 'Added voiceover is not available with Animated rendering; FFmpeg is used.'
      : (mode === 'story' && storySec > 180 ? 'Animated rendering is only available for stories up to 3 minutes.' : '');

  return (
    <div>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='card' style={{ padding: 16 }}>
        <h2 className='section-title' style={{ marginBottom: 4 }}>{meta.title}</h2>
        <p className='muted' style={{ marginTop: 0 }}>{meta.desc}</p>
        <SourceFields source={source} setSource={setSource} />

        <div className='option-list'>
          {(mode === 'captions' || mode === 'post' || mode === 'voiceover') && <>
            <OptionRow label='Clip length' value={labelFor(CLIP_LEN_OPTIONS, clipLen)} onClick={() => setSheet({ title: 'Clip length', options: CLIP_LEN_OPTIONS, value: clipLen, onSelect: setClipLen })} />
            <OptionRow label='Clips per video' value={labelFor(CLIPS_OPTIONS, maxClips)} onClick={() => setSheet({ title: 'Clips per video', options: CLIPS_OPTIONS, value: maxClips, onSelect: (v) => setMaxClips(Number(v)) })} />
            <OptionRow label='Format' value={labelFor(FORMAT_OPTIONS, format)} onClick={() => setSheet({ title: 'Format', options: FORMAT_OPTIONS, value: format, onSelect: setFormat })} />
            {mode === 'post' ? (
              <OptionRow label='Post text language' value={labelFor(POST_LANG_OPTIONS, copyLang)} onClick={() => setSheet({ title: 'Post text language', options: POST_LANG_OPTIONS, value: copyLang, onSelect: setCopyLang })} />
            ) : (<>
              <OptionRow label='Caption size' value={labelFor(CAPTION_SIZE_OPTIONS, captionSize)} onClick={() => setSheet({ title: 'Caption size', options: CAPTION_SIZE_OPTIONS, value: captionSize, onSelect: setCaptionSize })} />
              <OptionRow label='Font style' value={labelFor(CAPTION_FONT_OPTIONS, captionFont)} onClick={() => setSheet({ title: 'Font style', options: CAPTION_FONT_OPTIONS, value: captionFont, onSelect: setCaptionFont })} />
            </>)}
          </>}
          {mode === 'long' && <>
            <OptionRow label='Length' value='10–15 minutes (one 16:9 cut)' onClick={() => setSheet({ title: 'Length', options: [['10-15', '10–15 minutes (one 16:9 cut)']], value: '10-15', onSelect: () => {} })} />
            <OptionRow label='Cut style' value={labelFor(LONG_MODE_OPTIONS, longMode)} onClick={() => setSheet({ title: 'Cut style', options: LONG_MODE_OPTIONS, value: longMode, onSelect: setLongMode })} />
            <OptionRow label='Font style' value={labelFor(CAPTION_FONT_OPTIONS, captionFont)} onClick={() => setSheet({ title: 'Font style', options: CAPTION_FONT_OPTIONS, value: captionFont, onSelect: setCaptionFont })} />
          </>}
          {mode === 'story' && <>
            <OptionRow label='Story angle' value={labelFor(STORY_ANGLE_OPTIONS, storyAngle)} onClick={() => setSheet({ title: 'Story angle', options: STORY_ANGLE_OPTIONS, value: storyAngle, onSelect: setStoryAngle })} />
            {storyAngle === 'custom' && (
              <div>
                <label>Custom instruction</label>
                <input value={storyAngleText} onChange={(e) => setStoryAngleText(e.target.value)} placeholder='e.g. Make it dramatic and mysterious' />
              </div>
            )}
            <OptionRow label='Tone' value={labelFor(STORY_TONE_OPTIONS, storyTone)} onClick={() => setSheet({ title: 'Tone', options: STORY_TONE_OPTIONS, value: storyTone, onSelect: setStoryTone })} />
            <OptionRow label='Target length' value={labelFor(STORY_LENGTH_OPTIONS, storyLen)} onClick={() => setSheet({ title: 'Target length', options: STORY_LENGTH_OPTIONS, value: storyLen, onSelect: setStoryLen })} />
            <OptionRow label='Spoken language' value={labelFor(LANG_OPTIONS, language)} onClick={() => setSheet({ title: 'Spoken language', options: LANG_OPTIONS, value: language, onSelect: setLanguage })} />
            <OptionRow label='Art style' value={labelFor(STYLE_OPTIONS, artStyle)} onClick={() => setSheet({ title: 'Art style', options: STYLE_OPTIONS, value: artStyle, onSelect: setArtStyle })} />
            {artStyle === 'custom' && (
              <div>
                <label>Custom art style</label>
                <input value={artStyleText} onChange={(e) => setArtStyleText(e.target.value)} placeholder='e.g. cinematic 3D, pastel colors' />
              </div>
            )}
            <OptionRow label='Format' value={labelFor(FORMAT_OPTIONS, storyFormat)} onClick={() => setSheet({ title: 'Format', options: FORMAT_OPTIONS, value: storyFormat, onSelect: setStoryFormat })} />
            <OptionRow label='Captions' value={storyCaptions ? 'On' : 'Off'} onClick={() => setSheet({ title: 'Captions', options: [[true, 'On'], [false, 'Off']], value: storyCaptions, onSelect: (v) => setStoryCaptions(!!v) })} />
            {storyCaptions && <OptionRow label='Font style' value={labelFor(CAPTION_FONT_OPTIONS, captionFont)} onClick={() => setSheet({ title: 'Font style', options: CAPTION_FONT_OPTIONS, value: captionFont, onSelect: setCaptionFont })} />}
          </>}
          <OptionRow label='Keep source for re-runs' value={keepSource ? 'On' : 'Off'} onClick={() => setSheet({ title: 'Keep source for re-runs', options: [[true, 'On'], [false, 'Off']], value: keepSource, onSelect: (v) => setKeepSource(!!v) })} />
        </div>
        <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>{keepSource ? 'Stored source parts stay after generation so you can re-run with new options. Free space can remove them later.' : 'Stored source parts are deleted automatically after a successful generation.'}</p>

        <div className='toggle-row' style={{marginTop: 10}}>
          <div>
            <div className='tlabel'>Add voice now</div>
            <div className='tdesc'>Off by default. You can add voice later from the project page.</div>
          </div>
          <label className='switch'>
            <input type='checkbox' checked={!!voiceEnabled} onChange={(e) => setVoiceEnabled(e.target.checked)} />
            <span className='slider' />
          </label>
        </div>

        <RemotionOptions
          inputName={'video-mode-engine-' + mode}
          engine={renderEngine}
          setEngine={setRenderEngine}
          template={mode === 'story' ? 'story_animated' : renderTemplate}
          setTemplate={setRenderTemplate}
          captionPreset={renderCaptionPreset}
          setCaptionPreset={setRenderCaptionPreset}
          theme={renderTheme}
          setTheme={setRenderTheme}
          format={engineFormat}
          captionSize={captionSize}
          captionFont={captionFont}
          language={language}
          estimateText={engineEstimate}
          animatedAvailable={animatedAvailable}
          disabledReason={engineDisabledReason}
          showCaptionPreset={mode !== 'post'}
          showCaptions={mode !== 'post'}
          templateOptions={mode === 'story' ? [['story_animated', 'Story scenes + Ken Burns']] : undefined}
        />

        {effectiveEngine === 'ffmpeg' && mode !== 'post' && (mode !== 'story' || storyCaptions) && (
          <div style={{ marginTop: 12 }}>
            <CaptionFontPreviewBlock
              fontId={captionFont}
              size={captionSize}
              styleName='bold'
              format={mode === 'long' ? '16:9' : (mode === 'story' ? storyFormat : format)}
            />
          </div>
        )}
        {mode === 'post' && <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Captions are off. Clips include titles and post copy.</p>}
        {mode === 'long' && <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Source must be at least 10 minutes.</p>}
        {mode === 'story' && <>
          {!voiceEnabled && <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Captions only: no ElevenLabs characters are used.</p>}
          <div className='tiny' style={{ marginTop: 8 }}>Images: Cloudflare FLUX.2 Klein 4B at {storyImageEstimate(storyFormat).width}×{storyImageEstimate(storyFormat).height} ({storyFormat}) · ~{Math.round(storyImageEstimate(storyFormat).neurons)} neurons/image. Free tier ~10,000 neurons/day (~{Math.floor(10000 / storyImageEstimate(storyFormat).neurons)} images).</div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10, cursor: 'pointer' }}>
            <input type='checkbox' checked={rights} onChange={(e) => setRights(e.target.checked)} style={{ marginTop: 2 }} />
            <span className='tiny' style={{ color: '#ddd' }}>This is my own content or I have the rights to use it.</span>
          </label>
          <p className='tiny' style={{ marginTop: 6, marginBottom: 0, color: '#f6c36a' }}>Illustrated slideshow-style video with motion (not full animation). Add a new angle or real value to each remix.</p>
        </>}

        {uploadProgress && (
          <div style={{ marginTop: 10 }}>
            <div className='bar'><div style={{ width: (uploadProgress.percent ?? uploadProgress.partPercent ?? 0) + '%' }} /></div>
            <div className='muted' style={{ fontSize: 12, marginTop: 4 }}>
              Uploading {uploadProgress.parts} parts, 3 at a time ({uploadProgress.percent ?? uploadProgress.partPercent ?? 0}%)
              {uploadProgress.speedBps ? ` · ${fmtBytes(uploadProgress.speedBps)}/s` : ''}
              {uploadProgress.etaSeconds != null ? ` · about ${fmtEta(uploadProgress.etaSeconds)} left` : ''}
              {uploadProgress.resumed ? ' · resumed already-uploaded part' : ''}
            </div>
            {uploadProgress.slow && <div className='warn' style={{ fontSize: 12, marginTop: 4 }}>Your connection looks slow. Keep the app open; the upload resumes where it stopped if it drops.</div>}
          </div>
        )}
        {error && <p className='err' style={{ marginTop: 8, marginBottom: 0 }}>{error}</p>}
        <button className='btn block' style={{ marginTop: 12 }} onClick={start} disabled={busy || (needsRights && !rights)}>{busy ? (uploadProgress ? 'Uploading...' : 'Starting...') : 'Start'}</button>
      </div>
      <PickerSheet sheet={sheet} onClose={() => setSheet(null)} />
    </div>
  );
}

function IdeaVideoCard({ toast, usage, voices, voicesLoading, voicesError, onRetryVoices, onDone, selectedMode, onOpen, onBack }) {
  const [ideaText, setIdeaText] = useState('');
  const [title, setTitle] = useState('');
  const [lengthKind, setLengthKind] = useState('short');
  const [shortLen, setShortLen] = useState('60');
  const [longLen, setLongLen] = useState('180');
  const [format, setFormat] = useState('9:16');
  const [language, setLanguage] = useState('auto');
  const [tone, setTone] = useState('cinematic');
  const [artStyle, setArtStyle] = useState('bold_cartoon');
  const [artStyleText, setArtStyleText] = useState('');
  const [captions, setCaptions] = useState(true);
  const [captionFont, setCaptionFont] = useState('anton');
  const [renderEngine, setRenderEngine] = useState('ffmpeg');
  const [renderCaptionPreset, setRenderCaptionPreset] = useState('pop');
  const [renderTheme, setRenderTheme] = useState('viral');
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null);

  const lengthSec = Number(lengthKind === 'short' ? shortLen : longLen) || 60;
  const formatEst = storyImageEstimate(format);
  const est = storyEstimate(lengthSec, format);
  const cfRemainingImgs = Math.max(0, Math.floor((10000 - Number(usage?.cfToday || 0)) / formatEst.neurons));
  const voiceRemaining = Math.max(0, 10000 - Number(usage?.voiceMonth || 0));
  const isLong = lengthKind === 'long';
  const overImages = est.images > cfRemainingImgs;
  const overVoice = voiceEnabled && est.voiceChars > voiceRemaining;

  async function start() {
    setBusy(true); setError('');
    try {
      if (!ideaText.trim()) throw new Error('Type a topic or paste a script first.');
      const animatedAvailable = lengthSec <= 180;
      const effectiveEngine = (animatedAvailable && renderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
      const renderOpts = {
        renderEngine: effectiveEngine,
        renderTemplate: 'story_animated',
        renderCaptionPreset,
        renderTheme,
        renderEmojis: 'on',
      };
      const story = {
        angle: '60s_story', angleText: '', tone: tone || 'cinematic', lengthSec, artStyle, artStyleText: artStyleText || '',
        format: format || '9:16', captions: !!captions, voiceEnabled: !!voiceEnabled,
        voiceMode: 'auto', voiceId: '',
        voiceGender: 'all',
        ideaText: ideaText.trim(), captionSize: 'large', captionFont: normalizeCaptionFont(captionFont), language: language || 'auto',
        ...renderOpts,
      };
      const options = {
        ideaText: ideaText.trim(), outputType: 'story', language: language || 'auto', captionSize: 'large', captionFont: normalizeCaptionFont(captionFont),
        captionStyle: 'bold', hookOverlay: false,
        voiceover: { enabled: !!voiceEnabled, mode: 'auto', voiceId: '', voiceName: '', mix: 'replace', volume: 1.0, language: 'same', gender: 'all' },
        story,
        ...renderOpts,
      };
      const t = (title || '').trim() || ideaText.trim().slice(0, 80).replace(/\s+/g, ' ').trim() || 'Story video';
      const p = await createIdeaProject({ title: t, options, outputFormats: [format || '9:16'] });
      toast('Creating your story video...', 'success');
      if (onDone) onDone(p);
      window.location.href = '/project/' + p.id;
    } catch (e) {
      setError((e && e.message) || String(e));
    }
    setBusy(false);
  }

  if (selectedMode === null) {
    return (
      <button type='button' className={'mode-card mode-card-btn' + (selectedMode === 'idea' ? ' selected' : '')} onClick={onOpen} aria-label='Create My Own Video: A new video from your topic or script. No upload needed.'>
        <span className='mode-icon' aria-hidden='true'>✨</span>
        <span className='mode-text'>
          <span className='mode-title'>Create My Own Video</span>
          <span className='mode-desc'>A new video from your topic or script. No upload needed.</span>
        </span>
        <span className='mode-chev' aria-hidden='true'>›</span>
      </button>
    );
  }
  if (selectedMode !== 'idea') return null;

  const durationOptions = lengthKind === 'short' ? IDEA_SHORT_OPTIONS : IDEA_LONG_OPTIONS;
  const durationValue = lengthKind === 'short' ? shortLen : longLen;
  const animatedAvailable = lengthSec <= 180;
  const effectiveEngine = (animatedAvailable && renderEngine === 'remotion') ? 'remotion' : 'ffmpeg';
  const storyEstimateText = remotionEstimateText({ durationSeconds: lengthSec, clipCount: 1, formats: 1 });

  return (
    <div>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='card' style={{ padding: 16 }}>
        <h2 className='section-title' style={{ marginBottom: 4 }}>Create My Own Video</h2>
        <p className='muted' style={{ marginTop: 0 }}>A new video from your topic or script. No upload needed.</p>
        <label style={{ marginTop: 0 }}>Project title (optional)</label>
        <input placeholder='e.g. 5 facts about coffee' value={title} onChange={(e) => setTitle(e.target.value)} />
        <label>Topic or script</label>
        <textarea value={ideaText} onChange={(e) => setIdeaText(e.target.value)} placeholder='Type a topic or paste a full script...' rows={4} style={{ width: '100%', resize: 'vertical', minHeight: 96 }} />

        <div className='option-list'>
          <OptionRow label='Length' value={labelFor(IDEA_LENGTH_OPTIONS, lengthKind)} onClick={() => setSheet({ title: 'Length', options: IDEA_LENGTH_OPTIONS, value: lengthKind, onSelect: setLengthKind })} />
          <OptionRow label='Duration' value={labelFor(durationOptions, durationValue)} onClick={() => setSheet({ title: 'Duration', options: durationOptions, value: durationValue, onSelect: (v) => { if (lengthKind === 'short') setShortLen(v); else setLongLen(v); } })} />
          <OptionRow label='Format' value={labelFor(FORMAT_OPTIONS, format)} onClick={() => setSheet({ title: 'Format', options: FORMAT_OPTIONS, value: format, onSelect: setFormat })} />
          <OptionRow label='Spoken language' value={labelFor(LANG_OPTIONS, language)} onClick={() => setSheet({ title: 'Spoken language', options: LANG_OPTIONS, value: language, onSelect: setLanguage })} />
          <OptionRow label='Tone' value={labelFor(STORY_TONE_OPTIONS, tone)} onClick={() => setSheet({ title: 'Tone', options: STORY_TONE_OPTIONS, value: tone, onSelect: setTone })} />
          <OptionRow label='Art style' value={labelFor(STYLE_OPTIONS, artStyle)} onClick={() => setSheet({ title: 'Art style', options: STYLE_OPTIONS, value: artStyle, onSelect: setArtStyle })} />
          {artStyle === 'custom' && <input value={artStyleText} onChange={(e) => setArtStyleText(e.target.value)} placeholder='e.g. cinematic 3D, pastel colors' />}
          <OptionRow label='Captions' value={captions ? 'On' : 'Off'} onClick={() => setSheet({ title: 'Captions', options: [[true, 'On'], [false, 'Off']], value: captions, onSelect: (v) => setCaptions(!!v) })} />
          {captions && <OptionRow label='Font style' value={labelFor(CAPTION_FONT_OPTIONS, captionFont)} onClick={() => setSheet({ title: 'Font style', options: CAPTION_FONT_OPTIONS, value: captionFont, onSelect: setCaptionFont })} />}
        </div>

        <div className='toggle-row' style={{marginTop: 10}}>
          <div>
            <div className='tlabel'>Add voice now</div>
            <div className='tdesc'>Off by default. You can add voice later from the project page.</div>
          </div>
          <label className='switch'>
            <input type='checkbox' checked={!!voiceEnabled} onChange={(e) => setVoiceEnabled(e.target.checked)} />
            <span className='slider' />
          </label>
        </div>

        <RemotionOptions
          inputName='idea-engine'
          engine={renderEngine}
          setEngine={setRenderEngine}
          template='story_animated'
          setTemplate={() => {}}
          captionPreset={renderCaptionPreset}
          setCaptionPreset={setRenderCaptionPreset}
          theme={renderTheme}
          setTheme={setRenderTheme}
          format={format}
          captionSize='large'
          captionFont={captionFont}
          language={language}
          estimateText={storyEstimateText}
          animatedAvailable={animatedAvailable}
          disabledReason={animatedAvailable ? '' : 'Animated rendering is only available for videos up to 3 minutes. Longer stories use FFmpeg.'}
          showCaptionPreset={captions}
          showCaptions={captions}
          templateOptions={[['story_animated', 'Story scenes + Ken Burns']]}
        />

        {captions && effectiveEngine === 'ffmpeg' && (
          <div style={{ marginTop: 12 }}>
            <CaptionFontPreviewBlock fontId={captionFont} size='large' styleName='bold' format={format} />
          </div>
        )}
        {!voiceEnabled && <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Captions only: scenes use estimated durations and no ElevenLabs characters are used.</p>}
        {isLong && (
          <div style={{ marginTop: 10, padding: 10, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 10 }}>
            <div className='tlabel' style={{ marginBottom: 4 }}>Estimated usage for {Math.round(lengthSec / 60)} min</div>
            <div className='tiny'>Chapters: <b>{est.chapters}</b> · Images: <b style={{ color: overImages ? '#f6c36a' : '#ddd' }}>{est.images}</b> (~{est.neurons.toLocaleString()} Cloudflare neurons at {formatEst.width}×{formatEst.height}, ~{Math.round(formatEst.neurons)} each) · about <b>{cfRemainingImgs}</b> images left today (10,000 neurons/day free).</div>
            {voiceEnabled ? (
              <div className='tiny' style={{ marginTop: 4 }}>Voice: about <b style={{ color: overVoice ? '#f6c36a' : '#ddd' }}>{est.voiceChars.toLocaleString()}</b> ElevenLabs characters · <b>{voiceRemaining.toLocaleString()}</b> characters left this month (10,000/month free).</div>
            ) : (
              <div className='tiny' style={{ marginTop: 4 }}>Voice is off: captions only, 0 ElevenLabs characters.</div>
            )}
            {(overImages || overVoice) && (
              <div className='warn' style={{ marginTop: 6, marginBottom: 0 }}>
                {overImages ? 'Estimated images exceed today\'s free image budget; progress is saved per chapter/scene and can resume tomorrow. ' : ''}
                {overVoice ? 'Estimated voice exceeds the remaining monthly free characters; turn voice off (captions only) or shorten the video.' : ''}
              </div>
            )}
            <div className='tiny' style={{ marginTop: 6 }}>Long videos are built and rendered in chapters; progress is saved so an interrupted run can resume.</div>
          </div>
        )}
        {error && <p className='err' style={{ marginTop: 8, marginBottom: 0 }}>{error}</p>}
        <button className='btn block' style={{ marginTop: 12 }} onClick={start} disabled={busy || !ideaText.trim()}>{busy ? 'Starting...' : 'Start'}</button>
      </div>
      <PickerSheet sheet={sheet} onClose={() => setSheet(null)} />
    </div>
  );
}

function NewProjectTab({ toast, projects = [], storageUsage, storageBytes, storageLimitBytes, onFreeSpace, onCleanup, onCreated, onGoLibrary, onBack }) {
  const [voices, setVoices] = useState(() => getCachedVoiceList() || mergeVoices([]));
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState('');
  const [usage, setUsage] = useState({ cfToday: 0, voiceMonth: 0, loaded: false });
  const [selectedMode, setSelectedMode] = useState(null);

  // Deep link used by the layout checker: /?tab=create&mode=animation
  useEffect(() => {
    try {
      const m = new URLSearchParams(window.location.search).get('mode');
      if (m && ['captions', 'post', 'voiceover', 'long', 'story', 'idea', 'animation'].includes(m)) setSelectedMode(m);
    } catch { /* ignore */ }
  }, []);

  const loadVoices = useCallback(async (force = false) => {
    setVoicesLoading(true);
    setVoicesError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetchVoicesWithRetry(session?.access_token || '', { force, timeoutMs: 8000, retries: 1 });
      if (res.voices && res.voices.length) setVoices(res.voices);
      if (res.error) setVoicesError(res.error);
    } catch (e) {
      setVoicesError((e && e.message) || 'Could not load voices.');
    }
    setVoicesLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadVoices();
    (async () => {
      try {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
        const { data } = await supabase.from('ai_logs').select('model,prompt_tokens,input_tokens,created_at').gte('created_at', monthStart);
        let cfToday = 0; let voiceMonth = 0;
        for (const row of (data || [])) {
          const model = String(row.model || '');
          const val = Number(row.input_tokens != null ? row.input_tokens : row.prompt_tokens) || 0;
          if (STORY_CF_MODELS.includes(model) && new Date(row.created_at) >= dayStart) cfToday += val;
          if (model.startsWith('elevenlabs')) voiceMonth += val;
        }
        if (!cancelled) setUsage({ cfToday, voiceMonth, loaded: true });
      } catch {
        if (!cancelled) setUsage((u) => ({ ...u, loaded: true }));
      }
    })();
    return () => { cancelled = true; };
  }, [loadVoices]);

  const closeScreen = () => setSelectedMode(null);

  useBackLayer(selectedMode !== null, closeScreen, { meta: { cfMode: selectedMode || '' } });

  const hasSources = (projects || []).some((p) => Array.isArray(p.source_parts) && p.source_parts.length);
  return (
    <>
      {selectedMode === null && (
        <>
          <button type='button' className='back-btn' onClick={onBack}>← Back</button>
          <div className='page-header'>
            <div>
              <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>Create</div>
              <h1>New project</h1>
              <p>Upload a video, paste a link, or start from an idea. Pick a workflow and generate.</p>
            </div>
          </div>
        </>
      )}
      <StorageMeter usage={storageUsage} storageBytes={storageBytes} storageLimitBytes={storageLimitBytes} onCleanup={onCleanup} onFreeSpace={hasSources ? onFreeSpace : undefined} showActions={hasSources || !!onCleanup} />
      <div className={selectedMode === null ? 'mode-grid' : ''}>
      <VideoModeCard mode='captions' toast={toast} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('captions')} onBack={closeScreen} />
      <VideoModeCard mode='post' toast={toast} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('post')} onBack={closeScreen} />
      <VideoModeCard mode='voiceover' toast={toast} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('voiceover')} onBack={closeScreen} />
      <VideoModeCard mode='long' toast={toast} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('long')} onBack={closeScreen} />
      <VideoModeCard mode='story' toast={toast} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('story')} onBack={closeScreen} />
      <IdeaVideoCard toast={toast} usage={usage} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} selectedMode={selectedMode} onOpen={() => setSelectedMode('idea')} onBack={closeScreen} />
      <AnimationStudioCard toast={toast} projects={projects} voices={voices} voicesLoading={voicesLoading} voicesError={voicesError} onRetryVoices={() => loadVoices(true)} onDone={onCreated} onStartJob={startJob} selectedMode={selectedMode} onOpen={() => setSelectedMode('animation')} onBack={closeScreen} />
      </div>
    </>
  );
}
