// Shared Supabase Storage deletion helpers.
// Files are ALWAYS removed through the Storage API (storage.from(bucket).remove),
// never with SQL deletes on storage.objects. Every deletion is verified by
// listing again; callers must keep database rows when any file remains.

export const STORAGE_BUCKETS = ['clips', 'sources'];
export const REMOVE_BATCH_SIZE = 50;
export const REMOVE_RETRIES = 2;

// Supabase Storage's batch delete endpoint rejects the whole request when one
// path is malformed, so every path is normalised before it is sent.
export function normalizeStoragePath(value, bucket = 'clips') {
  let s = String(value || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    const fromUrl = pathFromUrl(s);
    if (!fromUrl) return '';
    s = fromUrl;
  }
  s = s.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!s || s === '.' || s.includes('..') || /[?#]/.test(s)) return '';
  // A path that still carries its bucket name would be stored twice.
  const prefix = String(bucket || '') + '/';
  if (bucket && s.startsWith(prefix)) s = s.slice(prefix.length);
  return s;
}

function isNotFoundError(err) {
  const text = String((err && (err.message || err.error)) || err || '').toLowerCase();
  return text.includes('not found') || text.includes('does not exist') || text.includes('no such object');
}

const BLOB_HOST = 'blob.vercel-storage.com';
const PATH_KEYS = new Set([
  'path', 'pathname', 'storage_path', 'output_path', 'thumbnail_path',
  'image_path', 'render_path', 'audio_path', 'video_path', 'srt_path', 'vtt_path',
]);
const URL_KEYS = new Set(['url', 'public_url', 'publicUrl', 'image_url', 'render_url', 'output_url', 'thumbnail_url']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function pathFromUrl(value) {
  const s = String(value || '').trim();
  if (!/^https?:\/\//i.test(s)) return s;
  if (s.includes(BLOB_HOST)) return '';
  const m = s.match(/\/storage\/v1\/object\/(?:public\/|authenticated\/|sign\/)?([^/]+)\/(.+?)(?:\?|$)/) ||
    s.match(/\/object\/(?:public\/|authenticated\/)?([^/]+)\/(.+?)(?:\?|$)/);
  return m ? decodeURIComponent(m[2]) : '';
}

export function bucketFromUrl(value) {
  const s = String(value || '').trim();
  if (!/^https?:\/\//i.test(s) || s.includes(BLOB_HOST)) return '';
  const m = s.match(/\/storage\/v1\/object\/(?:public\/|authenticated\/|sign\/)?([^/]+)\//) ||
    s.match(/\/object\/(?:public\/|authenticated\/)?([^/]+)\//);
  return m ? decodeURIComponent(m[1]) : '';
}

function cleanPath(p) {
  const s = String(p || '').trim().replace(/^\/+/, '');
  if (!s || /^https?:\/\//i.test(s) || s.includes(BLOB_HOST)) return '';
  return s;
}

function addPath(map, bucket, p) {
  const s = cleanPath(p);
  if (!s) return;
  const b = STORAGE_BUCKETS.includes(bucket) ? bucket : 'clips';
  if (!map[b]) map[b] = new Set();
  map[b].add(s);
}

export function collectOutputRef(ref, map, bucket = 'clips') {
  if (!ref) return;
  if (typeof ref === 'string') {
    if (/^https?:\/\//i.test(ref)) {
      const b = bucketFromUrl(ref) || bucket;
      const p = pathFromUrl(ref);
      if (p) addPath(map, b, p);
    } else {
      addPath(map, bucket, ref);
    }
    return;
  }
  if (typeof ref !== 'object') return;
  if (Array.isArray(ref.parts)) {
    for (const part of ref.parts) {
      const p = typeof part === 'string' ? part : (part && (part.path || part.storage_path));
      if (p) addPath(map, bucket, p);
    }
  }
  const p = ref.path || ref.pathname || ref.storage_path;
  if (p && !/^https?:\/\//i.test(String(p))) addPath(map, bucket, p);
  for (const key of ['url', 'public_url', 'publicUrl']) {
    if (ref[key]) {
      const b = bucketFromUrl(ref[key]) || bucket;
      const fromUrl = pathFromUrl(ref[key]);
      if (fromUrl) addPath(map, b, fromUrl);
    }
  }
}

export function collectSourceParts(project, map, bucket = 'sources') {
  if (!Array.isArray(project?.source_parts)) return;
  for (const part of project.source_parts) {
    if (typeof part === 'string') { addPath(map, bucket, part); continue; }
    const p = part && (part.path || part.storage_path || part.pathname);
    if (p) addPath(map, bucket, p);
  }
}

export function collectDubRefsFromProject(project, map, onlyLang = null, bucket = 'clips') {
  const results = project?.options?.dub?.results;
  if (!results || typeof results !== 'object') return;
  for (const [lang, r] of Object.entries(results)) {
    if (onlyLang && lang !== onlyLang) continue;
    if (!r || typeof r !== 'object') continue;
    for (const key of ['video', 'audio', 'srt', 'vtt']) collectOutputRef(r[key], map, bucket);
  }
}

// Collect every storage path found in a project storyboard / story options.
export function collectStoryRefs(project, map, bucket = 'clips') {
  const seen = new WeakSet();
  const walk = (value, depth) => {
    if (depth > 12 || value == null) return;
    if (typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    for (const [key, val] of Object.entries(value)) {
      if (typeof val === 'string') {
        if (PATH_KEYS.has(key)) addPath(map, bucket, val);
        else if (URL_KEYS.has(key)) {
          const b = bucketFromUrl(val) || bucket;
          const p = pathFromUrl(val);
          if (p && /^https?:\/\//i.test(val)) addPath(map, b, p);
        } else if (key === 'parts' || key === 'storage' || key === 'path') {
          if (key === 'path') addPath(map, bucket, val);
        }
      } else if (key === 'parts' && Array.isArray(val)) {
        for (const part of val) {
          if (typeof part === 'string') addPath(map, bucket, part);
          else if (part && typeof part === 'object' && part.path) addPath(map, bucket, part.path);
        }
      } else if (typeof val === 'object' && val !== null) {
        walk(val, depth + 1);
      }
    }
  };
  walk(project?.storyboard, 0);
  walk(project?.options?.story, 0);
  if (project?.storyboard && typeof project.storyboard === 'object') {
    // Explicit fields used by the story pipeline.
    for (const key of ['render_path', 'image_path', 'audio_path', 'video_path']) {
      const sc = project.storyboard;
      if (typeof sc[key] === 'string') addPath(map, bucket, sc[key]);
    }
  }
}

export function collectProjectDbPaths(project, clips, bucketOverride = null) {
  const map = {};
  const clipsBucket = bucketOverride || 'clips';
  for (const clip of (clips || [])) {
    for (const key of ['output_path', 'thumbnail_path', 'storage_path']) {
      if (clip?.[key]) addPath(map, clipsBucket, clip[key]);
    }
    if (clip?.outputs && typeof clip.outputs === 'object') {
      for (const ref of Object.values(clip.outputs)) collectOutputRef(ref, map, clipsBucket);
    }
    for (const key of ['thumbnail_url', 'public_url']) {
      if (clip?.[key]) {
        const b = bucketFromUrl(clip[key]) || clipsBucket;
        const p = pathFromUrl(clip[key]);
        if (p) addPath(map, b, p);
      }
    }
  }
  if (project) {
    if (project.thumbnail_path) addPath(map, clipsBucket, project.thumbnail_path);
    if (project.thumbnail_url) {
      const b = bucketFromUrl(project.thumbnail_url) || clipsBucket;
      const p = pathFromUrl(project.thumbnail_url);
      if (p) addPath(map, b, p);
    }
    collectOutputRef(project.thumbnail_ref, map, clipsBucket);
    collectSourceParts(project, map, 'sources');
    collectDubRefsFromProject(project, map, null, clipsBucket);
    collectStoryRefs(project, map, clipsBucket);
  }
  return map;
}

export function uniqueSortedPaths(map, bucket) {
  const set = map?.[bucket];
  return set ? [...set].filter(Boolean).sort() : [];
}

export async function listFolderRecursive(sb, bucket, prefix) {
  const out = [];
  const base = String(prefix || '').replace(/^\/+|\/+$/g, '');
  const walk = async (folder, depth) => {
    if (depth > 12) return;
    let offset = 0;
    for (;;) {
      const { data, error } = await sb.storage.from(bucket).list(folder, { limit: 1000, offset });
      if (error) throw new Error('Could not list ' + bucket + '/' + folder + ': ' + (error.message || String(error)));
      const rows = data || [];
      for (const row of rows) {
        const name = row?.name || '';
        if (!name) continue;
        const child = folder ? `${folder}/${name}` : name;
        const isFolder = !row.id && (!row.metadata || Object.keys(row.metadata).length === 0);
        if (isFolder) {
          await walk(child, depth + 1);
        } else {
          out.push({
            bucket,
            path: child,
            name,
            size: Number(row.metadata?.size ?? row.size ?? 0) || 0,
          });
        }
      }
      if (rows.length < 1000) break;
      offset += rows.length;
    }
  };
  await walk(base, 0);
  return out;
}

export async function removeWithRetry(sb, bucket, paths, opts = {}) {
  const safeBucket = STORAGE_BUCKETS.includes(bucket) ? bucket : 'clips';
  const batchSize = Math.max(1, Math.min(50, Number(opts.batchSize) || REMOVE_BATCH_SIZE));
  const retries = Number.isInteger(opts.retries) ? opts.retries : REMOVE_RETRIES;
  const retryDelayMs = opts.retryDelayMs != null ? Number(opts.retryDelayMs) : 350;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const arr = [...new Set((paths || []).map((p) => normalizeStoragePath(p, safeBucket)).filter(Boolean))].sort();
  const failed = [];
  let processed = 0;
  if (onProgress) onProgress({ done: 0, total: arr.length, percent: arr.length ? 0 : 100, bucket: safeBucket });
  for (let i = 0; i < arr.length; i += batchSize) {
    const batch = arr.slice(i, i + batchSize);
    let lastErr = null;
    let ok = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const { error } = await sb.storage.from(safeBucket).remove(batch);
        if (!error) { ok = true; break; }
        // Deleting something that is already gone is a success.
        if (isNotFoundError(error)) { ok = true; break; }
        lastErr = error;
      } catch (e) {
        if (isNotFoundError(e)) { ok = true; break; }
        lastErr = e;
      }
      if (attempt < retries) await sleep(retryDelayMs * (attempt + 1));
    }
    if (!ok) {
      const msg = (lastErr && lastErr.message) || String(lastErr || 'remove failed');
      for (const p of batch) failed.push({ bucket: safeBucket, path: p, error: msg });
    }
    processed += batch.length;
    if (onProgress) onProgress({ done: processed, total: arr.length, percent: arr.length ? Math.round((processed / arr.length) * 100) : 100, bucket: safeBucket });
  }
  return { failed, attempted: arr.length };
}

async function verifyNotLeft(sb, bucket, folderPrefix, candidates) {
  const remaining = new Map();
  try {
    const insideFolder = await listFolderRecursive(sb, bucket, folderPrefix);
    for (const f of insideFolder) remaining.set(f.path, f.size);
  } catch (e) {
    // Verification listing failure means we cannot prove deletion: treat all candidates as failed.
    for (const p of candidates) remaining.set(p, 0);
  }
  const outside = new Set();
  for (const p of candidates) {
    const inFolder = p === folderPrefix || p.startsWith(folderPrefix + '/');
    if (!inFolder) outside.add(p);
  }
  // Also verify candidates inside the folder that may have been referenced but not
  // returned by listing (mock or eventual consistency): check the parent folder.
  const parents = new Set();
  for (const p of candidates) {
    const idx = p.lastIndexOf('/');
    parents.add(idx >= 0 ? p.slice(0, idx) : '');
  }
  for (const parent of parents) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { data } = await sb.storage.from(bucket).list(parent, { limit: 1000, offset: 0 });
      for (const row of (data || [])) {
        if (!row?.name) continue;
        const child = parent ? `${parent}/${row.name}` : row.name;
        const isFolder = !row.id && (!row.metadata || Object.keys(row.metadata).length === 0);
        if (!isFolder && candidates.includes(child)) {
          remaining.set(child, Number(row.metadata?.size ?? row.size ?? 0) || 0);
        }
      }
    } catch {
      for (const p of candidates) {
        if ((p.lastIndexOf('/') >= 0 ? p.slice(0, p.lastIndexOf('/')) : '') === parent) remaining.set(p, 0);
      }
    }
  }
  const failedPaths = [];
  for (const p of candidates) {
    if (remaining.has(p)) failedPaths.push({ bucket, path: p, size: remaining.get(p) || 0 });
  }
  return { failedPaths, remaining };
}

/**
 * Delete a set of folders (project folder on both buckets) plus explicit DB paths,
 * through the Storage API only. Returns {filesDeleted, bytesFreed, failed, ok}.
 * Does NOT touch database rows; the caller must only delete rows when ok === true.
 */
export async function deleteFilesVerified(sb, opts) {
  const userId = String(opts.userId || '');
  const projectId = String(opts.projectId || '');
  const buckets = opts.buckets || STORAGE_BUCKETS;
  const folderPrefix = opts.folderPrefix != null ? opts.folderPrefix : `${userId}/${projectId}`;
  const explicit = opts.paths || {};
  const includeFoldersOpt = opts.includeFolders !== false ? opts.includeFolders : true;
  const folderBuckets = Array.isArray(includeFoldersOpt) ? includeFoldersOpt : (includeFoldersOpt === false ? [] : buckets);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const summary = { ok: false, filesDeleted: 0, bytesFreed: 0, failed: [], perBucket: {} };
  const allCandidates = {};
  const initialFiles = {};
  const removeFailed = [];

  // 1. List everything under the project folder recursively in each bucket.
  for (const bucket of buckets) {
    const listed = [];
    if (folderBuckets.includes(bucket)) {
      try {
        const rows = await listFolderRecursive(sb, bucket, folderPrefix);
        for (const row of rows) listed.push(row);
      } catch (e) {
        summary.failed.push({ bucket, path: folderPrefix, error: e?.message || String(e) });
      }
    }
    const map = new Map();
    for (const row of listed) map.set(row.path, { bucket, path: row.path, size: row.size, existed: true });
    const exp = explicit[bucket] || [];
    for (const p of exp) {
      const cleaned = cleanPath(p);
      if (!cleaned) continue;
      if (userId && !cleaned.startsWith(userId + '/')) continue;
      if (!map.has(cleaned)) {
        const inFolder = cleaned === folderPrefix || cleaned.startsWith(folderPrefix + '/');
        // Inside the folder the recursive listing is authoritative; outside it is checked below.
        if (!inFolder) map.set(cleaned, { bucket, path: cleaned, size: null, existed: null });
      }
    }
    allCandidates[bucket] = [...map.values()];
    initialFiles[bucket] = map;
  }
  if (summary.failed.length) {
    // Cannot safely delete/determine what is there; stop before removing rows.
    return summary;
  }

  // Check existence/size for explicit paths outside the project folder (old locations).
  for (const bucket of buckets) {
    const needCheck = allCandidates[bucket].filter((f) => f.existed == null);
    if (!needCheck.length) continue;
    const parents = new Set(needCheck.map((f) => { const i = f.path.lastIndexOf('/'); return i >= 0 ? f.path.slice(0, i) : ''; }));
    for (const parent of parents) {
      let rows = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        const { data, error } = await sb.storage.from(bucket).list(parent, { limit: 1000, offset: 0 });
        if (!error) rows = data || [];
      } catch { /* treated as existing to be safe */ }
      for (const f of needCheck) {
        const pi = f.path.lastIndexOf('/');
        const fp = pi >= 0 ? f.path.slice(0, pi) : '';
        if (fp !== parent) continue;
        if (rows == null) { f.existed = true; f.size = 0; continue; }
        const base = f.path.slice(pi + 1);
        const row = rows.find((r) => r?.name === base && (r.id || (r.metadata && Object.keys(r.metadata).length)));
        if (row) {
          f.existed = true;
          f.size = Number(row.metadata?.size ?? row.size ?? 0) || 0;
        } else {
          f.existed = false;
          f.size = 0;
        }
      }
    }
    allCandidates[bucket] = allCandidates[bucket].filter((f) => f.existed !== false);
    for (const f of allCandidates[bucket]) if (f.size == null) f.size = 0;
  }

  // 2. Remove through the Storage API in batches with retries.
  let totalToRemove = 0;
  for (const bucket of buckets) totalToRemove += allCandidates[bucket].length;
  let progressDone = 0;
  for (const bucket of buckets) {
    const paths = allCandidates[bucket].map((f) => f.path);
    if (!paths.length) { summary.perBucket[bucket] = { files: 0, bytes: 0, failed: 0 }; continue; }
    const baseDone = progressDone;
    const res = await removeWithRetry(sb, bucket, paths, {
      batchSize: opts.batchSize || REMOVE_BATCH_SIZE,
      retries: opts.retries != null ? opts.retries : REMOVE_RETRIES,
      retryDelayMs: opts.retryDelayMs,
      onProgress: onProgress ? (p) => onProgress({ ...p, done: baseDone + p.done, total: totalToRemove, percent: totalToRemove ? Math.round(((baseDone + p.done) / totalToRemove) * 100) : 100 }) : null,
    });
    removeFailed.push(...res.failed);
    progressDone += paths.length;
  }

  // 3. Verify by listing again. Anything still present is a failure.
  for (const bucket of buckets) {
    const candidates = allCandidates[bucket].map((f) => f.path);
    const { failedPaths } = await verifyNotLeft(sb, bucket, folderPrefix, candidates);
    const stillThere = new Set(failedPaths.map((f) => f.path));
    // Retry failures explicitly? removeWithRetry already retried. Report everything left.
    let filesDeleted = 0;
    let bytesFreed = 0;
    for (const f of allCandidates[bucket]) {
      if (stillThere.has(f.path)) continue;
      filesDeleted += 1;
      bytesFreed += Number(f.size || 0);
    }
    summary.filesDeleted += filesDeleted;
    summary.bytesFreed += bytesFreed;
    summary.perBucket[bucket] = { files: filesDeleted, bytes: bytesFreed, failed: failedPaths.length };
    for (const f of failedPaths) {
      const prior = removeFailed.find((r) => r.bucket === bucket && r.path === f.path);
      summary.failed.push({ bucket, path: f.path, size: f.size, error: prior?.error || 'File still exists after delete' });
    }
    for (const r of removeFailed) {
      if (r.bucket !== bucket) continue;
      if (!summary.failed.some((f) => f.bucket === r.bucket && f.path === r.path)) {
        summary.failed.push({ bucket: r.bucket, path: r.path, error: r.error || 'Remove failed' });
      }
    }
  }
  summary.ok = summary.failed.length === 0;
  return summary;
}

/**
 * Shared project deletion: collect DB paths + recursive folder listing on both
 * buckets, remove via Storage API in batches with retries, verify, and only then
 * delete database rows. Returns {ok, filesDeleted, bytesFreed, failed, error?}.
 */
export async function deleteProjectByFiles(sb, userId, project, clips, opts = {}) {
  const map = collectProjectDbPaths(project, clips || []);
  const folder = `${userId}/${project.id}`;
  const result = await deleteFilesVerified(sb, {
    userId,
    projectId: project.id,
    folderPrefix: folder,
    paths: map,
    buckets: STORAGE_BUCKETS,
    includeFolders: true,
    onProgress: opts.onProgress,
    retryDelayMs: opts.retryDelayMs,
  });
  if (!result.ok) {
    return {
      ok: false,
      filesDeleted: result.filesDeleted,
      bytesFreed: result.bytesFreed,
      failed: result.failed,
      error: `${result.failed.length} file${result.failed.length === 1 ? '' : 's'} could not be removed. Database rows were kept.`,
    };
  }
  const { error } = await sb.from('projects').delete().eq('id', project.id).eq('user_id', userId);
  if (error) {
    return {
      ok: false,
      filesDeleted: result.filesDeleted,
      bytesFreed: result.bytesFreed,
      failed: [{ bucket: 'db', path: project.id, error: error.message || String(error) }],
      error: 'Files were removed, but deleting the project row failed: ' + (error.message || String(error)),
    };
  }
  return { ok: true, filesDeleted: result.filesDeleted, bytesFreed: result.bytesFreed, failed: [] };
}

export function sumSizes(files) {
  return (files || []).reduce((n, f) => n + Number(f?.size || 0), 0);
}

export function collectProtectedClipPaths(project, clips) {
  const map = {};
  for (const clip of (clips || [])) {
    for (const key of ['output_path', 'thumbnail_path', 'storage_path']) if (clip?.[key]) addPath(map, 'clips', clip[key]);
    if (clip?.outputs && typeof clip.outputs === 'object') for (const ref of Object.values(clip.outputs)) collectOutputRef(ref, map, 'clips');
    for (const key of ['thumbnail_url', 'public_url']) if (clip?.[key]) { const p = pathFromUrl(clip[key]); if (p) addPath(map, 'clips', p); }
  }
  if (project?.thumbnail_path) addPath(map, 'clips', project.thumbnail_path);
  if (project?.thumbnail_url) { const p = pathFromUrl(project.thumbnail_url); if (p) addPath(map, 'clips', p); }
  collectDubRefsFromProject(project, map, null, 'clips');
  return map;
}

export function isWorkingFilePath(path, folderPrefix) {
  const prefix = String(folderPrefix || '').replace(/\/+$/, '');
  const p = String(path || '');
  const rel = p.startsWith(prefix + '/') ? p.slice(prefix.length + 1) : p;
  if (/(^|\/)(story_scenes|story_chapters)(\/|$)/i.test(rel)) return true;
  if (/(^|\/)cache(s)?(\/|$)/i.test(rel) || /cache/i.test(rel)) return true;
  return false;
}

export async function collectFreeSpaceTargets(sb, userId, project, clips) {
  const folder = `${userId}/${project.id}`;
  const sourceRows = new Map();
  let sourceListError = null;
  try {
    const listed = await listFolderRecursive(sb, 'sources', folder);
    for (const row of listed) sourceRows.set(row.path, row.size);
  } catch (e) { sourceListError = e?.message || String(e); }
  // Explicit source_parts from the database (including sizes if listing missed them).
  if (Array.isArray(project?.source_parts)) {
    for (const part of project.source_parts) {
      const p = typeof part === 'string' ? part : (part && (part.path || part.storage_path));
      const cleaned = cleanPath(p);
      if (!cleaned) continue;
      if (!sourceRows.has(cleaned)) sourceRows.set(cleaned, Number(part?.size || 0) || 0);
    }
  }
  const protectedPaths = new Set(uniqueSortedPaths(collectProtectedClipPaths(project, clips), 'clips'));
  const working = [];
  try {
    const listedClips = await listFolderRecursive(sb, 'clips', folder);
    for (const row of listedClips) {
      if (protectedPaths.has(row.path)) continue;
      if (isWorkingFilePath(row.path, folder)) working.push({ path: row.path, size: row.size });
    }
  } catch { /* working file listing failure will be reported by delete verification */ }
  const sourceFiles = [...sourceRows.entries()].map(([path, size]) => ({ path, size: Number(size) || 0 }));
  const all = [...sourceFiles, ...working];
  return {
    paths: {
      sources: sourceFiles.map((f) => f.path),
      clips: working.map((f) => f.path),
    },
    fileCount: all.length,
    bytes: all.reduce((n, f) => n + Number(f.size || 0), 0),
    sourceListError,
  };
}

export async function previewProjectFiles(sb, userId, project, clips) {
  const map = collectProjectDbPaths(project, clips || []);
  const folder = `${userId}/${project.id}`;
  const files = new Map();
  for (const bucket of STORAGE_BUCKETS) {
    try {
      const rows = await listFolderRecursive(sb, bucket, folder);
      for (const row of rows) files.set(bucket + ':' + row.path, { size: row.size });
    } catch { /* preview is best effort */ }
    for (const p of uniqueSortedPaths(map, bucket)) {
      const key = bucket + ':' + p;
      if (!files.has(key)) files.set(key, { size: 0 });
    }
  }
  const list = [...files.values()];
  return {
    fileCount: list.length,
    bytes: list.reduce((n, f) => n + Number(f.size || 0), 0),
  };
}

export async function getOrphanObjects(client) {
  const { data, error } = await client.rpc('my_orphan_objects');
  if (error) throw new Error(error.message || String(error));
  return (data || []).map((r) => ({
    bucket_id: String(r.bucket_id || 'clips'),
    name: String(r.name || ''),
    size: Number(r.size || 0) || 0,
    created_at: r.created_at,
  })).filter((r) => r.name && STORAGE_BUCKETS.includes(r.bucket_id));
}

export async function removeOrphanObjects(client, orphans, opts = {}) {
  const grouped = {};
  for (const o of (orphans || [])) {
    const bucket = STORAGE_BUCKETS.includes(o.bucket_id) ? o.bucket_id : 'clips';
    if (!grouped[bucket]) grouped[bucket] = [];
    grouped[bucket].push(o.name);
  }
  const total = (orphans || []).length;
  let done = 0;
  const failed = [];
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  if (onProgress) onProgress({ done: 0, total, percent: total ? 0 : 100 });
  for (const bucket of Object.keys(grouped)) {
    const base = done;
    const res = await removeWithRetry(client, bucket, grouped[bucket], {
      batchSize: opts.batchSize || REMOVE_BATCH_SIZE,
      retries: opts.retries != null ? opts.retries : REMOVE_RETRIES,
      retryDelayMs: opts.retryDelayMs,
      onProgress: onProgress ? (p) => onProgress({ done: base + p.done, total, percent: total ? Math.round(((base + p.done) / total) * 100) : 100 }) : null,
    });
    failed.push(...res.failed);
    done += grouped[bucket].length;
  }
  return { attempted: total, failed };
}
