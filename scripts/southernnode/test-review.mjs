/* The Software Review Challenge: the twelve and their words, the link rules,
   every check a submission goes through, Ryan's three actions and the rep they
   lead to, the rate limit, and who counts as Ryan. No network: the store and
   6529 are stand-ins. */
import assert from 'node:assert/strict';
import {
  challenges, publicConfig, parsePost, cleanHandle, submit, act, all, board, forHandle, queue, underLimit, approvedCount, remove, repLine, KEY,
} from '../../api/_lib/southernnode-review.js';
import { reviewHead, withHead } from '../../api/southernnode-page.js';
import { artistOf } from '../../api/southernnode-review-admin.js';
import { sitemap } from '../../api/sitemap.js';
import source from '../../data/source/southernnode.json' with { type: 'json' };

let n = 0;
const tests = [];
const ok = (name, fn) => tests.push([name, fn]);

/* a store that answers the handful of commands the library sends */
function fakeStore() {
  const h = new Map(), k = new Map();
  const hash = (key) => { if (!h.has(key)) h.set(key, new Map()); return h.get(key); };
  const run = ([cmd, key, ...a]) => {
    switch (cmd) {
      case 'HGETALL': return [...hash(key)].flat();
      case 'HGET': return hash(key).get(a[0]) ?? null;
      case 'HSET': for (let i = 0; i < a.length; i += 2) hash(key).set(a[i], a[i + 1]); return 1;
      case 'HSETNX': if (hash(key).has(a[0])) return 0; hash(key).set(a[0], a[1]); return 1;
      case 'HDEL': return hash(key).delete(a[0]) ? 1 : 0;
      case 'SET': if (a.includes('NX') && k.has(key)) return null; k.set(key, a[0]); return 'OK';
      case 'INCR': { const v = Number(k.get(key) || 0) + 1; k.set(key, String(v)); return v; }
      default: throw new Error(`fake store: ${cmd}`);
    }
  };
  const pipe = async (cmds) => cmds.map((c) => run(c.map(String)));
  return { pipe, h, k };
}

/* 6529, as far as these checks ask it */
const PROFILES = { punk6529: 'punk6529', tester: 'Tester', other: 'other' };
const VID = { mime_type: 'video/mp4', url: 'https://x.test/v.mp4' };
const DROPS = {
  'aaaaaaaa-1111-4111-8111-111111111111': { author: { handle: 'Tester' }, parts: [{ content: 'Test drove it @[southern_node] #FoundryReview', media: [VID] }], mentioned_users: [] },
  'bbbbbbbb-2222-4222-8222-222222222222': { author: { handle: 'other' }, parts: [{ content: '@[southern_node]', media: [VID] }], mentioned_users: [] },
  'cccccccc-3333-4333-8333-333333333333': { author: { handle: 'Tester' }, parts: [{ content: 'no tag here', media: [VID] }], mentioned_users: [] },
  'dddddddd-4444-4444-8444-444444444444': { author: { handle: 'Tester' }, parts: [{ content: 'tagged', media: [{ mime_type: 'image/png' }] }], mentioned_users: [{ current_handle: 'southern_node', handle_in_content: 'southern_node' }] },
  'eeeeeeee-5555-4555-8555-555555555555': { author: { handle: 'Tester' }, parts: [{ content: 'tagged by list', media: [VID] }], mentioned_users: [{ current_handle: 'southern_node', handle_in_content: 'southern_node' }] },
  'ffffffff-6666-4666-8666-666666666666': { author: { handle: 'Tester' }, parts: [{ content: '@[southern_node_fan] close but no', media: [VID] }], mentioned_users: [] },
};
function fake6529({ down = false } = {}) {
  return async (url) => {
    if (down) return { down: true, status: 503 };
    let m = url.match(/\/identities\/([^/?]+)$/);
    if (m) { const p = PROFILES[decodeURIComponent(m[1]).toLowerCase()]; return p ? { body: { handle: p } } : { missing: true, status: 404 }; }
    m = url.match(/\/drops\/([0-9a-f-]+)$/);
    if (m) { if (m[1] === '99999999-9999-4999-8999-999999999999') return { status: 403 }; const d = DROPS[m[1]]; return d ? { body: d } : { missing: true, status: 404 }; }
    throw new Error(`fake 6529: ${url}`);
  };
}
const dropUrl = (id) => `https://6529.io/waves/b6128077-ea78-4dd9-b381-52c4eadb2077?drop=${id}`;

