/* Strip Painting commissions (STRIP-CHECKOUT): the order, its payment, and
 * what happens once it is paid.
 *
 * AN ORDER IS A RECORD BEFORE IT IS A PAYMENT. COMMISSION writes one, with the
 * strips the visitor saw and the price worked out here, and the checkout reads
 * it back: nothing a wallet or a closed tab does can lose it, and no amount is
 * ever taken from the browser.
 *
 * THE RECORD IS PRIVATE. It holds a name, an email and an address, so it lives
 * in the store (Upstash), never in the repository, which is public. The page
 * reads a public view with none of those in it; changing an order takes the
 * key handed back when it was made.
 *
 * PAID HAPPENS ONCE. However many times Stripe retries, or the chain is read,
 * the emails and the X post go out on the first transition and never again.
 */
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { pipe, one, storeConfigured } from './kv.js';
import { checkSpec, checkStudioSpec, stepped, STUDIO_LENGTH, WIDTH, stripsOf, nzdOf, weiOf, ethText, specLine } from './commission-spec.js';
import { tokenFor, stripsOfToken } from './strips-token.js';
import { decodeDesign } from '../../strips-design.js';
import { stripPNG } from './strip-png.js';
import { putObject, r2Configured } from './r2.js';
import { send } from './email.js';
import { nzdToUsd } from './fx.js';
import { enqueue } from './wire.js';
import { STRIP_ETH_NZD, LENGTH_MAX_CM } from '../../strip-price.js';

export const LEAD_WEEKS = 4;
export const PAY_TO = (process.env.ETH_RECEIVE_ADDRESS || '0xd40B63bF04a44e43fBFE5784bCf22ACaAB34a180');
export const PAY_TO_ENS = 'mintface.eth';
const ASSETS = process.env.ASSETS_PUBLIC_BASE || 'https://assets.mintface.art';
const SITE = () => process.env.SITE_ORIGIN || 'https://mintface.art';
const ARTIST = () => process.env.EMAIL_TO_ARTIST || 'ryan@mintface.art';

const HOUR = 36e5;
const DAY = 24 * HOUR;
export const HOLD = { card: 7 * DAY, eth: 48 * HOUR };
const CONFIRMATIONS = 2;
const TOLERANCE = 1000n; // ± a thousandth, as wei / 1000

export const STATUSES = ['pending_payment', 'expired', 'paid', 'in_studio', 'painted', 'shipped', 'collected', 'complete', 'refunded'];

const K = {
  order: (id) => `commission:o:${id}`,
  ids: 'commission:ids',
  seq: (year) => `commission:seq:${year}`,
  paid: (id) => `commission:paid:${id}`,
  tx: (hash) => `commission:tx:${String(hash).toLowerCase()}`,
  evt: (id) => `commission:evt:${id}`,
  eth: 'commission:eth',
  pending: 'commission:pending', // ids waiting on payment: the cron's gate
  code: (text) => `commission:code:${text}`,
  codes: 'commission:codes',
  codeUses: (codeId) => `commission:code-uses:${codeId}`,
};

export const commissionsConfigured = () => storeConfigured();

