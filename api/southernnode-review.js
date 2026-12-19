/* /api/southernnode-review: the Software Review Challenge's public side.
 *
 * GET                  the twelve, the rules, the post templates and the board
 *                      of paid reviews. Cached for a moment.
 * GET ?handle=name     where that handle's reviews are up to, with the reason
 *                      when one was sent back. Not cached.
 * POST {handle, software, url, tick}
 *                      a review, checked: the handle is on 6529, the link is an
 *                      X post or a 6529 drop, it's the first for this handle
 *                      and software, and a 6529 drop is theirs, tags the node
 *                      and has a video. An X post can't be read without X's
 *                      API, so the tester ticks that it carries their 6529
 *                      link and Ryan checks it by eye.
 *
 * Ten tries an hour from one address. The address is never kept or logged:
 * see underLimit in the library.
 */
import { publicConfig, all, board, forHandle, cleanHandle, submit, underLimit, reviewReady } from './_lib/southernnode-review.js';

const send = (body, status = 200, cache = 'no-store') => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
});

const ipOf = (request) => (request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0] || '').trim();

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  if (q.has('handle')) {
    const h = cleanHandle(q.get('handle'));
    if (!h) return send({ error: 'Type a 6529 handle.' }, 400);
    if (!reviewReady()) return send({ handle: h, reviews: [] });
    try { return send({ handle: h, reviews: forHandle(await all(), h) }); } catch { return send({ error: "Reviews can't be read right now. Try again in a minute." }, 503); }
  }
  const cfg = publicConfig();
  let paid = [];
  if (reviewReady()) {
    try { paid = board(await all()); } catch { /* the challenge still shows without its board */ }
  }
  return send({ ...cfg, board: paid }, 200, 'public, max-age=0, s-maxage=20, stale-while-revalidate=60');
}

export async function POST(request) {
  if (!reviewReady()) return send({ error: "Reviews can't be taken right now. Try again later." }, 503);
  let b;
  try { b = await request.json(); } catch { return send({ error: 'Something went wrong with the form. Try again.' }, 400); }
  try {
    if (!(await underLimit(ipOf(request)))) return send({ error: "That's ten tries this hour. Try again in a bit." }, 429);
  } catch { return send({ error: "Reviews can't be taken right now. Try again in a minute." }, 503); }
  try {
    const r = await submit({ handle: b.handle, software: String(b.software || ''), url: b.url, tick: b.tick === true });
    if (r.error) return send({ error: r.error }, r.status || 400);
    const { id, handle, software, url, platform, status, created_unix } = r.sub;
    return send({ ok: true, review: { id, handle, software, url, platform, status, created_unix } }, 201);
  } catch (e) {
    console.error('southernnode review submit', String(e && e.message || e).slice(0, 160));
    return send({ error: "Reviews can't be taken right now. Try again in a minute." }, 503);
  }
}
