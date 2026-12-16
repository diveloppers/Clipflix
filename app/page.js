'use client';

import { useEffect, useState, useCallback } from 'react';
import { upload } from '@vercel/blob/client';
import { supabase } from '../lib/supabase';

export default function Home() {
  const [session, setSession] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        setReady(true);
      }
    }, 3000);

    supabase.auth.getSession().then(({ data }) => {
      if (done) {
        setSession(data.session);
        return;
      }
      done = true;
      clearTimeout(timer);
      setSession(data.session);
      setReady(true);
    }).catch(() => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        setReady(true);
      }
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => {
      clearTimeout(timer);
      sub.subscription.unsubscribe();
    };
  }, []);

  if (!ready) return <main className='wrap'><p className='muted'>Loading...</p></main>;
  return session ? <Dashboard /> : <Auth />;
}

function Auth() {
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setMsg('');
    try {
      const fn = mode === 'signin' ? supabase.auth.signInWithPassword : supabase.auth.signUp;
      const { error } = await fn.call(supabase.auth, { email, password });
      if (error) {
        const m = error.message || String(error);
        setMsg(/failed to fetch/i.test(m) ? 'Cannot reach the server. Wait a minute and try again.' : m);
      } else if (mode === 'signup') {
        setMsg('Account created. If email confirmation is on, check your inbox, then sign in.');
      }
    } catch (e) {
      const m = (e && e.message) || String(e);
      setMsg(/failed to fetch/i.test(m) ? 'Cannot reach the server. Wait a minute and try again.' : m);
    }
    setBusy(false);
  }

  return (
    <main className='wrap' style={{ maxWidth: 420, paddingTop: 80 }}>
      <div className='logo' style={{ marginBottom: 8 }}>CLIPFLIX</div>
      <p className='muted' style={{ marginBottom: 24 }}>Turn long videos into viral shorts.</p>
      <div className='card'>
        <h2>{mode === 'signin' ? 'Sign in' : 'Create account'}</h2>
        <input type='email' placeholder='Email' value={email} onChange={(e) => setEmail(e.target.value)} />
        <input type='password' placeholder='Password (min 6 characters)' value={password} onChange={(e) => setPassword(e.target.value)} />
        <button onClick={submit} disabled={busy || !email || password.length < 6} style={{ width: '100%' }}>
          {busy ? 'Please wait...' : mode === 'signin' ? 'Sign in' : 'Sign up'}
        </button>
        {msg && <p className='warn'>{msg}</p>}
        <p className='muted' style={{ marginTop: 14, cursor: 'pointer' }} onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
          {mode === 'signin' ? 'No account? Sign up' : 'Have an account? Sign in'}
        </p>
      </div>
    </main>
  );
}

function fmt(s) {
  const n = Math.round(Number(s) || 0);
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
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

function Settings() {
  const [open, setOpen] = useState(false);
  const [max, setMax] = useState(5);
  const [msg, setMsg] = useState('');

  const loadSt = useCallback(async () => {
    const { data } = await supabase.from('settings').select('max_clips').maybeSingle();
    if (data && data.max_clips) setMax(data.max_clips);
    return data;
  }, []);

  useEffect(() => {
    loadSt();
  }, [loadSt]);

  async function save() {
    const { data: { user } } = await supabase.auth.getUser();
    const row = { user_id: user.id, max_clips: Number(max) || 5 };
    const { error } = await supabase.from('settings').upsert(row, { onConflict: 'user_id' });
    setMsg(error ? error.message : 'Saved');
    loadSt();
  }

  return (
    <div className='card'>
      <div className='row' onClick={() => setOpen(!open)} style={{ cursor: 'pointer' }}>
        <h2 style={{ margin: 0 }}>Settings</h2>
        <span className='muted'>Clips per video: {max} - {open ? 'hide' : 'show'}</span>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <label>Clips per video</label>
          <select value={max} onChange={(e) => setMax(e.target.value)}>
            {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button onClick={save}>Save settings</button>
          {msg && <span className='ok' style={{ marginLeft: 10 }}>{msg}</span>}
        </div>
      )}
    </div>
  );
}