/* ---------------------------------------------------------------- the twelve */

ok('twelve challenges in the directive order, each with a blurb and three tasks', () => {
  const list = challenges();
  assert.deepEqual(list.map((c) => c.id), ['hub', 'receipts', '1713172', '1726333', '1711037', '1708322', '1726071', '1787173', '1707967', '1741209', '1705030', '1698694']);
  for (const c of list) {
    assert.ok(c.name && c.blurb, c.id);
    assert.equal(c.tasks.length, 3, `${c.id} has three tasks`);
  }
  assert.equal(list.find((c) => c.id === '1711037').url, '/southernnode/money/1711037');
  assert.equal(list.find((c) => c.id === 'hub').url, '/southernnode');
  assert.match(list.find((c) => c.id === 'receipts').url, /^https:\/\/thesouthernnode\./);
  assert.equal(list.filter((c) => c.card).length, 10);
});

ok('the challenge cards are the Foundry cards, under their own names and handles', () => {
  const want = { 1713172: ['Voting Block', 'block'], 1726333: ['Fine Print', 'block'], 1711037: ['Fake Money', 'money'], 1708322: ['Social Level', 'level'],
    1726071: ['Short LIST', 'level'], 1787173: ['State Intel', 'state'], 1707967: ['Heartland', 'land'], 1741209: ['Dash Board', 'land'], 1705030: ['Network State', 'state'], 1698694: ['Exchange Rate', 'rate'] };
  for (const c of challenges().filter((x) => x.card)) assert.deepEqual([c.name, c.handle], want[c.id], c.id);
});

ok('the P0 replacements are the tasks that went in', () => {
  const t = Object.fromEntries(challenges().map((c) => [c.id, c.tasks]));
  assert.match(t.hub[0], /read out its rank/);
  assert.match(t.hub[1], /plays live/);
  assert.match(t.receipts[1], /accounts signed today/);
  assert.match(t['1713172'][2], /replay its search/);
  assert.match(t['1726333'][0], /press TEXT/);
  assert.match(t['1726071'][0], /KEEP or swipe right/);
  assert.match(t['1726071'][1], /colour changes/);
  assert.match(t['1787173'][0], /pull your file/);
  assert.match(t['1787173'][1], /follow the thread/);
  assert.match(t['1787173'][2], /WINNERS/);
  assert.match(t['1707967'][2], /cable tail running into the box/);
  assert.match(t['1741209'][0], /punk6529/);
  assert.match(t['1705030'][0], /catch up/);
  assert.match(t['1705030'][1], /MAP .* GLASS/);
});

