import { ImageResponse } from '@vercel/og';
import { readFileSync } from 'node:fs';
import { nzdToUsd } from './_lib/fx.js';
import { loadRegister } from './_lib/register.js';
import { storeConfigured, pipe } from './_lib/kv.js';
import { heroOf } from '../strip-plate.js';
import snSource from '../data/source/southernnode.json' with { type: 'json' };

/* Link previews as exhibition posters.
 *
 * One card, generated per request from the catalogue, so a work that sold on
 * Tuesday stops advertising Monday's price the moment the cache turns over.
 * Nothing is pre-rendered: a batch is stale the day after it is made.
 *
 * The site's own fonts are variable woff2, which Satori cannot read at all. It
 * takes static ttf buffers and nothing else, so the two weights the card uses
 * are checked in beside this file and handed over explicitly.
 */

const ORIGIN = process.env.SITE_ORIGIN || 'https://mintface.art';
const ASSETS = 'https://assets.mintface.art';
/* Day, always, whatever the reader's machine or the site's own night switch
   says. A shared link is the brand arriving somewhere it was not invited, and
   it should look the same in everybody's timeline ... so these are the day
   values written out rather than tokens read from anywhere. */
const PAPER = '#faf9f6';
const INK = '#14120f';
const MUTED = '#6e6a62';
const FAINT = '#a9a49a';
const RULE = '#e6e2da';
const GREEN = '#3f7d54';

/* new URL against import.meta.url is the form Vercel's bundler traces, so the
   ttf files are actually shipped with the function. A path built from cwd is
   invisible to it and the fonts simply would not be there. */
const font = (f) => readFileSync(new URL(`./_fonts/${f}`, import.meta.url));
let FONTS = null;
const fonts = () => (FONTS || (FONTS = [
  { name: 'Geist', data: font('Geist-Regular.ttf'), weight: 400, style: 'normal' },
  { name: 'Geist', data: font('Geist-Medium.ttf'), weight: 500, style: 'normal' },
  { name: 'Geist Mono', data: font('GeistMono-Regular.ttf'), weight: 400, style: 'normal' },
]));

