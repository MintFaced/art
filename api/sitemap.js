import { siteIndex, useRequestOrigin } from './_lib/data.js';

/* GET /sitemap.xml: the pages of the site a search engine should know about.
 * Built per request (cached an hour) because two parts of it grow on their
 * own: the collections, from the catalogue's index, and The Southern Node's
 * cards, from /api/southernnode, where a new identity adds pages with no
 * change here. The essays are read off /prose, which lists every one.
 * Individual works are not listed yet. */
const PAGES = ['/', '/collections', '/exhibitions', '/provenance', '/studio', '/prose', '/southernnode', '/southernnode/review', '/code6529'];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const day = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);

export function sitemap(origin, { collections = [], essays = [], southernnode = null } = {}) {
  const urls = PAGES.map((p) => ({ loc: origin + (p === '/' ? '' : p) }));
  for (const slug of essays) urls.push({ loc: `${origin}/prose/${encodeURIComponent(slug)}` });
  for (const c of collections) if (c && c.slug) urls.push({ loc: `${origin}/c/${encodeURIComponent(c.slug)}` });
  if (southernnode && Array.isArray(southernnode.cards)) {
    const lastmod = southernnode.read_unix ? day(southernnode.read_unix) : null;
    const per = {};
    for (const c of southernnode.cards) per[c.handle] = (per[c.handle] || 0) + 1;
    for (const c of southernnode.cards) {
      if (!c.handle) continue;
      urls.push({ loc: `${origin}/southernnode/${encodeURIComponent(c.handle)}${per[c.handle] > 1 ? '/' + c.serial : ''}`, lastmod });
    }
    const top = urls.find((u) => u.loc === `${origin}/southernnode`);
    if (top && lastmod) top.lastmod = lastmod;
  }
  const seen = new Set();
  const rows = urls.filter((u) => !seen.has(u.loc) && seen.add(u.loc))
    .map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`;
}

export async function GET(request) {
  const origin = useRequestOrigin(request);
  const [idx, prose, sn] = await Promise.all([
    siteIndex().catch(() => null),
    fetch(`${origin}/prose`).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
    fetch(`${origin}/api/southernnode`, { headers: { accept: 'application/json' } }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  const essays = [...new Set([...prose.matchAll(/href="\/prose\/([a-z0-9-]+)"/g)].map((m) => m[1]))];
  return new Response(sitemap(origin, { collections: (idx && idx.collections) || [], essays, southernnode: sn }), {
    status: 200,
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
  });
}
