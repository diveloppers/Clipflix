'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { upload } from '@vercel/blob/client';
import { supabase } from '../lib/supabase';
import { THEMES, DEFAULT_THEME, getStoredTheme, applyTheme, THEME_KEY } from '../lib/theme';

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
  if (lower.includes('another job is already running')) return 'Another job is already running. Wait for it to finish, then retry.';
  if (lower.includes('missing groq_api_key')) return 'Missing GROQ_API_KEY in Vercel settings.';
  if (lower.includes('missing openrouter') || lower.includes('deepseek_api_key')) return 'Missing AI key in Vercel settings (OPENROUTER_API_KEY or DEEPSEEK_API_KEY).';
  if (lower.includes('no speech found')) return 'No speech was detected in this video.';
  if (lower.includes('could not start cloud worker')) return 'Could not start the cloud worker. Please retry.';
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
  if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
  return j;
}
function Dashboard() {
  const [tab, setTab] = useState('home');
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState(null);
  const [confirm, setConfirm] = useState(null); // {type, project}
  const [busyAction, setBusyAction] = useState(false);
  const { items: toasts, push: toast } = useToasts();

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('projects')
      .select('*, jobs(*), clips(*)')
      .order('created_at', { ascending: false });
    if (!error) setProjects(data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ groq: false, openrouter: false }));
    const ch = supabase
      .channel('clipflix-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clips' }, load)
      .subscribe();
    const t = setInterval(load, 10000);
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [load]);

  const recent = projects.slice(0, 4);
  const activeCount = projects.filter((p) => !['done', 'failed', 'fetched'].includes(p.status)).length;
  const storageBytes = projects.reduce((n, p) => n + (p.source_blob_url && p.source_size ? Number(p.source_size) : 0), 0);

  async function retryProject(p) {
    try {
      const lastJob = [...(p.jobs || [])].sort((a,b)=> (a.created_at < b.created_at ? 1 : -1))[0];
      const stage = (lastJob && lastJob.type === 'fetch') ? 'fetch' : (!p.source_blob_url ? 'fetch' : 'generate');
      const { data: j, error: je } = await supabase.from('jobs').insert({ project_id: p.id, type: stage === 'fetch' ? 'fetch' : 'process_video' }).select().single();
      if (je) throw je;
      if (stage === 'generate') {
        await supabase.from('projects').update({ status: 'queued', error: null }).eq('id', p.id);
      } else {
        await supabase.from('projects').update({ status: 'queued', error: null }).eq('id', p.id);
      }
      toast(stage === 'fetch' ? 'Retrying fetch...' : 'Retrying generation...', 'success');
      await startJob(p.id, j.id, stage);
      await load();
    } catch (e) {
      toast(friendlyErr((e && e.message) || String(e)), 'error');
    }
  }

  async function doConfirm() {
    if (!confirm) return;
    setBusyAction(true);
    try {
      if (confirm.type === 'delete_project') {
        await authedPost('/api/delete', { projectId: confirm.project.id });
        toast('Project deleted', 'success');
      } else if (confirm.type === 'delete_failed') {
        const r = await authedPost('/api/delete', { action: 'delete_failed' });
        toast(`Deleted ${r.deleted || 0} failed project(s)`, 'success');
      } else if (confirm.type === 'free_space') {
        // Free space for all projects that have stored source
        const targets = projects.filter((p) => p.source_blob_url);
        for (const p of targets) {
          await authedPost('/api/delete', { projectId: p.id, action: 'free_space' });
        }
        toast(`Freed source storage for ${targets.length} project(s)`, 'success');
      } else if (confirm.type === 'sign_out') {
        await supabase.auth.signOut();
        setConfirm(null);
        setBusyAction(false);
        return;
      }
      setConfirm(null);
      await load();
    } catch (e) {
      toast((e && e.message) || String(e), 'error');
    }
    setBusyAction(false);
  }

  return (
    <>
      <div className='topbar'>
        <div className='brand'>
          <div className='logo'>CLIPFLIX</div>
          <div className='logo-sub'>Turn long videos into viral shorts</div>
        </div>
        <div className='top-actions'>
          <button className='btn ghost small hidden-mobile' onClick={() => setTab('new')}>+ New project</button>
          <button className='btn ghost small' aria-label='Account' title='Account' onClick={() => setTab('account')} style={{ minWidth: 44, padding: '9px 10px' }}>
            <svg width='20' height='20' viewBox='0 0 24 24' fill='none' aria-hidden='true'><path d='M20 21a8 8 0 0 0-16 0' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round'/><circle cx='12' cy='8' r='4' stroke='currentColor' strokeWidth='1.8'/></svg>
          </button>
        </div>
      </div>

      <main className='wrap'>
        <Toasts items={toasts} />

        {health && (!health.groq || !health.openrouter) && (
          <div className='card' style={{ borderColor: '#5a3a12' }}>
            <p className='warn' style={{ margin: 0 }}>
              Missing env var{!health.groq && !health.openrouter ? 's' : ''}: {!health.groq ? 'GROQ_API_KEY' : ''}{!health.groq && !health.openrouter ? ' and ' : ''}{!health.openrouter ? 'OPENROUTER_API_KEY' : ''}.
              {' '}Set them in Vercel. (DEEPSEEK_API_KEY is optional.)
            </p>
          </div>
        )}

        {tab === 'home' && <HomeTab projects={recent} all={projects} loading={loading} onNew={() => setTab('new')} onSeeAll={() => setTab('library')} onDelete={(p) => setConfirm({ type: 'delete_project', project: p })} onRetry={retryProject} />}
        {tab === 'new' && <NewProjectTab toast={toast} onCreated={() => { setTab('library'); load(); }} onGoLibrary={() => setTab('library')} />}
        {tab === 'library' && <LibraryTab projects={projects} loading={loading} onNew={() => setTab('new')} onDelete={(p) => setConfirm({ type: 'delete_project', project: p })} onDeleteFailed={() => setConfirm({ type: 'delete_failed' })} onFreeSpace={() => setConfirm({ type: 'free_space' })} storageBytes={storageBytes} onRetry={retryProject} />}
        {tab === 'account' && <AccountTab projects={projects} storageBytes={storageBytes} onSignOut={() => setConfirm({ type: 'sign_out' })} />}

      </main>

      {confirm && confirm.type === 'delete_project' && (
        <ConfirmSheet title='Delete project?' body={`This will delete "${confirm.project.video_title || confirm.project.title || 'this project'}", its clips, transcript, and stored source video.`} confirmLabel='Delete' danger busy={busyAction} onConfirm={doConfirm} onCancel={() => !busyAction && setConfirm(null)} />
      )}
      {confirm && confirm.type === 'delete_failed' && (
        <ConfirmSheet title='Delete all failed projects?' body='This will delete every failed project, including their clips and stored source videos.' confirmLabel='Delete failed' danger busy={busyAction} onConfirm={doConfirm} onCancel={() => !busyAction && setConfirm(null)} />
      )}
      {confirm && confirm.type === 'free_space' && (
        <ConfirmSheet title='Free stored source videos?' body='This will delete stored source videos from Blob for your projects (keeps generated clips). You will need to fetch/upload again to re-generate.' confirmLabel='Free space' busy={busyAction} onConfirm={doConfirm} onCancel={() => !busyAction && setConfirm(null)} />
      )}
      {confirm && confirm.type === 'sign_out' && (
        <ConfirmSheet title='Sign out?' body='You will need to sign in again to access your projects.' confirmLabel='Sign out' busy={busyAction} onConfirm={doConfirm} onCancel={() => !busyAction && setConfirm(null)} />
      )}

      <nav className='bottom-nav'>
        <button className={'nav-btn' + (tab === 'home' ? ' active' : '')} onClick={() => setTab('home')}>
          <span className='ico'>⌂</span><span>Home</span>
        </button>
        <button className={'nav-btn' + (tab === 'new' ? ' active' : '')} onClick={() => setTab('new')}>
          <span className='ico'>＋</span><span>New</span>
        </button>
        <button className={'nav-btn' + (tab === 'library' ? ' active' : '')} onClick={() => setTab('library')}>
          <span className='ico'>▦</span><span>Library{activeCount ? ` (${activeCount})` : ''}</span>
        </button>
      </nav>
    </>
  );
}

