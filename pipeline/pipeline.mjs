import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import ffmpegPath from 'ffmpeg-static';

const cfg = JSON.parse(fs.readFileSync('job.json', 'utf8'));
const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { apikey: cfg.supabaseKey, Authorization: 'Bearer ' + cfg.jwt, 'Content-Type': 'application/json' };

async function rest(p, method, body) {
  const r = await fetch(cfg.supabaseUrl + '/rest/v1/' + p, {
    method,
    headers: { ...H, Prefer: method === 'DELETE' ? 'return=minimal' : 'return=representation' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error('db ' + method + ' ' + p + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}
const patch = (t, f, b) => rest(t + '?' + f, 'PATCH', b);
const insert = (t, b) => rest(t, 'POST', b);
const del = (t, f) => rest(t + '?' + f, 'DELETE');

async function step(progress, stage, status) {
  await patch('jobs', 'id=eq.' + cfg.jobId, { progress, stage, status: 'running' });
  await patch('projects', 'id=eq.' + cfg.projectId, { status });
}

function ff(args, capture) {
  return new Promise((res, rej) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
    p.on('close', (c) => (c === 0 || capture ? res(err) : rej(new Error('ffmpeg exit ' + c + ': ' + err.slice(-500)))));
  });
}

async function duration(file) {
  const err = await ff(['-i', file], true);
  const m = err.match(/Duration: ([0-9]+):([0-9]+):([0-9.]+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

function safeMsg(s) {
  let out = String(s || '');
  if (cfg.ytdlpProxy) out = out.split(cfg.ytdlpProxy).join('[proxy]');
  if (cfg.ytCookies) out = out.split(cfg.ytCookies).join('[cookies]');
  return out;
}

async function downloadYoutube() {
  const ytdlpPath = './yt-dlp';
  const dl = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux', { redirect: 'follow' });
  if (!dl.ok) throw new Error('Could not download YouTube downloader (HTTP ' + dl.status + ')');
  await pipeline(Readable.fromWeb(dl.body), fs.createWriteStream(ytdlpPath));
  fs.chmodSync(ytdlpPath, 0o755);

  const args = [
    '--no-playlist',
    '-f', 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b[height<=1080]/best',
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffmpegPath,
    '-o', 'source.mp4',
  ];

  if (cfg.ytdlpProxy) args.push('--proxy', cfg.ytdlpProxy);
  if (cfg.ytCookies) {
    fs.writeFileSync('cookies.txt', cfg.ytCookies);
    args.push('--cookies', 'cookies.txt');
  }
  args.push(cfg.sourceUrl);

  await new Promise((res, rej) => {
    const p = spawn(ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    const cap = (d) => { err = (err + d.toString()).slice(-8000); };
    p.stdout.on('data', cap);
    p.stderr.on('data', cap);
    p.on('close', (c) => {
      if (c === 0) return res();
      const msg = safeMsg(err);
      if (/sign in to confirm|confirm you.?re not a bot|use --cookies|login required|sign in to continue|bot/i.test(msg)) {
        rej(new Error('YouTube blocked the download from the cloud. Download the video on your phone and upload the file instead.'));
      } else {
        rej(new Error('YouTube download failed: ' + msg.slice(-500)));
      }
    });
  });
}

async function groq(file, offset) {
  for (let a = 0; a < 5; a++) {
    const fd = new FormData();
    fd.append('file', new Blob([fs.readFileSync(file)]), file);
    fd.append('model', 'whisper-large-v3-turbo');
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'word');
    fd.append('timestamp_granularities[]', 'segment');
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cfg.groqKey },
      body: fd,
    });
    if (r.status === 429) { await sleep(25000); continue; }
    if (!r.ok) throw new Error('Groq ' + r.status + ': ' + (await r.text()).slice(0, 300));
    const j = await r.json();
    return {
      language: j.language,
      words: (j.words || []).map((w) => ({ w: w.word, s: w.start + offset, e: w.end + offset })),
      segs: (j.segments || []).map((s) => ({ s: s.start + offset, e: s.end + offset, t: (s.text || '').trim() })),
    };
  }
  throw new Error('Groq rate limit reached, try again in a few minutes');
}

const SYSTEM = 'You are an expert short-form video editor. From the transcript, pick the moments most likely to go viral on TikTok, Reels and Shorts: strong hooks, emotional peaks, surprising claims, stories with a payoff, quotable lines. Each clip must start at the beginning of a thought and end at the end of one. Reply with ONLY valid JSON, no markdown, in this shape: {"clips":[{"start":<seconds>,"end":<seconds>,"score":<0-100>,"title":"<catchy title>","hook":"<the opening line>","reason":"<why it works>"}]}';

async function llm(user) {
  let last = '';
  for (const model of cfg.models) {
    const t0 = Date.now();
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + cfg.openrouterKey, 'Content-Type': 'application/json', 'HTTP-Referer': cfg.appUrl, 'X-Title': 'ClipFlix' },
        body: JSON.stringify({ model, temperature: 0.3, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }] }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 200));
      let text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      text = text.replace(new RegExp('<think>[^]*?</think>', 'g'), '');
      const a = text.indexOf('{');
      const b = text.lastIndexOf('}');
      const parsed = JSON.parse(text.slice(a, b + 1));
      await insert('ai_logs', { project_id: cfg.projectId, model, prompt_tokens: j.usage && j.usage.prompt_tokens, completion_tokens: j.usage && j.usage.completion_tokens, latency_ms: Date.now() - t0, success: true }).catch(() => {});
      return parsed;
    } catch (e) {
      last = model + ': ' + e.message;
      await insert('ai_logs', { project_id: cfg.projectId, model, latency_ms: Date.now() - t0, success: false, error: String(e.message).slice(0, 300) }).catch(() => {});
      await sleep(1500);
    }
  }
  throw new Error('All AI models failed. Last: ' + last);
}