/* ------------------------------------------------------------ the record */

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const keyOk = (o, key) => {
  if (!o || !key) return false;
  const a = Buffer.from(sha(key));
  const b = Buffer.from(o.key_hash || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const now = () => Date.now();
const iso = (t = now()) => new Date(t).toISOString();
const nzYear = () => Number(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric' }).format(new Date()));

export async function getOrder(id) {
  if (!/^SP-\d{4}-\d{4,}$/.test(String(id || ''))) return null;
  const raw = await one('GET', K.order(id));
  if (!raw) return null;
  const o = JSON.parse(raw);
  /* a quote lapses on its own clock: noticed here, kept when it is written */
  if (o.status === 'pending_payment' && Date.parse(o.expires_at) < now()) {
    o.status = 'expired';
    await save(o, 'expired unpaid');
  }
  return o;
}

/* Every write of an order also says whether it is waiting on payment, so the
   cron's gate (commission:pending) follows the record without a second
   thought anywhere else. A set, not a counter: a save that runs twice, a
   webhook retried or a page and the cron at once, can't count an order twice
   or take it off twice. */
const gate = (o) => [o.status === 'pending_payment' ? 'SADD' : 'SREM', K.pending, o.id];

async function save(o, what = null, note = null) {
  o.updated = iso();
  if (what) (o.history = o.history || []).push({ at: o.updated, what, ...(note ? { note } : {}) });
  await pipe([['SET', K.order(o.id), JSON.stringify(o)], gate(o)]);
  return o;
}

export const renderUrl = (o) => (o.render_key ? `${ASSETS}/${o.render_key}` : null);
export const sizeLine = (o) => `${o.spec.length_cm} × ${o.spec.width_cm} cm ${o.spec.orientation}`;
const orderData = (id) => `0x${Buffer.from(id).toString('hex')}`;

/* The list price, less the rate where the order carries one: the rate comes
   off the whole commission, frame included. ETH and USD follow the NZD. A
   studio-made order can be priced as another size (priced_as); its frame and
   delivery stay its own, and the buyer sees only the list price and the rate. */
export function reprice(o) {
  const list = nzdOf(o.priced_as ? { ...o.spec, length_cm: o.priced_as.length_cm, width_cm: o.priced_as.width_cm } : o.spec);
  o.price.list_nzd = list;
  o.price.nzd = o.discount ? Math.round((list * (100 - o.discount.pct)) / 100) : list;
  o.price.wei = weiOf(o.price.nzd).toString();
  o.price.eth = ethText(BigInt(o.price.wei));
  o.price.usd = o.price.usd_rate ? Math.round(o.price.nzd * o.price.usd_rate) : null;
}

/** COMMISSION: a checked spec becomes an order, with its render. */
export async function createOrder(input) {
  /* Redeem as a painting: the token's own design and size, read off the chain,
     never taken from the page. */
  let redeeming = null;
  if (input && input.token_id != null) {
    const t = await tokenFor(Number(input.token_id));
    if (!t) return { error: 'no such token' };
    if (t.redeemed) return { error: 'that token is already a painting' };
    if (t.no) return { error: 'a street work is already a painting' };
    const d = decodeDesign(t.design);
    redeeming = { id: t.id, strips: stripsOfToken(t.design) };
    input = {
      length_cm: d.length, width_cm: d.width, orientation: d.portrait ? 'portrait' : 'landscape',
      frame: input.frame, delivery: input.delivery, palette_id: 'maker', colours: d.colours.map((hex) => ({ hex, w: 10 })),
    };
  }
  const { spec, error } = checkSpec(input || {});
  if (error) return { error };
  if (redeeming) spec.token_id = redeeming.id;
  return storeOrder({ spec, strips: redeeming ? redeeming.strips : stripsOf(spec), holdMs: HOLD.card, first: { what: 'ordered' } });
}

/* An order written: numbered, keyed, priced, its render kept. The key is
   handed back once, and only its hash is kept. */
async function storeOrder({ spec, strips, holdMs, first, fields = {} }) {
  const year = nzYear();
  const seq = await one('INCR', K.seq(year));
  const id = `SP-${year}-${String(seq).padStart(4, '0')}`;
  const key = crypto.randomBytes(18).toString('base64url');
  let usdRate = null;
  try { usdRate = await nzdToUsd(); } catch { /* the USD figure is a guide, and can wait */ }
  const t = now();
  const o = {
    id, key_hash: sha(key), created: iso(t), updated: iso(t), status: 'pending_payment',
    spec, strip_data: strips, render_key: null,
    price: { nzd: 0, eth: '0', wei: '0', usd: null, usd_rate: usdRate, fx_at: usdRate ? iso(t) : null, eth_rate: STRIP_ETH_NZD },
    email: null, name: null, ship_to: null, mention: false, x_handle: null,
    method: null, currency: null, payment_ref: null, paid_at: null, paid_amount: null,
    deposit: false, balance_due: 0, discount: null, priced_as: null, code_tries: 0, code_locked_until: null,
    expires_at: iso(t + holdMs),
    eth: null, notes: [], tracking: null, photos: [], history: [{ at: iso(t), ...first }],
    ...fields,
  };
  reprice(o);
  /* the picture they saw, kept at the moment they asked for it */
  if (r2Configured()) {
    try {
      o.render_key = await putObject(`commissions/${id}.png`, await renderOf(o), 'image/png');
    } catch (e) { console.error('commission render', id, e.message); }
  }
  await pipe([['SET', K.order(id), JSON.stringify(o)], ['LPUSH', K.ids, id], gate(o)]);
  return { order: o, key };
}

/* ------------------------------------------------------ made in the studio */

/* COMMISSION-CUSTOM. The studio makes an order the Maker can't: any design
 * (its strips read off an image in the console), up to 600 cm, installed by
 * Sign Central, priced as another size, with a rate. The design's strips live
 * in the order record and nowhere else: never in a log, a file or a message.
 * `dry` checks it all and prices it without writing anything. */
export function studioDraft({ spec, strips, priced_as = null, discount = null, name = null, email = null, hold_days = 14 } = {}, { dry = false } = {}) {
  const c = checkStudioSpec({ ...(spec || {}), strips }, { needStrips: !dry });
  if (c.error) return { error: c.error };
  let pricedAs = null;
  if (priced_as && (priced_as.length_cm || priced_as.width_cm)) {
    const L = stepped(priced_as.length_cm, STUDIO_LENGTH);
    const W = stepped(priced_as.width_cm, WIDTH);
    if (!L || !W) return { error: 'price it as a length and a width, both in steps of 10 cm' };
    pricedAs = { length_cm: L, width_cm: W };
    if (nzdOf({ ...c.spec, ...pricedAs }) == null) return { error: `${L} × ${W} cm has no price of its own with this frame and delivery` };
  }
  let disc = null;
  if (discount) {
    const pct = Number(discount.pct);
    if (!Number.isInteger(pct) || pct < 1 || pct > 90) return { error: 'the rate is a whole number from 1 to 90' };
    const label = String(discount.label || '').trim().slice(0, 40);
    if (!label) return { error: 'the rate needs a name, as the buyer will read it' };
    let place = null;
    if (discount.building) { place = buildingOf(discount.building); if (!place) return { error: SAY.building }; }
    disc = { code_id: null, label, pct, building: place, applied_at: iso(), by: 'studio' };
  }
  const e = String(email || '').trim();
  if (e && !EMAIL.test(e)) return { error: 'that email does not look right' };
  const hold = hold_days == null || hold_days === '' ? 14 : Number(hold_days);
  if (!Number.isInteger(hold) || hold < 1 || hold > 60) return { error: 'hold days is a whole number from 1 to 60' };
  return { spec: c.spec, strips: c.strips, priced_as: pricedAs, discount: disc, name: String(name || '').trim().slice(0, 120) || null, email: e || null, hold };
}

/** The price a draft would have, without writing anything. */
export function draftPrice(d) {
  const x = { spec: d.spec, priced_as: d.priced_as, discount: d.discount, price: { usd_rate: null } };
  reprice(x);
  return { list_nzd: x.price.list_nzd, nzd: x.price.nzd, eth: x.price.eth, wei: x.price.wei };
}

export async function createStudioOrder(input = {}) {
  const d = studioDraft(input);
  if (d.error) return { error: d.error, status: 400 };
  const note = String(input.note || '').trim().slice(0, 2000);
  if (!note) return { error: 'say why, in the note', status: 400 };
  return storeOrder({
    spec: d.spec, strips: d.strips, holdMs: d.hold * DAY, first: { what: 'made in the studio', note },
    fields: { priced_as: d.priced_as, discount: d.discount, name: d.name, email: d.email },
  });
}

export const renderOf = (o) => stripPNG({ ...o.spec, strips: o.strip_data });

/** What anybody holding the reference may see: nothing personal. The WestSide
    rate shows as its name and its percentage, never the code or the building. */
export async function publicView(o) {
  const out = {
    id: o.id, status: o.status, created: o.created, expires_at: o.expires_at,
    spec: { length_cm: o.spec.length_cm, width_cm: o.spec.width_cm, orientation: o.spec.orientation, frame: o.spec.frame, delivery: o.spec.delivery, palette_id: o.spec.palette_id },
    spec_line: specLine(o.spec), strips: o.strip_data, render_url: renderUrl(o),
    price: { nzd: o.price.nzd, eth: o.price.eth, usd: o.price.usd, eth_rate: o.price.eth_rate, ...(o.discount ? { list_nzd: o.price.list_nzd } : {}) },
    discount: o.discount ? { label: o.discount.label, pct: o.discount.pct } : null,
    method: o.method, currency: o.currency, paid_at: o.paid_at, lead_weeks: LEAD_WEEKS, deposit: false,
  };
  if (o.eth && o.status === 'pending_payment') {
    const wei = BigInt(o.price.wei);
    const got = BigInt(o.eth.received_wei || '0');
    const uri = `ethereum:${PAY_TO}@1?value=${o.price.wei}`;
    out.eth = {
      address: PAY_TO, ens: PAY_TO_ENS, wei: o.price.wei, amount: o.price.eth, data: orderData(o.id), uri,
      received: ethText(got), remaining: ethText(got >= wei ? 0n : wei - got),
      pending_tx: o.eth.pending_tx || null,
      qr: await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
    };
  }
  return out;
}

/** And what the person who made it may see, with the key. */
export const privateView = async (o) => ({
  ...(await publicView(o)), name: o.name, email: o.email, ship_to: o.ship_to, mention: o.mention, x_handle: o.x_handle,
  discount: o.discount ? { label: o.discount.label, pct: o.discount.pct, building: o.discount.building, by: o.discount.by, applied_at: o.discount.applied_at } : null,
});

/* -------------------------------------------------------- before payment */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HANDLE = /^@?[A-Za-z0-9_]{1,15}$/;

/** The buyer's details and the delivery, while the order waits for payment. */
export async function updateOrder(id, key, fields = {}) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!keyOk(o, key)) return { error: 'this order belongs to another browser', status: 403 };
  if (o.status !== 'pending_payment') return { error: `this order is ${o.status.replace('_', ' ')}`, status: 409 };
  if ('name' in fields) o.name = String(fields.name || '').trim().slice(0, 120) || null;
  if ('email' in fields) {
    const e = String(fields.email || '').trim();
    if (e && !EMAIL.test(e)) return { error: 'that email does not look right', status: 400 };
    o.email = e || null;
  }
  if ('ship_to' in fields) o.ship_to = String(fields.ship_to || '').trim().slice(0, 600) || null;
  if ('mention' in fields) o.mention = Boolean(fields.mention);
  if ('x_handle' in fields) {
    const h = String(fields.x_handle || '').trim();
    if (h && !HANDLE.test(h)) return { error: 'that X handle does not look right', status: 400 };
    o.x_handle = h ? h.replace(/^@/, '') : null;
  }
  if ('delivery' in fields && fields.delivery !== o.spec.delivery) {
    if (o.spec.delivery === 'installed') return { error: SAY.installed, status: 409 };
    if (!['collect', 'shipped'].includes(fields.delivery)) return { error: 'delivery is collect or shipped', status: 400 };
    if (ethArrived(o)) return { error: SAY.ethArrived, status: 409 };
    if (fields.delivery === 'shipped' && o.discount) return { error: SAY.shipped, status: 409 };
    if (fields.delivery === 'shipped' && o.spec.length_cm > LENGTH_MAX_CM) return { error: SAY.tooLongToShip, status: 409 };
    o.spec.delivery = fields.delivery;
    reprice(o);
    await save(o, `delivery: ${fields.delivery}`);
    return { order: o };
  }
  await save(o);
  return { order: o };
}

/** Ready to pay: the details a painting needs to reach somebody. */
export function readyToPay(o) {
  if (!o.name) return 'a name, please';
  if (!o.email) return 'an email, please';
  if (o.spec.delivery === 'shipped' && !o.ship_to) return 'where to ship it, please';
  return null;
}

/* ------------------------------------------------------ the WestSide rate */

/* COMMISSION-WESTSIDE. A painting that will be fixed to a building in the
 * Hastings CBD is 40% off. The buyer brings a code, or the studio gives the
 * rate by hand. The code's text lives in the store and nowhere else, since the
 * repository is public, and an order keeps only the code's id. The building is
 * private: the public view says "WestSide rate · 40% off" and no more. A
 * painting fixed to a wall here is collected, never shipped. Refunds stay by
 * hand: nothing here touches an order that is paid, or has ETH on it. */

const SAY = {
  unknown: "That code isn't one of ours.",
  ended: 'That code has ended.',
  locked: 'Too many tries. Try again in an hour, or write to the studio.',
  fixed: "Tick the box if it's going on the building.",
  building: 'Which building? The street address, please.',
  shipped: "The WestSide rate is for paintings fixed to a Hastings CBD building, so it's collected, not shipped. Remove the code to ship it.",
  ethArrived: 'ETH has already arrived for this order; write to the studio to change it',
  paid: 'already paid: refund the difference by hand in Stripe or ETH',
  installed: 'This one is installed by Sign Central. Write to the studio to change it.',
  tooLongToShip: `Shipping past ${LENGTH_MAX_CM} cm has no price yet. Write to the studio.`,
};
const CODE_TEXT = /^[A-Z0-9-]{4,24}$/;
const CODE_TRIES = 10;
const REOPEN = 7 * DAY;
const ethArrived = (o) => Boolean(o.eth && BigInt(o.eth.received_wei || '0') > 0n);
const codeText = (c) => String(c == null ? '' : c).trim().toUpperCase();
const buildingOf = (b) => {
  const s = String(b == null ? '' : b).trim().replace(/\s+/g, ' ');
  return s.length >= 8 && s.length <= 200 ? s : null;
};
const readCode = async (text) => { const raw = await one('GET', K.code(text)); return raw ? JSON.parse(raw) : null; };
const usesOf = async (codeId) => (await one('LRANGE', K.codeUses(codeId), '0', '-1')) || [];
const ended = (c) => !c.active || Boolean(c.ends && Date.parse(c.ends) < now());
/** "WestSide rate, 40% off NZD 2,028", for the card line and the emails. */
const rateLine = (o) => `${o.discount.label} rate, ${o.discount.pct}% off NZD ${Number(o.price.list_nzd).toLocaleString('en-NZ')}`;

/** The buyer's code: checked, then the order is collect and repriced. */
export async function applyCode(id, key, { code, building, fixed } = {}) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!keyOk(o, key)) return { error: 'this order belongs to another browser', status: 403 };
  if (o.status !== 'pending_payment') return { error: `this order is ${o.status.replace('_', ' ')}`, status: 409 };
  if (ethArrived(o)) return { error: SAY.ethArrived, status: 409 };
  if (o.code_locked_until) {
    if (Date.parse(o.code_locked_until) > now()) return { error: SAY.locked, status: 429 };
    o.code_locked_until = null;
    o.code_tries = 0;
  }
  const text = codeText(code);
  const c = CODE_TEXT.test(text) ? await readCode(text) : null;
  const holding = Boolean(c && o.discount && o.discount.code_id === c.id);
  let refused = null;
  if (!c) refused = SAY.unknown;
  else if (ended(c)) refused = SAY.ended;
  else if (c.max_uses != null && !holding && (await usesOf(c.id)).length >= c.max_uses) refused = SAY.ended;
  if (refused) {
    /* ten wrong tries, then an hour without: nobody walks the alphabet */
    if (text) {
      o.code_tries = (o.code_tries || 0) + 1;
      if (o.code_tries >= CODE_TRIES) o.code_locked_until = iso(now() + HOUR);
      await save(o, o.code_locked_until ? 'locked out of codes for an hour' : null);
    }
    return { error: refused, status: 400 };
  }
  let place = null;
  if (c.rule === 'cbd') {
    place = buildingOf(building);
    if (!place) return { error: SAY.building, status: 400 };
    if (fixed !== true) return { error: SAY.fixed, status: 400 };
    if (o.spec.delivery === 'shipped') o.spec.delivery = 'collect'; // a CBD wall is collected or installed, never shipped
  }
  o.discount = { code_id: c.id, label: c.label, pct: c.pct, building: place, applied_at: iso(), by: 'buyer' };
  o.code_tries = 0;
  reprice(o);
  await save(o, `${c.label} rate applied`);
  return { order: o };
}

