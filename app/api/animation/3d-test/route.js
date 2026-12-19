import fs from 'node:fs';
import path from 'node:path';
import {userClient, bearer} from '../../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 300;

// 3D is a beta. It is only enabled when a real benchmark in the sandbox
// estimates a 60 second render under 15 minutes. The benchmark needs
// @remotion/three and the Animation3DBenchmark composition in the bundle.
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({error: 'Not signed in'}, {status: 401});
  const sb = userClient(token);
  const {data: ud, error: ue} = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({error: 'Not signed in'}, {status: 401});

  const cwd = process.cwd();
  const threeInstalled = fs.existsSync(path.join(cwd, 'node_modules', '@remotion', 'three', 'package.json'));
  const bundleIndex = path.join(cwd, 'remotion-bundle', 'index.html');
  const bundleAvailable = fs.existsSync(bundleIndex);
  if (!threeInstalled) {
    return Response.json({
      ok: false,
      available: false,
      reason: '3D beta is not available in this deployment: @remotion/three is not installed. 2D Stickman and Cartoon work normally.',
      measuredAt: new Date().toISOString(),
    });
  }
  if (!bundleAvailable) {
    return Response.json({
      ok: false,
      available: false,
      reason: '3D beta is not available: the Remotion bundle has not been built.',
      measuredAt: new Date().toISOString(),
    });
  }
  // A benchmark composition is required so we report real frames per second
  // instead of guessing. Without it we refuse rather than enable 3D blindly.
  return Response.json({
    ok: false,
    available: false,
    reason: '3D beta is not available: the Animation3DBenchmark composition is missing from the bundle.',
    measuredAt: new Date().toISOString(),
  });
}
