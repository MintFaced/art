/* The Southern Node page's data (/southernnode): every Main Stage submission by
 * The Southern Node and its sibling identities, read from 6529's public API.
 *
 * Who counts is a rule (data/source/southernnode.json): the rater, plus every
 * profile the rater has given MemesNominee rep. A new identity appears the
 * moment the rep is given, with no change here.
 *
 * Every read is a public GET. Nothing here signs in, and no voter's session
 * comes anywhere near it. Wallet fields (payment_info, airdrop_config, any
 * address) are dropped here and never reach the page.
 *
 * Days left: each live software card carries when it expires,
 * worked out here from the rule in the source file (expiry). The largest single
 * vote reaches the page as a number.
 *
 * Who is named: one voter at most, the one behind the largest single vote, and
 * by handle only. backer names them on a live submission, software or not, once
 * its rating is the source file's backer.from TDH or more. expiry.by names them
 * when that one vote is big_vote or more. No other voter, and no list of
 * voters, reaches the page.
 *
 * The store keeps two things, both under the southernnode: prefix because
 * previews and production share one store:
 *   southernnode:last   the last good reading, served when 6529 is down;
 *   southernnode:ranks  a snapshot of every card's rank at most every ten
 *                       minutes, newest first and never trimmed: the page's
 *                       rank history starts the day this first ran.
 */
import { createHash } from 'node:crypto';
import config from '../../data/source/southernnode.json' with { type: 'json' };
import { pipe, one, storeConfigured } from './kv.js';

export const API = 'https://api.6529.io/api';
export const NODE = 'https://thesouthernnode.taila56de8.ts.net';
export const KEY = { last: 'southernnode:last', ranks: 'southernnode:ranks', gate: 'southernnode:ranks:gate' };
export const SNAPSHOT_EVERY_S = 600;
export const SPEC = 'mintface-southernnode/1';

/* ---------------------------------------------------------------- reading */

async function getJSON(url, timeoutMs = 9000) {
  const r = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'mintface.art southernnode' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const u = new URL(url);
  if (!r.ok) throw new Error(`${u.host} answered ${r.status} on ${u.pathname}`);
  return r.json();
}