/** The buyer takes the code off: back to the list price. */
export async function removeCode(id, key) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!keyOk(o, key)) return { error: 'this order belongs to another browser', status: 403 };
  if (o.status !== 'pending_payment') return { error: `this order is ${o.status.replace('_', ' ')}`, status: 409 };
  if (ethArrived(o)) return { error: SAY.ethArrived, status: 409 };
  if (!o.discount) return { order: o };
  const was = o.discount.label;
  o.discount = null;
  reprice(o);
  await save(o, `${was} rate removed`);
  return { order: o };
}

/**
 * The studio gives the WestSide rate by hand, no code. An order that lapsed
 * opens again for a week; a paid one is refunded by hand, never here.
 */
export async function studioDiscount(id, { pct = 40, building, note } = {}) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!['pending_payment', 'expired'].includes(o.status)) return { error: SAY.paid, status: 409 };
  if (ethArrived(o)) return { error: SAY.ethArrived, status: 409 };
  const p = pct == null || pct === '' ? 40 : Number(pct);
  if (!Number.isInteger(p) || p < 1 || p > 90) return { error: 'pct is a whole number from 1 to 90', status: 400 };
  const place = buildingOf(building);
  if (!place) return { error: SAY.building, status: 400 };
  if (!String(note || '').trim()) return { error: 'say why, in the note', status: 400 };
  const at = iso();
  if (o.status === 'expired') {
    o.status = 'pending_payment';
    o.expires_at = iso(now() + REOPEN);
    /* An ETH quote that lapsed with nothing on it starts again from the page,
       at the new amount, with a fresh watch on the chain. */
    if (o.eth) { o.eth = null; o.method = null; await one('SREM', K.eth, o.id); }
    o.history.push({ at, what: 'reopened for the WestSide rate' });
  }
  o.discount = { code_id: null, label: 'WestSide', pct: p, building: place, applied_at: at, by: 'studio' };
  if (o.spec.delivery === 'shipped') o.spec.delivery = 'collect';
  o.notes.push({ at, note: String(note).slice(0, 2000), by: 'studio' });
  reprice(o);
  await save(o, `WestSide rate applied by the studio (${p}%)`, String(note).slice(0, 2000));
  return { order: o };
}