const get = async (p) => {
  const r = await fetch(`${ORIGIN}/${p}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
  return r.json();
};
/* An OG card is the register speaking to somebody who has not arrived yet, so
   it says the same name the register says. Held for the life of one invocation
   ... a card draws one name and there is nothing to gain by asking twice. */
let REGISTER;
const register = async () => {
  if (REGISTER !== undefined) return REGISTER;
  REGISTER = await loadRegister((_o, p) => get(p), ORIGIN, storeConfigured() ? pipe : null).catch(() => null);
  return REGISTER;
};
/** What to call a wallet on a card, or nothing where there is nothing to say. */
const nameOf = async (address, fallback = null) => {
  if (!address) return fallback;
  const reg = await register();
  if (!reg) return fallback;
  const who = reg.who(address);
  return who.private ? 'A PRIVATE COLLECTOR' : (who.name || fallback);
};

const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const upper = (s) => String(s || '').toUpperCase();

/* Satori draws png and jpeg. It cannot decode webp, which is what the site's
   display copies are, and it chokes on the masters ... one Geodetic Moment
   jpeg is 11.5 MB. Both problems have the same answer, and the site already
   owns it: the same resizer the work pages use for scrapers, asked for a jpeg
   at card width. One image service, not a second one.

   The display copy goes in first because it is already the right size, so the
   resizer has the least to do. */
const THUMB = 'https://images.weserv.nl/?url={url}&w=760&output=jpg&q=82';
const sized = (url) => {
  if (!url || url.startsWith('data:')) return null;
  return THUMB.replace('{url}', encodeURIComponent(url.replace(/^https?:\/\//, '')));
};
const imageOf = (w) => {
  if (!w) return null;
  const a = w.assets || {};
  const d = w.digital || {};
  const abs = (u) => (typeof u === 'string' && u.startsWith('/') ? `${ORIGIN}${u}` : u);
  const first = [
    a.display ? `${ASSETS}/${a.display}` : null,
    a.image ? `${ASSETS}/${a.image}` : null,
    abs(d.image || w.image || null),
  ].find(Boolean);
  return sized(first);
};

/* A face (PFP.md): the collector's hexagon, 160 across, the same pointy-top
   shape the pages draw. Satori reads no webp, so the kept picture comes
   through the resizer as a jpeg; it is ours in R2 either way, never OpenSea's
   or X's. Somebody with no picture is their longest-held work, faintly. */
const HEX = 'polygon(50% 0%, 93.3% 25%, 93.3% 75%, 50% 100%, 6.7% 75%, 6.7% 25%)';
const faceSrc = (url) => `https://images.weserv.nl/?url=${encodeURIComponent(url.replace(/^https?:\/\//, ''))}&w=320&h=320&fit=cover&output=jpg&q=85`;
function Face({ src, faint }) {
  return { type: 'div', props: {
    style: { width: '160px', height: '160px', display: 'flex', flexShrink: 0, marginRight: '30px' },
    children: { type: 'img', props: { src, width: 160, height: 160,
      style: { width: '160px', height: '160px', objectFit: 'cover', clipPath: HEX, opacity: faint ? 0.35 : 1 } } },
  } };
}

/* ---------- the card ---------- */
function Card({ image, title, lines, dot, tall, face }) {
  return {
    type: 'div',
    props: {
      style: { width: '1200px', height: '630px', display: 'flex', background: PAPER, fontFamily: 'Geist' },
      children: [
        // the work, letterboxed. Never cropped, never stretched: an artwork is
        // not a texture, and a strip painting is the whole point of the strip.
        { type: 'div', props: {
          style: { width: '630px', height: '630px', display: 'flex', alignItems: 'center',
            justifyContent: 'center', background: PAPER, padding: '46px' },
          children: image
            ? { type: 'img', props: { src: image, style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } } }
            : { type: 'div', props: { style: { width: '100%', height: '100%', border: `1px solid ${RULE}` } } },
        } },
        { type: 'div', props: { style: { width: '1px', height: '630px', background: RULE, display: 'flex' } } },
        { type: 'div', props: {
          style: { flex: '1', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '64px 58px 46px' },
          children: [
            { type: 'div', props: { style: { display: 'flex', alignItems: 'center' }, children: [
            face ? Face(face) : null,
            { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', flex: '1' }, children: [
              { type: 'div', props: { style: {
                fontSize: face ? (tall ? '34px' : '44px') : (tall ? '46px' : '58px'), lineHeight: 1.03, letterSpacing: '-0.03em',
                color: INK, fontWeight: 400, display: 'flex' }, children: title } },
              { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', marginTop: '30px' },
                children: lines.filter(Boolean).map((l, i) => ({
                  type: 'div', props: {
                    key: String(i),
                    style: { fontFamily: 'Geist Mono', fontSize: face ? '16px' : '19px', letterSpacing: face ? '0.1em' : '0.13em',
                      color: i === 0 ? MUTED : INK, marginTop: i ? '14px' : '0', display: 'flex', alignItems: 'center' },
                    children: l,
                  },
                })) } },
              dot ? { type: 'div', props: {
                style: { display: 'flex', alignItems: 'center', marginTop: '18px' },
                children: [
                  { type: 'div', props: { style: { width: '11px', height: '11px', borderRadius: '11px', background: GREEN, marginRight: '12px', display: 'flex' } } },
                  { type: 'div', props: { style: { fontFamily: 'Geist Mono', fontSize: '19px', letterSpacing: '0.13em', color: INK, display: 'flex' }, children: dot } },
                ],
              } } : null,
            ].filter(Boolean) } },
            ].filter(Boolean) } },
            { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }, children: [
              { type: 'div', props: { style: { fontSize: '25px', letterSpacing: '-0.02em', color: INK, display: 'flex' }, children: 'MintFace' } },
              { type: 'div', props: { style: { fontFamily: 'Geist Mono', fontSize: '14px', letterSpacing: '0.13em', color: FAINT, marginTop: '9px', display: 'flex' }, children: '39.64°S 176.85°E' } },
            ] } },
          ],
        } },
      ],
    },
  };
}

