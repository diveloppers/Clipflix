// Supabase Storage is the only storage backend.
// Browser-side helpers shared by the New Project screen, project page and Account usage meter.

export const SOURCES_BUCKET = 'sources';
export const CLIPS_BUCKET = 'clips';
export const BUCKET = CLIPS_BUCKET;
export const SOURCE_PART_BYTES = 32 * 1024 * 1024; // 32 MB per source part
export const FILE_LIMIT_BYTES = 50 * 1024 * 1024; // Supabase free plan per-file limit
export const STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024; // Supabase free plan total (~1 GB)
export const STORAGE_WARN_BYTES = 800 * 1024 * 1024; // warn in the UI at 800 MB
export const STORAGE_BLOCK_BYTES = 900 * 1024 * 1024; // block new uploads past 900 MB
export const OUTPUT_LIMIT_BYTES = 48 * 1024 * 1024; // never store an output over 48 MB
export const OUTPUT_TARGET_BYTES = 46 * 1024 * 1024;
export const SPLIT_PART_TARGET_BYTES = 45 * 1024 * 1024;

export function partPath(userId, projectId, index) {
  const n = String(index).padStart(4, '0');
  return `${userId}/${projectId}/part-${n}`;
}

export function fmtBytes(n) {
  const v = Number(n);
  if (!v || v <= 0) return '0 MB';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// Plain-language storage errors, never SDK noise.
export function storagePlainError(err) {
  const raw = String((err && err.message) || err || '').toLowerCase();
  if (raw.includes('not enough storage') || raw.includes('storage full') || raw.includes('no space')) {
    return 'There is not enough storage to save this video. Use Clean up storage or Free space in Library and try again.';
  }
  if (raw.includes('could not check storage')) return 'Could not check storage right now. Please try again.';
  if (raw.includes('old source') || raw.includes('suspended blob')) return 'This old source was stored in the suspended Blob store, please upload it again.';
  return 'Could not save this video. Please try again.';
}

async function listFolderBytes(client, bucket, prefix) {
  let total = 0;
  let offset = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw error;
    const rows = data || [];
    for (const row of rows) {
      const isFolder = !row.id && (!row.metadata || Object.keys(row.metadata).length === 0);
      if (isFolder) {
        // eslint-disable-next-line no-await-in-loop
        total += await listFolderBytes(client, bucket, `${prefix}/${row.name}`);
      } else {
        total += Number(row.metadata?.size || 0);
      }
    }
    if (rows.length < 1000) break;
    offset += rows.length;
  }
  return total;
}

// Read the same numbers Supabase Storage counts via public.my_storage_usage().
// Cached for 60 seconds per user; uploads and deletes invalidate the entry.
// Returns null when the check fails.
const USAGE_TTL_MS = 60 * 1000;
const usageCache = new Map();

export function invalidateStorageUsage(userId) {
  if (userId) usageCache.delete(String(userId));
  else usageCache.clear();
}

export async function getStorageUsage(client, userId) {
  if (!client || !client.rpc) return null;
  const key = String(userId || 'anon');
  const cached = usageCache.get(key);
  if (cached && Date.now() - cached.at < USAGE_TTL_MS) return cached.value;
  try {
    const { data, error } = await client.rpc('my_storage_usage');
    if (error) return null;
    let sourcesBytes = 0;
    let clipsBytes = 0;
    let sourcesFiles = 0;
    let clipsFiles = 0;
    for (const row of (data || [])) {
      const bucket = String(row.bucket_id || row.bucket || '');
      const bytes = Number(row.bytes || 0) || 0;
      const files = Number(row.files || 0) || 0;
      if (bucket === SOURCES_BUCKET) { sourcesBytes = bytes; sourcesFiles = files; }
      if (bucket === CLIPS_BUCKET) { clipsBytes = bytes; clipsFiles = files; }
    }
    const userBytes = sourcesBytes + clipsBytes;
    const result = {
      sourcesBytes,
      clipsBytes,
      sourcesFiles,
      clipsFiles,
      buckets: (data || []).map((r) => ({ bucket_id: String(r.bucket_id || r.bucket || ''), files: Number(r.files || 0) || 0, bytes: Number(r.bytes || 0) || 0 })),
      userBytes,
      totalBytes: userBytes,
      limitBytes: STORAGE_LIMIT_BYTES,
      warnBytes: STORAGE_WARN_BYTES,
      uploadLimitBytes: STORAGE_BLOCK_BYTES,
      fileLimitBytes: FILE_LIMIT_BYTES,
    };
    usageCache.set(key, {at: Date.now(), value: result});
    return result;
  } catch {
    return null;
  }
}