export async function studioUndiscount(id, { note } = {}) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!['pending_payment', 'expired'].includes(o.status)) return { error: `this order is ${o.status.replace('_', ' ')}; its price is settled`, status: 409 };
  if (ethArrived(o)) return { error: SAY.ethArrived, status: 409 };
  if (!String(note || '').trim()) return { error: 'say why, in the note', status: 400 };
  if (!o.discount) return { order: o };
  const was = o.discount.label;
  o.discount = null;
  o.notes.push({ at: iso(), note: String(note).slice(0, 2000), by: 'studio' });
  reprice(o);
  await save(o, `${was} rate removed by the studio`, String(note).slice(0, 2000));
  return { order: o };
}

/* An end date from the console is a day: it runs to midnight in Hastings. */
function endsAt(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T23:59:59Z`);
    if (Number.isNaN(t)) return undefined;
    const off = new Intl.DateTimeFormat('en-US', { timeZone: 'Pacific/Auckland', timeZoneName: 'longOffset' })
      .formatToParts(new Date(t)).find((x) => x.type === 'timeZoneName').value;
    const m = /([+-])(\d{2}):(\d{2})/.exec(off);
    const mins = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
    return iso(t - mins * 60000);
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : iso(t);
}

/** A code, made in the console. Its text is kept in the store only. */
export async function createCode({ code, pct = 40, label = 'WestSide', max_uses = null, ends = null } = {}) {
  const text = codeText(code);
  if (!CODE_TEXT.test(text)) return { error: 'a code is 4 to 24 characters: A to Z, 0 to 9 or -', status: 400 };
  const p = pct == null || pct === '' ? 40 : Number(pct);
  if (!Number.isInteger(p) || p < 1 || p > 90) return { error: 'pct is a whole number from 1 to 90', status: 400 };
  const max = max_uses == null || max_uses === '' ? null : Number(max_uses);
  if (max !== null && !(Number.isInteger(max) && max >= 1)) return { error: 'max uses is a whole number, or empty for no limit', status: 400 };
  const end = endsAt(ends);
  if (end === undefined) return { error: 'the end date does not read as a date', status: 400 };
  const c = {
    id: crypto.randomBytes(6).toString('hex'), code: text, label: String(label || '').trim().slice(0, 40) || 'WestSide',
    pct: p, rule: 'cbd', active: true, max_uses: max, ends: end, created: iso(),
  };
  if ((await one('SET', K.code(text), JSON.stringify(c), 'NX')) !== 'OK') return { error: 'that code already exists', status: 409 };
  await one('SADD', K.codes, text);
  return { code: c };
}

export async function setCodeActive(code, active) {
  const text = codeText(code);
  const c = CODE_TEXT.test(text) ? await readCode(text) : null;
  if (!c) return { error: 'no such code', status: 404 };
  c.active = Boolean(active);
  await one('SET', K.code(text), JSON.stringify(c));
  return { code: c };
}

/** Every code, newest first, with the orders that paid with it. */
export async function listCodes() {
  const texts = (await one('SMEMBERS', K.codes)) || [];
  const codes = (await pipe(texts.map((t) => ['GET', K.code(t)]))).filter(Boolean).map((r) => JSON.parse(r));
  for (const c of codes) {
    const ids = await usesOf(c.id);
    const orders = (await pipe(ids.map((x) => ['GET', K.order(x)]))).filter(Boolean).map((r) => JSON.parse(r));
    c.uses = ids;
    c.paid_nzd = orders.reduce((n, o) => n + (o.price.nzd || 0), 0);
  }
  return codes.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

/* ------------------------------------------------------------------ card */

/** A Stripe Checkout session for the order's own amount, in NZD or USD. */
export async function cardSession(stripe, o, { currency = 'NZD', origin = SITE() } = {}) {
  const cur = currency === 'USD' ? 'USD' : 'NZD';
  let amount = o.price.nzd;
  if (cur === 'USD') {
    const rate = await nzdToUsd();
    o.price.usd_rate = rate;
    o.price.fx_at = iso();
    o.price.usd = Math.round(o.price.nzd * rate);
    amount = o.price.usd;
  }
  o.currency = cur;
  await save(o, `card checkout opened (${cur})`);
  const image = renderUrl(o);
  return stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      quantity: 1,
      price_data: {
        currency: cur.toLowerCase(),
        unit_amount: Math.round(amount * 100),
        product_data: {
          name: `//Strips commission · ${o.id} · ${sizeLine(o)}`,
          description: o.discount ? `${specLine(o.spec)} · ${rateLine(o)}` : specLine(o.spec),
          ...(image ? { images: [image] } : {}),
        },
      },
    }],
    customer_email: o.email,
    payment_intent_data: { receipt_email: o.email, metadata: { kind: 'commission', commission: o.id } },
    client_reference_id: o.id,
    metadata: {
      kind: 'commission', commission: o.id, nzd: String(o.price.nzd), currency: cur,
      ...(o.discount ? { discount: `${o.discount.label.toLowerCase()}-${o.discount.pct}` } : {}),
    },
    success_url: `${origin}/commission/${o.id}/paid?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/commission/${o.id}`,
    expires_at: Math.floor(now() / 1000) + 60 * 60,
  });
}

