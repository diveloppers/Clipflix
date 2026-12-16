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

function safeMsg(s) {
  let out = String(s || '');
  if (cfg.ytdlpProxy) out = out.split(cfg.ytdlpProxy).join('[proxy]');
  if (cfg.ytCookies) out = out.split(cfg.ytCookies).join('[cookies]');
  return out;
}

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

function run(cmd, args, opts = {}) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '';
    let err = '';
    const cap = (d, to) => (to === 'out' ? (out = (out + d.toString()).slice(-12000)) : (err = (err + d.toString()).slice(-12000)));
    p.stdout.on('data', (d) => cap(d, 'out'));
    p.stderr.on('data', (d) => cap(d, 'err'));
    p.on('close', (code) => res({ code, out, err }));
  });
}

function parseHeight(q) {
  const n = parseInt(String(q || '1080'), 10);
  if (n === 720 || n === 1080 || n === 1440 || n === 2160) return n;
  return 1080;
}

function pickSourceFile() {
  const files = fs.readdirSync('.').filter((f) => /^source\./.test(f));
  if (!files.length) return null;
  // prefer mp4, then mkv, then anything
  files.sort((a, b) => {
    const score = (f) => (f.endsWith('.mp4') ? 0 : f.endsWith('.mkv') ? 1 : f.endsWith('.webm') ? 2 : 3);
    return score(a) - score(b);
  });
  return files[0];
}
async function fetchYtMeta(ytdlpPath) {
  const base = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--js-runtimes', 'node',
    '--remote-components', 'ejs:github',
  ];
  const r = await run(ytdlpPath, [...base, cfg.sourceUrl]);
  if (r.code !== 0) {
    // retry once without remote-components in case flag not supported by some build (unlikely for latest)
    const r2 = await run(ytdlpPath, ['--dump-single-json', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', cfg.sourceUrl]);
    const raw = r2.code === 0 ? r2.out : r.out;
    if (!raw || !raw.trim()) return null;
    try { return JSON.parse(raw.trim().split(NL).filter(Boolean).slice(-1)[0]); } catch { return null; }
  }
  const raw = (r.out || '').trim();
  if (!raw) return null;
  try {
    // dump-single-json outputs one JSON object
    return JSON.parse(raw);
  } catch {
    // try last line
    try { return JSON.parse(raw.split(NL).filter(Boolean).slice(-1)[0]); } catch { return null; }
  }
}

function buildYtFormat(height) {
  const h = parseHeight(height);
  // Prefer mp4 video+audio, then any container up to height, then best
  return [
    `bv*[height<=${h}][ext=mp4]+ba[ext=m4a]`,
    `b[height<=${h}][ext=mp4]`,
    `bv*[height<=${h}]+ba/b[height<=${h}]`,
    `bv*+ba/b`,
  ].join('/');
}

function ytStrategyArgs(strategy, height) {
  const h = parseHeight(height);
  const fmt = buildYtFormat(h);
  const base = [
    '--no-playlist',
    '--no-warnings',
    '--js-runtimes', 'node',
    '--remote-components', 'ejs:github',
    '--retries', '5',
    '--fragment-retries', '5',
    '--extractor-retries', '3',
    '--concurrent-fragments', '1',
    '-f', fmt,
    '-o', 'source.%(ext)s',
    '--print', 'after_move:filepath',
  ];
  if (cfg.ytdlpProxy && (strategy.useProxy || strategy.name === 'proxy')) base.push('--proxy', cfg.ytdlpProxy);

  // client strategies
  const clients = {
    default: null,
    web_safari: 'web_safari',
    mweb: 'mweb',
    tv_embedded: 'tv_embedded',
    android: 'android',
  };
  const client = clients[strategy.client || 'default'];
  if (client) base.push('--extractor-args', `youtube:player_client=${client}`);

  if (strategy.cookies) {
    base.push('--cookies', 'cookies.txt');
  }
  base.push(cfg.sourceUrl);
  return base;
}

async function downloadYoutube() {
  const ytdlpPath = './yt-dlp';
  const dl = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux', { redirect: 'follow' });
  if (!dl.ok) throw new Error('Could not download YouTube downloader (HTTP ' + dl.status + ')');
  await pipeline(Readable.fromWeb(dl.body), fs.createWriteStream(ytdlpPath));
  fs.chmodSync(ytdlpPath, 0o755);

  await step(4, 'Reading video info', 'downloading');
  let meta = null;
  try {
    meta = await fetchYtMeta(ytdlpPath);
  } catch (e) {
    // non-fatal, continue to download attempt
    meta = null;
  }

  const metaPatch = {};
  if (meta) {
    if (meta.title) metaPatch.video_title = String(meta.title).slice(0, 300);
    if (meta.channel || meta.uploader) metaPatch.channel = String(meta.channel || meta.uploader).slice(0, 200);
    if (meta.thumbnail) metaPatch.thumbnail_url = String(meta.thumbnail).slice(0, 1000);
    if (meta.duration) metaPatch.duration_seconds = Number(meta.duration);
    // keep project title in sync if it's still the raw URL
    if (meta.title && (!cfg.projectTitle || cfg.projectTitle === cfg.sourceUrl)) metaPatch.title = String(meta.title).slice(0, 300);
  }
  // Save meta early so UI can show it right away
  if (Object.keys(metaPatch).length) {
    await patch('projects', 'id=eq.' + cfg.projectId, metaPatch).catch(() => {});
  }

  // If video is long, note it but we still download then trim (per spec "only process the first 60 minutes")
  const metaDur = meta && meta.duration ? Number(meta.duration) : 0;
  if (metaDur > 3600) {
    await step(5, 'Video is over 60 minutes - will process first 60 minutes', 'downloading');
  }

  const strategies = [
    { name: 'default', client: 'default' },
    { name: 'web_safari client', client: 'web_safari' },
    { name: 'mweb client', client: 'mweb' },
    { name: 'tv_embedded client', client: 'tv_embedded' },
    { name: 'android client', client: 'android' },
  ];
  if (cfg.ytCookies && String(cfg.ytCookies).trim()) {
    fs.writeFileSync('cookies.txt', String(cfg.ytCookies));
    strategies.push({ name: 'cookies', client: 'default', cookies: true });
    strategies.push({ name: 'cookies+tv_embedded', client: 'tv_embedded', cookies: true });
  }
  if (cfg.ytdlpProxy && String(cfg.ytdlpProxy).trim()) {
    strategies.push({ name: 'proxy', client: 'default', useProxy: true });
    strategies.push({ name: 'proxy+mweb', client: 'mweb', useProxy: true });
  }

  const errors = [];
  let lastErr = '';
  for (let i = 0; i < strategies.length; i++) {
    const s = strategies[i];
    await step(5 + Math.min(10, i), `Downloading YouTube video (attempt ${i + 1}/${strategies.length}: ${s.name})`, 'downloading');
    // clean previous partial downloads
    for (const f of fs.readdirSync('.')) {
      if (f.startsWith('source.') && !f.endsWith('.json')) try { fs.rmSync(f, { force: true }); } catch {}
    }
    const args = ytStrategyArgs(s, cfg.quality);
    const r = await run(ytdlpPath, args);
    const produced = pickSourceFile();
    if (r.code === 0 && produced && fs.existsSync(produced) && fs.statSync(produced).size > 0) {
      // if not mp4, try to remux to mp4 when possible, else keep as-is (mkv/webm ok for ffmpeg)
      if (!produced.endsWith('.mp4')) {
        const remuxed = 'source.mp4';
        const remux = await run(ffmpegPath, ['-y', '-i', produced, '-c', 'copy', '-movflags', '+faststart', remuxed]);
        if (remux.code === 0 && fs.existsSync(remuxed) && fs.statSync(remuxed).size > 0) {
          if (remuxed !== produced) try { fs.rmSync(produced, { force: true }); } catch {}
        } else {
          // remux failed (e.g. VP9/AV1 in mp4 container) - try mkv
          const mkv = 'source.mkv';
          const remuxMkv = await run(ffmpegPath, ['-y', '-i', produced, '-c', 'copy', mkv]);
          if (remuxMkv.code === 0 && fs.existsSync(mkv) && fs.statSync(mkv).size > 0) {
            if (mkv !== produced) try { fs.rmSync(produced, { force: true }); } catch {}
          }
          // else keep original produced file
        }
      }
      const finalFile = pickSourceFile();
      if (finalFile) return finalFile;
    }
    lastErr = safeMsg((r.err || '') + NL + (r.out || '')).slice(-800);
    errors.push(`[${s.name}] ${lastErr.slice(-300)}`);
  }

  // All strategies failed
  const reason = lastErr || 'unknown error';
  const short = reason.slice(-500);
  const detail = errors.map((e) => e.slice(-200)).join(' | ').slice(-800);
  const msg = 'YouTube blocked the download from the cloud. Download the video on your phone and upload the file instead.';
  const err = new Error(msg);
  err.detail = short;
  err.fullDetail = detail;
  throw err;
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

async function llmCall({ model, system, user, temperature = 0.3, jsonMode = true, tag = 'llm' }) {
  const t0 = Date.now();
  const body = { model, temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  // DeepSeek supports response_format json_object
  if (jsonMode) body.response_format = { type: 'json_object' };
  const isDeepSeek = String(model).startsWith('deepseek-') || String(model).includes('deepseek');
  const url = isDeepSeek && cfg.deepseekKey ? 'https://api.deepseek.com/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (isDeepSeek && cfg.deepseekKey ? cfg.deepseekKey : cfg.openrouterKey) };
  if (!isDeepSeek) { headers['HTTP-Referer'] = cfg.appUrl; headers['X-Title'] = 'ClipFlix'; }
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 300));
  let text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  text = text.replace(new RegExp('<think>[^]*?</think>', 'g'), '').trim();
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  const parsed = a >= 0 && b > a ? JSON.parse(text.slice(a, b + 1)) : JSON.parse(text);
  await insert('ai_logs', { project_id: cfg.projectId, model: (isDeepSeek ? 'deepseek/' : '') + model, prompt_tokens: j.usage && j.usage.prompt_tokens, completion_tokens: j.usage && j.usage.completion_tokens, latency_ms: Date.now() - t0, success: true, error: tag }).catch(() => {});
  return parsed;
}

async function llm(user, opts = {}) {
  let last = '';
  const chain = [];
  if (cfg.deepseekKey) chain.push({ model: cfg.deepseekModel || 'deepseek-chat', provider: 'deepseek' });
  for (const m of (cfg.models || [])) chain.push({ model: m, provider: 'openrouter' });
  if (!chain.length) chain.push({ model: 'deepseek/deepseek-chat-v3-0324:free', provider: 'openrouter' });

  for (const item of chain) {
    const t0 = Date.now();
    try {
      const isDeepSeek = item.provider === 'deepseek';
      const body = { model: item.model, temperature: opts.temperature ?? 0.3, messages: [{ role: 'system', content: opts.system || SYSTEM }, { role: 'user', content: user }] };
      if (opts.jsonMode !== false) body.response_format = { type: 'json_object' };
      const url = isDeepSeek ? 'https://api.deepseek.com/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
      const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (isDeepSeek ? cfg.deepseekKey : cfg.openrouterKey) };
      if (!isDeepSeek) { headers['HTTP-Referer'] = cfg.appUrl; headers['X-Title'] = 'ClipFlix'; }
      const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 300));
      let text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      text = text.replace(new RegExp('<think>[^]*?</think>', 'g'), '').trim();
      const a = text.indexOf('{');
      const b = text.lastIndexOf('}');
      const parsed = a >= 0 && b > a ? JSON.parse(text.slice(a, b + 1)) : JSON.parse(text);
      await insert('ai_logs', { project_id: cfg.projectId, model: (isDeepSeek ? 'deepseek/' : '') + item.model, prompt_tokens: j.usage && j.usage.prompt_tokens, completion_tokens: j.usage && j.usage.completion_tokens, latency_ms: Date.now() - t0, success: true, error: null }).catch(() => {});
      return parsed;
    } catch (e) {
      last = item.model + ': ' + e.message;
      await insert('ai_logs', { project_id: cfg.projectId, model: (item.provider === 'deepseek' ? 'deepseek/' : '') + item.model, latency_ms: Date.now() - t0, success: false, error: String(e.message).slice(0, 300) }).catch(() => {});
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

function assEscape(s) {
  return String(s || '').replace(/[{}]/g, '').replace(/\\/g, '').replace(/\r?\n/g, ' ').trim();
}

function assColor(hex, fallback) {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  const v = m ? m[1] : fallback;
  const r = v.slice(0, 2);
  const g = v.slice(2, 4);
  const b = v.slice(4, 6);
  return '&H00' + b.toUpperCase() + g.toUpperCase() + r.toUpperCase() + '&';
}

function captionStyleOpts(options) {
  const style = (options && options.captionStyle) || 'bold';
  if (style === 'minimal') {
    return { font: 'DejaVu Sans', size: 58, primary: '&H00FFFFFF&', outline: '&H00000000&', border: 3, shadow: 0, bold: 0, marginV: 420 };
  }
  if (style === 'clean') {
    return { font: 'DejaVu Sans', size: 68, primary: '&H00FFFFFF&', outline: '&H00000000&', border: 5, shadow: 1, bold: -1, marginV: 620 };
  }
  // bold yellow (default)
  return { font: 'Anton', size: 84, primary: '&H00FFFFFF&', outline: '&H00000000&', border: 7, shadow: 3, bold: 0, marginV: 640, highlight: '&H00D4FF&' };
}

function makeAss(ws, off, hookText, options) {
  const st = captionStyleOpts(options);
  const hookOn = !(options && options.hookOverlay === false);
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${st.font},${st.size},${st.primary},${st.primary},${st.outline},&H80000000,${st.bold},0,0,0,100,100,1,0,1,${st.border},${st.shadow},2,60,60,${st.marginV},1`,
    `Style: Hook,DejaVu Sans,62,&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H64000000,-1,0,0,0,100,100,0,0,3,4,0,8,80,80,180,1`,
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join(NL);
  const clean = (x) => assEscape(x).toUpperCase();
  const ev = [];
  if (hookOn && hookText) {
    const hook = assEscape(hookText).slice(0, 90);
    ev.push('Dialogue: 1,' + ts(0) + ',' + ts(Math.min(3, 3.0)) + ',Hook,,0,0,0,,' + hook);
  }
  for (let g = 0; g < ws.length; g += 3) {
    const grp = ws.slice(g, g + 3);
    for (let k = 0; k < grp.length; k++) {
      const stt = Math.max(0, grp[k].s - off);
      const ent = Math.max(stt + 0.05, (k < grp.length - 1 ? grp[k + 1].s - off : grp[k].e - off + 0.25));
      let txt;
      if (st.highlight) {
        txt = grp.map((w, j) => (j === k ? '{' + BS + 'c' + st.highlight + '}' + clean(w.w) + '{' + BS + 'c' + st.primary + '}' : clean(w.w))).join(' ');
      } else {
        txt = grp.map((w) => clean(w.w)).join(' ');
      }
      ev.push('Dialogue: 0,' + ts(stt) + ',' + ts(ent) + ',Default,,0,0,0,,' + txt);
    }
  }
  return head + NL + ev.join(NL) + NL;
}

function smartTrimWindow(words, start, end) {
  // Find words inside the candidate window
  const inWin = words.filter((w) => w.e > start - 0.2 && w.s < end + 0.2);
  if (!inWin.length) return { start, end, words: [] };
  let first = 0;
  // drop leading filler words
  while (first < inWin.length - 1 && /^(um+|uh+|erm+|hmm+|ah+)$/i.test(String(inWin[first].w || '').trim().replace(/[^a-z']/gi, ''))) {
    first++;
  }
  const used = inWin.slice(first);
  if (!used.length) return { start, end, words: inWin };
  const s = Math.max(0, used[0].s - 0.15);
  const e = Math.max(s + 1, used[used.length - 1].e + 0.35);
  return { start: s, end: e, words: used };
}

function detectJumpCuts(words, start, end) {
  // returns segments [{s,e}] with silences > 0.8s removed
  const ws = words.filter((w) => w.s >= start - 0.05 && w.e <= end + 0.05).sort((a,b)=>a.s-b.s);
  if (ws.length < 2) return null;
  const segs = [];
  let curS = Math.max(start, ws[0].s - 0.1);
  let lastE = ws[0].e;
  for (let i = 1; i < ws.length; i++) {
    const gap = ws[i].s - lastE;
    if (gap > 0.8) {
      // cut silence: end current segment a bit after last word, start next before next word
      const cutEnd = Math.min(end, lastE + 0.2);
      if (cutEnd - curS > 0.3) segs.push({ s: curS, e: cutEnd });
      curS = Math.max(curS, ws[i].s - 0.1);
      lastE = ws[i].e;
    } else {
      lastE = Math.max(lastE, ws[i].e);
    }
  }
  const finalEnd = Math.min(end, lastE + 0.35);
  if (finalEnd - curS > 0.3) segs.push({ s: curS, e: finalEnd });
  // only useful if we actually removed something meaningful
  const total = segs.reduce((a, s) => a + (s.e - s.s), 0);
  const original = end - start;
  if (segs.length < 2 || total >= original - 0.5) return null;
  return segs;
}

function remapWordsForSegments(words, segs) {
  // remap word timestamps into concatenated timeline
  const out = [];
  let offset = 0;
  for (const seg of segs) {
    for (const w of words) {
      if (w.s >= seg.s - 0.05 && w.e <= seg.e + 0.05) {
        out.push({ w: w.w, s: (w.s - seg.s) + offset, e: (w.e - seg.s) + offset });
      }
    }
    offset += (seg.e - seg.s);
  }
  return out;
}
async function main() {
  let trimmedNote = null;
  const options = cfg.options && typeof cfg.options === 'object' ? cfg.options : {};
  await del('clips', 'project_id=eq.' + cfg.projectId);
  await del('transcripts', 'project_id=eq.' + cfg.projectId);

  await step(2, cfg.sourceType === 'youtube' ? 'Preparing YouTube download' : 'Downloading video', 'downloading');
  let sourceFile = 'source.mp4';
  if (cfg.sourceType === 'youtube') {
    sourceFile = await downloadYoutube();
  } else {
    const r = await fetch(cfg.sourceUrl, { redirect: 'follow' });
    if (!r.ok) throw new Error('Could not download video: HTTP ' + r.status);
    // try to infer extension
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const ext = ct.includes('webm') ? 'webm' : ct.includes('matroska') || ct.includes('mkv') ? 'mkv' : ct.includes('quicktime') ? 'mov' : 'mp4';
    sourceFile = 'source.' + ext;
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(sourceFile));
  }

  // normalize to a local file path we know
  if (!sourceFile || !fs.existsSync(sourceFile)) {
    const picked = pickSourceFile();
    if (!picked) throw new Error('Downloaded file missing');
    sourceFile = picked;
  }

  let dur = await duration(sourceFile);
  if (!dur) throw new Error('Could not read this video file');
  // Save duration early (especially useful for non-youtube)
  await patch('projects', 'id=eq.' + cfg.projectId, { duration_seconds: dur }).catch(() => {});

  if (dur > 3600) {
    await step(8, 'Trimming to first 60 minutes', 'downloading');
    const ext = sourceFile.split('.').pop() || 'mp4';
    const trimmed = 'trimmed.' + ext;
    let trimmedOk = false;
    try {
      await ff(['-y', '-i', sourceFile, '-t', '3600', '-c', 'copy', trimmed]);
      trimmedOk = fs.existsSync(trimmed) && fs.statSync(trimmed).size > 0;
    } catch (e) {
      trimmedOk = false;
    }
    if (!trimmedOk) {
      try { fs.rmSync(trimmed, { force: true }); } catch {}
      await ff(['-y', '-i', sourceFile, '-t', '3600', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', trimmed]);
      trimmedOk = fs.existsSync(trimmed) && fs.statSync(trimmed).size > 0;
    }
    if (!trimmedOk) throw new Error('Could not trim video to 60 minutes');
    try { fs.rmSync(sourceFile, { force: true }); } catch {}
    fs.renameSync(trimmed, 'source.' + ext);
    sourceFile = pickSourceFile() || ('source.' + ext);
    dur = await duration(sourceFile) || 3600;
    trimmedNote = 'Only the first 60 minutes were processed.';
    await patch('projects', 'id=eq.' + cfg.projectId, { duration_seconds: dur, error: trimmedNote }).catch(() => {});
  }

  await step(10, 'Extracting audio', 'transcribing');
  // use a consistent name for ffmpeg steps
  const workSource = sourceFile;
  await ff(['-y', '-i', workSource, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'segment', '-segment_time', '1200', '-reset_timestamps', '1', 'aud_%03d.mp3']);
  const parts = fs.readdirSync('.').filter((f) => f.startsWith('aud_') && f.endsWith('.mp3')).sort();
  if (!parts.length) throw new Error('This video has no audio track');
  const words = [];
  const segs = [];
  let language = null;
  for (let i = 0; i < parts.length; i++) {
    await step(12 + Math.round((23 * i) / parts.length), 'Transcribing (' + (i + 1) + '/' + parts.length + ')', 'transcribing');
    const t = await groq(parts[i], i * 1200);
    words.push(...t.words);
    segs.push(...t.segs);
    language = language || t.language;
  }
  if (!segs.length) throw new Error('No speech found in this video');
  const fullText = segs.map((s) => s.t).join(' ');
  const segRows = segs.map((s) => ({ start: s.s, end: s.e, text: s.t, s: s.s, e: s.e, t: s.t }));
  await insert('transcripts', { project_id: cfg.projectId, language, words, segments: segRows, full_text: fullText });

  // Insights (Part B) - map-reduce summary/chapters/topics
  await step(37, 'Building insights', 'analyzing');
  let insights = { summary: null, chapters: [], topics: [] };
  try {
    const windowMin = 15;
    const winSec = windowMin * 60;
    const windows = [];
    for (let t0 = 0; t0 < dur; t0 += winSec) {
      const chunk = segs.filter((s) => s.s >= t0 && s.s < t0 + winSec).map((s) => '[' + Math.round(s.s) + 's] ' + s.t).join(' ');
      if (chunk.trim().length > 40) windows.push({ start: t0, text: chunk.slice(0, 6000) });
    }
    const partials = [];
    for (let i = 0; i < windows.length; i++) {
      await step(37 + Math.round((6 * i) / Math.max(1, windows.length)), 'Summarizing section ' + (i + 1) + '/' + windows.length, 'analyzing');
      const p = await llm(
        'Summarize this video section. Return JSON: {"summary":"1-2 sentences","chapters":[{"start":<seconds number>,"title":"short title"}],"topics":["topic1","topic2"]}. Keep chapters within this section. Section starts at ' + windows[i].start + ' seconds.' + NL + windows[i].text,
        { system: 'You summarize videos. Reply with ONLY valid JSON.', tag: 'insights-window', jsonMode: true, temperature: 0.2 }
      ).catch(() => null);
      if (p) partials.push(p);
    }
    if (partials.length) {
      const combined = await llm(
        'Combine these section summaries into one result. Return JSON: {"summary":"short paragraph (2-4 sentences)","chapters":[{"start":<seconds number>,"title":"short chapter title"}],"topics":["3-8 short topics"]}. Chapters must be chronological and cover the whole video. Use seconds for start.' + NL + JSON.stringify(partials).slice(0, 12000),
        { system: 'You summarize videos. Reply with ONLY valid JSON.', tag: 'insights-combine', jsonMode: true, temperature: 0.2 }
      ).catch(() => null);
      const src = combined || partials[0] || {};
      insights.summary = String(src.summary || partials.map((p) => p.summary || '').filter(Boolean).join(' ')).slice(0, 2000) || null;
      const rawCh = Array.isArray(src.chapters) ? src.chapters : partials.flatMap((p) => Array.isArray(p.chapters) ? p.chapters : []);
      const seen = new Set();
      insights.chapters = rawCh
        .map((c) => ({ start: Math.max(0, Math.round(Number(c.start) || 0)), title: String(c.title || '').slice(0, 120) }))
        .filter((c) => c.title && !seen.has(c.start + '|' + c.title) && (seen.add(c.start + '|' + c.title) || true))
        .sort((a, b) => a.start - b.start)
        .slice(0, 40);
      const rawTopics = Array.isArray(src.topics) ? src.topics : partials.flatMap((p) => Array.isArray(p.topics) ? p.topics : []);
      const tSeen = new Set();
      insights.topics = rawTopics.map((t) => String(t).trim().slice(0, 60)).filter((t) => t && !tSeen.has(t.toLowerCase()) && (tSeen.add(t.toLowerCase()) || true)).slice(0, 12);
    }
  } catch (e) {
    // insights are best-effort
    await insert('ai_logs', { project_id: cfg.projectId, model: 'insights', success: false, error: String(e.message || e).slice(0, 300) }).catch(() => {});
  }
  await patch('projects', 'id=eq.' + cfg.projectId, { summary: insights.summary, chapters: insights.chapters, topics: insights.topics }).catch(() => {});

  await step(45, 'Finding viral moments', 'analyzing');
  const lens = String(cfg.clipLen || '30-60').split('-').map(Number);
  const minL = lens[0] || 30;
  const maxL = lens[1] || 60;
  const WIN = 900;
  const OV = 60;
  const cands = [];
  for (let t0 = 0; t0 < dur; t0 += WIN - OV) {
    const lines = segs.filter((s) => s.e > t0 && s.s < t0 + WIN).map((s) => '[' + Math.round(s.s) + '] ' + s.t).join(NL);
    if (lines.length >= 200) {
      const out = await llm('Find up to 4 clips, each between ' + minL + ' and ' + maxL + ' seconds long. Times are in seconds from the start of the video. Transcript (each line starts with its start time in seconds):' + NL + lines, { tag: 'candidates', temperature: 0.4 });
      for (const c of (out && out.clips) || []) cands.push(c);
    }
    await step(45 + Math.min(10, Math.round((10 * t0) / Math.max(1, dur))), 'Finding viral moments', 'analyzing');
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
  let list = cands
    .map((c) => ({ ...c, start: near(Number(c.start), 's'), end: near(Number(c.end), 'e') }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .map((c) => { if (c.end - c.start > maxL + 10) c.end = c.start + maxL; return c; })
    .filter((c) => c.end - c.start >= Math.max(8, minL * 0.6) && c.end <= dur + 1);

  // Two-pass judging (Part B #11)
  let judged = list.map((c) => ({ ...c, hookScore: Number(c.score) || 50, emotionScore: Number(c.score) || 50, completenessScore: Number(c.score) || 50, shareabilityScore: Number(c.score) || 50 }));
  try {
    if (list.length > 1) {
      await step(56, 'Scoring clips globally', 'analyzing');
      const pack = list.slice(0, 40).map((c, i) => ({
        i,
        start: Math.round(c.start * 10) / 10,
        end: Math.round(c.end * 10) / 10,
        title: String(c.title || '').slice(0, 100),
        hook: String(c.hook || '').slice(0, 180),
        reason: String(c.reason || '').slice(0, 200),
        transcript: segs.filter((s) => s.e > c.start && s.s < c.end).map((s) => s.t).join(' ').slice(0, 500),
      }));
      const scored = await llm(
        'Score these candidate short-video clips. Return JSON {"clips":[{"i":<index>,"hook":0-100,"emotion":0-100,"completeness":0-100,"shareability":0-100,"title":"short catchy title","hookText":"opening line","reason":"why it works"}]}. Be strict and spread scores.' + NL + JSON.stringify(pack),
        { system: 'You are an expert short-form video editor judging viral potential. Reply with ONLY valid JSON.', tag: 'judge', temperature: 0.2 }
      );
      const byI = new Map();
      for (const s of ((scored && scored.clips) || [])) byI.set(Number(s.i), s);
      judged = list.map((c, i) => {
        const s = byI.get(i) || {};
        const hookScore = clampScore(s.hook, c.score);
        const emotionScore = clampScore(s.emotion, c.score);
        const completenessScore = clampScore(s.completeness, c.score);
        const shareabilityScore = clampScore(s.shareability, c.score);
        const final = Math.round(hookScore * 0.35 + emotionScore * 0.2 + completenessScore * 0.2 + shareabilityScore * 0.25);
        return {
          ...c,
          hookScore, emotionScore, completenessScore, shareabilityScore,
          score: final,
          title: String(s.title || c.title || '').slice(0, 120),
          hook: String(s.hookText || c.hook || '').slice(0, 300),
          reason: String(s.reason || c.reason || '').slice(0, 400),
        };
      });
    }
  } catch (e) {
    await insert('ai_logs', { project_id: cfg.projectId, model: 'judge', success: false, error: String(e.message || e).slice(0, 300) }).catch(() => {});
  }

  // Smart trim based on words
  judged = judged.map((c) => {
    const trimmed = smartTrimWindow(words, c.start, c.end);
    let start = trimmed.start;
    let end = trimmed.end;
    if (end - start > maxL + 2) end = start + maxL;
    if (end - start < Math.max(8, minL * 0.6)) { start = c.start; end = c.end; }
    return { ...c, start, end };
  }).filter((c) => c.end > c.start && c.end <= dur + 1);

  // sort and pick non-overlapping, spread across video (max 2 per 10 min)
  judged.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  const bucketCount = (t) => picked.filter((p) => Math.floor(((p.start + p.end) / 2) / 600) === Math.floor(((t.start + t.end) / 2) / 600)).length;
  const picked = [];
  for (const c of judged) {
    if (picked.length >= (cfg.maxClips || 5)) break;
    const clash = picked.some((p) => Math.min(p.end, c.end) - Math.max(p.start, c.start) > 0.3 * Math.min(p.end - p.start, c.end - c.start));
    if (clash) continue;
    if (bucketCount(c) >= 2) continue;
    picked.push(c);
  }
  // second pass without bucket limit if we got too few
  if (picked.length < Math.min(2, cfg.maxClips || 5)) {
    for (const c of judged) {
      if (picked.length >= (cfg.maxClips || 5)) break;
      if (picked.includes(c)) continue;
      const clash = picked.some((p) => Math.min(p.end, c.end) - Math.max(p.start, c.start) > 0.3 * Math.min(p.end - p.start, c.end - c.start));
      if (!clash) picked.push(c);
    }
  }
  if (!picked.length) throw new Error('The AI found no usable clips in this video');

  const clips = await insert('clips', picked.map((c) => ({
    project_id: cfg.projectId,
    start_seconds: c.start,
    end_seconds: c.end,
    score: clampScore(c.score, 50),
    title: String(c.title || '').slice(0, 120),
    hook: String(c.hook || '').slice(0, 300),
    reason: String(c.reason || '').slice(0, 400),
    status: 'rendering',
    breakdown: {
      hook: clampScore(c.hookScore, c.score),
      emotion: clampScore(c.emotionScore, c.score),
      completeness: clampScore(c.completenessScore, c.score),
      shareability: clampScore(c.shareabilityScore, c.score),
    },
  })));

  // Post copy (Part B #14) - one extra call per clip, best-effort
  await step(60, 'Writing post copy', 'rendering');
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    try {
      const transcriptSnippet = segs.filter((s) => s.e > Number(c.start_seconds) && s.s < Number(c.end_seconds)).map((s) => s.t).join(' ').slice(0, 700);
      const copy = await llm(
        `Create post copy for this short clip. Return JSON {"tiktok":{"title":"","description":"","hashtags":["#..."]},"youtube":{"title":"","description":"","hashtags":["#..."]},"instagram":{"title":"","description":"","hashtags":["#..."]}}. Keep titles punchy, descriptions 1-2 sentences, 5-10 relevant hashtags each.\nClip title: ${c.title}\nHook: ${c.hook}\nTranscript: ${transcriptSnippet}`,
        { system: 'You write viral social media post copy. Reply with ONLY valid JSON.', tag: 'post-copy', temperature: 0.5 }
      );
      await patch('clips', 'id=eq.' + c.id, { post_copy: copy }).catch(() => {});
      clips[i].post_copy = copy;
    } catch (e) {
      // ignore
    }
  }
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
    await step(65 + Math.round((33 * i) / clips.length), 'Rendering clip ' + (i + 1) + ' of ' + clips.length, 'rendering');
    try {
      const out = 'clip_' + i + '.mp4';
      const cs = Number(c.start_seconds);
      const ce = Number(c.end_seconds);
      const cw = words.filter((w) => w.s >= cs - 0.05 && w.e <= ce + 0.05);
      const hookOn = !(options && options.hookOverlay === false);
      const useSubs = cw.length > 0; // render subs even without Anton (fallback font in ASS)
      const doJumpCuts = !!(options && options.jumpCuts);

      const renderOne = async (segsToRender, assWords, outName, label) => {
        const assName = 'clip_' + i + (label || '') + '.ass';
        if (useSubs) fs.writeFileSync(assName, makeAss(assWords, 0, c.hook, { ...options, hookOverlay: hookOn }));
        const vfBase = "[0:v]split=2[a][b];[a]scale=216:384:force_original_aspect_ratio=increase,crop=216:384,boxblur=6:2,scale=1080:1920[bg];[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2";
        if (!segsToRender) {
          // simple single-range render
          const fg = vfBase + (useSubs ? ",subtitles=" + assName + ":fontsdir=fonts[v]" : "[v]");
          await ff(['-y', '-ss', String(cs), '-t', String(ce - cs), '-i', workSource, '-filter_complex', fg, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outName]);
          return;
        }
        // jump-cut render: trim segments and concat
        // build filter_complex
        const partsV = [];
        const partsA = [];
        let fc = '';
        segsToRender.forEach((seg, idx) => {
          const ss = seg.s.toFixed(3);
          const to = seg.e.toFixed(3);
          fc += `[0:v]trim=start=${ss}:end=${to},setpts=PTS-STARTPTS,split=2[${idx}a][${idx}b];`;
          fc += `[${idx}a]scale=216:384:force_original_aspect_ratio=increase,crop=216:384,boxblur=6:2,scale=1080:1920[${idx}bg];`;
          fc += `[${idx}b]scale=1080:1920:force_original_aspect_ratio=decrease[${idx}fg];`;
          fc += `[${idx}bg][${idx}fg]overlay=(W-w)/2:(H-h)/2[${idx}v];`;
          fc += `[0:a]atrim=start=${ss}:end=${to},asetpts=PTS-STARTPTS[${idx}aout];`;
          partsV.push(`[${idx}v]`);
          partsA.push(`[${idx}aout]`);
        });
        fc += `${partsV.join('')}${partsA.join('')}concat=n=${segsToRender.length}:v=1:a=1[cv][ca];`;
        if (useSubs) fc += `[cv]subtitles=${assName}:fontsdir=fonts[v]`;
        else fc += `[cv]null[v]`;
        // when using concat audio, map [ca]
        await ff(['-y', '-i', workSource, '-filter_complex', fc, '-map', '[v]', '-map', '[ca]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outName]);
      };

      let rendered = false;
      if (doJumpCuts) {
        const jcSegs = detectJumpCuts(words, cs, ce);
        if (jcSegs && jcSegs.length > 1) {
          const remapped = remapWordsForSegments(words, jcSegs);
          try {
            await renderOne(jcSegs, remapped, out, '_jc');
            rendered = true;
          } catch (e) {
            // fall back to normal render
            try { fs.rmSync(out, { force: true }); } catch {}
            rendered = false;
          }
        }
      }
      if (!rendered) {
        // normal render with smart-trimmed window (captions use clip-relative times)
        const assWords = cw.map((w) => ({ w: w.w, s: w.s - cs, e: w.e - cs }));
        await renderOne(null, assWords, out, '');
      }

      const p = cfg.userId + '/' + c.id + '.mp4';
      const up = await fetch(cfg.supabaseUrl + '/storage/v1/object/clips/' + p, {
        method: 'POST',
        headers: { apikey: cfg.supabaseKey, Authorization: 'Bearer ' + cfg.jwt, 'Content-Type': 'video/mp4', 'x-upsert': 'true' },
        body: fs.readFileSync(out),
      });
      if (!up.ok) throw new Error('Upload ' + up.status + ': ' + (await up.text()).slice(0, 200));
      await patch('clips', 'id=eq.' + c.id, { status: 'ready', output_path: p });
      try { fs.rmSync(out, { force: true }); } catch {}
    } catch (e) {
      await patch('clips', 'id=eq.' + c.id, { status: 'failed', reason: String(c.reason || '') + ' [render failed: ' + String(e.message).slice(0, 200) + ']' }).catch(() => {});
    }
  }

  await patch('jobs', 'id=eq.' + cfg.jobId, { status: 'done', progress: 100, stage: 'Done' });
  await patch('projects', 'id=eq.' + cfg.projectId, { status: 'done', error: trimmedNote });
}

function clampScore(v, fallback) {
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, Math.min(100, Math.round(n)));
  const fb = Number(fallback);
  if (Number.isFinite(fb)) return Math.max(0, Math.min(100, Math.round(fb)));
  return 50;
}

async function stop() {
  try {
    await fetch(cfg.appUrl + '/api/stop', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.jwt }, body: JSON.stringify({ sandboxId: cfg.sandboxId }) });
  } catch (e) {}
}

main()
  .catch(async (e) => {
    const msg = safeMsg(e && e.message ? e.message : String(e)).slice(0, 800);
    const detail = safeMsg(e && e.detail ? e.detail : '').slice(0, 500);
    const full = msg + (detail ? ' | detail: ' + detail : '');
    await patch('jobs', 'id=eq.' + cfg.jobId, { status: 'failed', error: full }).catch(() => {});
    await patch('projects', 'id=eq.' + cfg.projectId, { status: 'failed', error: full }).catch(() => {});
    console.error(e);
  })
  .finally(async () => {
    await stop();
    setTimeout(() => process.exit(0), 500);
  });