/* 6529 asks for gentle clients: at most three requests in flight. */
async function limited(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

/** RFC 4122 version 5. 6529 names each competition entry
 *  uuid5(competition id, "entry:" + drop id), so the drop ids an identity
 *  lists give the entry ids without asking. */
export function uuid5(namespace, name) {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/* ---------------------------------------------------------------- wallets out */

export const WALLET_FIELDS = new Set(['payment_info', 'airdrop_config']);
const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

/** Any wallet address in free text becomes an ellipsis. */
export const scrubText = (s) => String(s).replace(ADDRESS, '…');

/** A parsed value with every address-ish key gone and every string scrubbed. */
export function scrubDeep(v) {
  if (typeof v === 'string') return scrubText(v);
  if (Array.isArray(v)) return v.map(scrubDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (/address|wallet|payee/i.test(k)) continue;
      o[k] = scrubDeep(x);
    }
    return o;
  }
  return v;
}

function parseMaybe(s) {
  if (typeof s !== 'string') return s;
  const t = s.trim();
  if (!/^[[{]/.test(t)) return s;
  try { return JSON.parse(t); } catch { return s; }
}

/* ---------------------------------------------------------------- expiry */

const DAY_S = 86400;

/** The expiry rule as the page prints it, or null if the source file has
 *  none or it isn't four whole numbers. */
export function expiryRules(rules = config.expiry) {
  if (!rules) return null;
  const r = { days: rules.days, big_vote: rules.big_vote, extra_days: rules.extra_days, quorum: rules.quorum };
  return Object.values(r).every((n) => Number.isInteger(n) && n > 0) ? r : null;
}

/** When a live software card expires. Null for anything the rule doesn't
 *  cover: not software, not live, or no submission time.
 *    days after it was submitted;
 *    extra_days more if one voter has big_vote or more on it;
 *    never, at quorum voters or more (expires_unix is then null).
 *  voter is the handle behind the largest vote: it is kept, as by, only when
 *  that vote is big_vote or more. */
export function expiryOf(card, rules = expiryRules(), voter = null) {
  if (!rules || !card || !card.software || card.status !== 'ACTIVE' || !card.submitted_unix) return null;
  const quorum = Number(card.voters) >= rules.quorum;
  const extended = Number(card.top_vote) >= rules.big_vote;
  const days = rules.days + (extended ? rules.extra_days : 0);
  return {
    expires_unix: quorum ? null : card.submitted_unix + days * DAY_S,
    base_unix: card.submitted_unix + rules.days * DAY_S,
    days: quorum ? null : days,
    extended,
    quorum,
    by: extended ? voter : null,
  };
}

/* A real 6529 handle. A profile without one gets a placeholder starting "id-",
   which the hyphen rules out. */
const HANDLE = /^[A-Za-z0-9_]{1,32}$/;

/** The largest single vote on an entry and its voter's handle; both null with
 *  no voters. 6529 lists the top voters with their profiles: nothing else of a
 *  profile is kept, and a missing or placeholder handle is null. */
export function topVote(voteSummary) {
  let top = { rating: null, handle: null };
  for (const r of voteSummary?.top_raters || []) {
    const rating = Number(r?.rating);
    if (!Number.isFinite(rating) || (top.rating !== null && rating <= top.rating)) continue;
    const h = r.profile?.handle;
    top = { rating, handle: typeof h === 'string' && HANDLE.test(h) ? h : null };
  }
  return top;
}

/* ---------------------------------------------------------------- the biggest backer */

/** The TDH a submission needs before its biggest backer is named, or null (and
 *  nobody is named) if the source file has none or it isn't a whole number. */
export function backerFrom(rule = config.backer) {
  const from = rule?.from;
  return Number.isInteger(from) && from > 0 ? from : null;
}

/** The biggest backer's handle for a live card at from TDH or more, else null.
 *  voter is the handle topVote found. If the largest vote has no handle to show
 *  nobody is named: the second largest is not the biggest. */
export function backerOf(card, from = backerFrom(), voter = null) {
  if (!from || !card || card.status !== 'ACTIVE' || !(Number(card.rating) >= from)) return null;
  return voter;
}

/* ---------------------------------------------------------------- one card */

export const arweave = (u) => {
  if (!u) return null;
  const m = String(u).match(/^ar:\/\/([A-Za-z0-9_-]{20,})(.*)$/);
  return m ? `https://arweave.net/${m[1]}${m[2]}` : String(u);
};

export const dropLink = (waveId, dropId) => `https://6529.io/waves/${waveId}?drop=${dropId}`;

/** The page's view of one entry-context, wallet fields left out. */
export function toCard(ctx, { waveId, moves = new Map(), cards = config.cards, rules = expiryRules(), from = backerFrom() } = {}) {
  const { entry = {}, drop = {}, metadata = [], vote_summary: v = {} } = ctx;
  const serial = drop.serial_no;
  const own = cards[String(serial)] || {};
  const fields = [];
  let extra = {};
  for (const { data_key: k, data_value: val } of metadata) {
    if (WALLET_FIELDS.has(k)) continue;
    const parsed = scrubDeep(parseMaybe(val));
    if (k === 'additional_media') extra = parsed && typeof parsed === 'object' ? parsed : {};
    fields.push([k, parsed]);
  }
  const meta = Object.fromEntries(fields);
  const media = (drop.media || [])[0] || null;
  const mime = media ? String(media.mime_type || '') : '';
  const live = /html/i.test(mime) ? arweave(media.url) : null;
  const still = /^image\//i.test(mime) ? media.url : (extra.preview_image || null);
  const mv = moves.get(serial) || {};
  const top = topVote(v);
  const card = {
    serial,
    drop_id: drop.id,
    entry_id: entry.id || null,
    handle: drop.author?.handle || entry.submitter?.handle || null,
    name: own.name || scrubText(drop.title || ''),
    title: scrubText(drop.title || ''),
    accent: own.accent || null,
    meme_name: meta.memeName ?? null,
    submitted_unix: Math.round((entry.submitted_at || drop.created_at || 0) / 1000) || null,
    status: entry.status || drop.submission_context?.status || null,
    won_unix: entry.won_at ? Math.round(entry.won_at / 1000) : null,
    meme_card_id: entry.meme_card_id ?? null,
    rank: v.rank ?? entry.rank ?? null,
    rating: v.rating ?? null,
    realtime: v.realtime_rating ?? null,
    prediction: v.rating_prediction ?? null,
    voters: v.raters_count ?? null,
    top_vote: top.rating,
    software: typeof own.software === 'boolean' ? own.software : Boolean(own.challenge),
    move: mv.move ?? null,
    move_24h: mv.move_24h ?? null,
    media: media ? { url: live || media.url, mime, width: media.width ?? null, height: media.height ?? null } : null,
    live,
    still,
    text: scrubText(drop.content || ''),
    fields,
    links: { drop: dropLink(waveId, drop.id), arweave: live },
  };
  card.expiry = expiryOf(card, rules, top.handle);
  card.backer = backerOf(card, from, top.handle);
  return card;
}

/* ---------------------------------------------------------------- the reading */

/** Moves from the node's board, by serial. The node is a nicety: if it's
 *  down, every card just has no trend arrow. */
export function movesFromBoard(board) {
  const ms = board?.boards?.main_stage;
  const out = new Map();
  if (!ms || !Array.isArray(ms.fields) || !Array.isArray(ms.rows)) return out;
  const f = ms.fields;
  for (const r of ms.rows) {
    const row = Object.fromEntries(f.map((k, i) => [k, r[i]]));
    if (row.serial != null) out.set(row.serial, { move: row.move ?? null, move_24h: row.move_24h ?? null });
  }
  return out;
}

/** The family strip at the top of the page: every identity the rule found,
 *  with its job, blurb and colours from the source file, in the file's order.
 *  The rater always leads. One the file doesn't name yet goes last, with no
 *  words and no colour of its own, so a new identity still shows the day its
 *  rep is given. */
export function family(list, copy = config.identities || {}, rater = config.rater) {
  const key = (h) => String(h || '').toLowerCase();
  const named = new Map(Object.entries(copy).map(([h, c], i) => [key(h), { ...c, i }]));
  const at = (h) => (key(h) === key(rater) ? -1 : named.get(key(h))?.i ?? named.size);
  return list
    .map((id, i) => ({ id, i }))
    .sort((a, b) => at(a.id.handle) - at(b.id.handle) || a.i - b.i)
    .map(({ id }) => {
      const c = named.get(key(id.handle)) || {};
      return {
        handle: id.handle, rep: id.rep ?? null, found: id.found,
        job: c.job || null, blurb: c.blurb || null, colour: c.colour || null, ink: c.ink || null,
      };
    });
}

const ORDER = { ACTIVE: 0, WINNER: 1 };

/** Everything the page shows, read fresh. Throws if 6529 can't be read. */
export async function read({ now = Date.now(), get = getJSON } = {}) {
  const settings = await get(`${API}/settings`);
  const waveId = settings?.memes_wave_id;
  if (!waveId) throw new Error("6529's settings name no main stage");

  const comps = await get(`${API}/v3/waves/${waveId}/competitions`);
  const comp = (comps?.data || []).find((c) => (c.capabilities || []).includes('MAIN_STAGE')) || (comps?.data || [])[0];
  if (!comp?.id) throw new Error('6529 lists no competition for the main stage');

  const rep = await get(`${API}/profiles/${config.rater}/rep/ratings/by-rater?given=true&category=${encodeURIComponent(config.category)}&page_size=200&page=1`);
  const given = (rep?.data || []).filter((r) => r && r.handle && Number(r.rating) > 0);
  const identities = [{ handle: config.rater, rep: null }, ...given.map((r) => ({ handle: r.handle, rep: Number(r.rating) }))];

  const profiles = await limited(identities, 3, async (id) => {
    try { return await get(`${API}/identities/${encodeURIComponent(id.handle)}`); } catch { return null; }
  });
  const dropIds = [];
  profiles.forEach((p, i) => {
    identities[i].found = Boolean(p);
    if (!p) return;
    for (const d of [...(p.active_main_stage_submission_ids || []), ...(p.winner_main_stage_drop_ids || [])]) {
      if (!dropIds.includes(d)) dropIds.push(d);
    }
  });

  const entryIds = dropIds.map((d) => uuid5(comp.id, `entry:${d}`));
  const chunks = [];
  for (let i = 0; i < entryIds.length; i += 50) chunks.push(entryIds.slice(i, i + 50));
  const contexts = [];
  let competition = comp;
  for (const c of chunks) {
    const r = await get(`${API}/v3/waves/${waveId}/competitions/${comp.id}/entry-contexts?entry_ids=${c.join(',')}&include=cards`);
    if (r?.competition) competition = r.competition;
    contexts.push(...(r?.data || []));
  }

  let moves = new Map(), node = 'ok';
  try { moves = movesFromBoard(await get(`${NODE}/board.json`, 6000)); } catch (e) { node = String(e.message || e); }

  const cards = contexts.map((ctx) => toCard(ctx, { waveId, moves }))
    .filter((c) => c.serial != null)
    .sort((a, b) => (ORDER[a.status] ?? 2) - (ORDER[b.status] ?? 2) || (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.serial - b.serial);

  const closes = competition?.voting?.ends_at ?? null;
  const opens = competition?.voting?.starts_at ?? null;
  return {
    spec: SPEC,
    read_unix: Math.round(now / 1000),
    stale: false,
    series: config.series,
    wave: {
      id: waveId,
      competition_id: comp.id,
      title: competition?.title || null,
      opens_unix: opens ? Math.round(opens / 1000) : null,
      closes_unix: closes ? Math.round(closes / 1000) : null,
      voting_open: Boolean((!opens || now >= opens) && (!closes || now < closes)),
      next_decision_unix: competition?.decisions?.next_decision_time ? Math.round(competition.decisions.next_decision_time / 1000) : null,
      link: `https://6529.io/waves/${waveId}`,
    },
    identities: family(identities),
    expiry_rules: expiryRules(),
    backer_from: backerFrom(),
    cards,
    sources: { node },
  };
}

/* ---------------------------------------------------------------- the store */

/** One row per card: [serial, rank, rating, realtime, voters]. */
export const snapshotOf = (data) => ({
  t: data.read_unix,
  c: data.cards.map((c) => [c.serial, c.rank, c.rating, c.realtime, c.voters]),
});

/** Keep the reading as the last good copy, and save a rank snapshot if the
 *  last one is ten minutes old. Never throws: the reading is still good. */
export async function keep(data) {
  if (!storeConfigured()) return { kept: false, snapshot: false };
  try {
    const [, gate] = await pipe([
      ['SET', KEY.last, JSON.stringify(data)],
      ['SET', KEY.gate, String(data.read_unix), 'NX', 'EX', String(SNAPSHOT_EVERY_S - 30)],
    ]);
    if (gate === 'OK') await one('LPUSH', KEY.ranks, JSON.stringify(snapshotOf(data)));
    return { kept: true, snapshot: gate === 'OK' };
  } catch (e) {
    console.error('southernnode keep', String(e.message || e));
    return { kept: false, snapshot: false };
  }
}

export async function lastGood() {
  if (!storeConfigured()) return null;
  try {
    const s = await one('GET', KEY.last);
    return s ? JSON.parse(s) : null;
  } catch { return null; }
}

/** A fresh reading, kept; or, if 6529 can't be read, the last good one marked
 *  stale. Null only when there has never been a good reading. */
export async function current(opts) {
  try {
    const data = await read(opts);
    const kept = await keep(data);
    return { data, kept };
  } catch (e) {
    const why = String(e.message || e).slice(0, 200);
    console.error('southernnode read', why);
    const last = await lastGood();
    return last ? { data: { ...last, identities: family(last.identities || []), stale: true, stale_reason: why }, kept: null } : { data: null, error: why };
  }
}

/** Rank history, oldest first, per serial: [[unix, rank], ...], thinned to at
 *  most `points` each. Reads the last `days` of snapshots. */
export async function history({ days = 30, points = 240 } = {}) {
  if (!storeConfigured()) return { since_unix: null, series: {} };
  const n = Math.ceil((days * 86400) / SNAPSHOT_EVERY_S);
  const rows = ((await one('LRANGE', KEY.ranks, '0', String(n - 1))) || [])
    .map((s) => { try { return JSON.parse(s); } catch { return null; } })
    .filter(Boolean)
    .reverse();
  const series = {};
  for (const { t, c } of rows) for (const [serial, rank] of c) (series[serial] ||= []).push([t, rank]);
  for (const k of Object.keys(series)) series[k] = thin(series[k], points);
  return { since_unix: rows[0]?.t ?? null, snapshots: rows.length, series };
}

export function thin(list, points) {
  if (list.length <= points) return list;
  const out = [];
  const step = (list.length - 1) / (points - 1);
  for (let i = 0; i < points; i++) out.push(list[Math.round(i * step)]);
  return out;
}
