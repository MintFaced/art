/* The Southern Node page's data: wallets never leave, entry ids are 6529's,
   the node's moves map by serial, history thins evenly. No network. */
import assert from 'node:assert/strict';
import { cardFor, headFor, withHead } from '../../api/southernnode-page.js';
import { sitemap } from '../../api/sitemap.js';
import { uuid5, scrubText, scrubDeep, toCard, movesFromBoard, thin, snapshotOf, arweave, dropLink, family } from '../../api/_lib/southernnode.js';
import source from '../../data/source/southernnode.json' with { type: 'json' };

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const WALLET = '0x' + 'ab12'.repeat(10);

ok('uuid5 gives 6529 entry ids', () => {
  assert.equal(uuid5('b46c3800-9438-539d-938d-a79eb6ce9db7', 'entry:bbecccc3-2ebd-4eb9-a73c-46cef4ca3ffd'), '9361c182-ff6e-507a-b8ec-55776d946b46');
});

ok('addresses in text become an ellipsis, 64-hex ids do not', () => {
  assert.equal(scrubText(`pay ${WALLET} now`), 'pay … now');
  const id = '0x' + 'f'.repeat(64);
  assert.equal(scrubText(id), id);
});

ok('address keys go, strings are scrubbed, deep', () => {
  assert.deepEqual(scrubDeep({ a: { payment_address: WALLET, note: `to ${WALLET}` }, list: [{ address: WALLET, count: 20 }] }),
    { a: { note: 'to …' }, list: [{ count: 20 }] });
});

const ctx = {
  entry: { id: 'e1', status: 'ACTIVE', submitted_at: 1794902191890, rank: 11, won_at: null, meme_card_id: null, submitter: { handle: 'southern_node' } },
  drop: {
    id: 'd1', serial_no: 1681097, title: 'Wired In', content: `Many lines. ${WALLET}`,
    author: { handle: 'southern_node', primary_address: WALLET },
    media: [{ url: 'ar://OGtz_6yYVnMcrO8uYuGJlXMfe54BxJ5QcTnsqXidhws', mime_type: 'text/html' }],
  },
  metadata: [
    { data_key: 'memeName', data_value: 'BUIDL' },
    { data_key: 'payment_info', data_value: JSON.stringify({ payment_address: WALLET, has_designated_payee: false }) },
    { data_key: 'airdrop_config', data_value: JSON.stringify([{ id: 'initial', address: WALLET, count: 20 }]) },
    { data_key: 'additional_media', data_value: JSON.stringify({ preview_image: 'https://x.test/p.png', promo_video: '' }) },
  ],
  vote_summary: { rating: 100, realtime_rating: 120, rating_prediction: 120, raters_count: 3, rank: 11 },
};

ok('a card keeps every field but the wallet ones', () => {
  const c = toCard(ctx, { waveId: 'w1', moves: new Map([[1681097, { move: 1, move_24h: -2 }]]) });
  const s = JSON.stringify(c);
  assert.ok(!s.includes(WALLET.slice(2)), 'no wallet anywhere');
  assert.ok(!s.includes('payment_info') && !s.includes('airdrop_config'));
  assert.deepEqual(c.fields.map((f) => f[0]), ['memeName', 'additional_media']);
  assert.equal(c.name, 'Wired In');
  assert.equal(c.meme_name, 'BUIDL');
  assert.equal(c.live, 'https://arweave.net/OGtz_6yYVnMcrO8uYuGJlXMfe54BxJ5QcTnsqXidhws');
  assert.equal(c.still, 'https://x.test/p.png');
  assert.equal(c.links.drop, 'https://6529.io/waves/w1?drop=d1');
  assert.equal(c.move_24h, -2);
  assert.equal(c.text, 'Many lines. …');
});

ok('an unnamed card shows its title', () => {
  const c = toCard({ ...ctx, drop: { ...ctx.drop, serial_no: 1, title: 'New One' } }, { waveId: 'w1' });
  assert.equal(c.name, 'New One');
  assert.equal(c.accent, null);
});

ok('moves map by serial from the node board', () => {
  const m = movesFromBoard({ boards: { main_stage: { fields: ['serial', 'rating', 'move', 'move_24h'], rows: [[5, 1, 2, 3], [6, 1, null, null]] } } });
  assert.deepEqual(m.get(5), { move: 2, move_24h: 3 });
  assert.deepEqual(m.get(6), { move: null, move_24h: null });
  assert.equal(movesFromBoard(null).size, 0);
});

ok('history thins evenly and keeps both ends', () => {
  const l = Array.from({ length: 1000 }, (_, i) => [i, i]);
  const t = thin(l, 10);
  assert.equal(t.length, 10);
  assert.deepEqual(t[0], [0, 0]);
  assert.deepEqual(t[9], [999, 999]);
  assert.equal(thin(l.slice(0, 5), 10).length, 5);
});