/* ---------- what each kind of page says ---------- */
async function workCard(id) {
  const idx = await get('data/index.json');
  const slug = idx.work_index && idx.work_index[id];
  if (!slug) return null;
  const col = await get(`data/c/${slug}.json`);
  const work = (col.works || []).find((w) => w.id === id)
    || (col.children || []).flatMap((c) => c.works || []).find((w) => w.id === id);
  if (!work) return null;
  const meta = (idx.collections || []).find((c) => c.slug === slug) || {};

  const second = [upper(meta.title || col.title || slug), work.year || meta.year].filter(Boolean).join(' · ');
  let third = null;
  let dot = null;

  if (work.status === 'available') {
    const nzd = (work.pricing_nzd || {}).digital;
    const listings = await get('data/listings.json').catch(() => ({ works: {} }));
    const l = (listings.works || {})[id];
    const bits = [];
    if (typeof nzd === 'number' && nzd > 0) {
      try { bits.push('US' + money(nzd * (await nzdToUsd()))); } catch (e) { /* no rate, no figure */ }
    }
    if (l && l.price_eth > 0) bits.push(`${l.price_eth} ETH`);
    third = bits.join('  ·  ') || null;
    dot = 'AVAILABLE';
  } else if (work.status === 'acquired') {
    const c = work.collector || {};
    const fallback = c.display_name || c.ens || (c.address ? c.address.slice(0, 6) + '…' + c.address.slice(-4) : null);
    const who = await nameOf(c.address, fallback);
    third = who ? `COLLECTED BY ${upper(who)}` : 'COLLECTED';
  } else if (work.status === 'vaulted') {
    third = 'VAULTED · MINTESTATE.ETH';
  } else if (work.status === 'reserved') {
    third = 'RESERVED';
  } else if (work.status === 'sold_out') {
    third = 'SOLD OUT';
  }

  const title = work.title || id;
  return { image: imageOf(work), title, lines: [second, third], dot, tall: title.length > 26 };
}

async function collectionCard(slug) {
  const idx = await get('data/index.json');
  const meta = (idx.collections || []).find((c) => c.slug === slug);
  if (!meta) return null;
  const n = meta.counts || {};
  const avail = n.available || 0;
  const second = [meta.year, upper(meta.genre || meta.medium || ''), n.works ? `${n.works} WORKS` : null]
    .filter(Boolean).join(' · ');
  // a feature says what it is rather than counting itself
  const isFeature = meta.group === 'feature';
  const third = isFeature ? upper(meta.card_statement || meta.statement || '').slice(0, 64)
    : (meta.sold_out ? 'MINT SOLD OUT' : null);
  /* Strip Paintings leads with the street (STRIP-PAGE): its page's hero, the
     first After photograph there is, rather than a catalog cover. */
  let image = meta.cover ? imageOf(meta.cover) : null;
  if (slug === 'strip-paintings') {
    try {
      const hero = heroOf((await get('api/strip-sites')).sites || []);
      if (hero) image = sized(`${ASSETS}/${hero.key}`);
    } catch (e) { /* the cover stands */ }
  }
  return {
    image,
    title: meta.title || slug,
    lines: [second, third],
    dot: !isFeature && !meta.sold_out && avail > 0 ? `${avail} AVAILABLE` : null,
    tall: (meta.title || '').length > 26,
  };
}