ok('every word of it is public copy: no em or en dashes, never Hastings, no corporate filler', () => {
  const cfg = publicConfig();
  const words = [...cfg.rules, ...Object.values(cfg.templates), ...cfg.challenges.flatMap((c) => [c.name, c.blurb, ...c.tasks])];
  for (const w of words) {
    assert.ok(!/[\u2014\u2013]/.test(w), `no dash: ${w}`);
    assert.ok(!/hastings/i.test(w), `Hawke's Bay: ${w}`);
    assert.ok(!/\b(leverage|synerg|utili[sz]e|stakeholder)/i.test(w), `plain words: ${w}`);
  }
  assert.equal(cfg.rep, 1690);
  assert.match(cfg.rules[0], /All 12 = 20,280/);
  assert.equal(1690 * 12, 20280);
  assert.match(cfg.templates.x, /@mintface #FoundryReview\n6529: 6529\.io\/\[your handle\]$/);
  assert.match(cfg.templates['6529'], /@southern_node #FoundryReview$/);
  assert.equal(cfg.test_pdf, '/assets/fine-print-test.pdf');
});

/* ---------------------------------------------------------------- the link */

ok('X links: every spelling becomes one canonical post', () => {
  for (const u of ['https://x.com/someone/status/1869999999999999999', 'https://twitter.com/someone/status/1869999999999999999?s=20',
    'https://mobile.twitter.com/someone/status/1869999999999999999/', 'x.com/someone/status/1869999999999999999', 'https://www.x.com/someone/status/1869999999999999999/video/1']) {
    assert.deepEqual(parsePost(u), { platform: 'x', url: 'https://x.com/someone/status/1869999999999999999', id: '1869999999999999999' }, u);
  }
  assert.equal(parsePost('https://x.com/i/web/status/1869999999999999999').url, 'https://x.com/i/status/1869999999999999999');
  assert.match(parsePost('https://x.com/someone').error, /isn't a post/);
});

ok('6529 links need one drop; anything else is turned away', () => {
  const id = 'aaaaaaaa-1111-4111-8111-111111111111';
  assert.deepEqual(parsePost(dropUrl(id.toUpperCase())), { platform: '6529', url: dropUrl(id.toUpperCase()), id });
  assert.equal(parsePost(`https://6529.io/my-stream?wave=w&drop=${id}`).id, id);
  assert.match(parsePost('https://6529.io/waves/b6128077-ea78-4dd9-b381-52c4eadb2077').error, /doesn't point at one drop/);
  assert.match(parsePost('https://example.com/post/1').error, /isn't an X post or a 6529 drop/);
  assert.match(parsePost('').error, /Paste the link/);
  assert.match(parsePost('not a link at all').error, /isn't an X post/);
});

ok('handles: the @ and 6529.io/ come off; spaces are refused', () => {
  assert.equal(cleanHandle(' @Punk6529 '), 'Punk6529');
  assert.equal(cleanHandle('https://6529.io/tester/'), 'tester');
  assert.equal(cleanHandle('6529.io/tester'), 'tester');
  assert.equal(cleanHandle('two words'), null);
  assert.equal(cleanHandle(''), null);
});

/* ---------------------------------------------------------------- submitting */

const X1 = 'https://x.com/tester/status/1869999999999999991';

ok('each bad case gets its own one line', async () => {
  const s = fakeStore(), get = fake6529();
  const try_ = (b) => submit(b, { pipe: s.pipe, get });
  assert.match((await try_({ handle: '', software: 'hub', url: X1, tick: true })).error, /Add your 6529 handle/);
  assert.match((await try_({ handle: 'tester', software: 'nope', url: X1, tick: true })).error, /Pick the software/);
  assert.match((await try_({ handle: 'tester', software: 'hub', url: 'https://example.com/x', tick: true })).error, /isn't an X post or a 6529 drop/);
  assert.match((await try_({ handle: 'tester', software: 'hub', url: X1, tick: false })).error, /Tick the box to say your post includes 6529\.io\/tester/);
  assert.match((await try_({ handle: 'ghost', software: 'hub', url: X1, tick: true })).error, /6529 has no profile called ghost/);
  const down = await submit({ handle: 'tester', software: 'hub', url: X1, tick: true }, { pipe: s.pipe, get: fake6529({ down: true }) });
  assert.equal(down.status, 503);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('bbbbbbbb-2222-4222-8222-222222222222') })).error, /posted by @other, not @Tester/);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('cccccccc-3333-4333-8333-333333333333') })).error, /doesn't tag @southern_node/);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('ffffffff-6666-4666-8666-666666666666') })).error, /doesn't tag @southern_node/);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('dddddddd-4444-4444-8444-444444444444') })).error, /no video/);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('99999999-9999-4999-8999-999999999999') })).error, /won't show that drop/);
  assert.match((await try_({ handle: 'tester', software: '1711037', url: dropUrl('12345678-1234-4234-8234-123456789012') })).error, /won't show that drop/);
  assert.equal((await all(s.pipe)).length, 0, 'nothing stored from a bad case');
});