function ConfirmSheet({ title, body, confirmLabel, danger, onConfirm, onCancel, busy }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 1000 }} onClick={onCancel}>
      <div style={{ width: 'min(680px, 100%)', background: '#141416', border: '1px solid #2a2a2f', borderRadius: '16px 16px 0 0', padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 8 }}>{title}</div>
        <div className='muted' style={{ marginBottom: 16, lineHeight: 1.5 }}>{body}</div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className='btn ghost' onClick={onCancel} disabled={busy}>Cancel</button>
          <button className={'btn' + (danger ? ' danger' : '')} onClick={onConfirm} disabled={busy}>{busy ? 'Working...' : (confirmLabel || 'Confirm')}</button>
        </div>
      </div>
    </div>
  );
}

function ProjectCard({ p, onDelete, onRetry }) {
  const clips = p.clips || [];
  const ready = clips.filter((c) => c.status === 'ready').length;
  const job = [...(p.jobs || [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  const prog = job ? (job.progress || 0) : 0;
  const active = !['done', 'failed', 'fetched'].includes(p.status);
  const isFetched = p.status === 'fetched';
  const isFailed = p.status === 'failed';
  const resolution = (p.source_width && p.source_height) ? `${p.source_width}x${p.source_height}` : '';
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
          {isFetched && <Link href={'/project/' + p.id} className='btn small' style={{ textDecoration: 'none' }}>Generate clips</Link>}
          {isFailed && onRetry && <button className='btn small' onClick={(e) => { e.preventDefault(); e.stopPropagation(); onRetry(p); }}>Retry</button>}
          {onDelete && <button className='btn ghost small' onClick={(e) => { e.preventDefault(); e.stopPropagation(); onDelete(p); }}>Delete</button>}
        </div>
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

function EmptyState({ title, body, action, onAction }) {
  return (
    <div className='empty'>
      <div className='big'>🎬</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action && <div style={{ marginTop: 16 }}><button className='btn' onClick={onAction}>{action}</button></div>}
    </div>
  );
}

function HomeTab({ projects, all, loading, onNew, onSeeAll, onDelete, onRetry }) {
  const done = all.filter((p) => p.status === 'done').length;
  const clips = all.reduce((n, p) => n + (p.clips || []).filter((c) => c.status === 'ready').length, 0);
  return (
    <>
      <div className='card' style={{ padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div>
            <div style={{ color: 'var(--muted)', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>DASHBOARD</div>
            <h1 style={{ margin: 0, fontSize: 30, lineHeight: 1.1, fontWeight: 900 }}>Make shorts that hit.</h1>
            <p className='muted' style={{ marginTop: 8, marginBottom: 0, maxWidth: 520 }}>Drop a long video, get viral-ready clips with captions, scores, and post copy.</p>
          </div>
          <button className='btn' onClick={onNew}>+ New project</button>
        </div>
        <div className='stat-pills' style={{ marginTop: 18 }}>
          <span className='pill'>{all.length} projects</span>
          <span className='pill'>{done} completed</span>
          <span className='pill'>{clips} clips ready</span>
        </div>
      </div>

      <div className='row' style={{ marginBottom: 12 }}>
        <h2 className='section-title' style={{ margin: 0 }}>Recent projects</h2>
        {all.length > 0 && <button className='btn ghost small' onClick={onSeeAll}>See all</button>}
      </div>

      {loading ? <SkeletonGrid n={4} /> :
        projects.length === 0 ? <EmptyState title='No projects yet' body='Create your first project and turn a long video into shorts.' action='Create a project' onAction={onNew} /> :
        <div className='grid'>{projects.map((p) => <ProjectCard key={p.id} p={p} onDelete={onDelete} onRetry={onRetry} />)}</div>}
    </>
  );
}

function LibraryTab({ projects, loading, onNew, onDelete, onDeleteFailed, onFreeSpace, storageBytes, onRetry }) {
  const failed = projects.filter((p) => p.status === 'failed').length;
  const used = Number(storageBytes || 0);
  const warn = used > 800 * 1024 * 1024;
  return (
    <>
      <div className='row' style={{ marginBottom: 12 }}>
        <div>
          <h2 className='section-title' style={{ margin: 0 }}>Library</h2>
          <p className='muted' style={{ margin: '4px 0 0' }}>All your projects and clips.</p>
        </div>
        <button className='btn small' onClick={onNew}>+ New</button>
      </div>

      <div className='card' style={{ marginBottom: 14, padding: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700 }}>Storage</div>
            <div className='muted' style={{ fontSize: 13 }}>{fmtBytes(used) || '0 MB'} stored in Vercel Blob sources{warn ? ' · over 800 MB, consider freeing space' : ''}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {onFreeSpace && <button className='btn ghost small' onClick={onFreeSpace}>Free space</button>}
            {failed > 0 && <button className='btn ghost small' onClick={onDeleteFailed}>Delete all failed ({failed})</button>}
          </div>
        </div>
        {warn && <p className='warn' style={{ marginTop: 10, marginBottom: 0 }}>You are using more than 800 MB of Blob storage. Free space to avoid hitting limits.</p>}
      </div>

      {loading ? <SkeletonGrid n={6} /> :
        projects.length === 0 ? <EmptyState title='Your library is empty' body='Projects you create will show up here.' action='Create a project' onAction={onNew} /> :
        <div className='grid'>{projects.map((p) => <ProjectCard key={p.id} p={p} onDelete={onDelete} onRetry={onRetry} />)}</div>}
    </>
  );
}
function AccountTab({ projects, storageBytes, onSignOut }) {
  const [email, setEmail] = useState('');
  const [theme, setTheme] = useState(DEFAULT_THEME);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data?.user?.email || ''));
    setTheme(getStoredTheme());
  }, []);

  function pickTheme(id) {
    const next = applyTheme(id);
    setTheme(next);
    try { window.localStorage.setItem(THEME_KEY, next); } catch {}
  }
  const totalProjects = projects.length;
  const totalClips = projects.reduce((n, p) => n + (p.clips || []).filter((c) => c.status === 'ready').length, 0);
  const done = projects.filter((p) => p.status === 'done').length;
  const failed = projects.filter((p) => p.status === 'failed').length;
  return (
    <>
      <div className='card'>
        <div style={{ color: 'var(--muted)', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>ACCOUNT</div>
        <h2 className='section-title' style={{ marginBottom: 4 }}>Your account</h2>
        <p className='muted' style={{ marginTop: 0 }}>Manage your account and see your usage.</p>
        <div style={{ marginTop: 14, padding: 14, background: '#101014', border: '1px solid var(--line)', borderRadius: 12 }}>
          <div className='tiny' style={{ marginBottom: 4 }}>Email</div>
          <div style={{ fontSize: 15, fontWeight: 700, wordBreak: 'break-word' }}>{email || '—'}</div>
        </div>
      </div>

      <div className='card'>
        <h3 className='section-title' style={{ marginBottom: 8 }}>Theme</h3>
        <p className='muted' style={{ marginTop: 0 }}>Choose an accent color. It is saved on this device.</p>
        <div className='theme-grid'>
          {THEMES.map((t) => (
            <button key={t.id} type='button' className={'theme-card' + (theme === t.id ? ' active' : '')} onClick={() => pickTheme(t.id)} aria-pressed={theme === t.id}>
              <span className='theme-dot' style={{ background: t.accent }} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className='card'>
        <h3 className='section-title' style={{ marginBottom: 12 }}>Usage</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
          <div style={{ padding: 14, background: '#101014', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny'>Projects</div>
            <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{totalProjects}</div>
          </div>
          <div style={{ padding: 14, background: '#101014', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny'>Clips ready</div>
            <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{totalClips}</div>
          </div>
          <div style={{ padding: 14, background: '#101014', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny'>Completed</div>
            <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{done}</div>
          </div>
          <div style={{ padding: 14, background: '#101014', border: '1px solid var(--line)', borderRadius: 12 }}>
            <div className='tiny'>Storage used</div>
            <div style={{ fontSize: 24, fontWeight: 900, marginTop: 4 }}>{fmtBytes(storageBytes) || '0 MB'}</div>
          </div>
        </div>
        {failed > 0 && <p className='warn' style={{ marginTop: 12, marginBottom: 0 }}>{failed} failed project{failed === 1 ? '' : 's'} — you can retry them from the Library.</p>}
      </div>

      <div className='card'>
        <h3 className='section-title' style={{ marginBottom: 8 }}>Session</h3>
        <p className='muted' style={{ marginTop: 0 }}>Sign out of ClipFlix on this device.</p>
        <button className='btn danger' onClick={onSignOut}>Sign out</button>
      </div>
    </>
  );
}

function NewProjectTab({ toast, onCreated, onGoLibrary }) {
  const [sourceTab, setSourceTab] = useState('youtube');
  const [ytMode, setYtMode] = useState('cloud'); // cloud | phone
  const [file, setFile] = useState(null);
  const [yt, setYt] = useState('');
  const [link, setLink] = useState('');
  const [quality, setQuality] = useState('1080');
  const [len, setLen] = useState('30-60');
  const [maxClips, setMaxClips] = useState(5);
  const [jumpCuts, setJumpCuts] = useState(false);
  const [hookOverlay, setHookOverlay] = useState(true);
  const [smartReframe, setSmartReframe] = useState(true);
  const [captionStyle, setCaptionStyle] = useState('bold');
  const [aiQuery, setAiQuery] = useState('');
  const [outputFormats, setOutputFormats] = useState(['9:16']);
  const [videoLanguage, setVideoLanguage] = useState('auto');
  const [captionLanguage, setCaptionLanguage] = useState('original');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [uploadInfo, setUploadInfo] = useState('');
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('settings').select('max_clips').maybeSingle();
      if (data && data.max_clips) setMaxClips(data.max_clips);
    })();
  }, []);

  function toggleFormat(f) {
    setOutputFormats((cur) => {
      if (cur.includes(f)) {
        const next = cur.filter((x) => x !== f);
        return next.length ? next : cur; // keep at least one
      }
      return [...cur, f];
    });
  }

  const ytUrlTrimmed = yt.trim();
  const phoneCmd = `node ~/clipflix-app/tools/clipflix-dl.mjs "${ytUrlTrimmed || 'https://www.youtube.com/watch?v=...'}"${quality && quality !== '1080' ? ` --quality ${quality}` : ''}`;

  async function copyCmd() {
    try {
      await navigator.clipboard.writeText(phoneCmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      toast('Command copied', 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = phoneCmd; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
      setCopied(true); setTimeout(() => setCopied(false), 1500);
    }
  }

  async function create() {
    setBusy(true);
    setErr('');
    setPct(0);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You are not signed in.');
      const ytRe = /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i;
      let src = '';
      let title = '';
      let type = 'url';

      if (sourceTab === 'upload') {
        if (!file) throw new Error('Pick a video file first.');
        const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const uploadStart = Date.now();
        const uploadSize = file.size || 0;
        setUploadInfo('');
        const blob = await upload('videos/' + safe, file, {
          access: 'public',
          handleUploadUrl: '/api/blob',
          clientPayload: session.access_token,
          multipart: true,
          onUploadProgress: (p) => {
            const pctv = Math.round(p.percentage || 0);
            setPct(pctv);
            const elapsed = (Date.now() - uploadStart) / 1000;
            if (elapsed > 0.8 && pctv > 0 && uploadSize > 0) {
              const loaded = uploadSize * (pctv / 100);
              const speed = loaded / elapsed;
              const remain = Math.max(0, uploadSize - loaded);
              const eta = speed > 0 ? remain / speed : 0;
              const speedStr = speed > 1024 * 1024 ? (speed / (1024 * 1024)).toFixed(1) + ' MB/s' : (speed / 1024).toFixed(1) + ' KB/s';
              const etaStr = eta > 60 ? Math.ceil(eta / 60) + ' min left' : Math.max(1, Math.round(eta)) + 's left';
              setUploadInfo(`${speedStr}, ${etaStr}`);
            }
          },
        });
        src = blob.url;
        title = file.name;
        type = 'upload';
        setUploadInfo('');
      } else if (sourceTab === 'youtube') {
        const v = yt.trim();
        if (!ytRe.test(v)) throw new Error('Paste a valid YouTube link (youtube.com or youtu.be).');
        // Prevent duplicate YouTube URL for same user
        const { data: { user } } = await supabase.auth.getUser();
        const { data: existing } = await supabase.from('projects').select('id,title,video_title,status').eq('user_id', user.id).eq('source_url', v).order('created_at', { ascending: false }).limit(1);
        if (existing && existing.length > 0) {
          const ex = existing[0];
          const go = confirm(`You already added this YouTube video (${ex.video_title || ex.title || 'project'}). Open the existing project instead?`);
          if (go) { window.location.href = '/project/' + ex.id; return; }
        }
        src = v; title = v; type = 'youtube';
      } else {
        const v = link.trim();
        if (!/^https?:\/\//i.test(v)) throw new Error('Paste a valid video link.');
        // duplicate check for youtube links pasted in Link tab
        const ytMatch = ytRe.test(v);
        if (ytMatch) {
          const { data: { user } } = await supabase.auth.getUser();
          const { data: existing } = await supabase.from('projects').select('id,title,video_title,status').eq('user_id', user.id).eq('source_url', v).order('created_at', { ascending: false }).limit(1);
          if (existing && existing.length > 0) {
            const ex = existing[0];
            const go = confirm(`You already added this YouTube video (${ex.video_title || ex.title || 'project'}). Open the existing project instead?`);
            if (go) { window.location.href = '/project/' + ex.id; return; }
          }
        }
        src = v; title = v; type = ytMatch ? 'youtube' : 'url';
      }

      const options = { jumpCuts, hookOverlay, captionStyle, smartReframe, language: videoLanguage, captionLanguage, copyLanguage: captionLanguage === 'en' ? 'en' : 'same' };
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from('settings').upsert({ user_id: user.id, max_clips: Number(maxClips) || 5 }, { onConflict: 'user_id' });

      const { data: p, error } = await supabase.from('projects').insert({
        source_type: type,
        source_url: src,
        title,
        clip_length: len,
        quality: String(quality),
        options,
        ai_query: aiQuery.trim() || null,
        output_formats: outputFormats,
        ...(type === 'upload' ? { source_blob_url: src } : {}),
      }).select().single();
      if (error) throw error;
      if (type === 'upload') {
        const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id, type: 'process_video' }).select().single();
        if (e2) throw e2;
        setFile(null); setYt(''); setLink(''); setPct(0);
        toast('Upload complete. Starting processing...', 'success');
        onCreated && onCreated(p);
        await startJob(p.id, j.id, 'generate');
      } else {
        const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id, type: 'fetch' }).select().single();
        if (e2) throw e2;
        setFile(null); setYt(''); setLink(''); setPct(0);
        toast('Project created. Fetching the video...', 'success');
        onCreated && onCreated(p);
        await startJob(p.id, j.id, 'fetch');
      }
    } catch (e) {
      const m = (e && e.message) || String(e);
      setErr(m);
      toast(m, 'error');
    }
    setBusy(false);
  }

  const canGo = !busy && (
    (sourceTab === 'upload' && !!file) ||
    (sourceTab === 'youtube' && ytMode === 'cloud' && /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i.test(yt.trim())) ||
    (sourceTab === 'link' && /^https?:\/\//i.test(link.trim()))
  );

  const chips = ['Funny moments', 'Key lessons', 'Emotional stories', 'Controversial takes', 'Best quotes', 'Beginner tips'];
  const formatOptions = [
    ['9:16', '9:16 Vertical'],
    ['1:1', '1:1 Square'],
    ['4:5', '4:5 Portrait'],
    ['16:9', '16:9 Landscape'],
  ];

  return (
    <div className='card'>
      <h2 className='section-title' style={{ marginBottom: 4 }}>New project</h2>
      <p className='muted' style={{ marginTop: 0, marginBottom: 14 }}>Add a long video. ClipFlix fetches it first, then you choose how to generate clips.</p>

      <div className='seg'>
        <button className={sourceTab === 'youtube' ? 'active' : ''} onClick={() => setSourceTab('youtube')}>YouTube</button>
        <button className={sourceTab === 'upload' ? 'active' : ''} onClick={() => setSourceTab('upload')}>Upload</button>
        <button className={sourceTab === 'link' ? 'active' : ''} onClick={() => setSourceTab('link')}>Link</button>
      </div>

      {sourceTab === 'youtube' && (
        <div>
          <label>YouTube link</label>
          <div className='input-wrap'>
            <input placeholder='https://www.youtube.com/watch?v=...' value={yt} onChange={(e) => setYt(e.target.value)} inputMode='url' />
            {yt ? <button type='button' className='clear-btn' aria-label='Clear link' onClick={() => setYt('')}>×</button> : null}
          </div>
          <div className='choice-grid' style={{ marginTop: 12 }}>
            <label className={'choice-card' + (ytMode === 'cloud' ? ' active' : '')}>
              <input type='radio' name='ytmode' checked={ytMode === 'cloud'} onChange={() => setYtMode('cloud')} />
              <div className='choice-body'>
                <div className='choice-title'>Try cloud download</div>
                <div className='choice-desc'>Runs on Vercel. May fail on some YouTube videos due to bot checks.</div>
              </div>
            </label>
            <label className={'choice-card' + (ytMode === 'phone' ? ' active' : '')}>
              <input type='radio' name='ytmode' checked={ytMode === 'phone'} onChange={() => setYtMode('phone')} />
              <div className='choice-body'>
                <div className='choice-title'>Download on my phone (recommended)</div>
                <div className='choice-desc'>Most reliable. Runs yt-dlp on your phone (Termux) and uploads the video to ClipFlix.</div>
              </div>
            </label>
          </div>
          {ytMode === 'phone' && (
            <div style={{ marginTop: 12, padding: 12, background: '#111114', border: '1px solid #2a2a2f', borderRadius: 12 }}>
              <div className='tiny' style={{ marginBottom: 8 }}>Run this in Termux:</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'stretch', minWidth: 0 }}>
                <code style={{ display: 'block', flex: 1, minWidth: 0, padding: 10, background: '#0a0a0c', borderRadius: 8, fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{phoneCmd}</code>
                <button className='btn ghost small' type='button' onClick={copyCmd} style={{ flexShrink: 0 }}>{copied ? 'Copied' : 'Copy'}</button>
              </div>
              <p className='tiny' style={{ marginTop: 8, marginBottom: 0 }}>After it finishes, open the printed project link to generate clips.</p>
            </div>
          )}
        </div>
      )}
      {sourceTab === 'upload' && (
        <div>
          <label>Video file</label>
          <input type='file' accept='video/*,audio/*' onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
          {file && <p className='tiny' style={{ marginTop: 6 }}>Selected: {file.name}</p>}
        </div>
      )}
      {sourceTab === 'link' && (
        <div>
          <label>Direct video link</label>
          <div className='input-wrap'>
            <input placeholder='https://... (direct .mp4 or video URL)' value={link} onChange={(e) => setLink(e.target.value)} inputMode='url' />
            {link ? <button type='button' className='clear-btn' aria-label='Clear link' onClick={() => setLink('')}>×</button> : null}
          </div>
          <p className='tiny' style={{ marginTop: 6 }}>Direct file links work best. YouTube links are also accepted here.</p>
        </div>
      )}

      <div style={{ height: 12 }} />
      <label>AI query (optional)</label>
      <div className='input-wrap textarea'>
        <textarea value={aiQuery} onChange={(e) => setAiQuery(e.target.value)} placeholder='Example: Find funny moments about AI mistakes' rows={3} style={{ width: '100%', resize: 'vertical', minHeight: 96 }} />
        {aiQuery ? <button type='button' className='clear-btn' aria-label='Clear query' onClick={() => setAiQuery('')}>×</button> : null}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        {chips.map((c) => <button key={c} type='button' className='btn ghost small' onClick={() => setAiQuery(c)}>{c}</button>)}
      </div>

      <div className='field-grid'>
        <div>
          <label>Quality</label>
          <select value={quality} onChange={(e) => setQuality(e.target.value)}>
            <option value='720'>720p</option>
            <option value='1080'>1080p (default)</option>
            <option value='1440'>1440p</option>
            <option value='2160'>4K</option>
          </select>
        </div>
        <div>
          <label>Clip length</label>
          <select value={len} onChange={(e) => setLen(e.target.value)}>
            <option value='15-30'>15-30 sec</option>
            <option value='30-60'>30-60 sec</option>
            <option value='60-90'>60-90 sec</option>
            <option value='90-180'>90 sec-3 min</option>
          </select>
        </div>
      </div>

      <div className='field-grid'>
        <div>
          <label>Video language</label>
          <select value={videoLanguage} onChange={(e) => setVideoLanguage(e.target.value)}>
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
          <select value={captionLanguage} onChange={(e) => setCaptionLanguage(e.target.value)}>
            <option value='original'>Original</option>
            <option value='en'>English (translated)</option>
          </select>
        </div>
      </div>

      <label>Clips per video</label>
      <select value={maxClips} onChange={(e) => setMaxClips(Number(e.target.value))}>
        {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n} clips</option>)}
      </select>

      <div style={{ marginTop: 10 }}>
        <label>Output formats</label>
        <div className='format-grid'>
          {formatOptions.map(([val, label]) => (
            <label key={val} className={'format-card' + (outputFormats.includes(val) ? ' active' : '')}>
              <input type='checkbox' checked={outputFormats.includes(val)} onChange={() => toggleFormat(val)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <p className='tiny' style={{ marginTop: 6 }}>Pick at least one format. More formats take longer to render.</p>
      </div>

      <details className='advanced' style={{ marginTop: 10 }}>
        <summary>Advanced options</summary>
        <div className='advanced-body'>
          <div className='toggle-row'>
            <div>
              <div className='tlabel'>Remove dead air</div>
              <div className='tdesc'>Cut silences longer than 0.8s for a tighter pace.</div>
            </div>
            <label className='switch'>
              <input type='checkbox' checked={jumpCuts} onChange={(e) => setJumpCuts(e.target.checked)} />
              <span className='slider' />
            </label>
          </div>
          <div className='toggle-row'>
            <div>
              <div className='tlabel'>Hook overlay</div>
              <div className='tdesc'>Show the AI hook text at the top for the first 3 seconds.</div>
            </div>
            <label className='switch'>
              <input type='checkbox' checked={hookOverlay} onChange={(e) => setHookOverlay(e.target.checked)} />
              <span className='slider' />
            </label>
          </div>
          <div className='toggle-row'>
            <div>
              <div className='tlabel'>Smart reframe (face tracking)</div>
              <div className='tdesc'>Follow the speaker with a 9:16 crop. Falls back to blurred background when no face is found.</div>
            </div>
            <label className='switch'>
              <input type='checkbox' checked={smartReframe} onChange={(e) => setSmartReframe(e.target.checked)} />
              <span className='slider' />
            </label>
          </div>
          <div style={{ paddingTop: 10, borderTop: '1px solid #1f1f25' }}>
            <label style={{ marginTop: 0 }}>Caption style</label>
            <select value={captionStyle} onChange={(e) => setCaptionStyle(e.target.value)}>
              <option value='bold'>Bold yellow (viral)</option>
              <option value='clean'>White outline (clean)</option>
              <option value='minimal'>Minimal</option>
            </select>
          </div>
        </div>
      </details>

      <div style={{ height: 14 }} />
      {sourceTab === 'youtube' && ytMode === 'phone' ? (
        <p className='muted' style={{ margin: 0 }}>Copy the command above and run it on your phone. No cloud fetch needed.</p>
      ) : (
        <button className='btn block' onClick={create} disabled={!canGo}>
          {busy ? (pct > 0 && pct < 100 ? `Uploading ${pct}%${uploadInfo ? ' · ' + uploadInfo : ''}` : (sourceTab === 'upload' ? 'Starting processing...' : 'Fetching video...')) : (sourceTab === 'upload' ? 'Upload & generate' : 'Fetch video')}
        </button>
      )}
      {busy && pct > 0 && pct < 100 && <div className='bar'><div style={{ width: pct + '%' }} /></div>}
      {err && <p className='err' style={{ marginTop: 10 }}>{err}</p>}
    </div>
  );
}