async function collectorCard(slug) {
  const page = await get(`data/collectors/${encodeURIComponent(slug)}.json`).catch(() => null);
  if (!page || page.private) return null;
  const name = await nameOf(page.address,
    page.display_name || page.ens || (page.address.slice(0, 6) + '…' + page.address.slice(-4)));
  // their highest-earning holding stands for them
  const top = (page.works || []).slice().sort((a, b) => (b.tao || 0) - (a.tao || 0))[0];
  /* A collector's work rows carry one image key, and it is the webp display
     copy Satori cannot read. The real record has the jpeg beside it, so the
     work is fetched rather than guessed at from the key. */
  let image = null;
  if (top) {
    try {
      const idx = await get('data/index.json');
      const slug = idx.work_index && idx.work_index[top.id];
      if (slug) {
        const col = await get(`data/c/${slug}.json`);
        const w = (col.works || []).find((x) => x.id === top.id)
          || (col.children || []).flatMap((c) => c.works || []).find((x) => x.id === top.id);
        if (w) image = imageOf(w);
      }
    } catch (e) { /* the card stands without it */ }
  }
  /* Their face: the kept picture, or the work they have held longest. */
  let face = null;
  try {
    const [raw] = storeConfigured() ? await pipe([['GET', `pfp:${String(page.address).toLowerCase()}`]]) : [null];
    const rec = raw ? JSON.parse(raw) : null;
    if (rec && rec.url && rec.source !== 'none') face = { src: faceSrc(rec.url), faint: false };
  } catch (e) { /* the card stands without it */ }
  if (!face) {
    const kept = (page.works || []).filter((w) => w.acquired && w.image)
      .sort((a, b) => String(a.acquired).localeCompare(String(b.acquired)))[0];
    const u = kept && (/^[a-z][a-z0-9+.-]*:/i.test(kept.image) ? kept.image : `${ASSETS}/${kept.image}`);
    if (u && !u.startsWith('data:')) face = { src: faceSrc(u), faint: true };
  }
  return {
    image,
    face,
    title: name,
    lines: [
      `${page.counts.works} WORKS · TAO ${(page.tao || 0).toLocaleString('en-NZ')}`,
      page.tao_rank ? `RANK ${page.tao_rank.toLocaleString('en-NZ')}` : null,
    ],
    dot: null,
    tall: name.length > 22,
  };
}

async function pageCard(key) {
  const conf = await get('data/source/og-pages.json').catch(() => null);
  const p = conf && conf.pages && conf.pages[key];
  if (!p) return null;
  let image = null;
  if (p.work) {
    const idx = await get('data/index.json');
    const slug = idx.work_index && idx.work_index[p.work];
    if (slug) {
      const col = await get(`data/c/${slug}.json`);
      const w = (col.works || []).find((x) => x.id === p.work);
      if (w) image = imageOf(w);
    }
  }
  return { image, title: p.title, lines: [upper(p.line || ''), p.sub ? upper(p.sub) : null], dot: null, tall: (p.title || '').length > 24 };
}


/* ---------------------------------------------------------- the wire card
 *
 * 1200x675 rather than 1200x630: X crops a 1.91:1 card and does not crop 16:9,
 * and a swatch with its edge shaved off is a lie about the colour.
 *
 * The swatches are the picture. Locked hexes render flat and exact ... no
 * gradient, no shadow, no rounding ... because this image is the closest most
 * people will come to seeing the paint, and a rendered colour that flatters
 * itself is the one thing a palette card must never do.
 */
const div = (style, children) => ({ type: 'div', props: { style: { display: 'flex', ...style }, children } });

