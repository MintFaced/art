/* Every ten minutes: read The Southern Node's cards, keep the reading as the
 * last good copy, and save a rank snapshot (api/_lib/southernnode.js). The
 * page's own requests do the same, so this only keeps the history steady
 * when nobody is looking. */
import { current } from '../_lib/southernnode.js';
import { storeConfigured } from '../_lib/kv.js';

const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

export async function GET(request) {
  const auth = request.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) return json({ error: 'unauthorised' }, 401);
  if (!process.env.CRON_SECRET && process.env.VERCEL_ENV === 'production') return json({ error: 'CRON_SECRET is not set' }, 503);
  if (!storeConfigured()) return json({ skipped: 'no store' });
  const { data, kept, error } = await current();
  if (!data) return json({ error }, 500);
  return json({ cards: data.cards.length, stale: data.stale, reason: data.stale_reason || null, kept }, data.stale ? 500 : 200);
}