ok('a good X post goes in pending, under 6529\'s spelling of the handle; the same again is refused', async () => {
  const s = fakeStore(), get = fake6529();
  const r = await submit({ handle: '@tester', software: 'hub', url: X1, tick: true }, { pipe: s.pipe, get });
  assert.ok(r.ok, r.error);
  assert.equal(r.sub.handle, 'Tester');
  assert.equal(r.sub.status, 'pending');
  assert.equal(r.sub.platform, 'x');
  assert.deepEqual(Object.keys(r.sub).sort(), ['created_unix', 'handle', 'id', 'platform', 'reason', 'software', 'status', 'updated_unix', 'url'], 'only what the directive allows');
  const again = await submit({ handle: 'TESTER', software: 'hub', url: 'https://x.com/tester/status/1869999999999999992', tick: true }, { pipe: s.pipe, get });
  assert.equal(again.status, 409);
  assert.match(again.error, /already has a review of The Southern Node page in/);
  const sameLink = await submit({ handle: 'tester', software: '1711037', url: X1, tick: true }, { pipe: s.pipe, get });
  assert.equal(sameLink.status, 409);
  assert.match(sameLink.error, /That post is already in, for The Southern Node page/);
});

ok('a good 6529 drop goes in: tagged in the text or in the mention list', async () => {
  const s = fakeStore(), get = fake6529();
  assert.ok((await submit({ handle: 'tester', software: '1711037', url: dropUrl('aaaaaaaa-1111-4111-8111-111111111111') }, { pipe: s.pipe, get })).ok);
  const r = await submit({ handle: 'tester', software: '1698694', url: dropUrl('eeeeeeee-5555-4555-8555-555555555555') }, { pipe: s.pipe, get });
  assert.ok(r.ok, r.error);
  assert.equal(r.sub.platform, '6529');
});

/* ---------------------------------------------------------------- Ryan's side */

