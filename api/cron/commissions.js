/* Every five minutes: the commissions that are waiting on something.
 *
 *   ETH that arrived for an order (the watcher, in api/_lib/commissions.js)
 *   the one nudge, an hour after ETH was chosen and nothing has come
 *
 * A quiet run is one read. The gate (commission:pending) holds the orders
 * waiting on payment, kept by every write of an order; while it is empty the run
 * stops there, before the watcher, the index or the chain. Five minutes is the
 * most an ETH payment waits to be seen.
 *
 * Once an hour the run looks whatever the gate says, and puts the gate right
 * from the orders themselves. That is for an order the gate never heard of, one
 * made by a build from before it existed, which then waits an hour at most
 * rather than for ever.
 */
import { watchEth, nudgeEth, pendingCount, pendingOrders, commissionsConfigured } from '../_lib/commissions.js';

const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

/* The first run of each hour, on a five-minute schedule. */
export const sweepDue = (at = new Date()) => at.getUTCMinutes() < 5;

export async function GET(request) {
  const auth = request.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) return json({ error: 'unauthorised' }, 401);
  if (!process.env.CRON_SECRET && process.env.VERCEL_ENV === 'production') return json({ error: 'CRON_SECRET is not set' }, 503);
  if (!commissionsConfigured()) return json({ skipped: 'no store' });

  /* ?sweep=1 looks now (the gate settled straight after a deploy, say); the
     tests pin it either way with 1 or 0. */
  const asked = new URL(request.url).searchParams.get('sweep');
  const sweep = asked == null ? sweepDue() : asked === '1';
  const waiting = await pendingCount();
  if (!waiting && !sweep) return json({ skipped: 'nothing waiting' });

  const out = { waiting, sweep, eth: null, nudged: [], dropped: [] };
  try { out.eth = await watchEth(); } catch (e) { out.eth = { error: e.message }; }

  /* Read after the watcher, so an order it has just seen paid is not nudged. */
  const { live, dropped } = await pendingOrders({ seen: sweep ? null : waiting });
  out.dropped = dropped; // lapsed or settled, and off the gate
  for (const o of live) if (await nudgeEth(o)) out.nudged.push(o.id);
  return json(out);
}
