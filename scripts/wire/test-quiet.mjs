#!/usr/bin/env node
/* The wire's worker on an empty queue: one LLEN and nothing else, not the
 * register, not the overlay. And with something waiting it still goes on to
 * the next step (here the kill switch, so nothing reaches X).
 *
 *   node scripts/wire/test-quiet.mjs
 */
let pass = 0, fail = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label.padEnd(76) + (ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));
  ok ? pass++ : fail++;
};

Object.assign(process.env, { KV_REST_API_URL: 'http://kv.fake', KV_REST_API_TOKEN: 'fake', SITE_ORIGIN: 'https://mintface.art', X_BOT_PAUSED: '1' });
delete process.env.CRON_SECRET;
delete process.env.VERCEL_ENV;

const KV = new Map();
const sent = [], elsewhere = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url.startsWith('http://kv.fake')) {
    const cmds = JSON.parse(init.body);
    return new Response(JSON.stringify(cmds.map(([c, ...a]) => {
      sent.push(c.toUpperCase());
      if (c.toUpperCase() === 'LLEN') return { result: (KV.get(a[0]) || []).length };
      return { result: null };
    })));
  }
  elsewhere.push(url);
  return new Response('{}', { status: 404 });
};

const wire = await import('../../api/cron/wire.js');
const run = async () => { sent.length = 0; elsewhere.length = 0; return (await wire.GET(new Request('https://mintface.art/api/cron/wire'))).json(); };

console.log('— the wire, empty —');
let j = await run();
is('nothing waiting: one LLEN and done', [j.summary, sent], ['wire: nothing waiting', ['LLEN']]);
is('… without reading the register or the overlay', elsewhere, []);

console.log('\n— the wire, with something waiting —');
KV.set('wire:q', ['a1']);
j = await run();
is('one waiting: past the empty check to the kill switch, still nothing sent', [j.paused, j.depth, j.sent], [true, 1, []]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
