import { useRequestOrigin } from './_lib/data.js';
import source from '../data/source/southernnode.json' with { type: 'json' };

const REVIEW = source.review;

/* /southernnode/{handle} and /southernnode/{handle}/{serial}, with each card's
 * own head. southernnode.html is one file serving every card, and a crawler
 * does not run the script that picks the card, so without this every shared
 * card would preview as the page. The same trick c.js uses: fetch the static
 * page, put the card's head on it, hand it back. The page's script reads the
 * address itself, so the body is untouched. */
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => (n == null ? null : Number(n).toLocaleString('en-US'));

export function cardFor(data, parts) {
  const cards = (data && data.cards) || [];
  const mine = cards.filter((c) => c.handle && c.handle.toLowerCase() === String(parts[0] || '').toLowerCase());
  return parts[1] ? mine.find((c) => String(c.serial) === String(parts[1])) || null : mine[0] || null;
}

export function headFor(card, data, origin, path) {
  const open = data.wave && data.wave.voting_open && data.wave.closes_unix && Date.now() / 1000 < data.wave.closes_unix;
  const title = `${card.name}, The Southern Node`;
  const standing = card.rank != null ? `Rank ${card.rank} on The Memes Main Stage` : 'On The Memes Main Stage';
  const votes = card.rating != null ? `, ${num(card.rating)} TDH from ${num(card.voters)} ${card.voters === 1 ? 'voter' : 'voters'}` : '';
  const description = `${card.name} by @${card.handle}. ${standing}${votes}.${open ? ' Vote on 6529.' : ''}`.slice(0, 200);
  const image = `${origin}/api/og?southernnode=${encodeURIComponent(card.serial)}`;
  const url = `${origin}${path}`;
  return [
    `<title>${esc(title)} ... MintFace</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="MintFace">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(card.name)}, with its rank and TDH">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
  ].join('\n');
}

/** /southernnode/review: the Software Review Challenge's own head. */
export function reviewHead(origin, review) {
  const rep = Number(review.rep).toLocaleString('en-US');
  const title = 'Software Review Challenge, The Southern Node';
  const description = `Test drive Southern Node Foundry software: do three tasks on a screen recording, post it, and get +${rep} rep from @southern_node for each one.`;
  const image = `${origin}/api/og?southernnode=review`;
  const url = `${origin}/southernnode/review`;
  return [
    `<title>${esc(title)} ... MintFace</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="MintFace">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="Software Review Challenge, +${rep} rep">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
  ].join('\n');
}

/** Every tag the card's head replaces, taken out of the page's own head. */
export function withHead(html, head) {
  return html
    .replace(/<title>[\s\S]*?<\/title>\s*/, '')
    .replace(/<meta (name|property)="(description|og:[a-z:]+|twitter:[a-z:]+)"[^>]*>\s*/g, '')
    .replace('</head>', `${head}\n</head>`);
}

export async function GET(request) {
  const origin = useRequestOrigin(request);
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const parts = path.split('/').slice(2).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });

  const page = await fetch(`${origin}/southernnode.html`);
  let html = await page.text();
  if (parts.length === 1 && parts[0].toLowerCase() === 'review') {
    return new Response(withHead(html, reviewHead(origin, REVIEW)), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400' },
    });
  }
  try {
    const r = await fetch(`${origin}/api/southernnode`, { headers: { accept: 'application/json' } });
    const data = r.ok ? await r.json() : null;
    const card = data && cardFor(data, parts);
    if (card) html = withHead(html, headFor(card, data, origin, path));
  } catch (e) { /* the plain page is still a page */ }

  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400' },
  });
}
