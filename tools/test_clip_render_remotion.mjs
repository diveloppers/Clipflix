import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = path.join(ROOT, '.artifacts', 'clip-render');
const FRAMES = path.join(ART, 'remotion-frames');
const SOURCE = path.join(ART, 'source.mp4');
const ENTRY_JS = path.join(ART, 'frame-entry.js');
const PAGE = path.join(ART, 'frame.html');
const OUT = path.join(ART, 'remotion_with_overlays.mp4');
const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';
const HEADLESS = process.env.REMOTION_HEADLESS || 'chromium-browser';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {encoding: 'utf8', ...opts});
  if (r.status !== 0) {
    throw new Error((cmd + ' ' + args.slice(0, 6).join(' ')) + ' failed:\n' + ((r.stderr || '') + (r.stdout || '')).slice(-1600));
  }
  return r.stdout || '';
}

function gray(file) {
  return execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', file, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {
    maxBuffer: 8 * 1024 * 1024,
  });
}

function changedPixels(a, b) {
  const n = Math.min(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > 18) changed++;
  return changed;
}

function probe(file) {
  return JSON.parse(execFileSync(FFPROBE, [
    '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,nb_read_frames,r_frame_rate',
    '-show_entries', 'format=duration', '-of', 'json', file,
  ], {encoding: 'utf8'}));
}

function props() {
  const words = ['MAKE', 'EVERY', 'WORD', 'LAND'];
  return {
    format: '9:16',
    template: 'clip_modern',
    captionPreset: 'pop',
    captionSize: 'large',
    theme: 'viral',
    language: {code: 'en', dir: 'ltr', lang: 'en-US'},
    fps: 30,
    durationInFrames: 90,
    sourceUrl: '/source.mp4',
    clipStart: 0,
    clipEnd: 3,
    crop: {mode: 'blur', samples: []},
    captions: words.map((text, i) => ({
      text,
      startMs: i * 600,
      endMs: (i + 1) * 600,
      timestampMs: null,
      confidence: null,
    })),
    hookText: 'TEST HOOK',
    showHook: true,
    emojis: {},
    showEmojis: false,
    lowerThird: '',
    creditLine: '',
    font: 'anton',
    progressBar: true,
    titleDuration: 'full',
    titlePosition: 'top',
    titleStyle: 'pill',
    captionPositionY: 58,
    captionAnchor: 'video',
    presenter: {
      enabled: true,
      character: 'fox',
      position: 'bottom-right',
      size: 'M',
      mode: 'narrator',
      tone: 'simple',
      script: 'This clip shows how the presenter explains a video.',
      colors: {},
      custom: {imageUrl: '', mouthClosedUrl: '', mouthOpenUrl: '', hasRights: false, name: ''},
      voice: null,
      duck: {volume: 0.15, windows: [], muteDuringSpeech: false},
    },
  };
}

