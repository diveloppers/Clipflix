'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { upload } from '@vercel/blob/client';
import { supabase } from '../lib/supabase';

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

async function startJob(projectId, jobId) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetch('/api/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: JSON.stringify({ projectId, jobId }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Start failed (' + r.status + ')');
}
function Dashboard() {
  const [tab, setTab] = useState('home');
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState(null);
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
  const activeCount = projects.filter((p) => !['done', 'failed'].includes(p.status)).length;

  return (
    <>
      <div className='topbar'>
        <div className='brand'>
          <div className='logo'>CLIPFLIX</div>
          <div className='logo-sub'>Turn long videos into viral shorts</div>
        </div>
        <div className='top-actions'>
          <button className='btn ghost small hidden-mobile' onClick={() => setTab('new')}>+ New project</button>
          <button className='btn ghost small' onClick={() => supabase.auth.signOut()}>Sign out</button>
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

        {tab === 'home' && <HomeTab projects={recent} all={projects} loading={loading} onNew={() => setTab('new')} onSeeAll={() => setTab('library')} />}
        {tab === 'new' && <NewProjectTab toast={toast} onCreated={() => { setTab('library'); load(); }} onGoLibrary={() => setTab('library')} />}
        {tab === 'library' && <LibraryTab projects={projects} loading={loading} onNew={() => setTab('new')} />}

      </main>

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

function ProjectCard({ p }) {
  const clips = p.clips || [];
  const ready = clips.filter((c) => c.status === 'ready').length;
  const job = [...(p.jobs || [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  const prog = job ? (job.progress || 0) : 0;
  const active = !['done', 'failed'].includes(p.status);
  return (
    <Link href={'/project/' + p.id} className='pcard' style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
      <div className='thumb'>
        {p.thumbnail_url
          ? <img src={p.thumbnail_url} alt='' loading='lazy' />
          : <div className='thumb-fallback'>CF</div>}
        <span className={'badge ' + (p.status || '')}>{p.status || 'queued'}</span>
      </div>
      <div className='pcard-body'>
        <div className='pcard-title'>{p.video_title || p.title || 'Untitled project'}</div>
        <div className='pcard-meta'>
          {p.channel && <span>{p.channel}</span>}
          {p.duration_seconds ? <span>{fmtDur(p.duration_seconds)}</span> : null}
          <span>{qLabel(p.quality)}</span>
        </div>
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
      </div>
    </Link>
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

function HomeTab({ projects, all, loading, onNew, onSeeAll }) {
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
        <div className='grid'>{projects.map((p) => <ProjectCard key={p.id} p={p} />)}</div>}
    </>
  );
}

function LibraryTab({ projects, loading, onNew }) {
  return (
    <>
      <div className='row' style={{ marginBottom: 12 }}>
        <div>
          <h2 className='section-title' style={{ margin: 0 }}>Library</h2>
          <p className='muted' style={{ margin: '4px 0 0' }}>All your projects and clips.</p>
        </div>
        <button className='btn small' onClick={onNew}>+ New</button>
      </div>
      {loading ? <SkeletonGrid n={6} /> :
        projects.length === 0 ? <EmptyState title='Your library is empty' body='Projects you create will show up here.' action='Create a project' onAction={onNew} /> :
        <div className='grid'>{projects.map((p) => <ProjectCard key={p.id} p={p} />)}</div>}
    </>
  );
}
function NewProjectTab({ toast, onCreated, onGoLibrary }) {
  const [sourceTab, setSourceTab] = useState('youtube');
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
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('settings').select('max_clips').maybeSingle();
      if (data && data.max_clips) setMaxClips(data.max_clips);
    })();
  }, []);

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
        const blob = await upload('videos/' + safe, file, {
          access: 'public',
          handleUploadUrl: '/api/blob',
          clientPayload: session.access_token,
          multipart: true,
          onUploadProgress: (p) => setPct(Math.round(p.percentage)),
        });
        src = blob.url;
        title = file.name;
        type = 'upload';
      } else if (sourceTab === 'youtube') {
        const v = yt.trim();
        if (!ytRe.test(v)) throw new Error('Paste a valid YouTube link (youtube.com or youtu.be).');
        src = v; title = v; type = 'youtube';
      } else {
        const v = link.trim();
        if (!/^https?:\/\//i.test(v)) throw new Error('Paste a valid video link.');
        src = v; title = v; type = ytRe.test(v) ? 'youtube' : 'url';
      }

      const options = { jumpCuts, hookOverlay, captionStyle, smartReframe };
      const { data: { user } } = await supabase.auth.getUser();
      // save settings
      await supabase.from('settings').upsert({ user_id: user.id, max_clips: Number(maxClips) || 5 }, { onConflict: 'user_id' });

      const { data: p, error } = await supabase.from('projects').insert({
        source_type: type,
        source_url: src,
        title,
        clip_length: len,
        quality: String(quality),
        options,
      }).select().single();
      if (error) throw error;
      const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id }).select().single();
      if (e2) throw e2;

      setFile(null); setYt(''); setLink(''); setPct(0);
      toast('Project created. Processing started.', 'success');
      onCreated && onCreated(p);
      await startJob(p.id, j.id);
    } catch (e) {
      const m = (e && e.message) || String(e);
      setErr(m);
      toast(m, 'error');
    }
    setBusy(false);
  }

  const canGo = !busy && (
    (sourceTab === 'upload' && !!file) ||
    (sourceTab === 'youtube' && /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i.test(yt.trim())) ||
    (sourceTab === 'link' && /^https?:\/\//i.test(link.trim()))
  );

  return (
    <div className='card'>
      <h2 className='section-title' style={{ marginBottom: 4 }}>New project</h2>
      <p className='muted' style={{ marginTop: 0, marginBottom: 14 }}>Add a long video and ClipFlix will find the best shorts.</p>

      <div className='seg'>
        <button className={sourceTab === 'youtube' ? 'active' : ''} onClick={() => setSourceTab('youtube')}>YouTube</button>
        <button className={sourceTab === 'upload' ? 'active' : ''} onClick={() => setSourceTab('upload')}>Upload</button>
        <button className={sourceTab === 'link' ? 'active' : ''} onClick={() => setSourceTab('link')}>Link</button>
      </div>

      {sourceTab === 'youtube' && (
        <div>
          <label>YouTube link</label>
          <input placeholder='https://www.youtube.com/watch?v=...' value={yt} onChange={(e) => setYt(e.target.value)} inputMode='url' />
          <p className='tiny' style={{ marginTop: 6 }}>Supports youtube.com and youtu.be links.</p>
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
          <input placeholder='https://... (direct .mp4 or YouTube link)' value={link} onChange={(e) => setLink(e.target.value)} inputMode='url' />
          <p className='tiny' style={{ marginTop: 6 }}>Direct file links work best. YouTube links are also accepted here.</p>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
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
          </select>
        </div>
      </div>

      <label>Clips per video</label>
      <select value={maxClips} onChange={(e) => setMaxClips(Number(e.target.value))}>
        {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n} clips</option>)}
      </select>

      <details className='advanced'>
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
      <button className='btn block' onClick={create} disabled={!canGo}>
        {busy ? (pct > 0 && pct < 100 ? `Uploading ${pct}%` : 'Starting...') : 'Generate shorts'}
      </button>
      {busy && pct > 0 && pct < 100 && <div className='bar'><div style={{ width: pct + '%' }} /></div>}
      {err && <p className='err' style={{ marginTop: 10 }}>{err}</p>}
    </div>
  );
}
