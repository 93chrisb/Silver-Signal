// Video links. POST hands the recorder a short-lived upload token (passcode needed).
// GET ?id=sarah-ab12cd34 returns the video address for the watch page.
import { createHash, timingSafeEqual } from 'node:crypto';
import { BlobNotFoundError, head } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash = (s) => createHash('sha256').update(String(s)).digest();
const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function POST(request) {
  const secret = process.env.CLIP_PASSCODE || '';
  if (secret.length < 12) return json({ error: 'CLIP_PASSCODE is not set, or is under 12 characters.' }, 503);
  if (!timingSafeEqual(hash(request.headers.get('x-clip-passcode') || ''), hash(secret)))
    return json({ error: 'Wrong passcode.' }, 401);
  try {
    return json(await handleUpload({
      body: await request.json(),
      request,
      onBeforeGenerateToken: async (pathname) => {
        const id = pathname.match(/^clips\/(.{10,60})\.mp4$/)?.[1];
        if (!id || !ID.test(id)) throw new Error('Bad clip name.');
        return {
          allowedContentTypes: ['video/mp4'],
          maximumSizeInBytes: 100 * 1024 * 1024,
          addRandomSuffix: false,
          allowOverwrite: false,
        };
      },
    }));
  } catch (error) {
    return json({ error: error.message }, 400);
  }
}

export async function GET(request) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (id.length > 60 || !ID.test(id)) return json({ error: 'Not found.' }, 404);
  try {
    const { url } = await head(`clips/${id}.mp4`);
    return json({ url });
  } catch (error) {
    if (error instanceof BlobNotFoundError) return json({ error: 'Not found.' }, 404);
    console.error(error);
    return json({ error: 'Could not load the video.' }, 500);
  }
}
