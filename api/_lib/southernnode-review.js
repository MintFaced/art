/* The Software Review Challenge (/southernnode/review).
 *
 * A tester picks one of the twelve, does its three tasks on a screen
 * recording, posts it on X or 6529, and sends the post's link here. Ryan
 * watches it and gives the rep by hand on 6529, from @southern_node. Nothing
 * here signs anything, and nothing here touches a wallet.
 *
 * What's kept, and nothing else: the handle, the software, the post's link,
 * which platform, where it's up to (pending, sent back, approved, paid), the
 * one-line reason when it's sent back, and when each of those happened. No
 * email, no IP, no cookie for testers. The rate limit counts by a hash of the
 * address for an hour and then forgets it.
 *
 * The store, under southernnode:review: because previews share it:
 *   southernnode:review:subs     hash  id -> the submission, as JSON
 *   southernnode:review:claims   hash  "handle:software" -> id, the one that
 *                                counts. Sending one back lets go of it, so
 *                                the tester can post again.
 *   southernnode:review:rl:{h}   a counter that lives for an hour
 */
import { createHash, randomUUID } from 'node:crypto';
import config from '../../data/source/southernnode.json' with { type: 'json' };
import { pipe as kvPipe, storeConfigured } from './kv.js';

export const API = 'https://api.6529.io/api';
export const KEY = { subs: 'southernnode:review:subs', claims: 'southernnode:review:claims', rl: 'southernnode:review:rl:' };
export const RATE = { max: 10, seconds: 3600 };
export const STATUS = ['pending', 'sent_back', 'approved', 'paid'];
export const REVIEW = config.review;
export const reviewReady = storeConfigured;

const lower = (s) => String(s || '').toLowerCase();
const nf = (n) => Number(n).toLocaleString('en-US');

/* ---------------------------------------------------------------- the twelve */

/** The twelve, in order, each with what the pages need to show it. A card's
 *  page is /southernnode/{handle}/{serial}; the two that aren't cards carry
 *  their own address. */
export function challenges(cfg = config) {
  const r = cfg.review;
  return r.order.map((id) => {
    const page = r.pages[id];
    if (page) return { id, name: page.name, handle: page.handle, url: page.url, card: false, ...page.challenge };
    const c = cfg.cards[id];
    if (!c || !c.challenge) throw new Error(`no challenge for ${id}`);
    const { handle, blurb, tasks } = c.challenge;
    return { id, name: c.name, handle, url: `/southernnode/${handle}/${id}`, card: true, accent: c.accent || null, blurb, tasks };
  });
}
export const byId = (id, list = challenges()) => list.find((c) => c.id === String(id)) || null;

/** Everything public about the challenge, for the pages. */
export function publicConfig(cfg = config) {
  const r = cfg.review;
  return {
    rep: r.rep, category: r.category, hashtag: r.hashtag, tags: r.tags,
    templates: r.templates, rules: r.rules, test_pdf: r.test_pdf, rater: cfg.rater,
    challenges: challenges(cfg),
  };
}

/* ---------------------------------------------------------------- the link */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** What a pasted link is: an X post, a 6529 drop, or neither, with a plain
 *  sentence when it's neither. X links come back as one canonical form so the
 *  same post can't go in twice under two spellings. */
