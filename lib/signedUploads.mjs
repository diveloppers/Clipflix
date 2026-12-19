// Signed upload URLs for sandbox uploads.
//
// A sandbox must never depend on the user's JWT: it expires after about an
// hour, while a render can run much longer. The server creates signed upload
// URLs (valid ~2 hours) while the user is authenticated and passes them to the
// sandbox. A signed download URL is created too, so the sandbox can verify the
// uploaded object and its size without any JWT.
export const SIGNED_UPLOAD_TTL_SECONDS = 2 * 60 * 60;

function uniquePaths(paths) {
  const out = [];
  const seen = new Set();
  for (const raw of paths || []) {
    const p = String(raw || '').trim().replace(/^\/+/, '');
    if (!p || p.includes('..') || /^https?:\/\//i.test(p) || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

export async function createSignedUploads(sb, bucket, paths, { ttl = SIGNED_UPLOAD_TTL_SECONDS } = {}) {
  const out = {};
  for (const p of uniquePaths(paths)) {
    try {
      const { data, error } = await sb.storage.from(bucket).createSignedUploadUrl(p, { upsert: true });
      if (error || !data) continue;
      let downloadUrl = '';
      try {
        const { data: dl } = await sb.storage.from(bucket).createSignedUrl(p, ttl);
        downloadUrl = dl?.signedUrl || '';
      } catch { /* verification is best effort */ }
      out[p] = {
        bucket,
        path: p,
        token: data.token || '',
        signedUrl: data.signedUrl || '',
        downloadUrl,
      };
    } catch { /* one path failing must not block the job */ }
  }
  return out;
}
