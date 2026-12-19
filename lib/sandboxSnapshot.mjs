// Versioned Vercel Sandbox worker snapshot.
//
// The snapshot contains the Python dependencies and caption fonts a job needs,
// so a new sandbox starts in seconds instead of installing everything again.
// The version hash covers the dependency inputs: when requirements, fonts or
// the lockfile change, an old snapshot is ignored automatically.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function computeDependencyVersion({ cwd = process.cwd() } = {}) {
  const h = crypto.createHash('sha256');
  const addFile = (rel) => {
    try {
      h.update(rel + '\0');
      h.update(fs.readFileSync(path.join(cwd, rel)));
      h.update('\0');
    } catch { /* optional input */ }
  };
  addFile('pipeline/requirements.txt');
  const fontsDir = path.join(cwd, 'pipeline', 'fonts');
  let fonts = [];
  try { fonts = fs.readdirSync(fontsDir).filter((n) => /\.(ttf|otf|ttc)$/i.test(n)).sort(); } catch { fonts = []; }
  for (const name of fonts) addFile(path.join('pipeline', 'fonts', name));
  addFile('package-lock.json');
  return h.digest('hex').slice(0, 12);
}

export function snapshotConfig({ cwd = process.cwd() } = {}) {
  const id = String(process.env.SANDBOX_SNAPSHOT_ID || '').trim();
  const version = String(process.env.SANDBOX_SNAPSHOT_VERSION || '').trim();
  const current = computeDependencyVersion({ cwd });
  // With no version set we still trust the configured id (backwards
  // compatible), but the Account page always prints the version to set.
  const valid = !!id && (!version || version === current);
  return { id, version, current, valid };
}
