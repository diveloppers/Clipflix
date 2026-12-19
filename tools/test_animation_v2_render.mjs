#!/usr/bin/env node
// Visual pack v2 render check: one 20 second timeline rendered twice, at
// 1080x1920 (9:16) and 1920x1080 (16:9), through the real AnimationVideo
// composition in headless Chromium (Remotion's native renderer is unavailable
// on this platform). Frames are sampled across the whole timeline, checked for
// actual change, and assembled into a 20 second video with ffmpeg.
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEMO_ANIMATION_PLAN} from '../lib/animationDemo.mjs';
import {sceneDurations, totalFrames} from '../lib/animationPlan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = path.join(ROOT, '.artifacts', 'animation-v2-render');
const ENTRY_JS = path.join(ART, 'frame-entry.js');
const PAGE = path.join(ART, 'frame.html');
const FPS = 30;
const DURATION_SEC = 20;
const HEADLESS = process.env.REMOTION_HEADLESS || 'chromium-browser';

const plan = {...DEMO_ANIMATION_PLAN, format: '9:16', scenes: DEMO_ANIMATION_PLAN.scenes.slice(0, 4)};
// Force a clean 20 second timeline: the hook's 2s hold plus 3s of narration,
// then three 5s scenes.
const audioDurations = Object.fromEntries(plan.scenes.map((s, i) => [s.id, i === 0 ? 3 : 5]));
const totalFrames20 = totalFrames(sceneDurations(plan, audioDurations));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {encoding: 'utf8', ...opts});
  if (r.status !== 0) throw new Error((cmd + ' ' + args.slice(0, 6).join(' ')) + ' failed:\n' + ((r.stderr || '') + (r.stdout || '')).slice(-1600));
  return r.stdout || '';
}

function gray(file) {
  return execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {maxBuffer: 16 * 1024 * 1024});
}

function changedPixels(a, b) {
  const n = Math.min(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > 18) changed++;
  return changed;
}

// A screenshot that is one flat color (a blank Player) must not pass just
// because it is a valid PNG.
function nonBlankPixels(buf) {
  const n = buf.length;
  if (!n) return 0;
  const base = buf[0];
  let varied = 0;
  for (let i = 0; i < n; i++) if (Math.abs(buf[i] - base) > 8) varied++;
  return varied;
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-show_entries', 'format=duration', '-of', 'json', file], {encoding: 'utf8'}));
}

function startServer() {
  const port = 22000 + (process.pid % 2000);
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

async function renderCase({width, height, label}, port) {
  const dir = path.join(ART, label);
  mkdirSync(dir, {recursive: true});
  for (const name of readdirSync(dir)) if (name.endsWith('.png')) unlinkSync(path.join(dir, name));
  const fmt = width > height ? '16:9' : '9:16';
  const props = {
    plan: {...plan, format: fmt},
    audioDurations,
    durationInFrames: totalFrames20,
    theme: 'light',
    accents: ['#ff5d5d', '#2f80ed', '#27ae60'],
    captionStyle: 'pop', captionSize: 'large', captionPosition: 'lower', showCaptions: true, font: 'poppins',
  };
  const encoded = encodeURIComponent(JSON.stringify(props));
  const frames = [30, 120, 210, 300, 390, 480, 570];
  frames.forEach((frame, i) => {
    const shot = path.join(dir, 'frame_' + String(i).padStart(3, '0') + '.png');
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      const profile = path.join(ART, `chrome-${label}-${i}-${attempt}`);
      try {
        if (existsSync(shot)) unlinkSync(shot);
        run(HEADLESS, [
          '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
          '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
          '--user-data-dir=' + profile,
          `--window-size=${width},${height}`, '--virtual-time-budget=8000',
          '--screenshot=' + shot,
          `http://127.0.0.1:${port}/frame.html?frame=${frame}&w=${width}&h=${height}&full=1&props=${encoded}`,
        ], {cwd: ART, stdio: 'ignore', timeout: 90000});
        ok = existsSync(shot) && statSync(shot).size >= 1000;
      } catch { ok = false; }
      rmSync(profile, {recursive: true, force: true});
    }
    if (!ok) throw new Error(`${label}: player did not render frame ${frame}`);
  });
  const meta = probe(path.join(dir, 'frame_000.png'));
  const stream = (meta.streams || [])[0] || {};
  if (Number(stream.width) !== width || Number(stream.height) !== height) throw new Error(`${label}: frame geometry ${stream.width}x${stream.height}, expected ${width}x${height}`);
  const first = gray(path.join(dir, 'frame_000.png'));
  const mid = gray(path.join(dir, 'frame_003.png'));
  if (nonBlankPixels(first) < first.length * 0.01) throw new Error(`${label}: first frame is blank`);
  if (nonBlankPixels(mid) < mid.length * 0.01) throw new Error(`${label}: middle frame is blank`);
  const changed = changedPixels(first, mid);
  if (changed < 500) throw new Error(`${label}: frames did not change (${changed} pixels)`);

  const out = path.join(ART, label + '_20s.mp4');
  run('ffmpeg', ['-y', '-framerate', String(frames.length / DURATION_SEC), '-i', path.join(dir, 'frame_%03d.png'), '-vf', 'fps=30', '-t', String(DURATION_SEC), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
  const vmeta = probe(out);
  const vstream = (vmeta.streams || [])[0] || {};
  const duration = Number((vmeta.format || {}).duration || 0);
  if (Number(vstream.width) !== width || Number(vstream.height) !== height) throw new Error(`${label}: video geometry ${vstream.width}x${vstream.height}`);
  if (Math.abs(duration - DURATION_SEC) > 0.6) throw new Error(`${label}: video duration ${duration}`);
  console.log(`PASS ${label} | ${width}x${height} | ${duration.toFixed(2)}s | ${vstream.nb_read_frames} frames | ${changed} changed pixels | ${statSync(out).size} bytes`);
}

async function main() {
  if (spawnSync(HEADLESS, ['--version'], {stdio: 'ignore'}).status !== 0) {
    console.log('SKIP animation v2 render | ' + HEADLESS + ' is not installed');
    return;
  }
  if (totalFrames20 !== DURATION_SEC * FPS) throw new Error(`timeline is ${totalFrames20} frames, expected ${DURATION_SEC * FPS}`);
  mkdirSync(ART, {recursive: true});
  run(path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'), [
    path.join(ROOT, 'tools', 'remotionAnimationFrameEntry.jsx'),
    '--bundle', '--format=iife', '--jsx=automatic', '--outfile=' + ENTRY_JS,
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], {cwd: ROOT});
  writeFileSync(PAGE, '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}</style></head><body><div id="root"></div><script src="./frame-entry.js"></script></body></html>');
  const server = await startServer();
  try {
    await renderCase({width: 1080, height: 1920, label: 'portrait-1080x1920'}, server.port);
    await renderCase({width: 1920, height: 1080, label: 'landscape-1920x1080'}, server.port);
  } finally {
    server.stop();
    for (const name of readdirSync(ART)) if (name.startsWith('chrome-')) rmSync(path.join(ART, name), {recursive: true, force: true});
  }
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exit(1); });
