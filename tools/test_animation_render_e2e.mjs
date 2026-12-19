#!/usr/bin/env node
// End-to-end animation render check on this platform.
//
// Remotion's native renderer is unavailable on Android, so (like
// test_clip_render_remotion.mjs) this renders the real AnimationVideo
// composition through the Remotion Player in headless Chromium, samples frames
// across a full 10 second timeline, checks that the drawing actually changes,
// and assembles the sampled frames into a 10 second video with ffmpeg.
//
// 3D is skipped: @remotion/three is not installed in this deployment.
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {STICKMAN_CHARACTERS, CARTOON_CHARACTERS} from '../remotion/animation/vocab.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = path.join(ROOT, '.artifacts', 'animation-render');
const ENTRY_JS = path.join(ART, 'frame-entry.js');
const PAGE = path.join(ART, 'frame.html');
const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';
const HEADLESS = process.env.REMOTION_HEADLESS || 'chromium-browser';
const DURATION_SEC = 10;
const FPS = 30;
const TOTAL_FRAMES = DURATION_SEC * FPS;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {encoding: 'utf8', ...opts});
  if (r.status !== 0) throw new Error((cmd + ' ' + args.slice(0, 6).join(' ')) + ' failed:\n' + ((r.stderr || '') + (r.stdout || '')).slice(-1600));
  return r.stdout || '';
}

function gray(file) {
  return execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', file, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {maxBuffer: 8 * 1024 * 1024});
}

function changedPixels(a, b) {
  const n = Math.min(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > 18) changed++;
  return changed;
}

function probe(file) {
  return JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-show_entries', 'format=duration', '-of', 'json', file], {encoding: 'utf8'}));
}

function makePlan(style, scenes, extra = {}) {
  return {
    title: `${style} 10 second test`,
    style,
    format: '9:16',
    targetSeconds: DURATION_SEC,
    language: 'en',
    style_guide: {palette: 'coral, amber, mint', mood: 'curious', line: 'clean', typography: 'bold'},
    scenes: scenes.map((s, i) => ({
      id: `s${i + 1}`,
      narration: s.narration,
      background: s.background,
      characters: [{character: s.character, pose: s.pose, emotion: s.emotion, actions: []}],
      props: s.props || [],
      camera: s.camera || 'static',
      text: [{text: s.narration.split(' ').slice(0, 3).join(' '), style: 'pop', atWord: 0}],
      chart: null,
      callouts: i === 1 ? [{type: 'circle', x: 0.5, y: 0.5, label: ''}] : [],
      transition: s.transition || 'fade',
      sfx: s.sfx || [],
      mood: 'curious',
      ...extra,
    })),
  };
}