function ClipCard({ c }) {
  const [urls, setUrls] = useState(null);

  useEffect(() => {
    if (c.status !== 'ready' || !c.output_path) return undefined;
    let off = false;
    (async () => {
      const a = await supabase.storage.from('clips').createSignedUrl(c.output_path, 3600);
      const b = await supabase.storage.from('clips').createSignedUrl(c.output_path, 3600, { download: (c.title || 'clip') + '.mp4' });
      if (!off) setUrls({ view: a.data && a.data.signedUrl, dl: b.data && b.data.signedUrl });
    })();
    return () => { off = true; };
  }, [c.status, c.output_path, c.title]);

  return (
    <div className='clip'>
      <div className='row'>
        <div><span className='score'>{c.score}</span> - <b>{c.title || 'Untitled clip'}</b></div>
        <span className='muted'>{fmt(c.start_seconds)} - {fmt(c.end_seconds)} ({Math.round(c.end_seconds - c.start_seconds)}s) - {c.status}</span>
      </div>
      {c.hook && <div style={{ marginTop: 4 }}>Hook: {c.hook}</div>}
      {c.reason && <div className='muted' style={{ marginTop: 4 }}>{c.reason}</div>}
      {urls && urls.view && <video src={urls.view} controls playsInline preload='metadata' />}
      {urls && urls.dl && <a className='dl' href={urls.dl}>Download</a>}
    </div>
  );
}

