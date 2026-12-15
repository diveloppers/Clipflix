import { handleUpload } from '@vercel/blob/client';
import { userClient } from '../../../lib/server';

export async function POST(request) {
  const body = await request.json();
  try {
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const token = clientPayload || '';
        const sb = userClient(token);
        const { data, error } = await sb.auth.getUser(token);
        if (error || !data.user) throw new Error('Not signed in');
        return {
          allowedContentTypes: ['video/*', 'audio/*', 'application/octet-stream'],
          maximumSizeInBytes: 3 * 1024 * 1024 * 1024,
          addRandomSuffix: true,
        };
      },
      onUploadCompleted: async () => {},
    });
    return Response.json(json);
  } catch (e) {
    return Response.json({ error: e.message }, { status: 400 });
  }
}