/** The webhook's half: a completed session pays its order, once. */
export async function cardPaid(session, eventId) {
  const id = session.metadata && session.metadata.commission;
  if (!id) return { skipped: 'no commission' };
  /* An event seen through to the end is not handled again. It is noted only
     once the order is written, so a retry after a failure still does the work;
     paying is once-only on its own, so doing it twice changes nothing. */
  if (eventId && (await one('EXISTS', K.evt(eventId)))) return { already: 'event' };
  const amount = (session.amount_total || 0) / 100;
  const currency = String(session.currency || 'nzd').toUpperCase();
  const r = await markPaid(id, { method: 'card', ref: session.payment_intent || session.id, amount: `${amount} ${currency}` });
  if (eventId && !r.error) await one('SET', K.evt(eventId), '1', 'EX', String(60 * 60 * 24 * 30));
  return r;
}

/* ------------------------------------------------------------------- ETH */

async function rpc(method, params) {
  const urls = [process.env.ETH_RPC, 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth'].filter(Boolean);
  let last;
  for (const url of urls) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last || new Error('no rpc');
}

/** PAY WITH ETH: the order now waits for ETH, for 48 hours at the most. */
export async function chooseEth(id, key) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!keyOk(o, key)) return { error: 'this order belongs to another browser', status: 403 };
  if (o.status !== 'pending_payment') return { error: `this order is ${o.status.replace('_', ' ')}`, status: 409 };
  const missing = readyToPay(o);
  if (missing) return { error: missing, status: 400 };
  if (!o.eth) {
    let block = 0;
    try { block = parseInt(await rpc('eth_blockNumber', []), 16) - 5; } catch { /* the watcher reads from the order's time instead */ }
    o.eth = { chosen_at: iso(), from_block: block, received_wei: '0', txs: [], pending_tx: null, nudged_at: null, surplus_wei: null };
    o.expires_at = iso(Math.min(Date.parse(o.expires_at), now() + HOLD.eth));
    o.method = 'eth';
    await save(o, 'ETH chosen');
    await one('SADD', K.eth, o.id);
  }
  return { order: o };
}

