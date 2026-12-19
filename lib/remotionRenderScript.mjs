// Detached render script copied into the Remotion sandbox by /api/start.
// It downloads private Supabase objects with the user's JWT, serves them to
// the renderer over a local Range-capable HTTP server, renders with Remotion,
// uploads finished mp4s to the Supabase 'clips' bucket over REST, reports
// progress to jobs/projects/clips, and stops its own sandbox via /api/stop.
// No Vercel Blob APIs are used anywhere.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {renderMedia, renderStill, selectComposition} from '@remotion/renderer';
import {safeClipProps, safeStoryProps} from './remotionSchema.mjs';
import {presenterFallbackWarning} from './presenter.mjs';
import {sceneDurations, sceneStarts} from './lib/animationPlan.mjs';
import {initialVideoKbps, nextKbpsForSize, retryPlan, animationStoragePath} from './animationRenderPolicy.mjs';

// In the Vercel sandbox the bundle is served at this path. Other workers
// (GitHub Actions) set REMOTION_SERVE_URL to a local bundle directory.
const SERVE_URL = process.env.REMOTION_SERVE_URL || '/vercel/sandbox/remotion-bundle';
const OUTPUT_LIMIT = 48 * 1024 * 1024;

const job = JSON.parse(await fsp.readFile('render-job.json', 'utf8'));
const KIND = job.kind === 'story' ? 'story' : (job.kind === 'animation' ? 'animation' : 'clips');
const specs = Array.isArray(job.specs) ? job.specs : [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log('[remotion-render] ' + msg);
const round2 = (n) => Math.round(n * 100) / 100;
// Render concurrency follows the sandbox vCPU count (4 on Hobby).
const VCPUS = Math.max(1, Math.min(8, Number(job.vcpus) || 4));

function combineWarnings(items) {
  const out = [];
  for (const item of items) {
    const text = String(item || '').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out.join(' | ').slice(0, 2000);
}

function authHeaders(extra = {}) {
  // serviceKey is only set by the GitHub worker, where a render can outlive
  // the user JWT. App API calls keep using job.jwt.
  const key = job.serviceKey || job.jwt;
  return {
    apikey: job.serviceKey || job.supabaseKey || '',
    Authorization: 'Bearer ' + key,
    ...extra,
  };
}

async function rest(pathname, method = 'GET', body) {
  const r = await fetch(`${job.supabaseUrl}/rest/v1/${pathname}`, {
    method,
    headers: authHeaders({
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`REST ${method} ${pathname} -> ${r.status} ${text.slice(0, 250)}`);
  return text ? JSON.parse(text) : null;
}

async function patch(table, filter, body) {
  return rest(`${table}?${filter}`, 'PATCH', body);
}

async function insert(table, body) {
  const rows = await rest(table, 'POST', body);
  return Array.isArray(rows) ? rows[0] : rows;
}

async function jobUpdate(body) {
  try {
    if (!job.jobId) return;
    if (body && (body.status === 'done' || body.status === 'failed')) {
      await patchWithRetry('jobs', 'id=eq.' + job.jobId, body);
    } else {
      await patch('jobs', 'id=eq.' + job.jobId, body);
    }
  } catch (e) {
    log('job update failed: ' + (e && e.message ? e.message : String(e)));
  }
}

async function projectUpdate(body) {
  try {
    if (body && (body.status === 'done' || body.status === 'failed')) {
      await patchWithRetry('projects', 'id=eq.' + job.projectId, body);
    } else {
      await patch('projects', 'id=eq.' + job.projectId, body);
    }
  } catch (e) {
    log('project update failed: ' + (e && e.message ? e.message : String(e)));
  }
}

// Final status writes retry 3 times with backoff, then warn and continue: a
// finished render must never be turned into a failure by a transient error.
async function patchWithRetry(table, filter, body, attempts = 3) {
  let last = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await patch(table, filter, body);
    } catch (e) {
      last = e;
      if (i < attempts - 1) await sleep(500 * (2 ** i));
    }
  }
  log(`final ${table} update failed after ${attempts} attempts: ` + (last && last.message ? last.message : String(last)));
  return null;
}

function encodePath(objectPath) {
  return String(objectPath || '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

async function fetchStorageBuffer(bucket, objectPath) {
  const enc = encodePath(objectPath);
  const urls = [
    `${job.supabaseUrl}/storage/v1/object/authenticated/${bucket}/${enc}`,
    `${job.supabaseUrl}/storage/v1/object/${bucket}/${enc}`,
  ];
  let last = '';
  for (const url of urls) {
    try {
      const r = await fetch(url, {
        headers: authHeaders(),
      });
      if (!r.ok) {
        last = 'HTTP ' + r.status;
        continue;
      }
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      last = e && e.message ? e.message : String(e);
    }
  }
  throw new Error('Could not download stored file: ' + last);
}

async function downloadObject(objectPath, dest, buckets) {
  let last = null;
  for (const bucket of buckets) {
    try {
      const buf = await fetchStorageBuffer(bucket, objectPath);
      await fsp.writeFile(dest, buf);
      return buf.length;
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error('Could not download stored file');
}

function normalizeStoragePath(raw) {
  let p = String(raw || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) {
    const m = p.match(/\/storage\/v1\/object\/(?:public\/|authenticated\/|sign\/)?([^/]+)\/(.+?)(?:\?|$)/);
    if (!m) return '';
    p = decodeURIComponent(m[2]);
  }
  p = p.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!p || p.includes('..') || /[?#]/.test(p)) return '';
  const prefix = String(job.outputBucket || 'clips') + '/';
  if (p.startsWith(prefix)) p = p.slice(prefix.length);
  return p;
}

async function storageRemoveVerified(paths) {
  const bucket = job.outputBucket || 'clips';
  const all = [...new Set((paths || []).map(normalizeStoragePath).filter(Boolean))].sort();
  const removed = [];
  const failed = [];
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50);
    let ok = false;
    let last = '';
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const r = await fetch(`${job.supabaseUrl}/storage/v1/object/${bucket}`, {
          method: 'DELETE',
          headers: authHeaders({'Content-Type': 'application/json'}),
          body: JSON.stringify({prefixes: batch}),
        });
        if (r.ok || r.status === 404) { ok = true; break; }
        last = 'HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200);
      } catch (e) {
        last = e && e.message ? e.message : String(e);
      }
      if (!ok) await sleep(350 * (attempt + 1));
    }
    if (ok) removed.push(...batch);
    else for (const p of batch) failed.push({path: p, error: last || 'remove failed'});
  }
  return {ok: failed.length === 0, removed, failed};
}

function outputRefPaths(ref) {
  if (!ref || typeof ref !== 'object') return [];
  if (ref.path) return [String(ref.path)];
  const parts = Array.isArray(ref.parts) ? ref.parts : [];
  return parts.map((p) => String(p?.path || p || '')).filter(Boolean);
}

function editorOldPaths() {
  const editor = job.editor && typeof job.editor === 'object' ? job.editor : null;
  if (!editor) return [];
  const out = new Set();
  const previous = editor.previousOutputs && typeof editor.previousOutputs === 'object' ? editor.previousOutputs : {};
  for (const ref of Object.values(previous)) {
    for (const p of outputRefPaths(ref)) out.add(p);
  }
  if (editor.previousPrimaryPath) out.add(String(editor.previousPrimaryPath));
  return [...out];
}

async function activeClipPaths(clipId) {
  const rows = await rest(`clips?id=eq.${encodeURIComponent(clipId)}&select=outputs,output_path,storage_path,thumbnail_path&limit=1`);
  const clip = Array.isArray(rows) && rows.length ? rows[0] : {};
  const out = new Set();
  const outputs = clip.outputs && typeof clip.outputs === 'object' ? clip.outputs : {};
  for (const ref of Object.values(outputs)) {
    for (const p of outputRefPaths(ref)) out.add(p);
  }
  for (const key of ['output_path', 'storage_path', 'thumbnail_path']) {
    if (clip[key]) out.add(String(clip[key]));
  }
  return out;
}

async function verifyUploaded(signed, expectedSize) {
  if (!signed?.downloadUrl) return {ok: true, note: 'no verification URL'};
  const checkSize = (value) => {
    const n = Number(value);
    return !Number.isFinite(n) || n === expectedSize ? {ok: true} : {ok: false, error: `Uploaded size ${n} does not match ${expectedSize}`};
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(signed.downloadUrl, {method: 'HEAD'});
      if (r.ok) return checkSize(r.headers.get('content-length'));
      if (r.status === 404) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      // Some storage endpoints reject HEAD: ask for one byte with a Range.
      const g = await fetch(signed.downloadUrl, {headers: {Range: 'bytes=0-0'}});
      if (g.ok) {
        const range = g.headers.get('content-range') || '';
        const total = range.includes('/') ? range.split('/')[1] : g.headers.get('content-length');
        return checkSize(total);
      }
      return {ok: false, error: 'Verification HTTP ' + (g.status || r.status)};
    } catch (e) {
      await sleep(400 * (attempt + 1));
    }
  }
  return {ok: false, error: 'Uploaded object could not be verified'};
}

async function uploadAsset(localFile, storagePath, contentType = 'video/mp4') {
  const enc = encodePath(storagePath);
  const buf = await fsp.readFile(localFile);
  if (buf.length > OUTPUT_LIMIT) {
    throw new Error('Output is larger than the 48 MB Supabase Storage limit.');
  }
  const signed = job.signedUploads && job.signedUploads[storagePath];
  let last = '';
  if (signed && signed.signedUrl) {
    // No user JWT needed: the signed URL is valid for about 2 hours.
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await fetch(signed.signedUrl, {
          method: 'PUT',
          headers: {'Content-Type': contentType, 'x-upsert': 'true'},
          body: buf,
        });
        if (r.ok) {
          const check = await verifyUploaded(signed, buf.length);
          if (check.ok) {
            return {
              storage: 'supabase',
              path: storagePath,
              size: buf.length,
              contentType,
              publicUrl: `${job.supabaseUrl}/storage/v1/object/public/${job.outputBucket}/${enc}`,
            };
          }
          last = 'Upload verification failed: ' + check.error;
        } else {
          const text = (await r.text()).slice(0, 200);
          last = `Upload ${r.status}: ${text}`;
          if (r.status === 400 || r.status === 403 || r.status === 413) break;
        }
      } catch (e) {
        last = e && e.message ? e.message : String(e);
      }
      if (attempt < 4) await sleep(500 * (2 ** (attempt - 1)));
    }
    throw new Error('Upload failed after 4 attempts: ' + (last || 'unknown error'));
  }
  // Legacy JWT upload (kept for jobs started before signed URLs existed).
  const url = `${job.supabaseUrl}/storage/v1/object/${job.outputBucket}/${enc}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, {
        method: 'PUT',
        headers: authHeaders({'Content-Type': contentType, 'x-upsert': 'true'}),
        body: buf,
      });
      if (r.ok) {
        return {
          storage: 'supabase',
          path: storagePath,
          size: buf.length,
          contentType,
          publicUrl: `${job.supabaseUrl}/storage/v1/object/public/${job.outputBucket}/${enc}`,
        };
      }
      const text = (await r.text()).slice(0, 200);
      last = `Upload ${r.status}: ${text}`;
      if (r.status === 400 || r.status === 413) throw new Error(last);
    } catch (e) {
      last = e && e.message ? e.message : String(e);
      if (String(last).startsWith('Upload 400') || String(last).startsWith('Upload 413')) throw e;
    }
    await sleep(1000 * attempt);
  }
  throw new Error(last || 'Upload failed');
}

async function uploadClip(localFile, storagePath) {
  return uploadAsset(localFile, storagePath, 'video/mp4');
}

function contentTypeFor(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a' || ext === '.aac') return 'audio/mp4';
  return 'application/octet-stream';
}

function startAssetServer(assets) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          });
          res.end();
          return;
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const file = assets.get(url.pathname);
        if (!file) {
          res.writeHead(404, {'Access-Control-Allow-Origin': '*'});
          res.end('not found');
          return;
        }
        const stat = await fsp.stat(file);
        const type = contentTypeFor(file);
        const range = req.headers.range;
        if (range) {
          const m = /bytes=(\d*)-(\d*)/.exec(String(range));
          let start = m && m[1] ? parseInt(m[1], 10) : 0;
          let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
          if (!Number.isFinite(start) || start < 0) start = 0;
          if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
          if (start > end) {
            res.writeHead(416, {'Content-Range': `bytes */${stat.size}`, 'Access-Control-Allow-Origin': '*'});
            res.end();
            return;
          }
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': type,
            'Access-Control-Allow-Origin': '*',
          });
          if (req.method === 'HEAD') res.end();
          else fs.createReadStream(file, {start, end}).pipe(res);
          return;
        }
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Content-Type': type,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
        });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(file).pipe(res);
      } catch (e) {
        try {
          res.writeHead(500, {'Access-Control-Allow-Origin': '*'});
          res.end(String(e && e.message ? e.message : e));
        } catch {}
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function prepareSource(assets) {
  const parts = Array.isArray(job.sourceParts) ? job.sourceParts : [];
  if (!parts.length) throw new Error('No stored source video parts found.');
  const sourceFile = path.resolve('source.mp4');
  try {
    await fsp.rm(sourceFile, {force: true});
  } catch {}
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const partPath = part && typeof part === 'object' ? part.path : String(part || '');
    if (!partPath) throw new Error('A stored source part is missing.');
    const buf = await fetchStorageBuffer(job.sourceBucket || 'sources', partPath);
    const want = part && typeof part === 'object' ? Number(part.size || 0) : 0;
    if (want && buf.length !== want) throw new Error('A stored source part is incomplete.');
    await fsp.appendFile(sourceFile, buf);
    total += buf.length;
  }
  if (job.sourceSize && total !== Number(job.sourceSize)) {
    throw new Error('The stored source parts do not match the expected size.');
  }
  assets.set('/source.mp4', sourceFile);
  log(`source ready (${total} bytes)`);
}

async function prepareStoryAssets(assets) {  await fsp.mkdir('work_assets', {recursive: true});
  const lookup = [];
  for (let si = 0; si < specs.length; si++) {
    const rawScenes = specs[si] && specs[si].props && Array.isArray(specs[si].props.scenes) ? specs[si].props.scenes : [];
    const entries = [];
    for (let i = 0; i < rawScenes.length; i++) {
      const sc = rawScenes[i] || {};
      let imageRoute = '';
      if (sc.imageUrl && sc.imageUrl !== 'sample' && !/^https?:/i.test(String(sc.imageUrl))) {
        const rel = `asset_${si}_${i}_img.jpg`;
        const dest = path.join('work_assets', rel);
        try {
          await downloadObject(sc.imageUrl, dest, [job.outputBucket || 'clips', 'sources']);
          assets.set('/' + rel, path.resolve(dest));
          imageRoute = '/' + rel;
        } catch (e) {
          log(`story image ${i + 1} download failed: ${e && e.message ? e.message : e}`);
        }
      }
      let audioRoute = '';
      if (sc.narrationUrl) {
        const rawAudio = String(sc.narrationUrl || '');
        if (/^https?:/i.test(rawAudio)) {
          // Signed/public URL: use directly (signed URLs are created at render time).
          audioRoute = rawAudio;
        } else {
          const rel = `asset_${si}_${i}_voice.mp3`;
          const dest = path.join('work_assets', rel);
          try {
            await downloadObject(rawAudio, dest, [job.outputBucket || 'clips', 'sources']);
            assets.set('/' + rel, path.resolve(dest));
            audioRoute = '/' + rel;
          } catch (e) {
            log(`story audio ${i + 1} download failed: ${e && e.message ? e.message : e}`);
          }
        }
      }
      entries.push({imageRoute, audioRoute});
    }
    lookup.push(entries);
  }
  return lookup;
}

// Animation narration, mixed scene audio and synthesized SFX live in the clips
// bucket. Download them once and serve them from the local asset server.
async function prepareAnimationAssets(assets, specs) {
  await fsp.mkdir('work_assets', {recursive: true});
  const out = [];
  let counter = 0;
  for (let si = 0; si < specs.length; si++) {
    const props = (specs[si] && specs[si].props) || {};
    const narrationByScene = {};
    const sfxByScene = {};
    for (const [sceneId, value] of Object.entries(props.narrationByScene || {})) {
      const raw = String(value || '');
      if (!raw) continue;
      if (/^https?:/i.test(raw) || raw.startsWith('/')) { narrationByScene[sceneId] = raw; continue; }
      const rel = `anim_${si}_${counter++}_voice.mp3`;
      const dest = path.join('work_assets', rel);
      try {
        await downloadObject(raw, dest, [job.outputBucket || 'clips', 'sources']);
        assets.set('/' + rel, path.resolve(dest));
        narrationByScene[sceneId] = '/' + rel;
      } catch (e) {
        log(`animation narration ${sceneId} download failed: ${e && e.message ? e.message : e}`);
      }
    }
    for (const [sceneId, map] of Object.entries(props.sfxByScene || {})) {
      sfxByScene[sceneId] = {};
      for (const [id, value] of Object.entries(map || {})) {
        const raw = String(value || '');
        if (!raw) continue;
        if (/^https?:/i.test(raw) || raw.startsWith('/')) { sfxByScene[sceneId][id] = raw; continue; }
        const rel = `anim_${si}_${counter++}_${id}.wav`;
        const dest = path.join('work_assets', rel);
        try {
          await downloadObject(raw, dest, [job.outputBucket || 'clips', 'sources']);
          assets.set('/' + rel, path.resolve(dest));
          sfxByScene[sceneId][id] = '/' + rel;
        } catch (e) {
          log(`animation sfx ${id} download failed: ${e && e.message ? e.message : e}`);
        }
      }
    }
    out.push({narrationByScene, sfxByScene});
  }
  return out;
}

// Presenter voice audio and custom character images live in the clips bucket
// (under {userId}/avatars/). Download them and serve them from the local asset
// server, rewriting the prop paths to local routes.
async function preparePresenterAssets(assets, specs) {
  const cache = new Map();
  let counter = 0;
  const rewrite = async (value, fallbackExt) => {
    const raw = String(value || '').trim();
    if (!raw || /^https?:/i.test(raw) || raw.startsWith('/')) return raw;
    if (cache.has(raw)) return cache.get(raw);
    const ext = path.extname(raw) || fallbackExt;
    const rel = `presenter_${counter++}${ext}`;
    const dest = path.join('work_assets', rel);
    await fsp.mkdir('work_assets', {recursive: true});
    await downloadObject(raw, dest, [job.outputBucket || 'clips', 'sources']);
    assets.set('/' + rel, path.resolve(dest));
    cache.set(raw, '/' + rel);
    return '/' + rel;
  };
  for (const spec of specs) {
    const props = spec && spec.props;
    const presenter = props && props.presenter;
    if (!presenter || presenter.enabled !== true) continue;
    if (presenter.voice && presenter.voice.audioUrl) {
      presenter.voice.audioUrl = await rewrite(presenter.voice.audioUrl, '.mp3');
    }
    if (presenter.custom && typeof presenter.custom === 'object') {
      for (const key of ['imageUrl', 'mouthClosedUrl', 'mouthOpenUrl']) {
        if (presenter.custom[key]) presenter.custom[key] = await rewrite(presenter.custom[key], '.png');
      }
    }
  }
}

function buildProps(spec, specIndex, baseUrl, storyLookup, animationLookup) {
  if (KIND === 'animation') {
    const props = JSON.parse(JSON.stringify(spec.props || {}));
    const entry = (animationLookup && animationLookup[specIndex]) || {};
    const narration = {};
    for (const [id, route] of Object.entries(entry.narrationByScene || {})) {
      narration[id] = /^https?:/i.test(String(route)) ? route : baseUrl + route;
    }
    props.narrationByScene = narration;
    const sfx = {};
    for (const [sceneId, map] of Object.entries(entry.sfxByScene || {})) {
      sfx[sceneId] = {};
      for (const [id, route] of Object.entries(map || {})) {
        sfx[sceneId][id] = /^https?:/i.test(String(route)) ? route : baseUrl + route;
      }
    }
    props.sfxByScene = sfx;
    return props;
  }
  const parsed = KIND === 'story' ? safeStoryProps(spec.props) : safeClipProps(spec.props);
  if (!parsed.success) {
    log('invalid ' + KIND + ' props, using safe defaults: ' + parsed.errors.join('; ').slice(0, 400));
  }
  const props = {...parsed.props};
  if (KIND === 'story') {
    const entries = (storyLookup && storyLookup[specIndex]) || [];
    props.scenes = props.scenes.map((scene, i) => {
      const entry = entries[i] || {};
      const srcImage = entry.imageRoute ? baseUrl + entry.imageRoute : (scene.imageUrl || '');
      const srcAudio = entry.audioRoute
        ? (/^https?:/i.test(String(entry.audioRoute)) ? entry.audioRoute : baseUrl + entry.audioRoute)
        : '';
      return {
        ...scene,
        imageUrl: /^https?:/i.test(String(srcImage)) ? srcImage : baseUrl + '/asset_missing.jpg',
        narrationUrl: srcAudio,
      };
    });
  } else {
    props.sourceUrl = baseUrl + '/source.mp4';
  }
  return props;
}

function stageLabel(spec, index, total, extra = '') {
  if (KIND === 'story') return 'Rendering animated story';
  if (KIND === 'animation') return 'Rendering animation' + (extra ? ` · ${extra}` : '');
  const fmt = spec && spec.format ? ` (${spec.format})` : '';
  return `Rendering animated clip ${index + 1} of ${total}${fmt}`;
}

async function renderSpec(spec, index, total, props, timings) {
  const compositionId = KIND === 'story' ? 'StoryAnimated' : (KIND === 'animation' ? 'AnimationVideo' : 'ClipAnimated');
  const outFile = KIND === 'story'
    ? 'out_story.mp4'
    : (KIND === 'animation'
      ? 'out_animation.mp4'
      : `out_clip_${spec.clipId || index}_${String(spec.format || '9:16').replace(/:/g, 'x')}.mp4`);
  const composition = await selectComposition({
    serveUrl: SERVE_URL,
    id: compositionId,
    inputProps: props,
    chromeMode: 'headless-shell',
    logLevel: 'error',
  });
  const durSec = Math.max(0.5, composition.durationInFrames / composition.fps);
  const target = Math.min(Number(job.outputTargetBytes || 46 * 1024 * 1024), 42 * 1024 * 1024);
  const initialKbps = initialVideoKbps({targetBytes: target, durationSec: durSec});
  log(`${compositionId} ${composition.width}x${composition.height} ${composition.durationInFrames}f duration=${round2(durSec)}s bitrate=${initialKbps}k`);

  const sceneCount = KIND === 'animation' && props.plan && Array.isArray(props.plan.scenes) ? Math.max(1, props.plan.scenes.length) : 1;
  const renderOnce = async (videoKbps, {concurrency = VCPUS, scale = 1, label = '', preset = 'veryfast'} = {}) => {
    let lastPct = -1;
    let lastReport = 0;
    await renderMedia({
      composition,
      serveUrl: SERVE_URL,
      inputProps: props,
      codec: 'h264',
      outputLocation: outFile,
      overwrite: true,
      concurrency,
      scale,
      crf: null,
      videoBitrate: `${videoKbps}k`,
      audioBitrate: '128k',
      encodingMaxRate: `${Math.round(videoKbps * 1.15)}k`,
      encodingBufferSize: `${Math.round(videoKbps * 2)}k`,
      x264Preset: preset,
      pixelFormat: 'yuv420p',
      chromeMode: 'headless-shell',
      logLevel: 'error',
      onProgress: ({progress}) => {
        const pct = Math.max(0, Math.min(1, Number(progress) || 0));
        const now = Date.now();
        if (now - lastReport > 3000 || pct >= 1) {
          lastReport = now;
          const overall = Math.round(8 + 88 * ((index + pct) / Math.max(1, total)));
          if (overall !== lastPct) {
            lastPct = overall;
            const sceneNo = Math.min(sceneCount, Math.floor(pct * sceneCount) + 1);
            void jobUpdate({progress: overall, stage: stageLabel(spec, index, total, KIND === 'animation' ? `scene ${sceneNo}/${sceneCount}${label ? ' · ' + label : ''}` : '')});
          }
        }
      },
    });
  };

  const start = Date.now();
  try {
    await renderOnce(initialKbps);
  } catch (firstError) {
    const plan = retryPlan(KIND);
    if (!plan) throw firstError;
    // Animation has no FFmpeg fallback: retry once at lower concurrency and
    // 720p before failing (the storyboard and preview are kept either way).
    const msg = firstError && firstError.message ? firstError.message : String(firstError);
    log(`animation render failed, retrying once at 720p and concurrency ${plan.concurrency}: ` + msg);
    await jobUpdate({stage: 'Retrying animation at 720p', progress: Math.max(8, Math.round(8 + 88 * (index / Math.max(1, total))))});
    await renderOnce(Math.max(120, Math.floor(initialKbps * plan.kbpsFactor)), {...plan, preset: 'ultrafast'});
  }
  let size = (await fsp.stat(outFile)).size;
  if (size > OUTPUT_LIMIT) {
    const nextKbps = nextKbpsForSize({initialKbps, sizeBytes: size, limitBytes: OUTPUT_LIMIT});
    log(`rendered file ${size} bytes exceeds limit; retrying at ${nextKbps}k`);
    await renderOnce(nextKbps, KIND === 'animation' ? {concurrency: 1, scale: 2 / 3, preset: 'ultrafast'} : {});
    size = (await fsp.stat(outFile)).size;
    if (size > OUTPUT_LIMIT) throw new Error('Rendered file is larger than 48 MB');
  }
  const renderMs = Date.now() - start;
  timings.renders.push({
    clip: KIND === 'story' ? 'story' : (Number(spec.index || 0) + 1),
    format: spec.format || props.format,
    render_s: round2(renderMs / 1000),
    size,
  });
  timings.totalRenderMs += renderMs;
  return {outFile, size, renderMs, composition};
}

function storagePathFor(spec, props) {
  const fmtKey = String(spec.format || props.format || '9:16').replace(/:/g, 'x');
  const stamp = Number(job.uploadStamp) || 0;
  if (KIND === 'animation') {
    const dir = job.animationOutputDir || `${job.userId}/${job.projectId}/animation`;
    return animationStoragePath({dir, format: spec.format || props.plan?.format || '9:16', now: stamp, rand: String(job.jobId || 'job').slice(0, 8)});
  }
  if (KIND === 'story') {
    return `${job.userId}/${job.projectId}/${stamp}_${String(job.jobId || 'job').slice(0, 8)}_${fmtKey}.mp4`;
  }
  return `${job.userId}/${job.projectId}/clip_${spec.clipId}_${fmtKey}.mp4`;
}

async function queueStoryFallback(warnings, timings) {
  const rows = await rest('projects?id=eq.' + job.projectId + '&select=options,error', 'GET');
  const project = Array.isArray(rows) && rows[0] ? rows[0] : {};
  const combined = combineWarnings([project.error, ...warnings]);
  await patch('projects', 'id=eq.' + job.projectId, {status: 'rendering', error: combined || null});
  await patch('jobs', 'id=eq.' + job.jobId, {
    status: 'queued',
    type: 'story',
    progress: 0,
    stage: 'Animated render failed; starting FFmpeg story render',
    error: combined || warnings.join(' | ').slice(0, 800) || null,
    timings: {
      remotionSeconds: round2(timings.totalRenderMs / 1000),
      remotionEstimateSeconds: job.estimateSeconds || null,
      renders: timings.renders,
      remotionFallback: true,
    },
  });
  const r = await fetch(job.appUrl + '/api/start', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + job.jwt},
    body: JSON.stringify({projectId: job.projectId, jobId: job.jobId, stage: 'story_render'}),
  });
  if (!r.ok) {
    const text = (await r.text()).slice(0, 250);
    throw new Error('Could not start FFmpeg story fallback: HTTP ' + r.status + ' ' + text);
  }
}

async function queueClipFallback(failedSpecs, warnings, timings) {
  const presenterWarn = presenterFallbackWarning(failedSpecs);
  const allWarnings = presenterWarn && !warnings.includes(presenterWarn) ? [...warnings, presenterWarn] : warnings;
  const rows = await rest('projects?id=eq.' + job.projectId + '&select=options,error', 'GET');
  const project = Array.isArray(rows) && rows[0] ? rows[0] : {};
  const opts = project.options && typeof project.options === 'object' ? {...project.options} : {};
  opts.remotionFallback = {specs: failedSpecs, warnings: allWarnings};
  const combined = combineWarnings([project.error, ...allWarnings]);

  // Reuse the SAME job. Release the running lock before handing off so the
  // start route's guard does not block the fallback.
  await patch('projects', 'id=eq.' + job.projectId, {options: opts, status: 'rendering', error: combined || null});
  await patch('jobs', 'id=eq.' + job.jobId, {
    status: 'queued',
    type: 'render_clip_fallback',
    progress: 0,
    stage: 'Animated render failed; starting FFmpeg fallback',
    error: combined || allWarnings.join(' | ').slice(0, 800) || null,
    timings: {
      remotionSeconds: round2(timings.totalRenderMs / 1000),
      remotionEstimateSeconds: job.estimateSeconds || null,
      renders: timings.renders,
      remotionFallback: true,
    },
  });

  const r = await fetch(job.appUrl + '/api/start', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + job.jwt},
    body: JSON.stringify({projectId: job.projectId, jobId: job.jobId, stage: 'render_clip_fallback'}),
  });
  if (!r.ok) {
    const text = (await r.text()).slice(0, 250);
    throw new Error('Could not start FFmpeg fallback: HTTP ' + r.status + ' ' + text);
  }
}

async function stopSandbox(reason) {
  if (!job.sandboxId) return;
  try {
    await fetch(job.appUrl + '/api/stop', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + job.jwt},
      body: JSON.stringify({
        sandboxId: job.sandboxId,
        reason,
        projectId: job.projectId,
        jobId: job.jobId,
      }),
    });
  } catch (e) {
    log('stop request failed: ' + (e && e.message ? e.message : String(e)));
  }
}

async function run() {
  let server = null;
  const assets = new Map();
  const timings = {renders: [], totalRenderMs: 0};
  let fallbackQueued = false;

  try {
    await jobUpdate({status: 'running', stage: KIND === 'story' ? 'Preparing animated story' : 'Preparing animated clips', progress: 3, error: null});
    await projectUpdate({status: 'rendering'});

    let storyLookup = null;
    let animationLookup = null;
    if (KIND === 'story') {
      await jobUpdate({stage: 'Downloading story assets', progress: 5});
      storyLookup = await prepareStoryAssets(assets);
    } else if (KIND === 'animation') {
      await jobUpdate({stage: 'Downloading animation assets', progress: 5});
      animationLookup = await prepareAnimationAssets(assets, specs);
    } else {
      await jobUpdate({stage: 'Downloading source video', progress: 4});
      await prepareSource(assets);
    }

    await preparePresenterAssets(assets, specs);

    server = await startAssetServer(assets);
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    if (KIND === 'animation') {
      const spec = specs[0] || {};
      const props = buildProps(spec, 0, baseUrl, null, animationLookup);
      const rendered = await renderSpec(spec, 0, 1, props, timings);
      await jobUpdate({stage: 'Uploading animation', progress: 96});
      const storagePath = storagePathFor(spec, props);
      let ref;
      try {
        ref = await uploadClip(rendered.outFile, storagePath);
      } catch (uploadError) {
        const msg = 'Upload failed: ' + (uploadError && uploadError.message ? uploadError.message : String(uploadError));
        await insert('clips', {project_id: job.projectId, title: 'Animation (upload failed)', status: 'upload_failed', kind: 'animation', engine: 'remotion', error: msg.slice(0, 500), outputs: {}}).catch(() => {});
        await jobUpdate({status: 'done', progress: 100, stage: 'Upload failed', error: msg.slice(0, 500)});
        await projectUpdate({status: 'done', error: msg.slice(0, 800)});
        return;
      }
      ref.resolution = `${rendered.composition.height}p`;
      const fmt = spec.format || props?.plan?.format || '9:16';
      const fmtKey = String(fmt).replace(/:/g, 'x');
      const durationSec = Math.max(0.5, rendered.composition.durationInFrames / rendered.composition.fps);
      // Thumbnail: a real still frame from the first scene.
      let thumbPath = null;
      let thumbUrl = null;
      try {
        const stillFile = 'animation_thumb.jpg';
        const frame = Math.min(Math.max(1, Math.round(rendered.composition.fps * 1.2)), Math.max(1, rendered.composition.durationInFrames - 1));
        await renderStill({
          composition: rendered.composition,
          serveUrl: SERVE_URL,
          inputProps: props,
          output: stillFile,
          frame,
          imageFormat: 'jpeg',
          jpegQuality: 80,
          chromeMode: 'headless-shell',
          logLevel: 'error',
        });
        const dir = job.animationOutputDir || `${job.userId}/${job.projectId}/animation`;
        thumbPath = `${dir}/thumb_${Number(job.uploadStamp) || 0}.jpg`;
        const thumbRef = await uploadAsset(stillFile, thumbPath, 'image/jpeg');
        thumbUrl = thumbRef.publicUrl;
      } catch (e) {
        log('animation thumbnail failed (video is kept): ' + (e && e.message ? e.message : String(e)));
      }
      const plan = props.plan || {};
      const narrationText = (plan.scenes || []).map((s) => String(s.narration || '')).join(' ').slice(0, 2000);
      const hasAudio = Object.keys(props.narrationByScene || {}).length > 0;
      const clipRow = {
        project_id: job.projectId,
        title: String(plan.title || 'Animation').slice(0, 200),
        start_sec: 0,
        end_sec: durationSec,
        duration: durationSec,
        score: 100,
        virality_score: 100,
        hook_text: String(plan.scenes?.[0]?.narration || '').slice(0, 200),
        status: 'ready',
        kind: 'animation',
        engine: 'remotion',
        template: 'animation_studio',
        output_path: ref.path,
        storage_path: ref.path,
        public_url: ref.publicUrl,
        thumbnail_path: thumbPath,
        thumbnail_url: thumbUrl,
        outputs: {[fmtKey]: ref},
        breakdown: {
          animation: {
            engine: 'remotion',
            style: plan.style,
            scenes: (plan.scenes || []).length,
            render_s: round2(rendered.renderMs / 1000),
            estimate_s: job.estimateSeconds || null,
            hasAudio,
          },
          plan,
        },
        post_copy: {hook: String(plan.scenes?.[0]?.narration || '').slice(0, 200), script: narrationText},
      };
      await insert('clips', clipRow);
      await jobUpdate({
        status: 'done',
        progress: 100,
        stage: 'Done',
        timings: {
          remotionSeconds: round2(timings.totalRenderMs / 1000),
          remotionEstimateSeconds: job.estimateSeconds || null,
          renders: timings.renders,
        },
      });
      const prevError = String(job.existingError || '').trim();
      await projectUpdate({status: 'done', error: prevError || null, thumbnail_url: thumbUrl || undefined});
      log('animation render done');
      return;
    }

    if (KIND === 'story') {
      const spec = specs[0] || {};
      const props = buildProps(spec, 0, baseUrl, storyLookup);
      const rendered = await renderSpec(spec, 0, 1, props, timings);
      await jobUpdate({stage: 'Uploading animated story', progress: 96});
      const storagePath = storagePathFor(spec, props);
      let ref;
      try {
        ref = await uploadClip(rendered.outFile, storagePath);
      } catch (uploadError) {
        const msg = 'Upload failed: ' + (uploadError && uploadError.message ? uploadError.message : String(uploadError));
        await jobUpdate({status: 'done', progress: 100, stage: 'Upload failed', error: msg.slice(0, 500)});
        await projectUpdate({status: 'done', error: msg.slice(0, 800)});
        return;
      }
      ref.resolution = `${rendered.composition.height}p`;
      const fmt = spec.format || props.format || '9:16';
      const fmtKey = String(fmt).replace(/:/g, 'x');
      const durationSec = Math.max(0.5, rendered.composition.durationInFrames / rendered.composition.fps);
      const firstScene = props.scenes[0] || {};
      const thumbPath = firstScene.imageUrl && !/^http/i.test(String(spec.props?.scenes?.[0]?.imageUrl || ''))
        ? String(spec.props.scenes[0].imageUrl)
        : null;
      const thumbUrl = thumbPath
        ? `${job.supabaseUrl}/storage/v1/object/public/${job.outputBucket}/${encodePath(thumbPath)}`
        : null;
      const hasAudio = (props.scenes || []).some((s) => String(s.narrationUrl || '').trim().length > 0);
      const clipRow = {
        project_id: job.projectId,
        title: (props.introTitle || 'Story video').slice(0, 200),
        start_sec: 0,
        end_sec: durationSec,
        duration: durationSec,
        score: 100,
        virality_score: 100,
        hook_text: (props.scenes[0]?.caption || '').slice(0, 200),
        status: 'ready',
        kind: 'story',
        engine: 'remotion',
        template: props.template,
        output_path: ref.path,
        storage_path: ref.path,
        public_url: ref.publicUrl,
        thumbnail_path: thumbPath,
        thumbnail_url: thumbUrl,
        outputs: {[fmtKey]: ref},
        breakdown: {remotion: {engine: 'remotion', template: props.template, render_s: round2(rendered.renderMs / 1000)}, hasAudio, voiceName: String(job.voiceName || '')},
        post_copy: {
          hook: (props.scenes[0]?.caption || '').slice(0, 200),
          script: props.scenes.map((s) => s.caption || '').join(' ').slice(0, 2000),
        },
      };
      await insert('clips', clipRow);
      await patch('jobs', 'id=eq.' + job.jobId, {
        status: 'done',
        progress: 100,
        stage: 'Done',
        timings: {
          remotionSeconds: round2(timings.totalRenderMs / 1000),
          remotionEstimateSeconds: job.estimateSeconds || null,
          renders: timings.renders,
        },
      });
      const prevError = String(job.existingError || '').trim();
      await projectUpdate({status: 'done', error: prevError || null, thumbnail_url: thumbUrl || undefined});
      log('story animated render done');
      return;
    }

    // Clips: render specs sequentially, then finalize per-clip rows.
    const clipState = new Map();
    const failedSpecs = [];
    const failureWarnings = [];
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i] || {};
      const clipId = String(spec.clipId || '');
      if (!clipId) continue;
      if (!clipState.has(clipId)) {
        clipState.set(clipId, {
          outputs: {},
          primaryPath: null,
          template: null,
          anySuccess: false,
          failedCount: 0,
          uploadFailed: false,
          index: Number(spec.index || 0),
          error: '',
        });
      }
      const state = clipState.get(clipId);
      try {
        await jobUpdate({stage: stageLabel(spec, i, specs.length), progress: Math.max(6, Math.min(94, Math.round(6 + 88 * i / Math.max(1, specs.length))))});
        const props = buildProps(spec, i, baseUrl, null);
        const rendered = await renderSpec(spec, i, specs.length, props, timings);
        const storagePath = storagePathFor(spec, props);
        const uploaded = await uploadClip(rendered.outFile, storagePath);
        uploaded.resolution = `${rendered.composition.height}p`;
        try {
          await fsp.rm(rendered.outFile, {force: true});
        } catch {}
        const fmt = spec.format || props.format || '9:16';
        state.outputs[fmt] = uploaded;
        state.primaryPath = uploaded.path;
        state.template = props.template;
        state.anySuccess = true;
        state.error = '';
        // For an editor regeneration, keep the old working file visible until
        // every format succeeds and the atomic swap below completes.
        if (!job.editor) {
          await patch('clips', 'id=eq.' + clipId, {
            outputs: state.outputs,
            output_path: state.primaryPath,
            engine: 'remotion',
            template: state.template,
            status: 'rendering',
          }).catch(() => {});
        }
      } catch (e) {
        const message = (e && e.message ? e.message : String(e)) || 'unknown error';
        state.failedCount += 1;
        state.error = message;
        if (/^Upload failed/.test(message)) {
          // The video rendered fine; only the upload failed. Keep it visible as
          // upload_failed so the user can retry just the upload.
          state.uploadFailed = true;
          failureWarnings.push(`Clip ${state.index + 1} upload failed (${spec.format || 'video'}): ${message.slice(0, 220)}.`);
        } else {
          failedSpecs.push(spec);
          failureWarnings.push(
            `Clip ${state.index + 1} animated render failed (${spec.format || 'video'}): ${message.slice(0, 220)}. Falling back to FFmpeg.`
          );
        }
        log(`clip ${state.index + 1} failed: ${message}`);
      }
    }

    for (const [clipId, state] of clipState.entries()) {
      if (job.editor) {
        if (state.anySuccess && state.failedCount === 0) {
          const body = {
            status: 'ready',
            output_path: state.primaryPath,
            outputs: state.outputs,
            engine: 'remotion',
            template: state.template,
            error: null,
            render_version: Number(job.editor.renderVersion) || 2,
            edited_at: job.editor.editedAt || new Date().toISOString(),
          };
          // One row update = atomic swap. Old files are only deleted after the
          // follow-up read proves they are no longer referenced.
          await patch('clips', 'id=eq.' + clipId, body);
          try {
            const active = await activeClipPaths(clipId);
            const stale = editorOldPaths().filter((p) => !active.has(p));
            if (stale.length) {
              const res = await storageRemoveVerified(stale);
              if (!res.ok) log('best-effort old-file cleanup left ' + res.failed.length + ' file(s)');
            }
          } catch (e) {
            log('old-file verification failed (old files kept): ' + (e?.message || String(e)));
          }
        } else {
          // Failure: keep the old working outputs and show the exact error.
          const msg = state.error ? String(state.error).slice(0, 800) : 'Animated editor render failed.';
          await patch('clips', 'id=eq.' + clipId, {status: 'failed', error: msg}).catch(() => {});
          throw new Error(msg);
        }
        continue;
      }
      if (state.anySuccess && state.failedCount === 0) {
        await patch('clips', 'id=eq.' + clipId, {
          status: 'ready',
          output_path: state.primaryPath,
          outputs: state.outputs,
          engine: 'remotion',
          template: state.template,
          error: null,
        });
      } else if (state.anySuccess) {
        // Some formats succeeded; keep them saved. Fallback adds the failed ones.
        await patch('clips', 'id=eq.' + clipId, {
          outputs: state.outputs,
          output_path: state.primaryPath,
          engine: 'remotion',
          template: state.template,
          status: 'rendering',
        }).catch(() => {});
      } else {
        await patch('clips', 'id=eq.' + clipId, {
          status: state.uploadFailed ? 'upload_failed' : 'rendering',
          error: state.error ? state.error.slice(0, 500) : (state.uploadFailed ? 'Upload failed.' : 'Animated render failed; falling back to FFmpeg.'),
        }).catch(() => {});
      }
    }

    if (failedSpecs.length && !job.editor) {
      await jobUpdate({stage: 'Queueing FFmpeg fallback', progress: 96});
      await queueClipFallback(failedSpecs, failureWarnings, timings);
      fallbackQueued = true;
      log('queued FFmpeg fallback for ' + failedSpecs.length + ' spec(s)');
      return;
    }

    const prevError = String(job.existingError || '').trim();
    await patch('jobs', 'id=eq.' + job.jobId, {
      status: 'done',
      progress: 100,
      stage: 'Done',
      timings: {
        remotionSeconds: round2(timings.totalRenderMs / 1000),
        remotionEstimateSeconds: job.estimateSeconds || null,
        renders: timings.renders,
      },
    });
    const finalWarn = combineWarnings([prevError, ...failureWarnings]);
    await projectUpdate({status: 'done', error: finalWarn || null});
    log('animated clips done');
  } catch (e) {
    const message = (e && e.message ? e.message : String(e)) || 'unknown error';
    log('render job failed: ' + message);
    if (!fallbackQueued && specs.length && !job.editor && KIND !== 'animation') {
      try {
        const warnings = [`Animated render failed, used Fast (FFmpeg) instead: ${message.slice(0, 300)}`];
        if (KIND === 'story') {
          await queueStoryFallback(warnings, timings);
        } else {
          await queueClipFallback(specs, warnings, timings);
        }
        fallbackQueued = true;
        log('queued FFmpeg fallback after job failure');
        return;
      } catch (fbErr) {
        log('fallback queue failed: ' + (fbErr && fbErr.message ? fbErr.message : String(fbErr)));
      }
    }
    const failedWarning = (KIND === 'story' ? 'Animated story render failed: ' : (KIND === 'animation' ? 'Animation render failed (storyboard and preview were kept): ' : 'Animated render failed: ')) + message.slice(0, 500);
    await jobUpdate({
      status: 'failed',
      error: message.slice(0, 800),
      stage: 'Animated render failed',
      timings: {
        remotionSeconds: round2(timings.totalRenderMs / 1000),
        remotionEstimateSeconds: job.estimateSeconds || null,
        renders: timings.renders,
      },
    });
    const prevError = String(job.existingError || '').trim();
    await projectUpdate({status: 'failed', error: combineWarnings([prevError, failedWarning])});
    if (KIND === 'clips') {
      for (const spec of specs) {
        if (!spec.clipId) continue;
        try {
          await patch('clips', 'id=eq.' + spec.clipId, {status: 'failed', error: message.slice(0, 500)});
        } catch {}
      }
    }
    throw e;
  } finally {
    if (server) {
      try {
        await new Promise((resolve) => server.close(resolve));
      } catch {}
    }
    await stopSandbox(fallbackQueued ? 'animated_fallback_queued' : 'finished');
  }
}

try {
  await run();
  await sleep(250);
  process.exit(0);
} catch (e) {
  log('fatal: ' + (e && e.message ? e.message : String(e)));
  await sleep(250);
  process.exit(1);
}