// Python's tiny static server is used here because Chromium's media loader
// settles reliably against it in the local sandbox; it never writes outside
// .artifacts and is stopped in the finally block below.
function startServer() {
  const port = 18000 + (process.pid % 2000);
  const child = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', ART], {
    stdio: 'ignore',
  });
  const wait = async () => {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/frame.html`);
        if (r.ok) return port;
      } catch { /* not ready yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    child.kill();
    throw new Error('local static server did not start');
  };
  return wait().then((p) => ({port: p, stop: () => child.kill()}));
}

async function main() {
  if (spawnSync(HEADLESS, ['--version'], {stdio: 'ignore'}).status !== 0) {
    console.log('SKIP remotion player render | ' + HEADLESS + ' is not installed');
    return;
  }
  mkdirSync(FRAMES, {recursive: true});
  for (const name of readdirSync(FRAMES)) {
    if (name.endsWith('.png')) unlinkSync(path.join(FRAMES, name));
  }
  if (!existsSync(SOURCE)) {
    run(FFMPEG, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k', '-shortest', SOURCE,
    ]);
  }
  run(path.join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'), [
    path.join(ROOT, 'tools', 'remotionFrameEntry.jsx'),
    '--bundle', '--format=iife', '--jsx=automatic', '--outfile=' + ENTRY_JS,
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], {cwd: ROOT});
  writeFileSync(PAGE, '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}</style></head><body><div id="root"></div><script src="./frame-entry.js"></script></body></html>');

  const server = await startServer();
  try {
    const port = server.port;
    const encoded = encodeURIComponent(JSON.stringify(props()));
    const frames = [0, 15, 30, 45, 60, 75];
    frames.forEach((frame, i) => {
      const shot = path.join(FRAMES, 'frame_' + String(i).padStart(3, '0') + '.png');
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        const profile = path.join(ART, 'chrome-profile-' + i + '-' + attempt);
        try {
          if (existsSync(shot)) unlinkSync(shot);
          // Chromium's child processes inherit pipes, so do not wait for stdout
          // EOF; a hard timeout keeps a stalled browser from hanging the test.
          run(HEADLESS, [
            '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
            '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
            '--user-data-dir=' + profile,
            '--window-size=540,960', '--virtual-time-budget=4000',
            '--screenshot=' + shot,
            `http://127.0.0.1:${port}/frame.html?frame=${frame}&props=${encoded}`,
          ], {cwd: ART, stdio: 'ignore', timeout: 45000});
          ok = existsSync(shot) && statSync(shot).size >= 1000;
        } catch {
          ok = false;
        }
      }
      if (!ok) throw new Error('Remotion Player did not render frame ' + frame);
    });

    // Same frames without title/captions: any pixel difference is an overlay.
    const plain = {...props(), hookText: '', showHook: false, captions: []};
    const plainEncoded = encodeURIComponent(JSON.stringify(plain));
    [0, 30].forEach((frame, i) => {
      const shot = path.join(FRAMES, 'plain_' + i + '.png');
      run(HEADLESS, [
        '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
        '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
        '--user-data-dir=' + path.join(ART, 'chrome-plain-' + i),
        '--window-size=540,960', '--virtual-time-budget=4000',
        '--screenshot=' + shot,
        `http://127.0.0.1:${port}/frame.html?frame=${frame}&props=${plainEncoded}`,
      ], {cwd: ART, stdio: 'ignore', timeout: 45000});
      if (!existsSync(shot)) throw new Error('plain compare frame ' + i + ' missing');
    });
    for (const [overlay, base, label] of [
      [path.join(FRAMES, 'frame_000.png'), path.join(FRAMES, 'plain_0.png'), 'title'],
      [path.join(FRAMES, 'frame_002.png'), path.join(FRAMES, 'plain_1.png'), 'caption'],
    ]) {
      const changed = changedPixels(gray(overlay), gray(base));
      if (changed < 300) throw new Error(label + ' overlay did not render (' + changed + ' changed pixels)');
      console.log('PASS remotion ' + label + ' overlay | ' + changed + ' changed pixels');
    }

    // Presenter on vs off at the same frame: the cartoon character must draw.
    const noPresenter = {...props(), presenter: {...props().presenter, enabled: false}};
    const noPresenterEncoded = encodeURIComponent(JSON.stringify(noPresenter));
    const noPresenterShot = path.join(FRAMES, 'no_presenter.png');
    run(HEADLESS, [
      '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
      '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
      '--user-data-dir=' + path.join(ART, 'chrome-no-presenter'),
      '--window-size=540,960', '--virtual-time-budget=4000',
      '--screenshot=' + noPresenterShot,
      `http://127.0.0.1:${port}/frame.html?frame=30&props=${noPresenterEncoded}`,
    ], {cwd: ART, stdio: 'ignore', timeout: 45000});
    if (!existsSync(noPresenterShot)) throw new Error('no-presenter compare frame missing');
    const presenterChanged = changedPixels(gray(path.join(FRAMES, 'frame_002.png')), gray(noPresenterShot));
    if (presenterChanged < 300) throw new Error('presenter did not render (' + presenterChanged + ' changed pixels)');
    console.log('PASS remotion presenter overlay | ' + presenterChanged + ' changed pixels');

    // 6 sampled frames across 3s, then duplicated to 30fps for inspection.
    run(FFMPEG, [
      '-y', '-framerate', '2', '-i', path.join(FRAMES, 'frame_%03d.png'),
      '-vf', 'fps=30', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT,
    ]);

    const meta = probe(OUT);
    const stream = (meta.streams || [])[0] || {};
    const width = Number(stream.width || 0);
    const height = Number(stream.height || 0);
    const count = Number(stream.nb_read_frames || 0);
    const duration = Number((meta.format || {}).duration || 0);
    if (width !== 540 || height !== 960) throw new Error('unexpected preview geometry: ' + width + 'x' + height);
    if (!(2.5 <= duration && duration <= 3.5)) throw new Error('unexpected duration: ' + duration);
    if (count < 60) throw new Error('too few frames: ' + count);
    console.log('PASS remotion player render | ' + width + 'x' + height + ' | ' + duration.toFixed(2) + 's | ' +
      count + ' frames | ' + statSync(OUT).size + ' bytes');
    console.log('NOTE native @remotion/renderer is unavailable on Android (unsupported platform); frames came from the same ClipAnimated composition through the Remotion Player in headless Chromium.');
  } finally {
    server.stop();
    // Throwaway browser profiles are only needed while Chromium is running.
    for (const name of readdirSync(ART)) {
      if (name.startsWith('chrome-')) rmSync(path.join(ART, name), {recursive: true, force: true});
    }
  }
  process.exit(0);
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exit(1); });
