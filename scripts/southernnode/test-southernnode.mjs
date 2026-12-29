/* The Southern Node page's data: wallets never leave, entry ids are 6529's,
   the node's moves map by serial, history thins evenly, the software expiry
   rule gives each live software card its expiry, and only a submission's
   biggest backer is ever named. No network. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardFor, headFor, withHead } from '../../api/southernnode-page.js';
import { sitemap } from '../../api/sitemap.js';
import { uuid5, scrubText, scrubDeep, toCard, movesFromBoard, thin, snapshotOf, arweave, dropLink, family, expiryRules, expiryOf, topVote, backerFrom, backerOf } from '../../api/_lib/southernnode.js';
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

/* ---- when software expires */
const RULES = { days: 60, big_vote: 5000000, extra_days: 30, quorum: 69 };
const DAY = 86400, T = 1794902191;
const soft = (over = {}) => ({ software: true, status: 'ACTIVE', submitted_unix: T, voters: 3, top_vote: 100, ...over });

ok('the rule in the source file is the one Ryan set: 60 days, 5m adds 30, 69 voters stays', () => {
  assert.deepEqual(expiryRules(), RULES);
  assert.ok(!/[\u2014\u2013]/.test(source.expiry._note) && !/hastings/i.test(source.expiry._note));
  assert.equal(expiryRules(null), null);
  assert.equal(expiryRules({ ...RULES, quorum: 0 }), null);
  assert.equal(expiryRules({ ...RULES, days: '60' }), null);
});

ok('software expires 60 days after it was submitted', () => {
  assert.deepEqual(expiryOf(soft(), RULES), { expires_unix: T + 60 * DAY, base_unix: T + 60 * DAY, days: 60, extended: false, quorum: false, by: null });
  assert.equal(expiryOf(soft({ voters: null, top_vote: null }), RULES).expires_unix, T + 60 * DAY);
});

ok('one voter at 5m or more adds 30 days; one TDH short adds none', () => {
  assert.equal(expiryOf(soft({ top_vote: 4999999 }), RULES).expires_unix, T + 60 * DAY);
  const x = expiryOf(soft({ top_vote: 5000000 }), RULES);
  assert.deepEqual(x, { expires_unix: T + 90 * DAY, base_unix: T + 60 * DAY, days: 90, extended: true, quorum: false, by: null });
});

ok('69 voters or more and it does not expire; 68 still does', () => {
  assert.equal(expiryOf(soft({ voters: 68 }), RULES).expires_unix, T + 60 * DAY);
  const x = expiryOf(soft({ voters: 69, top_vote: 5000000 }), RULES);
  assert.equal(x.expires_unix, null);
  assert.equal(x.days, null);
  assert.ok(x.quorum && x.extended);
});

ok('only live software gets days left', () => {
  assert.equal(expiryOf(soft({ software: false }), RULES), null);
  assert.equal(expiryOf(soft({ status: 'WINNER' }), RULES), null);
  assert.equal(expiryOf(soft({ submitted_unix: null }), RULES), null);
  assert.equal(expiryOf(soft(), null), null);
});

const VOTER = 'SomeBigVoter';
const voted = { ...ctx, vote_summary: { ...ctx.vote_summary, top_raters: [
  { rating: 12, profile: { handle: 'small' } },
  { rating: 7155355, profile: { handle: VOTER, primary_address: WALLET } },
  { rating: -40, profile: { handle: 'against' } },
] } };

/* the card as the page gets it, when the largest vote is this one and the
   submission's total is this much */
const FROM = 500000;
const votedBy = (rating, profile, { total = 100, own = { software: true }, status = 'ACTIVE' } = {}) => toCard({ ...ctx,
  entry: { ...ctx.entry, status },
  vote_summary: { ...ctx.vote_summary, rating: total, top_raters: [
    { rating: 12, profile: { handle: 'small', primary_address: WALLET } },
    { rating, profile },
  ] } }, { waveId: 'w1', cards: { 1681097: own }, rules: RULES, from: FROM });
const noWallet = (c) => assert.ok(!JSON.stringify(c).includes(WALLET.slice(2)), 'no wallet anywhere');

ok('the largest single vote is found with its voter, whatever the order', () => {
  assert.deepEqual(topVote(voted.vote_summary), { rating: 7155355, handle: VOTER });
  assert.deepEqual(topVote({ top_raters: [] }), { rating: null, handle: null });
  assert.deepEqual(topVote(undefined), { rating: null, handle: null });
});

const BIG = { id: 'profile-id-1', handle: VOTER, primary_address: WALLET };
const NOT_HANDLES = [undefined, null, '', 'id-0xabc123', 'id-' + WALLET, WALLET, 'a b', '<b>x</b>', 'x'.repeat(33)];