export function parsePost(raw) {
  let s = String(raw || '').trim();
  if (!s) return { error: 'Paste the link to your post.' };
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return { error: "That link isn't an X post or a 6529 drop. Paste the link to your post." }; }
  const host = lower(u.hostname).replace(/^(www|mobile|m)\./, '');
  if (host === 'x.com' || host === 'twitter.com') {
    const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})/) || u.pathname.match(/^\/i\/(?:web\/)?status\/(\d{5,25})/);
    if (!m) return { error: "That X link isn't a post. Open your post and copy its link." };
    const [user, id] = m.length === 3 ? [m[1], m[2]] : ['i', m[1]];
    return { platform: 'x', url: user === 'i' ? `https://x.com/i/status/${id}` : `https://x.com/${user}/status/${id}`, id };
  }
  if (host === '6529.io') {
    /* ?drop= is how 6529 links to one drop; a wave's own id is in the path
       of every wave link, so the path counts only as /drop/ or /drops/ */
    const q = u.searchParams.get('drop') || '';
    const path = u.pathname.match(/\/drops?\/([^/]+)/i);
    const id = (UUID.exec(q) || (path && UUID.exec(path[1])) || [])[0];
    if (!id) return { error: "That 6529 link doesn't point at one drop. Open your drop, copy its link and paste that." };
    return { platform: '6529', url: u.href, id: lower(id) };
  }
  return { error: "That link isn't an X post or a 6529 drop. Paste the link to your post." };
}

/** A handle as typed: no @, no 6529.io/ in front, no spaces. */
export function cleanHandle(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^https?:\/\/(www\.)?6529\.io\//i, '').replace(/^6529\.io\//i, '').replace(/^@/, '').replace(/\/+$/, '');
  return /^[A-Za-z0-9_]{1,32}$/.test(s) ? s : null;
}

/* ---------------------------------------------------------------- 6529 */

async function getJSON(url, timeoutMs = 8000) {
  const r = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'mintface.art southernnode review' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (r.status === 404) return { missing: true, status: 404 };
  if (!r.ok) return { down: true, status: r.status };
  return { body: await r.json() };
}

/** The handle as 6529 spells it, or null if 6529 has no such profile. Throws
 *  if 6529 can't be asked. */
export async function profileHandle(handle, get = getJSON) {
  const r = await get(`${API}/identities/${encodeURIComponent(handle)}`);
  if (r.missing) return null;
  if (r.down || !r.body) throw new Error('6529 down');
  const h = r.body.handle;
  return h && lower(h) === lower(handle) ? h : null;
}

