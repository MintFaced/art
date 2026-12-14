#!/usr/bin/env node
/* Prose: the renderer, and the pages it built.
 *
 *   node scripts/prose/test-prose.mjs
 *
 * What can go wrong here is quiet: a name linked five times in one paragraph,
 * a link into production from a preview, a built page that no longer matches
 * its markdown. None of it throws. So each is asked for directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { render, frontMatter, href, slugify, escape } from './md.mjs';

const ART = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let failed = 0, ran = 0;
const ok = (cond, label, detail) => {
  ran++;
  if (!cond) failed++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? `\n          ${detail}` : ''}`);
};
const head = (t) => console.log(`\n${t}\n${'='.repeat(74)}`);

head('The markdown the essays use, and nothing more');
{
  const r = render(`# A title

Someone · 3 March 2027

## First section

A paragraph with **bold** and a [link](https://example.org/x) in it,
carried over two lines.

- one
- **two** items

1. first
2. second

### Sub

| Name | Price |
| --- | ---: |
| A & B | 1,000 |
| <script> | 2 |
`);
  ok(r.title === 'A title', 'the h1 is the title, set by the masthead rather than the column');
  ok(r.byline === 'Someone · 3 March 2027', 'the line under it is the byline');
  ok(!r.html.includes('3 March 2027'), 'and neither is repeated in the column');
  ok(r.html.includes('<h2 id="first-section">First section</h2>') && r.html.includes('<h3 id="sub">Sub</h3>'),
    'headings carry an id to link to');
  ok(r.html.includes('<p>A paragraph with <strong>bold</strong> and a <a href="https://example.org/x" target="_blank" rel="noopener">link</a> in it, carried over two lines.</p>'),
    'a paragraph is its lines joined, with bold and an outside link');
  ok(/<ul>\n<li>one<\/li>\n<li><strong>two<\/strong> items<\/li>\n<\/ul>/.test(r.html), 'bullets');
  ok(/<ol>\n<li>first<\/li>\n<li>second<\/li>\n<\/ol>/.test(r.html), 'numbers');
  ok(r.html.includes('<div class="table"><table>') && r.html.includes('<th scope="col">Name</th>'),
    'a table, in a wrapper that scrolls');
  ok(r.html.includes('<td style="text-align:right">1,000</td>'), 'which keeps the alignment it was given');
  ok(r.html.includes('<td>A &amp; B</td>') && r.html.includes('<td>&lt;script&gt;</td>'),
    'and everything typed is escaped');
}

head('Where links go');
{
  ok(href('https://mintface.art/studio').url === '/studio' && !href('https://mintface.art/studio').away,
    'the site\'s own address comes home, so a preview links to itself');
  ok(href('https://mintface.art').url === '/', 'the bare domain is the home page');
  ok(!href('https://collectors.mintface.art/visco.eth').away, 'the register is the same site, so no new tab');
  ok(href('https://theline.wtf/artists/apocalypse').away, 'anywhere else opens in a new tab');
  ok(slugify("A peer's view") === 'a-peers-view' && slugify('Commissions: //Strips in your colours') === 'commissions-strips-in-your-colours',
    'ids read cleanly');
}

head('Names become links, once a section');
{
  const links = { PixelArcade: '/c/pixelarcade', '//Strips': '/c/strip-paintings', 'WALLΞT': '/c/wallet', Geodetica: '/c/geodetica' };
  const r = render(`# T

## One

PixelArcade, then PixelArcade's colours, then PixelArcade again.

- PixelArcade in a list, same section.
- A //Strip is not //Strips, and //Strips Maker is not linked twice.

## Two: PixelArcade

The heading did not count, so PixelArcade links here. WALLΞT too.

Geodetic World is not Geodetica. [Already a link to PixelArcade](/x) and //Strips.
`, { links });
  const one = r.html.split('<h2 id="two')[0];
  const two = r.html.split('<h2 id="two')[1];
  ok((one.match(/href="\/c\/pixelarcade"/g) || []).length === 1, 'the first mention in a section is linked, and only that one');
  ok(one.includes('A //Strip is not <a href="/c/strip-paintings">//Strips</a>'),
    '//Strip is not //Strips, and the slashes are part of the name');
  ok(!/<h2[^>]*>[^<]*<a /.test(r.html), 'nothing inside a heading is linked');
  ok((two.match(/href="\/c\/pixelarcade"/g) || []).length === 1,
    'a new section starts again', two);
  ok(two.includes('<a href="/c/wallet">WALLΞT</a>'), 'a name outside ASCII is still a name');
  ok(two.includes('Geodetic World is not <a href="/c/geodetica">Geodetica</a>'), 'a name is whole, not a prefix');
  ok(two.includes('<a href="/x">Already a link to PixelArcade</a>'), 'link text is never linked again');
  ok(r.unused.length === 0, 'and every name in the map was found');
  ok(render('# T\n\nNothing here.', { links: { Absent: '/x' } }).unused[0] === 'Absent',
    'a name that never appears is reported, so a typo in the map is not silent');
}

head('The block on top of an essay');
{
  const { meta, body } = frontMatter(`---
standfirst: One line: with a colon in it.
links:
  //Strips: /c/strip-paintings
  Apocalypse (Line 77): https://theline.wtf/artists/apocalypse
---
# Title
`);
  ok(meta.standfirst === 'One line: with a colon in it.', 'a value keeps any colon after the first');
  ok(meta.links['//Strips'] === '/c/strip-paintings', 'a name may start with slashes');
  ok(meta.links['Apocalypse (Line 77)'] === 'https://theline.wtf/artists/apocalypse', 'and a link value keeps its scheme');
  ok(body === '# Title\n', 'and the essay is what follows it');
}

head('The pages are built from the markdown as it stands');
{
  let out = '';
  let current = true;
  try { out = execFileSync(process.execPath, [path.join(ART, 'scripts/prose/build.mjs'), '--check'], { encoding: 'utf8' }); }
  catch (err) { current = false; out = String(err.stdout || err); }
  ok(current, 'every page in prose/ and /prose itself matches its source', out.trim());

  const srcs = fs.readdirSync(path.join(ART, 'data/prose')).filter((f) => f.endsWith('.md'));
  const og = JSON.parse(fs.readFileSync(path.join(ART, 'data/source/og-pages.json'), 'utf8')).pages;
  const index = fs.readFileSync(path.join(ART, 'prose.html'), 'utf8');
  ok(Boolean(og.prose), 'the /prose link preview has a card');
  for (const f of srcs) {
    const slug = f.replace(/\.md$/, '');
    const page = fs.readFileSync(path.join(ART, 'prose', `${slug}.html`), 'utf8');
    const { meta } = frontMatter(fs.readFileSync(path.join(ART, 'data/prose', f), 'utf8'));
    const key = meta.og || 'prose';
    ok(Boolean(og[key]), `${slug}: its card (${key}) is in og-pages.json`);
    ok(page.includes(`<meta name="description" content="${escape(meta.standfirst)}">`),
      `${slug}: the standfirst is the description`);
    ok(/<title>[^<]+ \.\.\. MintFace<\/title>/.test(page), `${slug}: the title wears the site's " ... "`);
    ok(index.includes(`href="/prose/${slug}"`), `${slug}: listed on /prose`);
    ok(!/https?:\/\/(www\.)?mintface\.art\//.test(page.split('<main')[1].split('</main>')[0]),
      `${slug}: nothing in the column links into production`);
  }
}

head('No em-dashes in the copy these pages add');
{
  /* Read on the output, which is what a reader sees: the strings in the
     builder are too mixed with its comments to isolate. */
  const pages = ['prose.html', ...fs.readdirSync(path.join(ART, 'prose')).map((f) => `prose/${f}`)];
  const dashed = pages.filter((p) => fs.readFileSync(path.join(ART, p), 'utf8').includes('\u2014'));
  ok(!dashed.length, 'none in any built page', dashed.join(', '));
}

console.log(`\n${'='.repeat(74)}`);
console.log(failed === 0 ? `All ${ran} checks pass.` : `${failed} of ${ran} checks failed.`);
process.exit(failed === 0 ? 0 : 1);