function propsFor(style) {
  const pool = style === 'cartoon' ? CARTOON_CHARACTERS : STICKMAN_CHARACTERS;
  const scenes = [
    {narration: 'Every big idea starts with one small question.', background: 'whiteboard', character: pool[0].id, pose: 'think', emotion: 'thinking', props: ['lightbulb'], camera: 'zoom_in', transition: 'fade', sfx: ['pop']},
    {narration: 'We test it, we draw it, and we learn something new.', background: 'office', character: pool[1].id, pose: 'walk', emotion: 'happy', props: ['chart'], camera: 'pan_right', transition: 'wipe', sfx: ['whoosh']},
    {narration: 'Then the answer clicks into place.', background: 'abstract_gradient', character: pool[2].id, pose: 'celebrate', emotion: 'excited', props: ['trophy'], camera: 'zoom_in', transition: 'zoom_through', sfx: ['ding']},
  ];
  return {
    plan: makePlan(style, scenes),
    theme: style === 'cartoon' ? 'light' : 'dark',
    accents: ['#ff6b6b', '#ffb703', '#48cae4'],
    captionStyle: 'pop',
    captionSize: 'large',
    captionPosition: 'lower',
    showCaptions: true,
    font: 'poppins',
    durationInFrames: TOTAL_FRAMES,
  };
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

async function renderStyle(style, port) {
  const dir = path.join(ART, style);
  mkdirSync(dir, {recursive: true});
  for (const name of readdirSync(dir)) if (name.endsWith('.png')) unlinkSync(path.join(dir, name));
  const props = propsFor(style);
  const encoded = encodeURIComponent(JSON.stringify(props));
  // 12 samples across the full 10 seconds = one every 25 frames.
  const frames = Array.from({length: 12}, (_, i) => i * 25);
  frames.forEach((frame, i) => {
    const shot = path.join(dir, 'frame_' + String(i).padStart(3, '0') + '.png');
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const profile = path.join(ART, `chrome-${style}-${i}-${attempt}`);
      try {
        if (existsSync(shot)) unlinkSync(shot);
        run(HEADLESS, [
          '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
          '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
          '--user-data-dir=' + profile,
          '--window-size=360,640', '--virtual-time-budget=5000',
          '--screenshot=' + shot,
          `http://127.0.0.1:${port}/frame.html?frame=${frame}&props=${encoded}`,
        ], {cwd: ART, stdio: 'ignore', timeout: 60000});
        ok = existsSync(shot) && statSync(shot).size >= 1000;
      } catch { ok = false; }
    }
    if (!ok) throw new Error(`${style}: Remotion Player did not render frame ${frame}`);
  });
  const first = path.join(dir, 'frame_000.png');
  const mid = path.join(dir, 'frame_005.png');
  const changed = changedPixels(gray(first), gray(mid));
  if (changed < 200) throw new Error(`${style}: the animation did not change between frames (${changed} pixels)`);

  const out = path.join(ART, style + '_10s.mp4');
  run(FFMPEG, ['-y', '-framerate', String(frames.length / DURATION_SEC), '-i', path.join(dir, 'frame_%03d.png'), '-vf', 'fps=30', '-t', String(DURATION_SEC), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
  const meta = probe(out);
  const stream = (meta.streams || [])[0] || {};
  const duration = Number((meta.format || {}).duration || 0);
  if (Number(stream.width) !== 360 || Number(stream.height) !== 640) throw new Error(`${style}: unexpected geometry ${stream.width}x${stream.height}`);
  if (Math.abs(duration - DURATION_SEC) > 0.6) throw new Error(`${style}: unexpected duration ${duration}`);
  if (Number(stream.nb_read_frames || 0) < DURATION_SEC * FPS * 0.9) throw new Error(`${style}: too few frames`);
  console.log(`PASS ${style} 10s render | 360x640 | ${duration.toFixed(2)}s | ${stream.nb_read_frames} frames | ${changed} changed pixels | ${statSync(out).size} bytes`);
}

async function main() {
  if (spawnSync(HEADLESS, ['--version'], {stdio: 'ignore'}).status !== 0) {
    console.log('SKIP animation render | ' + HEADLESS + ' is not installed');
    return;
  }
  mkdirSync(ART, {recursive: true});
  run(path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'), [
    path.join(ROOT, 'tools', 'remotionAnimationFrameEntry.jsx'),
    '--bundle', '--format=iife', '--jsx=automatic', '--outfile=' + ENTRY_JS,
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], {cwd: ROOT});
  writeFileSync(PAGE, '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}</style></head><body><div id="root"></div><script src="./frame-entry.js"></script></body></html>');
  const server = await startServer();
  try {
    for (const style of ['stickman', 'cartoon']) await renderStyle(style, server.port);
    console.log('SKIP 3D beta render | @remotion/three is not installed in this deployment');
  } finally {
    server.stop();
    for (const name of readdirSync(ART)) {
      if (name.startsWith('chrome-')) rmSync(path.join(ART, name), {recursive: true, force: true});
    }
  }
  process.exit(0);
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exit(1); });
