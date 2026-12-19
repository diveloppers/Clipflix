#!/usr/bin/env node
// Renders a 10 second animation twice at the real 1080x1920 size:
//   1. silent (no narration audio)
//   2. with a mocked voice track (generated locally, never ElevenLabs)
// and checks that the sampled frames are real 1080x1920 PNGs that change.
//
// Remotion's native renderer is unavailable on Android, so this uses the
// Remotion Player in headless Chromium, exactly like test_animation_render_e2e.
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {STICKMAN_CHARACTERS} from '../remotion/animation/vocab.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = path.join(ROOT, '.artifacts', 'animation-voice-render');
const ENTRY_JS = path.join(ART, 'frame-entry.js');
const PAGE = path.join(ART, 'frame.html');
const HEADLESS = process.env.REMOTION_HEADLESS || 'chromium-browser';
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const TOTAL_FRAMES = 300;
const SAMPLES = [0, 150];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {encoding: 'utf8', ...opts});
  if (r.status !== 0) throw new Error((cmd + ' ' + args.slice(0, 6).join(' ')) + ' failed:\n' + ((r.stderr || '') + (r.stdout || '')).slice(-1600));
  return r.stdout || '';
}

function gray(file) {
  return execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {maxBuffer: 64 * 1024 * 1024});
}

function changedPixels(a, b) {
  const n = Math.min(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > 18) changed++;
  return changed;
}

function pngSize(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], {encoding: 'utf8'}));
  const s = (j.streams || [])[0] || {};
  return [Number(s.width), Number(s.height)];
}

function basePlan() {
  const pool = STICKMAN_CHARACTERS;
  return {
    title: '10 second voice render check',
    style: 'stickman',
    format: '9:16',
    targetSeconds: 10,
    language: 'en',
    style_guide: {palette: 'coral, amber, mint', mood: 'curious', line: 'clean', typography: 'bold'},
    scenes: [
      {id: 's1', narration: 'This is the first half of a ten second animation.', background: 'whiteboard', characters: [{character: pool[0].id, pose: 'talk', emotion: 'happy', actions: []}], props: [], camera: 'zoom_in', text: [{text: 'First half', style: 'pop', atWord: 0}], chart: null, callouts: [], transition: 'fade', sfx: [], mood: 'curious'},
      {id: 's2', narration: 'And this is the second half, still fully drawn.', background: 'office', characters: [{character: pool[1].id, pose: 'celebrate', emotion: 'excited', actions: []}], props: ['trophy'], camera: 'static', text: [{text: 'Second half', style: 'pop', atWord: 0}], chart: null, callouts: [], transition: 'fade', sfx: [], mood: 'happy'},
    ],
  };
}

function propsFor(withVoice) {
  const props = {
    plan: basePlan(),
    theme: 'light',
    accents: ['#ff6b6b', '#ffb703', '#48cae4'],
    captionStyle: 'pop',
    captionSize: 'large',
    captionPosition: 'lower',
    showCaptions: true,
    font: 'poppins',
    durationInFrames: TOTAL_FRAMES,
    narrationByScene: {},
    wordTimingsByScene: {},
    audioDurations: {},
    sfxByScene: {},
  };
  if (withVoice) {
    props.narrationByScene = {s1: 'mock-voice.mp3', s2: 'mock-voice.mp3'};
    props.audioDurations = {s1: 5, s2: 5};
    props.wordTimingsByScene = {
      s1: [{word: 'This', start: 0, end: 0.3}, {word: 'is', start: 0.3, end: 0.5}],
      s2: [{word: 'And', start: 0, end: 0.3}, {word: 'this', start: 0.3, end: 0.5}],
    };
  }
  return props;
}

function startServer() {
  const port = 20000 + (process.pid % 2000);
  const child = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', ART], {stdio: 'ignore'});
  const wait = async () => {
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/frame.html`); if (r.ok) return port; } catch { /* not ready */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    child.kill();
    throw new Error('local static server did not start');
  };
  return wait().then((p) => ({port: p, stop: () => child.kill()}));
}

async function render(kind, withVoice, port) {
  const dir = path.join(ART, kind);
  mkdirSync(dir, {recursive: true});
  for (const name of readdirSync(dir)) if (name.endsWith('.png')) unlinkSync(path.join(dir, name));
  const encoded = encodeURIComponent(JSON.stringify(propsFor(withVoice)));
  SAMPLES.forEach((frame, i) => {
    const shot = path.join(dir, 'frame_' + i + '.png');
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const profile = path.join(ART, `chrome-${kind}-${i}-${attempt}`);
      try {
        if (existsSync(shot)) unlinkSync(shot);
        run(HEADLESS, [
          '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
          '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
          '--user-data-dir=' + profile,
          `--window-size=${WIDTH},${HEIGHT}`, '--virtual-time-budget=8000',
          '--screenshot=' + shot,
          `http://127.0.0.1:${port}/frame.html?frame=${frame}&full=1&w=${WIDTH}&h=${HEIGHT}&props=${encoded}`,
        ], {cwd: ART, stdio: 'ignore', timeout: 120000});
        ok = existsSync(shot) && statSync(shot).size >= 2000;
      } catch { ok = false; }
    }
    if (!ok) throw new Error(`${kind}: Remotion Player did not render frame ${frame}`);
  });
  const a = path.join(dir, 'frame_0.png');
  const b = path.join(dir, 'frame_1.png');
  const [w, h] = pngSize(a);
  if (w !== WIDTH || h !== HEIGHT) throw new Error(`${kind}: expected ${WIDTH}x${HEIGHT}, got ${w}x${h}`);
  const changed = changedPixels(gray(a), gray(b));
  if (changed < 200) throw new Error(`${kind}: frames did not change (${changed} pixels)`);
  console.log(`PASS ${kind} | ${w}x${h} | ${changed} changed pixels | voice=${withVoice ? 'mocked' : 'none'}`);
}

async function main() {
  if (spawnSync(HEADLESS, ['--version'], {stdio: 'ignore'}).status !== 0) {
    console.log('SKIP voice render | ' + HEADLESS + ' is not installed');
    return;
  }
  mkdirSync(ART, {recursive: true});
  // Mocked voice: a local tone, never a real ElevenLabs request.
  run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-q:a', '4', path.join(ART, 'mock-voice.mp3')]);
  run(path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'), [
    path.join(ROOT, 'tools', 'remotionAnimationFrameEntry.jsx'),
    '--bundle', '--format=iife', '--jsx=automatic', '--outfile=' + ENTRY_JS,
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], {cwd: ROOT});
  writeFileSync(PAGE, '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}</style></head><body><div id="root"></div><script src="./frame-entry.js"></script></body></html>');
  const server = await startServer();
  try {
    await render('silent', false, server.port);
    await render('voiced', true, server.port);
  } finally {
    server.stop();
    for (const name of readdirSync(ART)) {
      if (name.startsWith('chrome-')) rmSync(path.join(ART, name), {recursive: true, force: true});
    }
  }
  process.exit(0);
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exit(1); });
