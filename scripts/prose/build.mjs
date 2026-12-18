#!/usr/bin/env node
/* Prose: long-form writing, built from markdown into the site's own pages.
 *
 *   npm run prose            build every essay in data/prose/, and /prose
 *   npm run prose -- --check say whether the built pages are current, change nothing
 *
 * An essay is one markdown file in data/prose/, named for its address:
 * data/prose/why-collect-mintface.md is /prose/why-collect-mintface. The file
 * is the essay as written (a "# Title", then the byline "MintFace · 14 December
 * 2026", then the text) with a short block on top:
 *
 *   ---
 *   standfirst: One line, for the /prose list and the link preview.
 *   og: why-collect-mintface        (optional: a key in data/source/og-pages.json)
 *   date: 2026-12-14                (optional: read from the byline otherwise)
 *   links:                          (optional: names to link, first mention a section)
 *     PixelArcade: /c/pixelarcade
 *   ---
 *
 * The pages are static HTML, committed, because the site has no build step:
 * this runs here, and what it writes is what deploys.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, frontMatter, escape } from './md.mjs';

const ART = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(ART, 'data/prose');
const CHECK = process.argv.includes('--check');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];
const longDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const isoOf = (long) => {
  const m = /(\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(long || '');
  if (!m || !MONTHS.includes(m[2])) return null;
  return `${m[3]}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};

/* ---------- the shell every page of the site wears ---------- */

