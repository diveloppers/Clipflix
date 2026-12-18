import { createSandbox, addBundleToSandbox } from '@remotion/vercel';
import fs from 'node:fs';
import path from 'node:path';
import { userClient, bearer } from '../../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 120;

function safeMsg(e) {
  return (e && e.message ? e.message : String(e || 'unknown error')).slice(0, 4000);
}

// Minimal 1x1 black PNG.
const TINY_PNG = Buffer.from([
  137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,
  222,0,0,0,12,73,68,65,84,8,215,99,248,15,0,0,1,1,0,5,0,250,175,0,0,0,0,73,69,78,68,
  174,66,96,130
]);

const TEST_SCRIPT = `
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { renderMedia, selectComposition } from '@remotion/renderer';

const SERVE_URL = '/vercel/sandbox/remotion-bundle';
const png = Buffer.from(process.env.TINY_PNG_B64 || '', 'base64');
await fsp.writeFile('test.png', png);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/test.png') {
      const buf = await fsp.readFile('test.png');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' });
      res.end(buf);
      return;
    }
    res.writeHead(404); res.end('not found');
  } catch (e) { try { res.writeHead(500); res.end(String(e)); } catch {} }
});
await new Promise((resolve, reject) => { server.on('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = server.address().port;
const base = 'http://127.0.0.1:' + port;

const inputProps = {
  format: '9:16',
  scenes: [{ imageUrl: base + '/test.png', narrationUrl: '', duration: 1, subtitle: 'Test' }],
  audioUrl: '',
  backgroundMusicUrl: '',
  backgroundMusicVolume: 0,
  subtitles: { enabled: false, fontFamily: 'Montserrat', fontSize: 48, color: '#FFFFFF', position: 'bottom' },
  outro: { enabled: false, text: '', duration: 0.5 },
};

const composition = await selectComposition({
  serveUrl: SERVE_URL,
  id: 'StoryAnimated',
  inputProps,
  chromeMode: 'headless-shell',
  logLevel: 'error',
});

await renderMedia({
  composition,
  serveUrl: SERVE_URL,
  inputProps,
  codec: 'h264',
  outputLocation: 'out-test.mp4',
  overwrite: true,
  concurrency: 1,
  crf: 28,
  audioBitrate: '64k',
  x264Preset: 'veryfast',
  pixelFormat: 'yuv420p',
  chromeMode: 'headless-shell',
  logLevel: 'error',
});

const st = await fsp.stat('out-test.mp4');
if (!st.size || st.size < 1000) throw new Error('Rendered test file is too small: ' + st.size + ' bytes');
console.log('SELF_TEST_OK size=' + st.size + ' frames=' + composition.durationInFrames);
server.close();
process.exit(0);
`;

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ ok: false, error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ ok: false, error: 'Not signed in' }, { status: 401 });

  let sandbox;
  try {
    const bundleDir = path.join(process.cwd(), 'remotion-bundle');
    const bundleIndex = path.join(bundleDir, 'index.html');
    if (!fs.existsSync(bundleDir)) {
      return Response.json({ ok: false, error: `Remotion bundle is missing: directory not found at ${bundleDir}` }, { status: 500 });
    }
    if (!fs.existsSync(bundleIndex)) {
      return Response.json({ ok: false, error: `Remotion bundle is missing: index.html not found at ${bundleIndex}` }, { status: 500 });
    }

    sandbox = await createSandbox({ resources: { vcpus: 2 }, timeoutInMilliseconds: 10 * 60 * 1000 });

    // Create base dir before addBundleToSandbox (it does not create the base).
    try {
      if (typeof sandbox.mkDir === 'function') await sandbox.mkDir('remotion-bundle');
      else await sandbox.runCommand({ cmd: 'mkdir', args: ['-p', 'remotion-bundle'] });
    } catch {
      try { await sandbox.runCommand({ cmd: 'mkdir', args: ['-p', 'remotion-bundle'] }); } catch {}
    }

    await addBundleToSandbox({ sandbox, bundleDir: 'remotion-bundle' });

    // Verify bundle landed.
    const check = await sandbox.runCommand({ cmd: 'bash', args: ['-lc', 'if [ -f remotion-bundle/index.html ]; then echo OK; else echo MISSING; exit 1; fi'] });
    let checkOut = '';
    try { if (check && typeof check.stdout === 'function') checkOut = String(await check.stdout() || ''); } catch {}
    const checkCode = typeof check?.exitCode === 'number' ? check.exitCode : null;
    if (checkCode !== 0 || checkOut.includes('MISSING')) {
      throw new Error('Remotion bundle was not copied into the sandbox: remotion-bundle/index.html is missing after upload.');
    }

    await sandbox.writeFiles([
      { path: 'self-test.mjs', content: Buffer.from(TEST_SCRIPT) },
    ]);

    const cmd = await sandbox.runCommand({
      cmd: 'bash',
      args: ['-lc', `export TINY_PNG_B64='${TINY_PNG.toString('base64')}'; node self-test.mjs 2>&1; echo EXIT_CODE=$?`],
    });

    let output = '';
    try { if (cmd && typeof cmd.stdout === 'function') output += String(await cmd.stdout() || ''); } catch {}
    try { if (cmd && typeof cmd.stderr === 'function') output += String(await cmd.stderr() || ''); } catch {}
    const exitCode = typeof cmd?.exitCode === 'number' ? cmd.exitCode : null;

    // Best effort cleanup
    try { await sandbox.stop(); } catch {}

    const ok = (exitCode === 0 || exitCode === null) && output.includes('SELF_TEST_OK');
    if (ok) {
      return Response.json({ ok: true, message: 'Animated engine: working', detail: output.slice(-1000) });
    }
    return Response.json({ ok: false, error: `Self-test failed (exit ${exitCode}). ${output}`.slice(0, 4000) }, { status: 500 });
  } catch (e) {
    try { if (sandbox) await sandbox.stop(); } catch {}
    return Response.json({ ok: false, error: safeMsg(e) }, { status: 500 });
  }
}
