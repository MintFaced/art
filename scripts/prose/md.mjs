/* A very small markdown, for the essays and nothing else.
 *
 * The repo has no markdown handling of its own beyond the room's inline marks,
 * and pulling in a library to render one essay a month is a dependency to keep
 * current for the sake of six constructs. So this covers what the essays use
 * and stops there: headings, paragraphs, bold, links, bullet and numbered
 * lists, and tables. Anything else comes out as the characters that were
 * typed, escaped, rather than as a guess.
 *
 * Two things it does that a general renderer would not:
 *
 * NAMES BECOME LINKS, ONCE A SECTION. An essay's front matter can carry a map
 * of names to pages. The first mention of each name in each section (an h2 and
 * everything under it) is linked; later mentions in the same section are left
 * as text, so a paragraph that names PixelArcade three times reads as prose
 * rather than as a column of links. Mentions inside a heading or inside a link
 * the author already wrote are not touched and do not count.
 *
 * THE SITE'S OWN ADDRESSES COME HOME. A link to https://mintface.art/... is
 * written root-relative, so a preview deploy links to itself rather than
 * sending a reviewer to production. Anything on another host opens in a new
 * tab, the way external links do elsewhere on the site.
 */

export const escape = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export const slugify = (s) => String(s).toLowerCase()
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/['\u2019]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Where a link goes, and whether it leaves the site. */
export function href(url) {
  const u = String(url).trim();
  const home = /^https?:\/\/(www\.)?mintface\.art(\/[^\s]*)?$/i.exec(u);
  if (home) return { url: home[2] || '/', away: false };
  if (/^\//.test(u) || /^#/.test(u)) return { url: u, away: false };
  /* the register is the same site wearing a second name: no new tab for it */
  if (/^https?:\/\/([a-z0-9-]+\.)*mintface\.art(\/|$)/i.test(u)) return { url: u, away: false };
  return { url: u, away: true };
}

const anchor = (url, inner) => {
  const h = href(url);
  return h.away
    ? `<a href="${escape(h.url)}" target="_blank" rel="noopener">${inner}</a>`
    : `<a href="${escape(h.url)}">${inner}</a>`;
};

/* ---------- inline ---------- */

function linker(links) {
  const names = Object.keys(links || {}).sort((a, b) => b.length - a.length);
  if (!names.length) return null;
  /* A name is a whole name: not the tail of a longer word, and not the middle
     of a path. Unicode-aware, because WALLΞT is a name too. */
  const re = new RegExp(`(?<![\\p{L}\\p{N}_/])(${names.map(reEscape).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return { re, links };
}

function text(s, ctx) {
  if (!ctx.linker || ctx.plain) return escape(s);
  const { re, links } = ctx.linker;
  let out = '';
  let at = 0;
  re.lastIndex = 0;
  for (let m; (m = re.exec(s));) {
    const name = m[1];
    if (ctx.used.has(name)) continue;
    ctx.used.add(name);
    ctx.seen.add(name);
    out += escape(s.slice(at, m.index)) + anchor(links[name], escape(name));
    at = m.index + name.length;
  }
  return out + escape(s.slice(at));
}

export function inline(s, ctx = {}) {
  ctx.used = ctx.used || new Set();
  ctx.seen = ctx.seen || new Set();
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('**', i)) {
      const j = s.indexOf('**', i + 2);
      if (j > i + 2) {
        out += `<strong>${inline(s.slice(i + 2, j), ctx)}</strong>`;
        i = j + 2;
        continue;
      }
    }
    if (s[i] === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(s.slice(i));
      if (m) {
        out += anchor(m[2], inline(m[1], { ...ctx, plain: true }));
        i += m[0].length;
        continue;
      }
    }
    let j = i + 1;
    while (j < s.length && !s.startsWith('**', j) && s[j] !== '[') j++;
    out += text(s.slice(i, j), ctx);
    i = j;
  }
  return out;
}

/* ---------- blocks ---------- */

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isRule = (line) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line.trim());

/**
 * Markdown to HTML. Returns the body, the h1 and the byline separately,
 * because the page sets those in its masthead rather than in the column.
 */
export function render(md, { links = {} } = {}) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const ctx = { linker: linker(links), used: new Set(), seen: new Set() };
  const out = [];
  const ids = new Set();
  let title = null;
  let byline = null;
  let para = [];
  let firstBlockAfterTitle = false;

  const id = (t) => {
    const base = slugify(t) || 'section';
    let k = base;
    for (let n = 2; ids.has(k); n++) k = `${base}-${n}`;
    ids.add(k);
    return k;
  };
  const flush = () => {
    if (!para.length) return;
    const joined = para.join(' ').trim();
    para = [];
    /* The line straight under the title that reads "Someone · a date" is the
       byline, and the masthead sets it. */
    if (firstBlockAfterTitle && !byline && /^.+ · \d{1,2} [A-Z][a-z]+ \d{4}$/.test(joined)) {
      byline = joined;
      firstBlockAfterTitle = false;
      return;
    }
    firstBlockAfterTitle = false;
    out.push(`<p>${inline(joined, ctx)}</p>`);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flush(); continue; }

    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1].length;
      const words = h[2];
      if (level === 1 && title === null) {
        title = words;
        firstBlockAfterTitle = true;
        ctx.used = new Set();
        continue;
      }
      firstBlockAfterTitle = false;
      /* a section is an h2 and everything under it */
      if (level <= 2) ctx.used = new Set();
      const lv = Math.min(Math.max(level, 2), 4);
      out.push(`<h${lv} id="${id(words)}">${inline(words, { ...ctx, plain: true })}</h${lv}>`);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      flush();
      firstBlockAfterTitle = false;
      const ordered = /^\s*\d+\./.test(line);
      const pat = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/;
      const start = ordered ? Number(/^\s*(\d+)/.exec(line)[1]) : 1;
      const items = [];
      while (i < lines.length && pat.test(lines[i])) {
        let item = lines[i].replace(pat, '');
        /* a lazy continuation line belongs to the item above it */
        while (i + 1 < lines.length && lines[i + 1].trim() && /^\s{2,}\S/.test(lines[i + 1])
          && !pat.test(lines[i + 1])) item += ` ${lines[++i].trim()}`;
        items.push(`<li>${inline(item.trim(), ctx)}</li>`);
        i++;
      }
      i--;
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>\n${items.join('\n')}\n</${tag}>`);
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isRule(lines[i + 1])) {
      flush();
      firstBlockAfterTitle = false;
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : null));
      const at = (k) => (align[k] ? ` style="text-align:${align[k]}"` : '');
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(cells(lines[i]));
        i++;
      }
      i--;
      out.push(`<div class="table"><table>
<thead><tr>${head.map((c, k) => `<th scope="col"${at(k)}>${inline(c, { ...ctx, plain: true })}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((r) => `<tr>${head.map((_, k) => `<td${at(k)}>${inline(r[k] || '', ctx)}</td>`).join('')}</tr>`).join('\n')}
</tbody>
</table></div>`);
      continue;
    }

    para.push(line.trim());
  }
  flush();

  const unused = Object.keys(links || {}).filter((n) => !ctx.seen.has(n));
  return { title, byline, html: out.join('\n'), unused };
}

/** `key: value` lines, and one level of nesting for maps such as `links:`. */
export function frontMatter(src) {
  const s = String(src).replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(s);
  if (!m) return { meta: {}, body: s };
  const meta = {};
  let map = null;
  for (const raw of m[1].split('\n')) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const nested = /^\s+/.test(raw);
    const k = raw.indexOf(': ');
    const key = (k === -1 ? raw.replace(/:\s*$/, '') : raw.slice(0, k)).trim();
    const value = k === -1 ? '' : raw.slice(k + 2).trim();
    if (nested && map) { map[key] = value; continue; }
    if (!value) { map = meta[key] = {}; continue; }
    map = null;
    meta[key] = value;
  }
  return { meta, body: s.slice(m[0].length) };
}