const head = ({ title, description, og, type = 'website' }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="MintFace">
<meta property="og:image" content="https://mintface.art/api/og?page=${escape(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://mintface.art/api/og?page=${escape(og)}">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<!-- The mark, at every size a browser asks for. The white cut serves on a
     dark scheme, which is also the tab icon once night is on. -->
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" type="image/png" sizes="512x512" href="/favicon-512.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-white-16.png" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-white-32.png" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/png" sizes="512x512" href="/favicon-white-512.png" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<!-- The reading choice, before the first pixel. The stylesheet defaults to
     prefers-color-scheme on its own, so this is only the override: the cookie
     both deploys share, or this browser's own note of it. -->
<meta name="theme-color" content="#faf9f6">
<script>(function(){try{
var c=document.cookie.match(/(?:^|;\\s*)mf_theme=(day|night)/),
    t=c?c[1]:localStorage.getItem('mf_theme');
if(t!=='day'&&t!=='night')t=null;
if(t)document.documentElement.setAttribute('data-theme',t);
var n=(t||(matchMedia('(prefers-color-scheme:dark)').matches?'night':'day'))==='night';
document.querySelector('meta[name="theme-color"]').setAttribute('content',n?'#1a1814':'#faf9f6');
}catch(e){}})();</script>
<link rel="preload" href="/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/GeistMono-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/mintface.css">`;

const foot = `<footer class="foot">
  <a class="smallcaps" href="/exhibitions">Exhibitions</a>
  <a class="smallcaps" href="/provenance">Provenance</a>
  <a class="smallcaps" href="/claim">Receive your artwork</a>
  <a class="smallcaps" href="mailto:ryan@mintface.art">Contact</a>
  <a class="smallcaps" href="/studio">Studio</a>
  <a class="smallcaps" href="/prose">Prose</a>
  <a class="smallcaps" href="/southernnode">The Southern Node</a>
  <div class="sig">MintFace &middot; 39.64&deg;S 176.85&deg;E</div>
</footer>

<script src="/mintface.js"></script>
</body>
</html>
`;

const built = (from) => `<!-- Built by scripts/prose/build.mjs from ${from}.
     Edit the markdown, then run: npm run prose -->`;

/* The masthead is the notes page's: the same column, the same title. */
const MAST = `.mast{max-width:760px;margin:0 auto;padding:60px 28px 8px}
h1{font-family:var(--font-sans);font-weight:400;margin:0;letter-spacing:-.035em}
.mono{font-family:var(--font-mono);font-weight:400;font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}`;

/* ---------- an essay ---------- */

const ESSAY_CSS = `${MAST}
.mast h1{font-size:clamp(38px,7vw,72px);line-height:1}
.mast .by{margin-top:22px}
/* The column. Set for reading: the sans at a size meant for a long sitting,
   in the ink the statements use, with the rule above each section doing the
   work a drop cap or an ornament would do somewhere louder. */
.essay{max-width:760px;margin:0 auto;padding:22px 28px 110px;color:var(--ink-3)}
.essay p,.essay li{font-size:17px;line-height:1.72}
.essay p{margin:18px 0 0}
.essay h2{font-family:var(--font-sans);font-weight:400;font-size:clamp(23px,3vw,30px);line-height:1.2;
  letter-spacing:-.02em;color:var(--ink);margin:62px 0 0;padding-top:28px;border-top:1px solid var(--rule)}
.essay h3{font-family:var(--font-sans);font-weight:500;font-size:18px;line-height:1.35;letter-spacing:-.01em;
  color:var(--ink);margin:42px 0 0}
.essay h2,.essay h3{scroll-margin-top:72px}
/* the first section starts under the byline, not a section's distance below it */
.essay > h2:first-child{margin-top:30px}
.essay strong{font-weight:500;color:var(--ink)}
.essay ul,.essay ol{margin:16px 0 0;padding-left:1.3em}
.essay li{margin:10px 0 0;padding-left:.3em}
.essay ul li::marker{color:var(--faint)}
.essay ol li::marker{font-family:var(--font-mono);font-size:13px;color:var(--muted)}
.essay a{color:var(--ink);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px;
  text-decoration-color:var(--mark)}
.essay a:hover{text-decoration-color:var(--ink)}
/* Tables are data, so they are set in the measuring voice. On a phone they
   keep their width and scroll sideways rather than folding every cell into a
   column of single words. */
.essay .table{margin:24px 0 0;overflow-x:auto;-webkit-overflow-scrolling:touch}
.essay table{width:100%;min-width:600px;border-collapse:collapse;font-family:var(--font-mono);font-size:12px;
  line-height:1.55;font-variant-numeric:tabular-nums}
.essay th{font-weight:400;text-align:left;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--faint);padding:0 18px 10px 0;border-bottom:1px solid var(--ink);vertical-align:bottom}
.essay td{padding:11px 18px 11px 0;border-bottom:1px solid var(--rule);vertical-align:top}
.essay th:last-child,.essay td:last-child{padding-right:0}
.essay table a{text-underline-offset:2px}
@media(max-width:640px){
  .mast{padding:34px 20px 6px}
  .essay{padding:16px 20px 80px}
  .essay p,.essay li{font-size:16px;line-height:1.7}
  .essay h2{margin-top:50px;padding-top:24px}
  .essay > h2:first-child{margin-top:22px}
  /* a table runs out to the edge of the screen, so a column cut off at the
     side reads as more to scroll to rather than as text that was clipped */
  .essay .table{margin-left:-20px;margin-right:-20px;padding:0 20px}
}`;

function essayPage(e) {
  return `${head({ title: `${e.title} ... MintFace`, description: e.standfirst, og: e.og, type: 'article' })}
<meta property="article:published_time" content="${e.date}">
<style>
${ESSAY_CSS}
</style>
</head>
<body>
${built(`data/prose/${e.slug}.md`)}

<header class="nav" id="nav"></header>

<main id="main">
<article>
<header class="mast">
<h1>${escape(e.title)}</h1>
<div class="by mono">${escape(e.author)} &middot; <time datetime="${e.date}">${escape(longDate(e.date))}</time></div>
</header>
<div class="essay">
${e.html}
</div>
</article>
</main>

${foot}`;
}

/* ---------- /prose ---------- */

const INDEX_CSS = `${MAST}
.mast h1{font-size:clamp(40px,8vw,92px);line-height:.96}
.sub{font-size:13px;color:var(--muted);margin-top:22px;max-width:46em;line-height:1.7}
.list{max-width:760px;margin:0 auto;padding:28px 28px 110px}
.entry{padding:28px 0;border-bottom:1px solid var(--rule)}
.entry:last-child{border-bottom:0}
.entry h2{font-family:var(--font-sans);font-weight:400;font-size:clamp(24px,3.2vw,32px);line-height:1.15;
  letter-spacing:-.02em;margin:0}