/** A connected wallet hands back its transaction: kept, and checked now. */
export async function reportTx(id, key, hash) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (!keyOk(o, key)) return { error: 'this order belongs to another browser', status: 403 };
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash || ''))) return { error: 'that is not a transaction hash', status: 400 };
  if (!o.eth) return { error: 'choose ETH first', status: 409 };
  o.eth.pending_tx = hash.toLowerCase();
  await save(o, 'transaction sent', hash);
  await checkPendingTx(o);
  return { order: (await getOrder(id)) || o };
}

/** A transaction the buyer named, once it is mined twice over and pays us. */
export async function checkPendingTx(o) {
  const hash = o && o.eth && o.eth.pending_tx;
  if (!hash || o.status !== 'pending_payment') return null;
  try {
    const [tx, receipt, head] = await Promise.all([
      rpc('eth_getTransactionByHash', [hash]), rpc('eth_getTransactionReceipt', [hash]), rpc('eth_blockNumber', []),
    ]);
    if (!tx || !receipt) return 'not mined yet';
    if (receipt.status !== '0x1') { o.eth.pending_tx = null; await save(o, 'transaction failed on chain', hash); return 'failed'; }
    if (String(tx.to || '').toLowerCase() !== PAY_TO.toLowerCase()) { o.eth.pending_tx = null; await save(o, 'transaction went elsewhere', hash); return 'wrong address'; }
    const confs = parseInt(head, 16) - parseInt(receipt.blockNumber, 16) + 1;
    if (confs < CONFIRMATIONS) return `${confs} of ${CONFIRMATIONS} confirmations`;
    return credit(o.id, hash, BigInt(tx.value), 'wallet');
  } catch (e) {
    return `not checked: ${e.message}`;
  }
}

/** ETH that arrived for an order: counted once per transaction, paid when it is enough. */
export async function credit(id, hash, wei, how) {
  const claimed = await one('SET', K.tx(hash), id, 'NX');
  if (claimed !== 'OK') return 'already counted';
  const o = await getOrder(id);
  if (!o || !o.eth) return 'no order';
  const got = BigInt(o.eth.received_wei || '0') + wei;
  o.eth.received_wei = got.toString();
  o.eth.txs.push({ hash: hash.toLowerCase(), wei: wei.toString(), at: iso(), how });
  if (o.eth.pending_tx === hash.toLowerCase()) o.eth.pending_tx = null;
  const due = BigInt(o.price.wei);
  const floor = due - due / TOLERANCE;
  if (got > due + due / TOLERANCE) o.eth.surplus_wei = (got - due).toString();
  await save(o, `${ethText(wei)} ETH received`, hash);
  if (got < floor) return `${ethText(got)} of ${o.price.eth} ETH received`;
  const surplus = o.eth.surplus_wei ? ` (surplus ${ethText(BigInt(o.eth.surplus_wei))} ETH to refund by hand)` : '';
  await markPaid(id, { method: 'eth', ref: o.eth.txs[0].hash, amount: `${ethText(got)} ETH${surplus}` });
  return 'paid';
}

/* What the watcher reads: every transfer into the address since the oldest
   order still waiting, from Etherscan, both ordinary and internal (a contract
   wallet pays through an internal transfer). */
