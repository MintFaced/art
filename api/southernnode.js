/* GET /api/southernnode: The Southern Node page's data, as api/_lib/southernnode.js
 * reads it from 6529. Public and cached for a minute; when 6529 is down it
 * serves the last good reading with stale: true, so the page always has
 * something to show.
 * GET /api/southernnode?history=1: each card's rank over time, from the
 * snapshots the store has kept since the page first ran. */
import { current, history } from './_lib/southernnode.js';

const send = (body, status, cache) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cache,
    'access-control-allow-origin': '*',
  },
});

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  if (q.get('history') === '1') {
    try {
      return send(await history(), 200, 'public, max-age=0, s-maxage=600, stale-while-revalidate=3600');
    } catch (e) {
      return send({ error: 'the rank history could not be read' }, 503, 'no-store');
    }
  }
  const { data } = await current();
  if (!data) return send({ error: "6529 couldn't be read, and there's no earlier reading yet" }, 503, 'no-store');
  return send(data, 200, data.stale
    ? 'public, max-age=0, s-maxage=30, stale-while-revalidate=300'
    : 'public, max-age=0, s-maxage=60, stale-while-revalidate=600');
}