ok('approve gives the rep total to set; paid puts it on the board; the count carries across software', async () => {
  const s = fakeStore(), get = fake6529();
  const a = (await submit({ handle: 'tester', software: 'hub', url: X1, tick: true }, { pipe: s.pipe, get })).sub;
  const b = (await submit({ handle: 'tester', software: '1711037', url: dropUrl('aaaaaaaa-1111-4111-8111-111111111111') }, { pipe: s.pipe, get })).sub;
  const r1 = await act({ id: a.id, action: 'approve' }, { pipe: s.pipe });
  assert.equal(r1.rep.text, "Set @southern_node's Foundry Reviewer rep on Tester to 1,690");
  assert.equal(r1.rep.profile, 'https://6529.io/Tester');
  assert.match((await act({ id: a.id, action: 'approve' }, { pipe: s.pipe })).error, /approved, so it can't be approved/);
  assert.equal(board(await all(s.pipe)).length, 0, 'approved is not yet paid');
  assert.ok((await act({ id: a.id, action: 'paid' }, { pipe: s.pipe })).ok);
  const r2 = await act({ id: b.id, action: 'approve' }, { pipe: s.pipe });
  assert.equal(r2.rep.total, 3380, 'two approved, the paid one included');
  assert.equal(r2.rep.text, "Set @southern_node's Foundry Reviewer rep on Tester to 3,380");
  const subs = await all(s.pipe);
  assert.deepEqual(board(subs).map((x) => [x.handle, x.software, x.url]), [['Tester', 'hub', X1]]);
  assert.equal(approvedCount(subs, 'tester'), 2);
  const q = queue(subs);
  assert.equal(q.pending.length, 0);
  assert.equal(q.approved.length, 1);
  assert.equal(q.approved[0].rep.total, 3380);
  assert.equal(q.paid[0].software_name, 'The Southern Node page');
});

ok('send back needs a line, shows it to the tester, and lets them post again', async () => {
  const s = fakeStore(), get = fake6529();
  const a = (await submit({ handle: 'tester', software: '1726333', url: X1, tick: true }, { pipe: s.pipe, get })).sub;
  assert.match((await act({ id: a.id, action: 'send_back', reason: '  ' }, { pipe: s.pipe })).error, /Say why/);
  assert.match((await act({ id: a.id, action: 'paid' }, { pipe: s.pipe })).error, /Approve it before marking it paid/);
  const r = await act({ id: a.id, action: 'send_back', reason: 'Task 3 is\nmissing.' }, { pipe: s.pipe });
  assert.equal(r.sub.reason, 'Task 3 is missing.');
  assert.equal(s.h.get(KEY.claims).size, 0, 'the claim is let go');
  const mine = forHandle(await all(s.pipe), 'TESTER');
  assert.deepEqual(mine.map((x) => [x.status, x.reason]), [['sent_back', 'Task 3 is missing.']]);
  const again = await submit({ handle: 'tester', software: '1726333', url: X1, tick: true }, { pipe: s.pipe, get });
  assert.ok(again.ok, 'the same post can go in again after a send back');
  assert.match((await act({ id: 'nope', action: 'approve' }, { pipe: s.pipe })).error, /No such review/);
  assert.match((await act({ id: again.sub.id, action: 'delete' }, { pipe: s.pipe })).error, /Unknown action/);
});

ok('a test entry can be removed by hand, claim and all', async () => {
  const s = fakeStore(), get = fake6529();
  const a = (await submit({ handle: 'tester', software: 'receipts', url: X1, tick: true }, { pipe: s.pipe, get })).sub;
  assert.equal(await remove(a.id, s.pipe), true);
  assert.equal((await all(s.pipe)).length, 0);
  assert.equal(s.h.get(KEY.claims).size, 0);
});

ok('ten tries an hour from one address, and the address is never in the store', async () => {
  const s = fakeStore();
  for (let i = 0; i < 10; i++) assert.equal(await underLimit('203.0.113.9', s.pipe), true);
  assert.equal(await underLimit('203.0.113.9', s.pipe), false);
  assert.equal(await underLimit('203.0.113.10', s.pipe), true, 'another address has its own count');
  for (const key of s.k.keys()) assert.ok(!key.includes('203.0.113'), 'only a hash of it');
});

ok('repLine is the total, in words', () => {
  assert.deepEqual(repLine('a', 3), { text: "Set @southern_node's Foundry Reviewer rep on a to 5,070", total: 5070, count: 3, profile: 'https://6529.io/a' });
});

/* ---------------------------------------------------------------- the pages */

ok('the review page has its own head and card, and is in the sitemap', () => {
  const page = '<head><title>The Southern Node ... MintFace</title>\n<meta name="description" content="x">\n<meta property="og:image" content="x">\n</head><body></body>';
  const out = withHead(page, reviewHead('https://mintface.art', source.review));
  assert.equal(out.split('<title>').length, 2);
  assert.ok(out.includes('<title>Software Review Challenge, The Southern Node ... MintFace</title>'));
  assert.ok(out.includes('content="https://mintface.art/api/og?southernnode=review"'));
  assert.ok(out.includes('+1,690 rep from @southern_node'));
  assert.ok(!/[\u2014\u2013]/.test(out));
  assert.ok(sitemap('https://mintface.art', {}).includes('<loc>https://mintface.art/southernnode/review</loc>'));
});

ok("only the artist's own session opens the queue", async () => {
  const ART = '0x' + 'a1'.repeat(20), ELSE = '0x' + 'b2'.repeat(20);
  const req = (cookie) => new Request('https://mintface.art/api/southernnode-review-admin', { headers: cookie ? { cookie } : {} });
  const store = (address) => () => ({ session: async () => (address ? { address } : null) });
  const wallets = new Set([ART]);
  assert.equal(await artistOf(req('mf_room=tok123456789012345'), { store: store(ART.toUpperCase().replace('0X', '0x')), wallets }), ART);
  assert.equal(await artistOf(req('mf_room=tok123456789012345'), { store: store(ELSE), wallets }), null);
  assert.equal(await artistOf(req('mf_room=tok123456789012345'), { store: store(''), wallets }), null, 'an X-only session with no wallet');
  assert.equal(await artistOf(req(null), { store: store(ART), wallets }), null);
});

for (const [name, fn] of tests) { await fn(); n++; console.log('ok', name); }
console.log(`southernnode review: ${n} passed`);