function Dashboard() {
  const [projects, setProjects] = useState([]);
  const [file, setFile] = useState(null);
  const [yt, setYt] = useState('');
  const [link, setLink] = useState('');
  const [len, setLen] = useState('30-60');
  const [quality, setQuality] = useState('1080');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState('');
  const [health, setHealth] = useState(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('projects')
      .select('*, jobs(*), clips(*)')
      .order('created_at', { ascending: false });
    if (error) setErr(error.message);
    else setProjects(data || []);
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
    return () => {
      supabase.removeChannel(ch);
      clearInterval(t);
    };
  }, [load]);

  async function create() {
    setBusy(true);
    setErr('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const ytTrim = yt.trim();
      const linkTrim = link.trim();
      const ytRe = /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i;
      const isYt = ytRe.test(ytTrim);
      const linkIsYt = ytRe.test(linkTrim);
      let src = '';
      let title = '';
      let type = 'url';

      if (file) {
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
      } else if (ytTrim) {
        if (!isYt) throw new Error('Paste a valid YouTube link (youtube.com or youtu.be).');
        src = ytTrim;
        title = ytTrim;
        type = 'youtube';
      } else {
        if (!/^https?:\/\//i.test(linkTrim)) throw new Error('Paste a valid URL.');
        src = linkTrim;
        title = linkTrim;
        type = linkIsYt ? 'youtube' : 'url';
      }

      const { data: p, error } = await supabase.from('projects').insert({ source_type: type, source_url: src, title, clip_length: len, quality: String(quality) || '1080' }).select().single();
      if (error) throw error;
      const { data: j, error: e2 } = await supabase.from('jobs').insert({ project_id: p.id }).select().single();
      if (e2) throw e2;
      setFile(null);
      setYt('');
      setLink('');
      setPct(0);
      await load();
      await startJob(p.id, j.id);
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    setBusy(false);
    await load();
  }

  async function retry(p, job) {
    setErr('');
    try {
      await supabase.from('jobs').update({ status: 'queued', progress: 0, error: null, stage: null }).eq('id', job.id);
      await supabase.from('projects').update({ status: 'queued', error: null }).eq('id', p.id);
      await load();
      await startJob(p.id, job.id);
    } catch (e) {
      setErr((e && e.message) || String(e));
    }
    await load();
  }

  async function remove(id) {
    await supabase.from('projects').delete().eq('id', id);
    load();
  }

  const ytTrim = yt.trim();
  const linkTrim = link.trim();
  const ytRe2 = /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i;
  const isYt = ytRe2.test(ytTrim);
  const canGo = !busy && (Boolean(file) || isYt || /^https?:\/\//.test(linkTrim));

  return (
    <main className='wrap'>
      <div className='top'>
        <div className='logo'>CLIPFLIX</div>
        <button className='ghost' onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>

      {health && (
        <p className='muted' style={{ marginBottom: 8 }}>
          Groq key: {health.groq ? 'set' : 'missing'}, OpenRouter key: {health.openrouter ? 'set' : 'missing'}
        </p>
      )}
      {health && (!health.groq || !health.openrouter) && (
        <p className='warn' style={{ marginBottom: 8 }}>
          Missing env var{!health.groq && !health.openrouter ? 's' : ''}: {!health.groq ? 'GROQ_API_KEY' : ''}{!health.groq && !health.openrouter ? ' and ' : ''}{!health.openrouter ? 'OPENROUTER_API_KEY' : ''} (set in Vercel environment variables).
        </p>
      )}

      <Settings />

      <div className='card'>
        <h2>New project</h2>
        <label>Pick a video from your phone</label>
        <input type='file' accept='video/*,audio/*' onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
        <label>Or paste a YouTube link</label>
        <input placeholder='https://www.youtube.com/watch?v=...' value={yt} onChange={(e) => setYt(e.target.value)} disabled={!!file || !!linkTrim} />
        <label>Or paste a direct video file link (.mp4)</label>
        <input placeholder='https://... (YouTube links also work here)' value={link} onChange={(e) => setLink(e.target.value)} disabled={!!file || !!ytTrim} />
        <label>Quality</label>
        <select value={quality} onChange={(e) => setQuality(e.target.value)}>
          <option value='720'>720p</option>
          <option value='1080'>1080p (default)</option>
          <option value='1440'>1440p</option>
          <option value='2160'>4K</option>
        </select>
        <label>Clip length</label>
        <select value={len} onChange={(e) => setLen(e.target.value)}>
          <option value='15-30'>Clips 15-30 sec</option>
          <option value='30-60'>Clips 30-60 sec</option>
          <option value='60-90'>Clips 60-90 sec</option>
        </select>
        <button onClick={create} disabled={!canGo}>{busy ? (pct > 0 && pct < 100 ? 'Uploading ' + pct + '%' : 'Working...') : 'Generate shorts'}</button>
        {busy && pct > 0 && <div className='bar'><div style={{ width: pct + '%' }} /></div>}
        {err && <p className='err'>{err}</p>}
      </div>

      {projects.length === 0 && <p className='muted'>No projects yet. Pick a video above.</p>}

      {projects.map((p) => {
        const job = [...(p.jobs || [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
        const clips = [...(p.clips || [])].sort((a, b) => (b.score || 0) - (a.score || 0));
        const stuck = job && (job.status === 'queued' || (job.status === 'running' && Date.now() - new Date(job.updated_at).getTime() > 20 * 60 * 1000));
        return (
          <div className='card' key={p.id}>
            <div className='row' style={{ alignItems: 'flex-start' }}>
              {p.thumbnail_url && <img src={p.thumbnail_url} alt='' style={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 8, flexShrink: 0, background: '#000' }} />}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.video_title || p.title || p.source_url}</div>
                {p.channel && <div className='muted'>{p.channel}</div>}
                <div className='muted'>{new Date(p.created_at).toLocaleString()} - {p.clip_length}s clips{p.quality ? ' - ' + (p.quality === '2160' ? '4K' : p.quality + 'p') : ''}</div>
              </div>
              <span className={'badge ' + (p.status === 'done' ? 'done' : p.status === 'failed' ? 'failed' : '')}>{p.status}</span>
            </div>
            {job && p.status !== 'done' && p.status !== 'failed' && (
              <>
                <div className='bar'><div style={{ width: (job.progress || 0) + '%' }} /></div>
                <div className='muted'>{job.stage || job.status} - {job.progress || 0}%</div>
              </>
            )}
            {p.error && (
              <div className={p.status === 'failed' ? 'err' : 'warn'} style={{ marginTop: 6 }}>
                <div>{String(p.error).split(' | detail:')[0]}</div>
                {String(p.error).includes(' | detail:') && (
                  <details style={{ marginTop: 4 }}>
                    <summary style={{ cursor: 'pointer' }}>Details</summary>
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 4, fontSize: 12, opacity: 0.9 }}>{String(p.error).split(' | detail:').slice(1).join(' | detail:')}</div>
                  </details>
                )}
              </div>
            )}
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              {job && (p.status === 'failed' || stuck) && <button onClick={() => retry(p, job)}>Retry</button>}
              <button className='ghost' onClick={() => remove(p.id)}>Delete</button>
            </div>
            {clips.map((c) => <ClipCard key={c.id} c={c} />)}
          </div>
        );
      })}
    </main>
  );
}