ok('a snapshot is one row per card', () => {
  assert.deepEqual(snapshotOf({ read_unix: 9, cards: [{ serial: 1, rank: 2, rating: 3, realtime: 4, voters: 5 }] }), { t: 9, c: [[1, 2, 3, 4, 5]] });
});

ok('links', () => {
  assert.equal(arweave('https://arweave.net/x'), 'https://arweave.net/x');
  assert.equal(dropLink('w', 'd'), 'https://6529.io/waves/w?drop=d');
});

const DATA = { wave: { voting_open: false, closes_unix: 1 }, read_unix: 1797600000, cards: [
  { serial: 11, handle: 'state', name: 'Network State', rank: 178, rating: 135823, voters: 9 },
  { serial: 12, handle: 'state', name: 'Energy', rank: 479, rating: 6901, voters: 1 },
  { serial: 13, handle: 'money', name: 'Fake Money', rank: 19, rating: 6602029, voters: 3 },
] };

ok('a card address finds its card, any case; a wrong one finds nothing', () => {
  assert.equal(cardFor(DATA, ['STATE', '12']).name, 'Energy');
  assert.equal(cardFor(DATA, ['money']).name, 'Fake Money');
  assert.equal(cardFor(DATA, ['state', '99']), null);
  assert.equal(cardFor(DATA, ['nobody']), null);
});

ok("a card's head replaces the page's, one of each tag", () => {
  const page = '<head><title>The Southern Node ... MintFace</title>\n<meta name="description" content="x">\n<meta property="og:title" content="x">\n<meta property="og:image" content="x">\n<meta name="twitter:card" content="x">\n</head><body></body>';
  const out = withHead(page, headFor(DATA.cards[1], DATA, 'https://mintface.art', '/southernnode/state/12'));
  for (const t of ['<title>', 'name="description"', 'property="og:title"', 'property="og:image"', 'name="twitter:card"']) assert.equal(out.split(t).length, 2, t);
  assert.ok(out.includes('content="https://mintface.art/api/og?southernnode=12"'));
  assert.ok(out.includes('Energy by @state. Rank 479 on The Memes Main Stage, 6,901 TDH from 1 voter.'));
  assert.ok(!out.includes('Vote on 6529'), 'voting closed, so no call to vote');
});

ok('the sitemap lists every card once, by its own address', () => {
  const xml = sitemap('https://mintface.art', { collections: [{ slug: 'pixelarcade' }], essays: ['why-collect-mintface'], southernnode: DATA });
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(locs.includes('https://mintface.art/southernnode/state/11'));
  assert.ok(locs.includes('https://mintface.art/southernnode/money'));
  assert.ok(locs.includes('https://mintface.art/c/pixelarcade') && locs.includes('https://mintface.art/prose/why-collect-mintface'));
  assert.equal(new Set(locs).size, locs.length);
});

ok('the family follows the source order, rater first, a new identity last and plain', () => {
  const copy = { southern_node: { job: 'Backbone', colour: '#d32011', blurb: 'B.' }, block: { job: 'Trust', colour: '#1868b8', blurb: 'T.' }, rate: { job: 'Price', colour: '#5f9ed2', ink: '#0c2a45', blurb: 'P.' } };
  const out = family([{ handle: 'newcomer', rep: 50000, found: true }, { handle: 'rate', rep: 50000, found: true }, { handle: 'Block', rep: 50001, found: true }, { handle: 'southern_node', rep: null, found: true }], copy, 'southern_node');
  assert.deepEqual(out.map((i) => i.handle), ['southern_node', 'Block', 'rate', 'newcomer']);
  assert.deepEqual(out[2], { handle: 'rate', rep: 50000, found: true, job: 'Price', blurb: 'P.', colour: '#5f9ed2', ink: '#0c2a45' });
  assert.deepEqual(out[3], { handle: 'newcomer', rep: 50000, found: true, job: null, blurb: null, colour: null, ink: null });
  assert.equal(out[1].job, 'Trust');
});

ok("the family's copy is public copy: every job and blurb, no em-dashes, never Hastings", () => {
  const ids = Object.entries(source.identities);
  assert.deepEqual(ids.map(([h]) => h), ['southern_node', 'block', 'money', 'level', 'land', 'state', 'rate']);
  for (const [h, c] of ids) {
    assert.ok(c.job && !/\s/.test(c.job), `${h} has a one-word job`);
    assert.ok(c.blurb && c.blurb.length > 80, `${h} has a blurb`);
    assert.match(c.colour, /^#[0-9a-f]{6}$/i);
    assert.ok(!/[\u2014\u2013]/.test(c.blurb + c.job), `${h}: no em or en dashes`);
    assert.ok(!/hastings/i.test(c.blurb), `${h}: Hawke's Bay, never Hastings`);
  }
});

console.log(`southernnode: ${n} passed`);