// Slice a File into ordered 32 MB parts without loading the whole file into memory.
export function splitFileParts(file, partBytes = SOURCE_PART_BYTES) {
  const size = Number(file?.size || 0);
  if (!size) throw new Error('This file is empty.');
  const parts = [];
  let index = 1;
  for (let start = 0; start < size; start += partBytes) {
    const end = Math.min(start + partBytes, size);
    parts.push({ index, blob: file.slice(start, end), size: end - start });
    index += 1;
  }
  return parts;
}

async function uploadOnePart({ client, path, blob, retries = 3 }) {
  let last = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { error } = await client.storage.from(SOURCES_BUCKET).upload(path, blob, {
        upsert: true,
        contentType: 'video/mp4',
        cacheControl: '3600',
      });
      if (!error) return;
      last = error;
      const msg = String(error.message || error).toLowerCase();
      if (msg.includes('payload') || msg.includes('too large') || msg.includes('exceeded')) {
        throw new Error('not enough storage');
      }
    } catch (e) {
      last = e;
      if (String(e?.message || e).includes('not enough storage')) throw e;
    }
    if (attempt < retries) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }
  throw last || new Error('upload failed');
}

// Upload a source file as ordered 32 MB parts, 3 at a time, resuming by
// skipping parts already stored at the right size. Progress includes speed,
// time left and a slow-connection warning.
export async function uploadSourceParts({ client, session, projectId, file, onProgress, concurrency = 3 }) {
  if (!session?.user?.id) throw new Error('You are not signed in.');
  const size = Number(file?.size || 0);
  if (!size) throw new Error('This file is empty.');
  const usage = await getStorageUsage(client, session.user.id);
  if (!usage) throw new Error('could not check storage');
  // Leave headroom under the 1 GB free plan: block uploads that would pass 900 MB.
  if (usage.userBytes + size > STORAGE_BLOCK_BYTES) throw new Error('not enough storage');

  const userId = session.user.id;
  const parts = splitFileParts(file);
  const folder = `${userId}/${projectId}`;
  const existing = {};
  try {
    const { data } = await client.storage.from(SOURCES_BUCKET).list(folder, { limit: 1000 });
    for (const row of (data || [])) {
      if (row?.name && row.metadata && row.metadata.size != null) existing[row.name] = Number(row.metadata.size);
    }
  } catch { /* resume check is best-effort */ }

  const manifest = new Array(parts.length);
  let doneBytes = 0;
  let uploadedBytes = 0;
  const started = Date.now();
  const pending = [];
  const report = (partIndex, resumed = false) => {
    if (!onProgress) return;
    const elapsed = Math.max(0.001, (Date.now() - started) / 1000);
    const speedBps = uploadedBytes / elapsed;
    const etaSeconds = speedBps > 0 ? Math.max(0, (size - doneBytes) / speedBps) : null;
    onProgress({
      part: partIndex,
      parts: parts.length,
      percent: Math.round((doneBytes / size) * 100),
      partPercent: resumed ? 100 : 100,
      resumed,
      speedBps,
      etaSeconds,
      slow: uploadedBytes > 0 && speedBps < 1024 * 1024 && elapsed > 8,
    });
  };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const path = partPath(userId, projectId, p.index);
    const name = path.split('/').pop();
    if (existing[name] === p.size) {
      manifest[i] = { path, size: p.size };
      doneBytes += p.size;
      report(p.index, true);
    } else {
      pending.push({ i, p });
    }
  }
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const slot = cursor++;
      if (slot >= pending.length) return;
      const { i, p } = pending[slot];
      const path = partPath(userId, projectId, p.index);
      // eslint-disable-next-line no-await-in-loop
      await uploadOnePart({ client, path, blob: p.blob });
      manifest[i] = { path, size: p.size };
      doneBytes += p.size;
      uploadedBytes += p.size;
      report(p.index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), pending.length) }, worker));
  invalidateStorageUsage(userId);
  return { parts: manifest.filter(Boolean), size };
}