async function arrivals(fromBlock) {
  const key = process.env.ETHERSCAN_API_KEY;
  if (!key) throw new Error('ETHERSCAN_API_KEY is not set');
  const ask = async (action) => {
    const q = new URLSearchParams({ chainid: '1', module: 'account', action, address: PAY_TO, startblock: String(fromBlock), endblock: '99999999', sort: 'asc', apikey: key });
    const r = await fetch(`https://api.etherscan.io/v2/api?${q}`, { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (j.status !== '1') return [];
    return j.result;
  };
  const [plain, internal] = await Promise.all([ask('txlist'), ask('txlistinternal')]);
  const head = parseInt(await rpc('eth_blockNumber', []), 16);
  return [...plain, ...internal]
    .filter((t) => String(t.to || '').toLowerCase() === PAY_TO.toLowerCase() && String(t.isError || '0') === '0')
    .filter((t) => head - Number(t.blockNumber) + 1 >= CONFIRMATIONS)
    .map((t) => ({ hash: t.hash, wei: BigInt(t.value), block: Number(t.blockNumber), data: String(t.input || '0x') }));
}

/**
 * The watcher: ETH that arrived for orders waiting on it. A transaction that
 * names an order in its data pays that order, whatever the amount. One that
 * names nothing pays the oldest waiting order it covers to within a thousandth;
 * ETH that matches nothing is left for Ryan.
 */
export async function watchEth() {
  const ids = (await one('SMEMBERS', K.eth)) || [];
  if (!ids.length) return { waiting: 0 };
  const waiting = [];
  for (const id of ids) {
    const o = await getOrder(id);
    if (!o || o.status !== 'pending_payment' || !o.eth) { await one('SREM', K.eth, id); continue; }
    if (o.eth.pending_tx) await checkPendingTx(o);
    const fresh = await getOrder(id);
    if (fresh && fresh.status === 'pending_payment') waiting.push(fresh);
    else await one('SREM', K.eth, id);
  }
  if (!waiting.length) return { waiting: 0 };
  const from = Math.max(0, Math.min(...waiting.map((o) => o.eth.from_block || 0)));
  const seen = await arrivals(from);
  const out = [];
  for (const t of seen) {
    if (await one('EXISTS', K.tx(t.hash))) continue;
    const named = t.data.startsWith('0x') && t.data.length > 2 ? Buffer.from(t.data.slice(2), 'hex').toString('utf8') : '';
    let o = waiting.find((x) => x.id === named && t.block >= (x.eth.from_block || 0));
    if (!o) {
      o = waiting
        .filter((x) => t.block >= (x.eth.from_block || 0) && x.status === 'pending_payment')
        .filter((x) => {
          const owed = BigInt(x.price.wei) - BigInt(x.eth.received_wei || '0');
          const d = t.wei > owed ? t.wei - owed : owed - t.wei;
          return owed > 0n && d <= owed / TOLERANCE;
        })
        .sort((a, b) => Date.parse(a.created) - Date.parse(b.created))[0];
    }
    if (!o) continue;
    const said = await credit(o.id, t.hash, t.wei, named === o.id ? 'named' : 'amount');
    out.push({ id: o.id, hash: t.hash, said });
    if (said === 'paid') o.status = 'paid';
  }
  return { waiting: waiting.length, matched: out };
}

/* ------------------------------------------------------------------ paid */

/**
 * Paid. The order is written first and the side effects after, behind a
 * once-only mark, so a retry that finds the order already paid still sends
 * the emails if the first attempt died before them, and never sends twice.
 */
export async function markPaid(id, { method, ref, amount, note = null, by = null }) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order' };
  if (o.status === 'pending_payment' || o.status === 'expired') {
    o.status = 'paid';
    o.method = method;
    o.payment_ref = ref || null;
    o.paid_at = iso();
    o.paid_amount = amount || null;
    if (note) o.notes.push({ at: o.paid_at, note, by });
    await save(o, by ? `marked paid by hand (${method})` : `paid by ${method}`, note || ref);
    await one('SREM', K.eth, id);
  }
  const first = await one('SET', K.paid(id), iso(), 'NX');
  if (first !== 'OK') return { order: o, already: true };
  /* a code's use is counted here, behind the same once-only mark as the emails */
  const codeId = o.discount && o.discount.code_id;
  await Promise.all([
    codeId ? one('LPUSH', K.codeUses(codeId), id).catch((e) => console.error('commission code use', id, e.message)) : null,
    emailBuyerPaid(o).catch((e) => console.error('commission buyer email', id, e.message)),
    emailArtistPaid(o).catch((e) => console.error('commission artist email', id, e.message)),
  ]);
  /* ETH only: card sales stay off the timeline, as every fiat sale does. The
     WestSide rate keeps its price off it too, so the public price list is
     never undercut in public. */
  if (o.method === 'eth') {
    await enqueue('commission', {
      id: o.id, size: `${o.spec.length_cm} × ${o.spec.width_cm} cm`,
      price: o.discount ? null : `${Number(o.price.eth).toFixed(2)} ETH`,
      where: o.discount ? 'for a wall in the Hastings CBD' : null,
      image: renderUrl(o), handle: o.mention && o.x_handle ? o.x_handle : null, url: SITE(),
    });
  }
  return { order: o };
}

/* ---------------------------------------------------------------- emails */

const deliveryLine = (o) => (o.spec.delivery === 'shipped' ? `Shipped worldwide, boxed, to:\n${o.ship_to}`
  : o.spec.delivery === 'installed' ? 'Installed by Sign Central, mounting system included. We will write to arrange it.'
    : 'Collected from The Line, Hastings. We will write when it is ready.');
const paidLine = (o) => {
  if (o.method === 'eth') return `${o.paid_amount || `${o.price.eth} ETH`} (at ${STRIP_ETH_NZD.toLocaleString('en-NZ')} NZD per ETH)`;
  return o.paid_amount || `NZD ${o.price.nzd.toLocaleString('en-NZ')}`;
};
const pngFor = async (o) => [{ filename: `${o.id}.png`, content: await renderOf(o) }];

async function emailBuyerPaid(o) {
  if (!o.email) return;
  await send({
    to: o.email,
    subject: `//Strips ${o.id} ... commissioned`,
    text: `Commissioned.

Reference: ${o.id}
${specLine(o.spec)}
Colours: ${o.spec.palette_id} (${o.spec.colours.map((c) => c.hex).join(' ')})
Paid: ${paidLine(o)} by ${o.method === 'eth' ? 'ETH' : 'card'}${o.discount ? `\n${o.discount.label} rate, ${o.discount.pct}% off (list NZD ${Number(o.price.list_nzd).toLocaleString('en-NZ')}).` : ''}

${deliveryLine(o)}

We paint it to this size and these colours. Allow ${LEAD_WEEKS} weeks. We'll send a photograph before it ships.

The painting as you chose it is attached. Questions: reply to this email.

Ryan
MintFace`,
    attachments: await pngFor(o),
  });
}

async function emailArtistPaid(o) {
  await send({
    to: ARTIST(),
    subject: `//Strips ${o.id} ... commissioned (${o.method})`,
    text: `${o.id} is paid.

${specLine(o.spec)}
Colours: ${o.spec.palette_id} (${o.spec.colours.map((c) => c.hex).join(' ')})
Paid: ${paidLine(o)} by ${o.method}${o.payment_ref ? `\nRef: ${o.payment_ref}` : ''}${o.priced_as ? `\nPriced as ${o.priced_as.length_cm} × ${o.priced_as.width_cm} cm` : ''}${o.discount ? `
Rate: ${rateLine(o)}, applied ${o.discount.by === 'studio' ? 'by the studio' : 'with the buyer\'s code'}
Building: ${o.discount.building || '-'}` : ''}

Name: ${o.name || '-'}
Email: ${o.email || '-'}
${deliveryLine(o)}
X: ${o.mention && o.x_handle ? `@${o.x_handle} (mention)` : 'no mention'}

${SITE()}/mintwork/commissions/${o.id}`,
    attachments: [...(await pngFor(o)), { filename: `${o.id}-strips.json`, content: Buffer.from(JSON.stringify({ id: o.id, spec: o.spec, strips: o.strip_data }, null, 1)) }],
  });
}

/** One nudge, an hour after ETH was chosen and nothing has arrived. */
export async function nudgeEth(o) {
  if (!o.email || !o.eth || o.eth.nudged_at || o.status !== 'pending_payment') return false;
  if (now() - Date.parse(o.eth.chosen_at) < HOUR) return false;
  if (BigInt(o.eth.received_wei || '0') > 0n || o.eth.pending_tx) return false;
  o.eth.nudged_at = iso();
  await save(o, 'ETH nudge sent');
  await send({
    to: o.email,
    subject: `//Strips ${o.id} ... waiting for ETH`,
    text: `Your //Strips is waiting for its ETH.

Send exactly ${o.price.eth} ETH (at ${STRIP_ETH_NZD.toLocaleString('en-NZ')} NZD per ETH)
to ${PAY_TO_ENS} ${PAY_TO}

The quote holds until ${new Date(o.expires_at).toUTCString()}.
${SITE()}/commission/${o.id}

Ryan
MintFace`,
  }).catch((e) => console.error('commission nudge', o.id, e.message));
  return true;
}

/* --------------------------------------------------------------- console */

/* The index, then every order on it in one MGET: one command for the lot
   rather than one per order. */
async function readIndex(limit = 200) {
  const ids = (await one('LRANGE', K.ids, '0', String(limit - 1))) || [];
  if (!ids.length) return { ids, orders: [] };
  const raw = (await one('MGET', ...ids.map(K.order))) || [];
  return { ids, orders: raw.filter(Boolean).map((r) => JSON.parse(r)) };
}

const lapsed = (o, t = now()) => o.status === 'pending_payment' && Date.parse(o.expires_at) < t;

export async function listOrders({ status = null, limit = 200 } = {}) {
  const { orders } = await readIndex(limit);
  return orders
    .map((o) => (lapsed(o) ? { ...o, status: 'expired' } : o))
    .filter((o) => !status || o.status === status);
}

/* ------------------------------------------------------------- the gate */

/** How many orders are waiting on payment: the cron's one read on a quiet run. */
export const pendingCount = async () => Number(await one('SCARD', K.pending)) || 0;

/**
 * The orders still waiting on payment, read off the index in one MGET, and the
 * gate put right from what the records actually say. A quote that lapsed with
 * nobody opening it leaves the gate here, without its record being rewritten
 * (that still happens where it always has, the next time it is opened). An id
 * the index doesn't reach yet, made since the read, is left where it is.
 *
 * `seen` is what the gate said this run; where the count already agrees the
 * set isn't read again. Null always settles it.
 */
export async function pendingOrders({ seen = null } = {}) {
  const { ids, orders } = await readIndex();
  const t = now();
  const live = orders.filter((o) => o.status === 'pending_payment' && !lapsed(o, t));
  const dropped = [];
  if (seen == null || seen !== live.length) {
    const on = new Set((await one('SMEMBERS', K.pending)) || []);
    const known = new Set(ids), waiting = new Set(live.map((o) => o.id));
    for (const id of on) if (known.has(id) && !waiting.has(id)) dropped.push(id);
    const add = [...waiting].filter((id) => !on.has(id));
    const fix = [];
    if (dropped.length) fix.push(['SREM', K.pending, ...dropped]);
    if (add.length) fix.push(['SADD', K.pending, ...add]);
    if (fix.length) await pipe(fix);
  }
  return { live, dropped };
}

/**
 * Hand-over: a new buyer key for a waiting order, for a buyer who can't open
 * it in the browser that made it (or an order made in the studio). The old
 * key stops working. The new one is handed back once, to the console, and only
 * its hash is kept: never the key, in the record, the history or a log. Letters
 * and digits only, so a link pasted into a message survives whole.
 */
export async function handOver(id, { note = null } = {}) {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (o.status !== 'pending_payment') return { error: `this order is ${o.status.replace('_', ' ')}; a pay link only opens a waiting order`, status: 409 };
  const key = crypto.randomBytes(16).toString('hex');
  o.key_hash = sha(key);
  const why = String(note || '').trim().slice(0, 2000) || null;
  await save(o, 'new pay link made by the studio (the old link no longer opens it)', why);
  return { order: o, key };
}

/** The studio's hand on an order: a status, a note, tracking, a photograph. */
export async function studioUpdate(id, { status, note, tracking, photo } = {}, by = 'studio') {
  const o = await getOrder(id);
  if (!o) return { error: 'no such order', status: 404 };
  if (status && !STATUSES.includes(status)) return { error: 'no such status', status: 400 };
  const was = o.status;
  if (note) o.notes.push({ at: iso(), note: String(note).slice(0, 2000), by });
  if (tracking) o.tracking = String(tracking).slice(0, 300);
  if (photo) o.photos.push({ at: iso(), key: photo });
  if (status && status !== was) o.status = status;
  await save(o, status && status !== was ? `${was} → ${status}` : 'studio note', note || tracking || photo || null);
  if (status === 'painted' && was !== 'painted' && o.email && o.photos.length) {
    const last = o.photos[o.photos.length - 1];
    await send({
      to: o.email,
      subject: `//Strips ${o.id} ... painted`,
      text: `It is painted. Here it is.\n\n${ASSETS}/${last.key}\n\n${o.spec.delivery === 'shipped' ? 'It ships next, boxed. We will send the tracking.' : o.spec.delivery === 'installed' ? 'Sign Central installs it next. Reply to arrange a time.' : 'Ready to collect from The Line, Hastings. Reply to arrange a time.'}\n\nRyan\nMintFace`,
    }).catch((e) => console.error('commission painted email', id, e.message));
  }
  if (status === 'shipped' && was !== 'shipped' && o.email) {
    await send({
      to: o.email,
      subject: `//Strips ${o.id} ... shipped`,
      text: `It is on its way.${o.tracking ? `\n\nTracking: ${o.tracking}` : ''}\n\nRyan\nMintFace`,
    }).catch((e) => console.error('commission shipped email', id, e.message));
  }
  return { order: o };
}
