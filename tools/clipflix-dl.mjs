#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createClient } from '@supabase/supabase-js';

function die(msg) {
  console.error('Error: ' + msg);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { url: '', quality: '1080' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quality' && argv[i + 1]) { out.quality = String(argv[++i]); continue; }
    if (a === '-q' && argv[i + 1]) { out.quality = String(argv[++i]); continue; }
    if (a === '--help' || a === '-h') {
      console.log('Usage: node tools/clipflix-dl.mjs "<youtube url>" [--quality 1080]');
      process.exit(0);
    }
    if (!a.startsWith('-') && !out.url) out.url = a;
  }
  return out;
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function readConfig() {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const p = path.join(here, 'config.json');
  if (!fs.existsSync(p)) die('Missing tools/config.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

const tokenPath = path.join(os.homedir(), '.clipflix.json');

function loadTokenCache() {
  try {
    if (fs.existsSync(tokenPath)) return JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  } catch {}
  return null;
}

function saveTokenCache(obj) {
  fs.writeFileSync(tokenPath, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(tokenPath, 0o600); } catch {}
}

async function prompt(question, { silent = false } = {}) {
  const rl = readline.createInterface({ input, output });
  try {
    if (!silent) return (await rl.question(question)).trim();
    // basic hidden-ish fallback (Termux readline may not support mute; still better than echoing nothing)
    output.write(question);
    const ans = await rl.question('');
    return String(ans || '').trim();
  } finally {
    rl.close();
  }
}

async function getSession(supabase, cfg) {
  const cache = loadTokenCache();
  if (cache && cache.refresh_token && cache.supabaseUrl === cfg.supabaseUrl) {
    const { data, error } = await supabase.auth.setSession({
      access_token: cache.access_token || '',
      refresh_token: cache.refresh_token,
    });
    if (!error && data?.session) {
      saveTokenCache({ ...cache, access_token: data.session.access_token, refresh_token: data.session.refresh_token, supabaseUrl: cfg.supabaseUrl });
      return data.session;
    }
  }

  const email = process.env.CLIPFLIX_EMAIL || (await prompt('ClipFlix email: '));
  const password = process.env.CLIPFLIX_PASSWORD || (await prompt('ClipFlix password: '));
  if (!email || !password) die('Email and password are required.');
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data?.session) die('Sign in failed: ' + (error?.message || 'unknown error'));
  saveTokenCache({
    supabaseUrl: cfg.supabaseUrl,
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  return data.session;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: opts.stdio || 'pipe', maxBuffer: 20 * 1024 * 1024 });
  return r;
}

function runJson(cmd, args) {
  const r = run(cmd, args);
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').slice(-800));
  return (r.stdout || '').trim();
}

function parseDuration(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  // maybe HH:MM:SS
  const s = String(v).trim();
  const m = s.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const m2 = s.match(/^(\d+):(\d{2}(?:\.\d+)?)$/);
  if (m2) return Number(m2[1]) * 60 + Number(m2[2]);
  return null;
}

function fmtBytes(n) {
  const v = Number(n);
  if (!v || v <= 0) return '0 B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function progressBar(pct, loaded, total) {
  const w = 24;
  const p = Math.max(0, Math.min(100, pct || 0));
  const fill = Math.round((p / 100) * w);
  const bar = '[' + '#'.repeat(fill) + '-'.repeat(w - fill) + ']';
  const line = `\r${bar} ${p.toFixed(1)}%  ${fmtBytes(loaded)} / ${fmtBytes(total)}`;
  process.stdout.write(line);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.url) die('Usage: node tools/clipflix-dl.mjs "<youtube url>" [--quality 1080]');
  const quality = ['720','1080','1440','2160'].includes(String(args.quality)) ? String(args.quality) : '1080';
  const cfg = readConfig();
  if (!cfg.supabaseUrl || !cfg.supabasePublishableKey || !cfg.appUrl) die('Invalid tools/config.json');

  const supabase = createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const session = await getSession(supabase, cfg);

  // Check yt-dlp
  const ytv = run('yt-dlp', ['--version']);
  if (ytv.error || ytv.status !== 0) {
    die('yt-dlp not found. Install it first (Termux: pkg install yt-dlp ffmpeg).');
  }

  console.log('Fetching video info...');
  const metaRaw = runJson('yt-dlp', [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    args.url,
  ]);
  let meta;
  try { meta = JSON.parse(metaRaw); } catch { die('Could not read video info from yt-dlp.'); }
  const title = String(meta.title || args.url).slice(0, 300);
  const channel = String(meta.channel || meta.uploader || '').slice(0, 200) || null;
  const thumbnail = String(meta.thumbnail || '').slice(0, 1000) || null;
  const duration = parseDuration(meta.duration);

  console.log('Title:   ' + title);
  if (channel) console.log('Channel: ' + channel);
  if (duration) console.log('Duration:' + ' ' + Math.round(duration) + 's');
  console.log('Quality: ' + quality + 'p');

  const tmpDir = path.join(os.tmpdir(), 'clipflix-dl');
  fs.mkdirSync(tmpDir, { recursive: true });
  const outTpl = path.join(tmpDir, `clipflix-${Date.now()}.%(ext)s`);
  const fmt = `bv*[height<=${quality}][ext=mp4]+ba[ext=m4a]/b[height<=${quality}][ext=mp4]/bv*[height<=${quality}]+ba/b[height<=${quality}]/bv*+ba/b`;

  console.log('Downloading video...');
  const dl = spawnSync('yt-dlp', [
    '-f', fmt,
    '--merge-output-format', 'mp4',
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '-o', outTpl,
    args.url,
  ], { stdio: 'inherit' });
  if (dl.status !== 0) die('yt-dlp download failed.');

  // find downloaded file
  const files = fs.readdirSync(tmpDir).filter((n) => n.startsWith('clipflix-') && /\.(mp4|mkv|webm|m4v|mov)$/i.test(n))
    .map((n) => path.join(tmpDir, n))
    .sort((a,b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  const filePath = files[0];
  if (!filePath || !fs.existsSync(filePath)) die('Downloaded file not found.');
  const stat = fs.statSync(filePath);
  console.log('Downloaded: ' + fmtBytes(stat.size));

  // Create the project first so source parts can be stored under the user's project folder.
  const { data: sessionData } = await supabase.auth.getSession();
  const activeSession = sessionData?.session || session;
  const user = activeSession.user;
  if (!user) die('Not signed in.');
  const userId = user.id;

  console.log('Creating project...');
  const { data: project, error: perr } = await supabase.from('projects').insert({
    source_type: 'upload',
    source_url: null,
    title,
    video_title: title,
    channel,
    thumbnail_url: thumbnail,
    duration_seconds: duration,
    source_size: stat.size,
    keep_source: true,
    status: 'fetching',
    error: null,
  }).select('id').single();
  if (perr) die('Could not create project: ' + perr.message);

  // Upload to Supabase Storage in 32 MB parts using supabase-js.
  console.log('Uploading to ClipFlix storage...');
  const PART_BYTES = 32 * 1024 * 1024;
  const partCount = Math.ceil(stat.size / PART_BYTES);
  const fd = fs.openSync(filePath, 'r');
  const manifest = [];
  let uploaded = 0;
  try {
    for (let i = 0; i < partCount; i++) {
      const index = i + 1;
      const start = i * PART_BYTES;
      const len = Math.min(PART_BYTES, stat.size - start);
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, start);
      const path = `${userId}/${project.id}/part-${String(index).padStart(4, '0')}`;
      let lastErr = null;
      let ok = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const blob = new Blob([buf], { type: 'video/mp4' });
        const { error: upErr } = await supabase.storage.from('sources').upload(path, blob, {
          upsert: true,
          contentType: 'video/mp4',
          cacheControl: '3600',
        });
        if (!upErr) { ok = true; break; }
        lastErr = upErr;
        console.error(`\nPart ${index}/${partCount} attempt ${attempt} failed: ${upErr.message || upErr}`);
        if (attempt < 3) await new Promise((r) => setTimeout(r, 700 * attempt));
      }
      if (!ok) {
        try { await supabase.from('projects').delete().eq('id', project.id); } catch {}
        die(`Could not upload part ${index}/${partCount}: ${lastErr?.message || lastErr || 'unknown error'}`);
      }
      manifest.push({ path, size: len });
      uploaded += len;
      progressBar((uploaded / stat.size) * 100, uploaded, stat.size);
    }
  } finally {
    fs.closeSync(fd);
  }
  process.stdout.write('\n');

  console.log('Saving source parts...');
  const { error: updateErr } = await supabase.from('projects').update({
    source_parts: manifest,
    source_size: stat.size,
    status: 'fetched',
    error: null,
  }).eq('id', project.id);
  if (updateErr) {
    try { await supabase.from('projects').delete().eq('id', project.id); } catch {}
    die('Could not save source parts: ' + updateErr.message);
  }

  // cleanup local temp file
  try { fs.unlinkSync(filePath); } catch {}

  const projectUrl = cfg.appUrl.replace(/\/$/, '') + '/project/' + project.id;
  console.log('');
  console.log('Ready! Project created and source fetched.');
  console.log('Open: ' + projectUrl);
  console.log('');
  console.log('Next: open the link and tap "Generate clips".');
}

main().catch((e) => {
  const msg = (e && e.message) || String(e);
  console.error('Error: ' + msg);
  process.exit(1);
});