function WireCard(c) {
  const slots = c.slots || [];
  const big = c.hex || null;
  /* The backer's face, beside the caption that names them. */
  const caption = div({ fontSize: c.caption && c.caption.length > 46 ? '46px' : '58px', color: INK,
    letterSpacing: '-0.02em', lineHeight: 1.12, maxWidth: c.face ? '850px' : '1000px' }, [c.caption || '']);
  return div({ width: '1200px', height: '675px', background: PAPER, fontFamily: 'Geist',
    flexDirection: 'column', padding: '54px 56px', justifyContent: 'space-between' }, [
    div({ flexDirection: 'column', flexShrink: 0 }, [
      div({ fontSize: '19px', letterSpacing: '0.16em', color: MUTED, fontFamily: 'GeistMono',
        textTransform: 'uppercase' }, [c.eyebrow || 'MINTFACE']),
      div({ marginTop: '16px', alignItems: 'center' }, [
        c.face ? div({ width: '120px', height: '120px', flexShrink: 0, marginRight: '28px' }, [
          { type: 'img', props: { src: faceSrc(c.face), width: 120, height: 120,
            style: { width: '120px', height: '120px', objectFit: 'cover', clipPath: HEX } } },
        ]) : null,
        caption,
      ].filter(Boolean)),
    ]),
    /* The colour itself, as large as the card allows. */
    big ? div({ alignItems: 'flex-end', marginTop: '18px', marginBottom: '26px', flexGrow: 1 }, [
      div({ width: '300px', height: '300px', background: big, border: `1px solid rgba(0,0,0,0.12)` }, []),
      div({ flexDirection: 'column', marginLeft: '30px', paddingBottom: '6px' }, [
        div({ fontSize: '34px', color: INK, fontFamily: 'GeistMono', letterSpacing: '0.02em' }, [big]),
        c.name ? div({ fontSize: '22px', color: MUTED, marginTop: '10px', fontFamily: 'GeistMono',
          textTransform: 'uppercase', letterSpacing: '0.1em' }, [c.name]) : null,
        c.figure ? div({ fontSize: '22px', color: INK, marginTop: '14px', fontFamily: 'GeistMono',
          letterSpacing: '0.06em' }, [c.figure]) : null,
      ].filter(Boolean)),
    ]) : null,
    div({ flexDirection: 'column' }, [
      /* The twelve, in order, so a reader who has never seen this before can
         tell at a glance how far along it is. An empty slot is a hairline
         rather than a grey box: nothing has been decided there yet. */
      /* Where there is no hero swatch the row IS the picture, so it takes the
         height the swatch would have had rather than leaving a hole above it. */
      slots.length ? div({ marginBottom: '20px' }, slots.map((v) => div({
        width: `${Math.floor(1088 / slots.length) - 2}px`, height: big ? '54px' : '210px', marginRight: '2px',
        background: v.hex || 'transparent',
        border: v.hex ? '1px solid rgba(0,0,0,0.12)' : `1px solid ${RULE}`,
        borderBottom: v.open ? `6px solid ${INK}` : (v.hex ? '1px solid rgba(0,0,0,0.12)' : `1px solid ${RULE}`),
        alignItems: 'flex-end', justifyContent: 'center', paddingBottom: '10px',
      }, v.open && !big ? [div({ fontSize: '15px', color: INK, fontFamily: 'GeistMono',
        letterSpacing: '0.12em' }, ['OPEN'])] : []))) : null,
      div({ justifyContent: 'space-between', alignItems: 'center' }, [
        div({ fontSize: '17px', color: MUTED, fontFamily: 'GeistMono', letterSpacing: '0.14em',
          textTransform: 'uppercase' }, [c.foot || 'MINTFACE.ART']),
        div({ fontSize: '17px', color: MUTED, fontFamily: 'GeistMono', letterSpacing: '0.14em' },
          ['39.64\u00b0S 176.85\u00b0E']),
      ]),
    ].filter(Boolean)),
  ].filter(Boolean));
}

/* ---------------------------------------------------------- The Southern Node
 *
 * /southernnode's own cards, in the page's look rather than the catalogue's
 * day card: the dark room, the strip, Fascia numerals, each card's colour.
 * ?southernnode=page for the page, ?southernnode={serial} for one card.
 *
 * The stills live on 6529's image host, which turns away anything that does
 * not look like a browser (a 403 to curl and to headless Chrome alike), so
 * they are fetched here with a browser's user agent and handed to Satori as
 * data rather than as a URL it would fetch, and be refused, itself.
 */
const SN = { room: '#09090A', well: '#070708', line: '#1F2023', bone: '#EAE3D3', paper: '#F3EFE4', mute: '#A39E90', grey: '#8D887A', gold: '#E7B62F', red: '#D42A1F' };
const SN_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SN_HOST = 'd3lqz0a4bldqgf.cloudfront.net';
let SN_FONTS = null;
const snFonts = () => (SN_FONTS || (SN_FONTS = [...fonts(), { name: 'Fascia', data: font('MintFaceFascia-Solid.ttf'), weight: 400, style: 'normal' }]));
/* STATE's strip: the left half, four units of red, the left half mirrored. */
const SN_C = { B: '#EAE3D3', G: '#93C4B8', K: '#E7B62F', O: '#B8742C', H: '#4F6B3B', P: '#D98C9E', S: '#56616E', T: '#1D6A73', N: '#1C2740', U: '#2B3A8C', Q: '#C21E62', C: '#2C2E31', R: '#D42A1F' };
const SN_LEFT = 'B12 G6 K24 B6 K12 O6 H12 P6 S12 T24 G6 N12 T6 U12 Q6 N6 U12 N6 S6 N12 C24'.split(' ');
const SN_BANDS = [...SN_LEFT, 'R4', ...SN_LEFT.slice().reverse()];
const snStrip = (h) => div({ width: '100%', height: `${h}px`, borderRadius: '6px', overflow: 'hidden', border: '2px solid #08080A' },
  SN_BANDS.map((b, i) => div({ flexGrow: Number(b.slice(1)), flexBasis: 0, height: '100%', background: SN_C[b[0]] }, null)));