function ts(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(2);
  return h + ':' + String(m).padStart(2, '0') + ':' + (s.length < 5 ? '0' : '') + s;
}

function ass(ws, off) {
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Anton,84,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,1,0,1,7,3,2,60,60,640,1',
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join(NL);
  const clean = (x) => String(x).replace(/[{}]/g, '').trim().toUpperCase();
  const ev = [];
  for (let g = 0; g < ws.length; g += 3) {
    const grp = ws.slice(g, g + 3);
    for (let k = 0; k < grp.length; k++) {
      const st = grp[k].s - off;
      const en = k < grp.length - 1 ? grp[k + 1].s - off : grp[k].e - off + 0.25;
      const txt = grp.map((w, j) => (j === k ? '{' + BS + 'c&H00D4FF&}' + clean(w.w) + '{' + BS + 'c&HFFFFFF&}' : clean(w.w))).join(' ');
      ev.push('Dialogue: 0,' + ts(st) + ',' + ts(en) + ',Default,,0,0,0,,' + txt);
    }
  }
  return head + NL + ev.join(NL) + NL;
}

async function main() {
  let trimmedNote = null;
  await del('clips', 'project_id=eq.' + cfg.projectId);
  await del('transcripts', 'project_id=eq.' + cfg.projectId);

  await step(3, cfg.sourceType === 'youtube' ? 'Downloading YouTube video' : 'Downloading video', 'downloading');
  if (cfg.sourceType === 'youtube') {
    await downloadYoutube();
  } else {
    const r = await fetch(cfg.sourceUrl, { redirect: 'follow' });
    if (!r.ok) throw new Error('Could not download video: HTTP ' + r.status);
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream('source.mp4'));
  }

  let dur = await duration('source.mp4');
  if (!dur) throw new Error('Could not read this video file');
  if (dur > 3600) {
    await step(5, 'Using first 60 minutes only', 'downloading');
    await ff(['-y', '-i', 'source.mp4', '-t', '3600', '-c', 'copy', 'trimmed.mp4']);
    fs.rmSync('source.mp4', { force: true });
    fs.renameSync('trimmed.mp4', 'source.mp4');
    dur = 3600;
    trimmedNote = 'Only the first 60 minutes were processed.';
  }
  await patch('projects', 'id=eq.' + cfg.projectId, { duration_seconds: dur, error: trimmedNote });

  await step(10, 'Extracting audio', 'transcribing');
  await ff(['-y', '-i', 'source.mp4', '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'segment', '-segment_time', '1200', '-reset_timestamps', '1', 'aud_%03d.mp3']);
  const parts = fs.readdirSync('.').filter((f) => f.startsWith('aud_') && f.endsWith('.mp3')).sort();
  if (!parts.length) throw new Error('This video has no audio track');
  const words = [];
  const segs = [];
  let language = null;
  for (let i = 0; i < parts.length; i++) {
    await step(12 + Math.round((25 * i) / parts.length), 'Transcribing (' + (i + 1) + '/' + parts.length + ')', 'transcribing');
    const t = await groq(parts[i], i * 1200);
    words.push(...t.words);
    segs.push(...t.segs);
    language = language || t.language;
  }
  if (!segs.length) throw new Error('No speech found in this video');
  await insert('transcripts', { project_id: cfg.projectId, language, words, full_text: segs.map((s) => s.t).join(' ') });

  await step(40, 'Finding viral moments', 'analyzing');
  const lens = String(cfg.clipLen).split('-').map(Number);
  const minL = lens[0];
  const maxL = lens[1];
  const WIN = 900;
  const OV = 60;
  const cands = [];
  for (let t0 = 0; t0 < dur; t0 += WIN - OV) {
    const lines = segs.filter((s) => s.e > t0 && s.s < t0 + WIN).map((s) => '[' + Math.round(s.s) + '] ' + s.t).join(NL);
    if (lines.length >= 200) {
      const out = await llm('Find up to 3 clips, each between ' + minL + ' and ' + maxL + ' seconds long. Times are in seconds from the start of the video. Transcript (each line starts with its start time in seconds):' + NL + lines);
      for (const c of (out && out.clips) || []) cands.push(c);
    }
    await step(40 + Math.min(14, Math.round((14 * t0) / dur)), 'Finding viral moments', 'analyzing');
  }

  const near = (x, key) => {
    let best = null;
    let bd = 1e9;
    for (const s of segs) {
      const d = Math.abs(s[key] - x);
      if (d < bd) { bd = d; best = s; }
    }
    return best && bd <= 5 ? best[key] : x;
  };
  const list = cands
    .map((c) => ({ ...c, start: near(Number(c.start), 's'), end: near(Number(c.end), 'e') }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .map((c) => { if (c.end - c.start > maxL + 10) c.end = c.start + maxL; return c; })
    .filter((c) => c.end - c.start >= Math.max(8, minL * 0.6) && c.end <= dur + 1)
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  const picked = [];
  for (const c of list) {
    if (picked.length >= cfg.maxClips) break;
    const clash = picked.some((p) => Math.min(p.end, c.end) - Math.max(p.start, c.start) > 0.3 * Math.min(p.end - p.start, c.end - c.start));
    if (!clash) picked.push(c);
  }
  if (!picked.length) throw new Error('The AI found no usable clips in this video');

  const clips = await insert('clips', picked.map((c) => ({
    project_id: cfg.projectId,
    start_seconds: c.start,
    end_seconds: c.end,
    score: Math.max(0, Math.min(100, Math.round(Number(c.score) || 50))),
    title: String(c.title || '').slice(0, 120),
    hook: String(c.hook || '').slice(0, 300),
    reason: String(c.reason || '').slice(0, 400),
    status: 'rendering',
  })));

  let fontOk = false;
  try {
    const fr = await fetch('https://github.com/google/fonts/raw/main/ofl/anton/Anton-Regular.ttf', { redirect: 'follow' });
    if (fr.ok) {
      fs.mkdirSync('fonts', { recursive: true });
      fs.writeFileSync('fonts/Anton-Regular.ttf', Buffer.from(await fr.arrayBuffer()));
      fontOk = true;
    }
  } catch (e) {}

  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    await step(55 + Math.round((43 * i) / clips.length), 'Rendering clip ' + (i + 1) + ' of ' + clips.length, 'rendering');
    try {
      const out = 'clip_' + i + '.mp4';
      const cs = Number(c.start_seconds);
      const ce = Number(c.end_seconds);
      const cw = words.filter((w) => w.s >= cs - 0.05 && w.e <= ce + 0.05);
      const useSubs = fontOk && cw.length > 0;
      if (useSubs) fs.writeFileSync('clip_' + i + '.ass', ass(cw, cs));
      let fg = '[0:v]split=2[a][b];[a]scale=216:384:force_original_aspect_ratio=increase,crop=216:384,boxblur=6:2,scale=1080:1920[bg];[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2';
      fg += useSubs ? ',subtitles=clip_' + i + '.ass:fontsdir=fonts[v]' : '[v]';
      await ff(['-y', '-ss', String(cs), '-t', String(ce - cs), '-i', 'source.mp4', '-filter_complex', fg, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
      const p = cfg.userId + '/' + c.id + '.mp4';
      const up = await fetch(cfg.supabaseUrl + '/storage/v1/object/clips/' + p, {
        method: 'POST',
        headers: { apikey: cfg.supabaseKey, Authorization: 'Bearer ' + cfg.jwt, 'Content-Type': 'video/mp4', 'x-upsert': 'true' },
        body: fs.readFileSync(out),
      });
      if (!up.ok) throw new Error('Upload ' + up.status + ': ' + (await up.text()).slice(0, 200));
      await patch('clips', 'id=eq.' + c.id, { status: 'ready', output_path: p });
      fs.rmSync(out, { force: true });
    } catch (e) {
      await patch('clips', 'id=eq.' + c.id, { status: 'failed', reason: String(c.reason || '') + ' [render failed: ' + String(e.message).slice(0, 200) + ']' }).catch(() => {});
    }
  }

  await patch('jobs', 'id=eq.' + cfg.jobId, { status: 'done', progress: 100, stage: 'Done' });
  await patch('projects', 'id=eq.' + cfg.projectId, { status: 'done', error: trimmedNote });
}

async function stop() {
  try {
    await fetch(cfg.appUrl + '/api/stop', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.jwt }, body: JSON.stringify({ sandboxId: cfg.sandboxId }) });
  } catch (e) {}
}

main()
  .catch(async (e) => {
    const msg = String((e && e.message) || e).slice(0, 500);
    try {
      await patch('jobs', 'id=eq.' + cfg.jobId, { status: 'failed', error: msg });
      await patch('projects', 'id=eq.' + cfg.projectId, { status: 'failed', error: msg });
    } catch (e2) {}
  })
  .finally(async () => {
    await stop();
    process.exit(0);
  });