const mentions = (drop, who) => {
  const w = lower(who);
  const listed = (drop.mentioned_users || []).some((m) => lower(m.current_handle) === w || lower(m.handle_in_content) === w);
  const text = (drop.parts || []).map((p) => p.content || '').join('\n');
  return listed || new RegExp(`@\\[?${w}\\]?(?![A-Za-z0-9_])`, 'i').test(text);
};
const hasVideo = (drop) => (drop.parts || []).some((p) => (p.media || []).some((m) => /^video\//i.test(m.mime_type || '')));

/** Reads a 6529 drop and checks it: posted by the handle, tags the rater, and
 *  carries a video. Null when it passes, else the one line to show. */
export async function checkDrop(id, handle, { get = getJSON, rater = config.rater } = {}) {
  const r = await get(`${API}/drops/${id}`);
  if (r.missing || r.status === 403 || r.status === 401) return "6529 won't show that drop. Post it in a public wave and send that link.";
  if (r.down || !r.body) return "6529 isn't answering right now. Try again in a minute.";
  const d = r.body;
  const author = d.author && d.author.handle;
  if (lower(author) !== lower(handle)) return `That drop was posted by ${author ? '@' + author : 'someone else'}, not @${handle}.`;
  if (!mentions(d, rater)) return `That drop doesn't tag @${rater}.`;
  if (!hasVideo(d)) return 'That drop has no video. Add your screen recording and post it again.';
  return null;
}

/* ---------------------------------------------------------------- the store */

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const claimKey = (handle, software) => `${lower(handle)}:${software}`;
const now = () => Math.round(Date.now() / 1000);

/** Every submission, newest first. */
export async function all(pipe = kvPipe) {
  const [flat] = await pipe([['HGETALL', KEY.subs]]);
  const out = [];
  if (Array.isArray(flat)) for (let i = 1; i < flat.length; i += 2) { const s = parse(flat[i]); if (s) out.push(s); }
  else if (flat && typeof flat === 'object') for (const v of Object.values(flat)) { const s = parse(v); if (s) out.push(s); }
  return out.sort((a, b) => b.created_unix - a.created_unix || (a.id < b.id ? 1 : -1));
}

/** How many of a handle's reviews have been approved, paid ones included:
 *  the rep on 6529 is set as a total, so this is what it's set from. */
export const approvedCount = (subs, handle) => subs.filter((s) => lower(s.handle) === lower(handle) && (s.status === 'approved' || s.status === 'paid')).length;

/** The public board: paid reviews only, newest first. */
export const board = (subs) => subs.filter((s) => s.status === 'paid')
  .sort((a, b) => (b.paid_unix || 0) - (a.paid_unix || 0))
  .map((s) => ({ handle: s.handle, software: s.software, url: s.url, platform: s.platform, paid_unix: s.paid_unix }));

/** One handle's reviews, for the tester checking where theirs are up to. */
export const forHandle = (subs, handle) => subs.filter((s) => lower(s.handle) === lower(handle))
  .map((s) => ({ id: s.id, software: s.software, url: s.url, platform: s.platform, status: s.status, reason: s.reason || null, created_unix: s.created_unix, updated_unix: s.updated_unix }));

/** Counts the address for an hour. The address itself is never kept: only a
 *  hash, under a key that expires. True if it's still under the limit. */
export async function underLimit(ip, pipe = kvPipe) {
  const h = createHash('sha256').update(`southernnode-review:${ip || 'unknown'}`).digest('hex').slice(0, 24);
  /* SET NX gives the key its hour the first time; INCR keeps that hour */
  const [, n] = await pipe([['SET', KEY.rl + h, '0', 'EX', String(RATE.seconds), 'NX'], ['INCR', KEY.rl + h]]);
  return Number(n) <= RATE.max;
}

/**
 * A submission, checked in the order a tester would want to hear about it.
 * @returns {{ok:true, sub}} or {{error, status}}
 */
export async function submit(input, { pipe = kvPipe, get = getJSON, list = challenges(), rater = config.rater } = {}) {
  const fail = (error, status = 400) => ({ error, status });
  const handle = cleanHandle(input.handle);
  if (!handle) return fail('Add your 6529 handle.');
  const sw = byId(input.software, list);
  if (!sw) return fail('Pick the software you reviewed.');
  const post = parsePost(input.url);
  if (post.error) return fail(post.error);
  if (post.platform === 'x' && input.tick !== true) return fail(`Tick the box to say your post includes 6529.io/${handle}.`);

  let canon;
  try { canon = await profileHandle(handle, get); } catch { return fail("6529 isn't answering right now. Try again in a minute.", 503); }
  if (!canon) return fail(`6529 has no profile called ${handle}. Check the spelling.`);

  const subs = await all(pipe);
  const live = subs.filter((s) => s.status !== 'sent_back');
  if (live.some((s) => lower(s.handle) === lower(canon) && s.software === sw.id)) {
    return fail(`@${canon} already has a review of ${sw.name} in. One payout per person per software.`, 409);
  }
  const same = live.find((s) => s.url === post.url);
  if (same) return fail(`That post is already in, for ${byId(same.software, list)?.name || 'another software'}. One post per software.`, 409);

  if (post.platform === '6529') {
    const why = await checkDrop(post.id, canon, { get, rater });
    if (why) return fail(why, /answering/.test(why) ? 503 : 400);
  }

  const t = now();
  const sub = {
    id: `r${t.toString(36)}${randomUUID().replace(/-/g, '').slice(0, 6)}`,
    handle: canon, software: sw.id, url: post.url, platform: post.platform,
    status: 'pending', reason: null, created_unix: t, updated_unix: t,
  };
  /* The claim is the lock: of two at once, only one gets it. */
  const [got] = await pipe([['HSETNX', KEY.claims, claimKey(canon, sw.id), sub.id]]);
  if (Number(got) !== 1) return fail(`@${canon} already has a review of ${sw.name} in. One payout per person per software.`, 409);
  await pipe([['HSET', KEY.subs, sub.id, JSON.stringify(sub)]]);
  return { ok: true, sub };
}

/* ---------------------------------------------------------------- Ryan's side */

export async function getSub(id, pipe = kvPipe) {
  const [s] = await pipe([['HGET', KEY.subs, String(id)]]);
  return s ? parse(s) : null;
}

/** The line Ryan acts on after an approval: what to set the rep to, total. */
export function repLine(handle, count, cfg = config) {
  const r = cfg.review;
  return {
    text: `Set @${cfg.rater}'s ${r.category} rep on ${handle} to ${nf(count * r.rep)}`,
    total: count * r.rep, count, profile: `https://6529.io/${encodeURIComponent(handle)}`,
  };
}

/**
 * approve: pending -> approved. send_back: pending or approved -> sent back,
 * with a one-line reason the tester sees, and the claim let go so they can
 * post again. paid: approved -> paid, onto the board.
 */
export async function act({ id, action, reason }, { pipe = kvPipe } = {}) {
  const s = await getSub(id, pipe);
  if (!s) return { error: 'No such review.', status: 404 };
  const t = now();
  const from = { approve: ['pending'], send_back: ['pending', 'approved'], paid: ['approved'] }[action];
  if (!from) return { error: 'Unknown action.', status: 400 };
  if (!from.includes(s.status)) {
    const was = s.status.replace('_', ' ');
    const why = { approve: `It's ${was}, so it can't be approved.`, send_back: `It's ${was}, so it can't be sent back.`, paid: `It's ${was}. Approve it before marking it paid.` }[action];
    return { error: why, status: 409 };
  }

  const next = { ...s, updated_unix: t };
  if (action === 'approve') { next.status = 'approved'; next.approved_unix = t; }
  if (action === 'paid') { next.status = 'paid'; next.paid_unix = t; }
  if (action === 'send_back') {
    const line = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!line) return { error: 'Say why, in one line. The tester sees it.', status: 400 };
    next.status = 'sent_back'; next.reason = line; next.sent_back_unix = t;
  }
  await pipe([['HSET', KEY.subs, s.id, JSON.stringify(next)]]);
  if (action === 'send_back') {
    /* only if the claim is still this one's */
    const [held] = await pipe([['HGET', KEY.claims, claimKey(s.handle, s.software)]]);
    if (held === s.id) await pipe([['HDEL', KEY.claims, claimKey(s.handle, s.software)]]);
  }
  const subs = await all(pipe);
  const count = approvedCount(subs, s.handle);
  return { ok: true, sub: next, approved_count: count, rep: action === 'approve' ? repLine(s.handle, count) : null };
}

/** For tidying up a test entry by hand. Not reachable over HTTP. */
export async function remove(id, pipe = kvPipe) {
  const s = await getSub(id, pipe);
  if (!s) return false;
  const [held] = await pipe([['HGET', KEY.claims, claimKey(s.handle, s.software)]]);
  const cmds = [['HDEL', KEY.subs, s.id]];
  if (held === s.id) cmds.push(['HDEL', KEY.claims, claimKey(s.handle, s.software)]);
  await pipe(cmds);
  return true;
}

/** The queue, as Ryan's page shows it. */
export function queue(subs, list = challenges()) {
  const name = (id) => byId(id, list)?.name || id;
  const row = (s) => ({ ...s, software_name: name(s.software), approved_count: approvedCount(subs, s.handle) });
  const by = (st) => subs.filter((s) => s.status === st);
  return {
    pending: by('pending').sort((a, b) => a.created_unix - b.created_unix).map(row),
    approved: by('approved').sort((a, b) => (a.approved_unix || 0) - (b.approved_unix || 0)).map((s) => ({ ...row(s), rep: repLine(s.handle, approvedCount(subs, s.handle)) })),
    paid: by('paid').sort((a, b) => (b.paid_unix || 0) - (a.paid_unix || 0)).slice(0, 50).map(row),
    sent_back: by('sent_back').sort((a, b) => (b.sent_back_unix || 0) - (a.sent_back_unix || 0)).slice(0, 50).map(row),
  };
}