function snSizes(u) {
  try {
    const x = new URL(u);
    if (x.host !== SN_HOST || !/\.(jpe?g|png)$/i.test(x.pathname)) return [u];
    const i = x.pathname.lastIndexOf('/');
    return ['AUTOx800', 'AUTOx600', 'AUTOx1080'].map((z) => `https://${SN_HOST}${x.pathname.slice(0, i + 1)}${z}${x.pathname.slice(i)}`).concat(u);
  } catch { return []; }
}
async function snImage(u) {
  for (const src of u ? snSizes(u) : []) {
    try {
      const r = await fetch(src, { headers: { 'user-agent': SN_UA, accept: 'image/png,image/jpeg,image/*;q=0.8' }, signal: AbortSignal.timeout(7000) });
      const type = (r.headers.get('content-type') || '').split(';')[0].trim();
      if (!r.ok || !/^image\/(png|jpe?g)$/.test(type)) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 4.5e6) continue;
      return `data:${type};base64,${buf.toString('base64')}`;
    } catch { /* the next size */ }
  }
  return null;
}
const snNum = (n) => (n == null ? '...' : Number(n).toLocaleString('en-US'));
const snClose = (unix) => new Date(unix * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' UTC';
function snFoot(w, narrow) {
  const open = w && w.voting_open && w.closes_unix && Date.now() / 1000 < w.closes_unix;
  return div({ flexDirection: 'column', width: '100%' }, [
    snStrip(22),
    div({ flexDirection: narrow ? 'column' : 'row', justifyContent: 'space-between', gap: narrow ? '8px' : '0', marginTop: '16px',
      fontFamily: 'Geist Mono', fontSize: narrow ? '15px' : '17px', letterSpacing: '0.14em', color: SN.mute }, [
      div({}, open ? `VOTE ON 6529 BEFORE ${snClose(w.closes_unix).toUpperCase()}` : 'THE MEMES MAIN STAGE'),
      div({ color: SN.bone }, 'MINTFACE.ART/SOUTHERNNODE'),
    ]),
  ]);
}
const snTitle = (text, size, shadow) => div({ fontFamily: 'Fascia', fontSize: `${size}px`, lineHeight: 1, color: SN.bone, textTransform: 'uppercase',
  textShadow: `${Math.round(size * 0.07)}px ${Math.round(size * 0.07)}px 0 ${shadow}` }, text);

/* /southernnode/review's card: the challenge and what it pays. Drawn from the
   source file alone, so it needs no reading from 6529 and works on a preview. */
function southernNodeReviewCard() {
  const r = snSource.review;
  const n = r.order.length;
  return div({ width: '1200px', height: '630px', flexDirection: 'column', justifyContent: 'space-between', padding: '54px 60px 40px',
    backgroundImage: 'linear-gradient(180deg, #1D1E21 0%, #09090A 75%)', fontFamily: 'Geist', color: SN.bone }, [
    div({ flexDirection: 'column' }, [
      div({ fontFamily: 'Geist Mono', fontSize: '17px', letterSpacing: '0.14em', color: SN.gold }, `SOUTHERN NODE FOUNDRY · ${r.hashtag.toUpperCase()}`),
      div({ marginTop: '16px' }, snTitle('Software Review Challenge', 72, SN.red)),
    ]),
    div({ alignItems: 'flex-end', gap: '34px' }, [
      div({ fontFamily: 'Fascia', fontSize: '150px', lineHeight: 0.9, color: SN.gold, textShadow: '8px 8px 0 #17181A' }, `+${Number(r.rep).toLocaleString('en-US')}`),
      div({ flexDirection: 'column', paddingBottom: '14px' }, [
        div({ fontFamily: 'Fascia', fontSize: '56px', lineHeight: 1, color: SN.bone }, 'REP'),
        div({ marginTop: '12px', fontSize: '24px', color: '#C2BDB0' }, `per software, from @${snSource.rater}`),
      ]),
    ]),
    div({ flexDirection: 'column', width: '100%' }, [
      snStrip(22),
      div({ justifyContent: 'space-between', marginTop: '16px', fontFamily: 'Geist Mono', fontSize: '17px', letterSpacing: '0.14em', color: SN.mute }, [
        div({}, `${n} SOFTWARE · 3 TASKS EACH · ONE SCREEN RECORDING`),
        div({ color: SN.bone }, 'MINTFACE.ART/SOUTHERNNODE/REVIEW'),
      ]),
    ]),
  ]);
}

async function southernNodeCard(which) {
  if (which === 'review') return southernNodeReviewCard();
  const d = await get('api/southernnode');
  const cards = (d && d.cards) || [];
  if (which === 'page') {
    const live = cards.filter((c) => c.status === 'ACTIVE');
    const top = live.slice(0, 5);
    const imgs = await Promise.all(top.map((c) => snImage(c.still)));
    return div({ width: '1200px', height: '630px', flexDirection: 'column', justifyContent: 'space-between', padding: '54px 60px 40px',
      backgroundImage: 'linear-gradient(180deg, #1D1E21 0%, #09090A 75%)', fontFamily: 'Geist', color: SN.bone }, [
      div({ justifyContent: 'space-between', alignItems: 'flex-start' }, [
        div({ flexDirection: 'column' }, [
          div({ fontFamily: 'Geist Mono', fontSize: '17px', letterSpacing: '0.14em', color: SN.gold }, 'SOUTHERN NODE FOUNDRY'),
          div({ marginTop: '14px' }, snTitle('The Southern Node', 74, SN.red)),
          div({ marginTop: '16px', fontSize: '24px', color: '#C2BDB0' }, `${live.length} cards on The Memes Main Stage, from one node in Hawke's Bay.`),
        ]),
      ]),
      div({ gap: '18px' }, top.map((c, i) => div({ width: '196px', height: '200px', background: SN.well, border: `1px solid ${SN.line}`, borderTop: `4px solid ${c.accent || SN.gold}`,
        borderRadius: '10px', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' }, [
        imgs[i] ? { type: 'img', props: { src: imgs[i], style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } } } : div({}, null),
        div({ position: 'absolute', left: '10px', bottom: '8px', fontFamily: 'Fascia', fontSize: '30px', color: c.accent || SN.gold, textShadow: '2px 2px 0 #000' }, String(c.rank ?? '')),
      ]))),
      snFoot(d.wave),
    ]);
  }
  const c = cards.find((x) => String(x.serial) === String(which));
  if (!c) return null;
  const image = await snImage(c.still);
  const acc = c.accent || SN.gold;
  const name = String(c.name || c.title || '');
  return div({ width: '1200px', height: '630px', backgroundImage: 'linear-gradient(180deg, #1D1E21 0%, #09090A 75%)', fontFamily: 'Geist', color: SN.bone }, [
    div({ width: '500px', height: '630px', background: SN.well, alignItems: 'center', justifyContent: 'center', padding: '36px', borderRight: `4px solid ${acc}` },
      image ? { type: 'img', props: { src: image, style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } } } : div({}, null)),
    div({ flex: '1', flexDirection: 'column', justifyContent: 'space-between', padding: '50px 52px 40px' }, [
      div({ flexDirection: 'column' }, [
        div({ fontFamily: 'Geist Mono', fontSize: '16px', letterSpacing: '0.14em', color: SN.gold }, 'THE SOUTHERN NODE · FOUNDRY'),
        div({ marginTop: '18px' }, snTitle(name, name.length > 12 ? 52 : 68, acc)),
        div({ marginTop: '16px', fontFamily: 'Geist Mono', fontSize: '18px', letterSpacing: '0.12em', color: SN.mute },
          `@${String(c.handle || '').toUpperCase()}${c.meme_name ? ' · ' + String(c.meme_name).toUpperCase() : ''}`),
      ]),
      div({ alignItems: 'flex-end', gap: '42px' }, [
        div({ flexDirection: 'column' }, [
          div({ fontFamily: 'Geist Mono', fontSize: '15px', letterSpacing: '0.14em', color: SN.grey }, 'RANK'),
          div({ fontFamily: 'Fascia', fontSize: '96px', lineHeight: 1, color: acc, marginTop: '6px' }, String(c.rank ?? '...')),
        ]),
        div({ flexDirection: 'column' }, [
          div({ fontFamily: 'Geist Mono', fontSize: '15px', letterSpacing: '0.14em', color: SN.grey }, 'TDH'),
          div({ fontFamily: 'Fascia', fontSize: '44px', lineHeight: 1, color: SN.paper, marginTop: '8px' }, snNum(c.rating)),
        ]),
        div({ flexDirection: 'column' }, [
          div({ fontFamily: 'Geist Mono', fontSize: '15px', letterSpacing: '0.14em', color: SN.grey }, 'VOTERS'),
          div({ fontFamily: 'Fascia', fontSize: '44px', lineHeight: 1, color: SN.paper, marginTop: '8px' }, snNum(c.voters)),
        ]),
      ]),
      snFoot(d.wave, true),
    ]),
  ]);
}

