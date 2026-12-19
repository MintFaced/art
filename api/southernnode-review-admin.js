/* /api/southernnode-review-admin: Ryan's side of the Software Review Challenge,
 * behind the site's own sign-in. A session counts only if it belongs to one of
 * the artist's wallets (data/source/artist.json): signing in with X works when
 * that X account is linked to his wallet, as it is for chat and notes.
 *
 * GET                                 the queue: pending, approved (waiting for
 *                                     the rep), recently paid, recently sent back;
 *                                     {login:true} when it isn't him
 * POST {action:'approve', id}         -> the rep line: what to set the total to
 * POST {action:'send_back', id, reason}
 * POST {action:'paid', id}
 */
import artistFile from '../data/source/artist.json' with { type: 'json' };
import { pipe } from './_lib/kv.js';
import { chatStore } from './_lib/chat.js';
import { cookieFrom, TOKEN_COOKIE } from './_lib/session.js';
import { all, queue, act, reviewReady, REVIEW } from './_lib/southernnode-review.js';

const ARTIST = new Set(Object.keys(artistFile.wallets || {}).filter((k) => k.startsWith('0x')).map((k) => k.toLowerCase()));

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
});

/** The artist's address if this request is his, else null. */
export async function artistOf(request, { store = () => chatStore(pipe, {}), wallets = ARTIST } = {}) {
  const token = cookieFrom(request, TOKEN_COOKIE);
  if (!token) return null;
  const s = await store().session(token).catch(() => null);
  const a = s && s.address ? String(s.address).toLowerCase() : '';
  return a && wallets.has(a) ? a : null;
}

async function gate(request) {
  if (!reviewReady()) return json({ error: 'The store is not configured.' }, 503);
  if (!(await artistOf(request))) return json({ error: 'Sign in as MintFace first.', login: true }, 401);
  return null;
}

export async function GET(request) {
  /* signed out is an answer, not a failure: the page asks before anyone has
     signed in, and a 401 there is only noise in the console. Nothing about the
     queue is in it. */
  if (reviewReady() && !(await artistOf(request))) return json({ login: true });
  const stop = await gate(request);
  if (stop) return stop;
  try {
    return json({ rep: REVIEW.rep, category: REVIEW.category, ...queue(await all()) });
  } catch (e) {
    return json({ error: "The queue can't be read right now." }, 503);
  }
}

export async function POST(request) {
  /* the cookie is SameSite=Lax, so another site can't post here with it; a
     mismatched Origin is refused all the same */
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'Wrong origin.' }, 403);
  const stop = await gate(request);
  if (stop) return stop;
  let b;
  try { b = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
  try {
    const r = await act({ id: String(b.id || ''), action: String(b.action || ''), reason: b.reason });
    if (r.error) return json({ error: r.error }, r.status || 400);
    return json(r);
  } catch (e) {
    console.error('southernnode review admin', String(e && e.message || e).slice(0, 160));
    return json({ error: "That didn't save. Try again." }, 503);
  }
}