ok('a voter at 5m or more is named in expiry.by, and as the backer, by handle only and nowhere else', () => {
  for (const rating of [5000000, 7155355]) {
    const c = votedBy(rating, BIG, { total: rating + 12 });
    assert.equal(c.top_vote, rating);
    assert.equal(c.expiry.by, VOTER);
    assert.equal(c.expiry.extended, true);
    assert.equal(c.backer, VOTER);
    const s = JSON.stringify(c);
    assert.equal(s.split(VOTER).length, 3, 'expiry.by and backer, nowhere else');
    assert.ok(!s.includes('small') && !s.includes('profile-id-1') && !s.includes('top_raters'));
    noWallet(c);
  }
});

ok('one TDH short of 5m: expiry.by is null, and the voter is named once, as the backer', () => {
  const c = votedBy(4999999, BIG, { total: 5000011 });
  assert.equal(c.top_vote, 4999999);
  assert.equal(c.expiry.by, null);
  assert.equal(c.expiry.extended, false);
  assert.equal(c.backer, VOTER);
  const s = JSON.stringify(c);
  assert.equal(s.split(VOTER).length, 2, 'named once');
  assert.ok(!s.includes('small') && !s.includes('profile-id-1') && !s.includes('top_raters'));
  noWallet(c);
});

ok('a voter with no handle, a placeholder or a malformed one is not named, and the card is still extended', () => {
  for (const handle of NOT_HANDLES) {
    const c = votedBy(5000000, { handle, primary_address: WALLET }, { total: 5000012 });
    assert.equal(c.expiry.by, null, String(handle));
    assert.equal(c.expiry.extended, true);
    assert.equal(c.expiry.days, 90);
    noWallet(c);
  }
  assert.equal(votedBy(5000000, undefined).expiry.by, null);
});

/* ---- the biggest backer */
ok('the number in the source file is the one Ryan set: 500,000; anything but a whole number is off', () => {
  assert.equal(backerFrom(), 500000);
  assert.ok(!/[\u2014\u2013]/.test(source.backer._note) && !/hastings/i.test(source.backer._note));
  for (const rule of [null, {}, { from: 0 }, { from: -1 }, { from: '500000' }, { from: 1.5 }]) {
    assert.equal(backerFrom(rule), null);
    assert.equal(backerOf({ status: 'ACTIVE', rating: 9e6 }, backerFrom(rule), VOTER), null);
  }
});

ok('the biggest backer is named at 500,000 TDH in total or more, however small their own vote', () => {
  for (const total of [500000, 500001, 7155355]) {
    const c = votedBy(40000, BIG, { total });
    assert.equal(c.backer, VOTER);
    assert.equal(c.expiry.by, null);
    noWallet(c);
  }
});

ok('at 499,999 there is no backer and no voter is named anywhere in the card', () => {
  const c = votedBy(499000, BIG, { total: 499999 });
  assert.equal(c.backer, null);
  const s = JSON.stringify(c);
  assert.ok(!s.includes(VOTER) && !s.includes('small') && !s.includes('profile-id-1') && !s.includes('top_raters'));
  noWallet(c);
  assert.equal(votedBy(499000, BIG, { total: null }).backer, null);
});

ok('a biggest backer with no real handle gives null, never the second biggest', () => {
  for (const profile of [undefined, ...NOT_HANDLES.map((handle) => ({ handle, primary_address: WALLET }))]) {
    const c = votedBy(600000, profile, { total: 600012 });
    assert.equal(c.backer, null, String(profile?.handle));
    assert.ok(!JSON.stringify(c).includes('small'));
    noWallet(c);
  }
});

ok('a card that is not software gets a backer too; one that is no longer live does not', () => {
  const c = votedBy(400000, BIG, { total: 500000, own: {} });
  assert.equal(c.software, false);
  assert.equal(c.expiry, null);
  assert.equal(c.backer, VOTER);
  noWallet(c);
  assert.equal(votedBy(400000, BIG, { total: 500000, status: 'WINNER' }).backer, null);
});

ok('Wired In, COLD STORAGE, Energy and VOTE Level get days left too', () => {
  for (const [serial, name] of [['1681097', 'Wired In'], ['1768486', 'COLD STORAGE'], ['1757395', 'Energy'], ['1789750', 'VOTE Level']]) {
    assert.equal(source.cards[serial].name, name);
    assert.equal(source.cards[serial].software, true);
  }
});

ok('software is every card with a challenge, unless the card says otherwise', () => {
  const card = (own) => toCard(voted, { waveId: 'w1', cards: { 1681097: own }, rules: RULES });
  const withChallenge = card({ challenge: { handle: 'x', tasks: [] } });
  assert.equal(withChallenge.software, true);
  const at = withChallenge.submitted_unix;
  assert.equal(at, Math.round(ctx.entry.submitted_at / 1000));
  assert.deepEqual(withChallenge.expiry, { expires_unix: at + 90 * DAY, base_unix: at + 60 * DAY, days: 90, extended: true, quorum: false, by: VOTER });
  assert.equal(card({}).software, false);
  assert.equal(card({}).expiry, null);
  assert.equal(card({ software: true }).expiry.days, 90);
  assert.equal(card({ software: false, challenge: { handle: 'x', tasks: [] } }).expiry, null);
});