export async function GET(request) {
  const url = new URL(request.url);
  const q = (k) => url.searchParams.get(k);
  /* The wire's own card, on its own geometry. It answers from the query alone
     ... the worker has already worked out what it wants drawn ... so rendering
     one costs no reads and a queue draining fast cannot stampede the register. */
  if (q('wire')) {
    /* NOT filtered. An empty slot is the whole point of the row ... it is how
       a reader sees there are nine still to come ... and dropping the blanks
       turned twelve pottles into three. */
    const raw = String(q('slots') || '');
    const slots = raw ? raw.split(',').map((t) => {
      const [hex, state] = t.split(':');
      return { hex: /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex : null, open: state === 'o' };
    }) : [];
    return new ImageResponse(WireCard({
      eyebrow: q('eyebrow'), caption: q('caption'), hex: /^#[0-9A-Fa-f]{6}$/.test(q('hex') || '') ? q('hex') : null,
      name: q('name'), figure: q('figure'), foot: q('foot'), slots,
      /* Only a face we keep: the query is public, and a card is not a way to
         draw anybody's picture from anywhere. */
      face: /^https:\/\/assets\.mintface\.art\/pfp\/0x[0-9a-f]{40}\/[0-9a-f]+\.webp$/.test(q('face') || '') ? q('face') : null,
    }), {
      width: 1200,
      height: 675,
      fonts: fonts(),
      headers: { 'cache-control': 'public, max-age=86400, s-maxage=86400' },
    });
  }

  if (q('southernnode')) {
    let tree = null;
    try { tree = await southernNodeCard(q('southernnode')); } catch (e) { console.error('og southernnode:', String(e && e.stack || e)); }
    if (tree) return new ImageResponse(tree, {
      width: 1200,
      height: 630,
      fonts: snFonts(),
      /* ranks move, so a quarter of an hour; a stale card still beats none */
      headers: { 'cache-control': 'public, max-age=900, s-maxage=900, stale-while-revalidate=86400' },
    });
  }

  let card = null;
  try {
    if (q('work')) card = await workCard(q('work'));
    else if (q('collection')) card = await collectionCard(q('collection'));
    else if (q('collector')) card = await collectorCard(q('collector'));
    else if (q('page')) card = await pageCard(q('page'));
  } catch (e) {
    // a card that quietly falls back looks identical to one that had nothing
    // to say, so the reason goes to the log either way
    console.error('og:', url.search, String(e && e.stack || e));
    card = null;
  }

  // anything unknown, private, or broken still gets a card rather than a hole
  if (!card) card = { image: null, title: 'MintFace', lines: ['PAINTINGS AND THEIR TOKENS', 'MINTFACE.ART'], dot: null, tall: false };

  return new ImageResponse(Card(card), {
    width: 1200,
    height: 630,
    fonts: fonts(),
    headers: {
      // an hour is short enough that a sale shows up the same day and long
      // enough that a shared link is not re-rendered for every reader
      'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
