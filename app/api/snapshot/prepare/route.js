import { Sandbox } from '@vercel/sandbox';
import fs from 'node:fs';
import path from 'node:path';
import { userClient, bearer } from '../../../../lib/server';
import { computeDependencyVersion } from '../../../../lib/sandboxSnapshot.mjs';
import { isGithubWorkerMode } from '../../../../lib/githubWorker.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Builds the reusable worker snapshot in a dedicated request. Creating a
// snapshot may stop the sandbox, so this never runs inside a user's render job.
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  if (isGithubWorkerMode()) {
    return Response.json({ ok: false, error: 'Fast worker snapshots are not used in GitHub worker mode.' }, { status: 400 });
  }

  const version = computeDependencyVersion();
  let sandbox = null;
  try {
    const cwd = process.cwd();
    const requirements = fs.readFileSync(path.join(cwd, 'pipeline', 'requirements.txt'), 'utf8');
    const fontsDir = path.join(cwd, 'pipeline', 'fonts');
    const fontFiles = fs.existsSync(fontsDir)
      ? fs.readdirSync(fontsDir).filter((n) => /\.(ttf|otf|ttc)$/i.test(n)).sort().map((name) => ({
          path: 'fonts/' + name,
          content: fs.readFileSync(path.join(fontsDir, name)),
        }))
      : [];

    sandbox = await Sandbox.create({
      runtime: 'python3.13',
      timeout: 20 * 60 * 1000,
      resources: { vcpus: 4 },
    });
    await sandbox.writeFiles([
      { path: 'requirements.txt', content: Buffer.from(requirements) },
      ...fontFiles,
    ]);
    const install = await sandbox.runCommand({
      cmd: 'bash',
      args: ['-lc', 'python3 -m pip install --upgrade pip >/tmp/pip.log 2>&1 && python3 -m pip install -r requirements.txt >>/tmp/pip.log 2>&1 && python3 -c "import imageio_ffmpeg, requests; print(\'deps ok\')"'],
    });
    const exitCode = typeof install?.exitCode === 'number' ? install.exitCode : 0;
    if (exitCode !== 0) {
      let out = '';
      try { out = String(await install.stderr() || await install.stdout() || '').slice(-800); } catch { /* ignore */ }
      throw new Error('Dependency install failed in the snapshot sandbox. ' + out);
    }
    const snap = await sandbox.snapshot({ expiration: 7 * 24 * 60 * 60 * 1000 });
    const snapshotId = snap?.snapshotId || snap?.id || '';
    if (!snapshotId) throw new Error('Snapshot returned no id');
    console.log('[snapshot-prepare] ready', JSON.stringify({ snapshotId, version }));
    return Response.json({ ok: true, snapshotId, version });
  } catch (e) {
    console.log('[snapshot-prepare] failed', JSON.stringify({ error: e?.message || String(e) }));
    return Response.json({ ok: false, error: e?.message || String(e) }, { status: 500 });
  } finally {
    try { if (sandbox) await sandbox.stop(); } catch { /* snapshot may already stop it */ }
  }
}