ok('the page file shows days left as a column of the main stage list, not a section of its own', () => {
  const html = readFileSync(new URL('../../southernnode.html', import.meta.url), 'utf8');
  for (const gone of ['id="calSec"', 'id="calLink"', 'renderCal', 'Software calendar']) assert.ok(!html.includes(gone), gone + ' is gone');
  assert.ok(html.includes("dlCell(c) + bkCell(c) + trend(c) + voteBtn(c)"), 'the days sit in each row of the ranked strip');
  assert.ok(html.includes('DATA.expiry_rules'));
  /* the four colours and where each starts */
  assert.ok(html.includes('GREEN_FROM = 30') && html.includes('ORANGE_FROM = 7'));
  for (const band of ['green', 'orange', 'red', 'purple', 'over']) assert.ok(html.includes('[data-band="' + band + '"]'), band + ' has a colour');
  /* whole days, so the last day reads 0 and then the card reads Expired */
  assert.ok(html.includes('Math.floor(secs / DAY)') && html.includes("secs <= 0 ? 'over'"));
  /* the card's own page still names the voter in expiry.by, escaped */
  assert.ok(html.includes('expiresRow(c) +') && html.includes('encodeURIComponent(d.by)') && html.includes(">@' + e(d.by)"), 'the handle is escaped');
  assert.ok(!html.includes('top_raters'));
});

ok('the page file names the biggest backer in a column of its own', () => {
  const html = readFileSync(new URL('../../southernnode.html', import.meta.url), 'utf8');
  const dl = html.slice(html.indexOf('function dlCell'), html.indexOf('function bkCell'));
  const bk = html.slice(html.indexOf('function bkCell'), html.indexOf('function renderKey'));
  assert.ok(dl.length > 200 && bk.length > 200);
  assert.ok(!dl.includes('<a ') && !dl.includes("+' + R.extra_days") && !dl.includes('class="by"') && !html.includes('.dl .by'), 'the "+30 @" line is gone');
  assert.ok(dl.includes("e(said + (c.backer ? ' Biggest backer @' + c.backer"), 'and it is in the hidden sentence');
  assert.ok(bk.includes('Biggest backer') && bk.includes('https://6529.io/') && bk.includes('rel="noopener"'));
  /* every use of the handle is escaped, in the link and in the text */
  assert.ok(bk.includes('encodeURIComponent(c.backer)') && bk.includes(">@' + e(c.backer)"));
  assert.ok(!bk.replaceAll('encodeURIComponent(c.backer)', '').replaceAll('e(c.backer)', '').replace('!c.backer', '').includes('c.backer'));
  /* the number comes from the reading */
  assert.ok(html.includes('DATA.backer_from') && !html.includes('500,000') && !html.includes('500000'));
});

ok('the countdown runs to the next winner when voting has no closing date', () => {
  const html = readFileSync(new URL('../../southernnode.html', import.meta.url), 'utf8');
  const src = html.slice(html.indexOf('  function clock() {'), html.indexOf('  function startClock() {'));
  const NOW = 1798504196;
  const shown = (wave) => {
    const els = {};
    const $ = (id) => (els[id] ||= { hidden: true, textContent: '', innerHTML: '', classList: { toggle(c, on) { els[id][c] = on; } } });
    const FakeDate = { now: () => NOW * 1000 };
    new Function('DATA', '$', 'when', 'reduce', 'Date', 'render', 'playing', 'var tick = null;\n' + src + '\nclock();')({ wave }, $, (t) => 'at ' + t, { matches: false }, FakeDate, () => {}, () => false);
    return els;
  };
  const DAY_H = 86400 + 3600;
  let e = shown({ closes_unix: null, next_decision_unix: NOW + DAY_H });
  assert.equal(e.clock.hidden, false);
  assert.equal(e.clock.closed, false);
  assert.equal(e.clockLabel.textContent, 'Next winner in');
  assert.ok(e.clockLcd.innerHTML.startsWith('1<small>D</small>01<small>H</small>'));
  e = shown({ closes_unix: NOW + DAY_H, next_decision_unix: NOW + 60 });
  assert.equal(e.clockLabel.textContent, 'Voting closes in', 'a real closing date still comes first');
  e = shown({ closes_unix: NOW - 1, next_decision_unix: NOW + 60 });
  assert.equal(e.clockLabel.textContent, 'Voting is closed');
  e = shown({ closes_unix: null, next_decision_unix: NOW - 1 });
  assert.equal(e.clockLabel.textContent, 'Picking the winner');
  e = shown({ closes_unix: null, next_decision_unix: null });
  assert.equal(e.clock.hidden, true);
});

console.log(`southernnode: ${n} passed`);