// Register legacy Blob files as unavailable, never fatal.
const BLOB_HOST = 'blob.vercel-storage.com';

export function normalizeOutputRef(ref) {
  if (!ref) return { kind: 'none' };
  if (typeof ref === 'string') return normalizeOutputString(ref);
  if (typeof ref !== 'object') return { kind: 'unavailable' };
  if (Array.isArray(ref.parts) && ref.parts.length) {
    const parts = ref.parts.map((p) => {
      if (typeof p === 'string') return { path: p };
      if (p && typeof p === 'object' && p.path) return { path: p.path, size: p.size || 0 };
      return null;
    }).filter(Boolean);
    if (parts.length) return { kind: 'parts', parts, size: Number(ref.size) || 0, resolution: ref.resolution || '' };
  }
  if (ref.storage === 'blob' || ref.blob_url || (ref.url && String(ref.url).includes(BLOB_HOST))) return { kind: 'unavailable' };
  const p = ref.path || ref.storage_path || ref.pathname;
  if (p && !/^https?:\/\//i.test(String(p))) {
    return { kind: 'supabase', path: String(p), size: Number(ref.size) || 0, resolution: ref.resolution || '' };
  }
  if (ref.url || ref.public_url) return normalizeOutputString(String(ref.url || ref.public_url));
  return { kind: 'unavailable' };
}

function normalizeOutputString(s) {
  const v = String(s || '').trim();
  if (!v) return { kind: 'none' };
  if (/^https?:\/\//i.test(v)) {
    if (v.includes(BLOB_HOST)) return { kind: 'unavailable' };
    const m = v.match(/\/object\/(?:public\/|authenticated\/)?([^/]+)\/(.+?)(?:\?|$)/);
    if (m) return { kind: 'supabase', path: decodeURIComponent(m[2]), bucket: m[1] };
    return { kind: 'unavailable' };
  }
  return { kind: 'supabase', path: v };
}

export function isUnavailableOutput(ref) {
  return normalizeOutputRef(ref).kind === 'unavailable';
}

// Resolve a ref into signed URLs. Split outputs become Part 1, Part 2, ...
export async function resolveOutputRefs(ref, client, downloadName) {
  const n = normalizeOutputRef(ref);
  if (n.kind !== 'supabase' && n.kind !== 'parts') return [];
  if (!client?.storage) return [];
  const items = n.kind === 'parts' ? n.parts : [n];
  const bucket = n.bucket === SOURCES_BUCKET ? SOURCES_BUCKET : CLIPS_BUCKET;
  const out = [];
  for (let i = 0; i < items.length; i++) {
    let name;
    if (downloadName && items.length > 1) {
      const dot = downloadName.lastIndexOf('.');
      const base = dot > 0 ? downloadName.slice(0, dot) : downloadName;
      const ext = dot > 0 ? downloadName.slice(dot) : '';
      name = `${base}_part-${i + 1}${ext}`;
    } else {
      name = downloadName;
    }
    const opts = name ? { download: name } : undefined;
    // eslint-disable-next-line no-await-in-loop
    const a = await client.storage.from(bucket).createSignedUrl(items[i].path, 3600, opts);
    if (a?.data?.signedUrl) {
      out.push({
        url: a.data.signedUrl,
        label: items.length > 1 ? `Part ${i + 1}` : '',
        name: name || '',
      });
    }
  }
  return out;
}

export async function resolveFirstOutputUrl(ref, client, downloadName) {
  const urls = await resolveOutputRefs(ref, client, downloadName);
  return urls[0]?.url || '';
}