.entry h2 a{color:var(--ink);text-decoration:none}
.entry h2 a:hover{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:5px}
.entry .when{margin-top:10px}
.entry p{font-size:15px;line-height:1.68;color:var(--ink-4);margin:12px 0 0;max-width:40em}
@media(max-width:640px){
  .mast{padding:34px 20px 6px}
  .list{padding:20px 20px 80px}
}`;

const INDEX_SUB = 'Long-form writing on the work and the practice, newest first.';

function indexPage(essays) {
  return `${head({ title: 'Prose ... MintFace', description: INDEX_SUB, og: 'prose' })}
<style>
${INDEX_CSS}
</style>
</head>
<body>
${built('every essay in data/prose/')}

<header class="nav" id="nav"></header>

<main id="main">
<section class="mast">
<h1>Prose</h1>
<div class="sub">${escape(INDEX_SUB)}</div>
</section>
<section class="list">
${essays.map((e) => `<article class="entry">
<h2><a href="/prose/${e.slug}">${escape(e.title)}</a></h2>
<div class="when mono"><time datetime="${e.date}">${escape(longDate(e.date))}</time></div>
<p>${escape(e.standfirst)}</p>
</article>`).join('\n')}
</section>
</main>

${foot}`;
}

/* ---------- the run ---------- */

function read(file) {
  const slug = path.basename(file, '.md');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error(`${file}: name it in lower case and hyphens, it becomes the address`);
  const { meta, body } = frontMatter(fs.readFileSync(path.join(SRC, file), 'utf8'));
  const r = render(body, { links: meta.links || {} });
  if (!r.title) throw new Error(`${file}: no "# Title" line`);
  if (!meta.standfirst) throw new Error(`${file}: no standfirst in the block at the top`);
  const fromByline = r.byline ? isoOf(r.byline) : null;
  const date = meta.date || fromByline;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${file}: no date (a byline "MintFace · 14 December 2026", or date: 2026-12-14)`);
  if (meta.date && fromByline && meta.date !== fromByline) {
    throw new Error(`${file}: the byline says ${fromByline} and the block says ${meta.date}`);
  }
  const author = r.byline ? r.byline.split(' · ')[0] : 'MintFace';
  return { slug, file, title: r.title, standfirst: meta.standfirst, date, author,
    og: meta.og || 'prose', html: r.html, unused: r.unused };
}

const files = fs.existsSync(SRC) ? fs.readdirSync(SRC).filter((f) => f.endsWith('.md')).sort() : [];
const essays = files.map(read).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.slug.localeCompare(b.slug)));

const want = new Map([['prose.html', indexPage(essays)]]);
for (const e of essays) want.set(`prose/${e.slug}.html`, essayPage(e));

/* Pages for essays that are gone go with them. */
const have = fs.existsSync(path.join(ART, 'prose'))
  ? fs.readdirSync(path.join(ART, 'prose')).filter((f) => f.endsWith('.html')).map((f) => `prose/${f}`) : [];
const stale = have.filter((p) => !want.has(p));

let drift = 0;
for (const [rel, html] of want) {
  const abs = path.join(ART, rel);
  const now = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
  if (now === html) continue;
  drift++;
  if (CHECK) { console.log(`  out of date  ${rel}`); continue; }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, html);
  console.log(`  wrote        ${rel}`);
}
for (const rel of stale) {
  drift++;
  if (CHECK) { console.log(`  left over    ${rel}`); continue; }
  fs.unlinkSync(path.join(ART, rel));
  console.log(`  removed      ${rel}`);
}
for (const e of essays) {
  for (const n of e.unused) console.log(`  note         ${e.file}: "${n}" is in links but never appears in the text`);
}

console.log(`\n${essays.length} essay${essays.length === 1 ? '' : 's'}: ${essays.map((e) => `/prose/${e.slug}`).join(', ') || 'none'}`);
if (CHECK) {
  console.log(drift ? `${drift} page${drift === 1 ? '' : 's'} out of date. Run: npm run prose` : 'Every page is current.');
  process.exit(drift ? 1 : 0);
}
