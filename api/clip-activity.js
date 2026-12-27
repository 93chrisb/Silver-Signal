// What happened to each video link.
// POST (watch page): one record per play or reply. GET (recorder, passcode needed): everything, per clip.
// Play records live entirely in the file name, so one list() call reads them all.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { BlobNotFoundError, head, list, put } from '@vercel/blob';

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPLIES = ['more-info', 'have-a-deal', 'not-now', 'note'];
const hash = (s) => createHash('sha256').update(String(s)).digest();
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const int = (n, max) => Math.min(max, Math.max(0, Math.round(Number(n) || 0)));

export async function POST(request) {
  try {
    const raw = await request.text();
    if (raw.length > 6000) return json({ error: 'Too long.' }, 413);
    const { id = '', viewer = '', seconds, percent, reply, note = '' } = JSON.parse(raw);
    if (id.length > 60 || !ID.test(id) || !/^[a-f0-9]{16}$/.test(viewer)) return json({ error: 'Bad request.' }, 400);
    if (reply !== undefined && !REPLIES.includes(reply)) return json({ error: 'Bad request.' }, 400);
    await head(`clips/${id}.mp4`); // only real clips
    const base = `activity/${id}/${viewer}`;
    const opts = { access: 'public', addRandomSuffix: false, contentType: 'application/json' };
    if (reply) await put(`${base}/reply_${reply}_${randomUUID()}.json`, JSON.stringify({ note: String(note).slice(0, 1500) }), opts);
    else await put(`${base}/play_${int(seconds, 3600)}_${int(percent, 100)}_${randomUUID()}.json`, '{}', opts);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof BlobNotFoundError) return json({ error: 'Not found.' }, 404);
    if (error instanceof SyntaxError) return json({ error: 'Bad request.' }, 400);
    console.error(error);
    return json({ error: 'Could not save.' }, 500);
  }
}

async function all(prefix) {
  const out = [];
  let cursor;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function GET(request) {
  const secret = process.env.CLIP_PASSCODE || '';
  if (secret.length < 12) return json({ error: 'CLIP_PASSCODE is not set, or is under 12 characters.' }, 503);
  if (!timingSafeEqual(hash(request.headers.get('x-clip-passcode') || ''), hash(secret))) return json({ error: 'Wrong passcode.' }, 401);
  try {
    const [clips, events] = await Promise.all([all('clips/'), all('activity/')]);
    const rows = new Map(clips.map((c) => {
      const id = c.pathname.slice(6, -4);
      return [id, { id, sent: c.uploadedAt, viewers: new Set(), opened: null, last: null, seconds: 0, percent: 0, replies: [] }];
    }));
    await Promise.all(events.map(async (e) => {
      const [, id, viewer, file] = e.pathname.split('/');
      const row = rows.get(id);
      if (!row) return;
      const at = new Date(e.uploadedAt).toISOString();
      const [kind, a, b] = file.split('_');
      if (kind === 'play') {
        row.viewers.add(viewer);
        if (!row.opened || at < row.opened) row.opened = at;
        if (!row.last || at > row.last) row.last = at;
        row.seconds = Math.max(row.seconds, +a);
        row.percent = Math.max(row.percent, +b);
      } else {
        const body = await fetch(e.url).then((r) => r.json()).catch(() => ({}));
        row.replies.push({ at, reply: a, note: body.note || '' });
      }
    }));
    return json({
      clips: [...rows.values()]
        .map((r) => ({ ...r, viewers: r.viewers.size, replies: r.replies.sort((x, y) => (x.at < y.at ? -1 : 1)) }))
        .sort((x, y) => new Date(y.sent) - new Date(x.sent)),
    });
  } catch (error) {
    console.error(error);
    return json({ error: 'Could not load activity.' }, 500);
  }
}
