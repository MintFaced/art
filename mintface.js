/* mintface.art shared runtime. No build step, no dependencies. */

/* ─────────────────────────────────────────────────────────────
   ASSET BASE URL ... change this one line when storage moves
   ───────────────────────────────────────────────────────────── */
const ASSETS_BASE = 'https://assets.mintface.art';

/* ─────────────────────────────────────────────────────────────
   THUMBNAIL SOURCE ... change this one line when R2 holds thumbs
   '' turns proxying off and grids load the full master files
   ───────────────────────────────────────────────────────────── */
// n=-1 keeps every frame, so an animated source stays animated. It costs a
// still image nothing: the bytes come back byte for byte the same.
const THUMB_PROXY = 'https://images.weserv.nl/?url={url}&w={w}&output=webp&q=80&n=-1';

const MF = {
  ASSETS_BASE,
  THUMB_PROXY,

  /* ---------- data ---------- */
  _index: null,
  _collections: {},
  _state: null,

  // What has happened since the last catalog rebuild: sales, holds, releases.
  // Written by the functions in api/ and committed back to the repo.
  async state() {
    if (this._state) return this._state;
    this._state = await fetch('/data/state.json', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : { works: {} }))
      .catch(() => ({ works: {} }));
    return this._state;
  },

  applyState(work, state) {
    const s = state && state.works && state.works[work.id];
    if (!s) return work;
    const out = { ...work, status: s.status || work.status };
    if (s.reserve) out.reserve = { expires: s.reserve.expires };
    if (s.pending) out.pending = { expires: s.pending.expires };
    if (s.collector) {
      out.collector = {
        address: s.collector.address || null,
        ens: s.collector.ens || null,
        display_name: s.collector.display_name || null,
        note: s.collector.note || null,
        acquired: s.collector.acquired || null,
      };
    }
    if (s.status === 'available') { out.reserve = null; out.pending = null; out.collector = null; }

    // A work that has sold, been reserved or gone to the vault is not on offer,
    // whatever the catalog said when it was built. An edition is the exception:
    // one copy going does not close the rest.
    const closed = ['acquired', 'vaulted', 'reserved', 'pending'].includes(out.status);
    const isEdition = work.edition && work.edition.type === 'edition';
    if (closed && (!isEdition || s.sold_out)) {
      out.offers = { digital: false, painting: false, both: false };
    } else if (closed && isEdition && s.what === 'painting') {
      out.offers = { ...(work.offers || {}), painting: false, both: false };
    }
    return out;
  },

  async index() {
    if (!this._index) this._index = await fetch('/data/index.json').then((r) => r.json());
    return this._index;
  },

  // Recent Work is not on chain and there is no build step, so the file the
  // studio writes is the file the site reads. Everything else comes from the
  // split, which is generated from the chain.
  shapeRecent(src, index) {
    const col = { ...(src.collection || {}), slug: 'recent-work' };
    const meta = (index && index.collections || []).find((c) => c.slug === 'recent-work') || {};
    const works = (src.works || [])
      .filter((w) => w.hidden !== true)
      .sort((a, b) => String(b.added || '').localeCompare(String(a.added || '')))
      .map((w) => {
        const p = w.pricing_nzd || {};
        const offers = {
          digital: p.digital != null && p.digital > 0,
          painting: p.painting != null && p.painting > 0,
          both: p.both != null && p.both > 0,
        };
        return {
          id: w.id,
          collection: 'recent-work',
          title: w.title,
          group: w.group || 'painting',
          aspect: w.aspect || null,
          orientation: w.orientation || null,
          year: w.year || null,
          medium: w.medium || col.medium || null,
          statement: w.statement || null,
          status: w.status || 'available',
          pricing_nzd: p,
          offers,
          // the details table reads width_cm and height_cm, so the studio's
          // w/h/d is unpacked here rather than left nested where nothing looks
          physical: {
            exists: true,
            width_cm: w.dimensions?.w ?? null,
            height_cm: w.dimensions?.h ?? null,
            depth_cm: w.dimensions?.d ?? null,
          },
          digital: { minted: false, chain: 'ethereum', standard: 'ERC-721', image: w.image || null },
          edition: w.edition && w.edition !== '1/1' ? { type: 'edition', label: w.edition } : null,
          notes_internal: undefined,
          added: w.added || null,
        };
      });
    const cfg = (index && index.config) || {};
    return {
      ...meta, ...col, works,
      ...(meta.framing ? { framing: true, framing_fee_nzd: cfg.framing_fee_nzd, framing_fee_quoted: cfg.framing_fee_quoted } : {}),
    };
  },

  async collection(slug) {
    if (slug === 'recent-work' && !this._collections[slug]) {
      const [src, index, state] = await Promise.all([
        fetch('/data/source/recent-work.json').then((r) => r.json()),
        this.index(),
        this.state(),
      ]);
      const col = this.shapeRecent(src, index);
      col.works = col.works.map((w) => this.applyState(w, state));
      this._collections[slug] = col;
      return col;
    }
    if (!this._collections[slug]) {
      const [col, state] = await Promise.all([
        fetch(`/data/c/${slug}.json`).then((r) => r.json()),
        this.state(),
      ]);
      col.works = (col.works || []).map((w) => this.applyState(w, state));
      if (col.children) {
        for (const ch of col.children) ch.works = (ch.works || []).map((w) => this.applyState(w, state));
      }
      this._collections[slug] = col;
    }
    return this._collections[slug];
  },

  async work(id) {
    const idx = await this.index();
    let slug = idx.work_index[id];
    // a work published from the studio is not in the generated index yet
    if (!slug) {
      const recent = await this.collection('recent-work').catch(() => null);
      const hit = recent && (recent.works || []).find((w) => w.id === id);
      if (hit) return { work: hit, collection: recent };
      return null;
    }
    const col = await this.collection(slug);
    let work = (col.works || []).find((w) => w.id === id);
    if (!work && col.children) {
      for (const ch of col.children) {
        const hit = (ch.works || []).find((w) => w.id === id);
        if (hit) { work = hit; work._child = ch; break; }
      }
    }
    return work ? { work, collection: col } : null;
  },

  /* ---------- assets ---------- */
  // local assets win when present, chain metadata is the fallback
  // R2 first when it holds the master, then a reliable mirror of the same bytes,
  // then whatever the chain metadata points at
  // A raw hash inside a data URI is read as a fragment, so the browser throws
  // away everything after it and the picture never arrives. Costly to find, so
  // it gets caught here rather than trusted upstream.
  safeData(url) {
    if (typeof url !== 'string' || !url.startsWith('data:')) return url;
    const comma = url.indexOf(',');
    if (comma < 0) return url;
    return url.slice(0, comma + 1) + url.slice(comma + 1).replace(/#/g, '%23');
  },

  imageUrl(work) {
    if (work.assets && work.assets.image) return `${ASSETS_BASE}/${work.assets.image}`;
    // image_source is a URL to the same bytes somewhere more reliable; anything
    // that is not a URL is a credit and must not be treated as one
    const src = work.digital?.image_source;
    if (typeof src === 'string' && /^(https?:)?\/\//.test(src)) return src;
    return work.digital?.image || work.image || null;
  },
  // where the bytes actually live according to the chain, ignoring our mirror.
  // R2 is a convenience; this is the work.
  originUrl(work) {
    const src = work.digital?.image_source;
    if (typeof src === 'string' && /^(https?:)?\/\//.test(src)) return src;
    return this.safeData(work.digital?.image || work.image || null);
  },

  originAnimationUrl(work) {
    return work.digital?.animation || null;
  },

  // hosts that already serve sized images, or that the proxy cannot reach
  THUMB_BYPASS: ['lh3.googleusercontent.com', 'highlight-creator-assets.highlight.xyz'],

  // grids ask for a width, masters are far too heavy to browse
  thumbUrl(work, width) {
    // a display copy is already the right size, sending it through a resizer
    // would only add a hop
    if (work.assets && work.assets.display) return `${ASSETS_BASE}/${work.assets.display}`;
    if (work.assets && work.assets.thumb) return `${ASSETS_BASE}/${work.assets.thumb}`;
    const url = this.imageUrl(work);
    if (!url) return null;
    if (!THUMB_PROXY || url.startsWith('data:') || url.startsWith('/')) return url;
    if (this.isVideo(url)) return url;   // a proxy cannot make a still of a film
    if (this.THUMB_BYPASS.some((h) => url.includes(h))) return url;
    return THUMB_PROXY
      .replace('{url}', encodeURIComponent(url.replace(/^https?:\/\//, '')))
      .replace('{w}', String(width || 600));
  },

  isVideo(url) {
    return typeof url === 'string' && /\.(mp4|webm|mov)(\?|#|$)/i.test(url);
  },

  isSVG(url) {
    if (typeof url !== 'string') return false;
    return /\.svg(\?|#|$)/i.test(url) || url.startsWith('data:image/svg+xml');
  },

  // The hero should show a work the way its own page does: a living SVG plays,
  // a film plays, and everything else is a picture. Otherwise the front page
  // advertises a still of something that moves.
  heroMedia(work, opts) {
    const o = opts || {};
    const alt = this.escape(o.alt != null ? o.alt : work.title || 'Work by MintFace');
    const anim = this.animationUrl(work);
    const master = this.imageUrl(work);
    // a film that is not already what imageUrl returns still belongs on the hero
    if (anim && this.isVideo(anim) && !this.isVideo(master)) {
      const origin = this.originAnimationUrl(work);
      const chain = [this.masterAnimationUrl(work), origin]
        .filter((u, i, a) => u && u !== anim && a.indexOf(u) === i);
      return `<video src="${this.escape(anim)}" aria-label="${alt}" class="in"`
        + (chain.length ? ` data-fallback="${this.escape(chain.join(' | '))}"` : '')
        + ` autoplay muted loop playsinline preload="metadata" onerror="MF.mediaFallback(this)"></video>`;
    }
    return this.img(work, o.width || 1600, { ...o, eager: true, live: true, alt: o.alt });
  },

  /* ---------- packing ----------
     Justified rows fill greedily in order, which always leaves the last row
     short. Given that the order of a wall is a composition rather than a
     chronology, the works are dealt into rows instead: pick how many rows the
     set wants at the target height, then balance the ratios across them so
     every row fills the measure. Chronology yields to composition. */
  pack(items, width, opts) {
    const o = opts || {};
    const target = o.target || 340;
    const gutter = o.gutter == null ? 10 : o.gutter;
    const maxPerRow = o.maxPerRow || 5;
    const list = items.map((it, i) => ({ ...it, _i: i, _a: it.aspect > 0 ? it.aspect : 1 }));
    if (!list.length) return [];

    const totalAspect = list.reduce((n, it) => n + it._a, 0);
    // a row of aspect sum s sits at height (width - gutters) / s, so the set
    // wants about this many rows to land near the target height
    let rowCount = Math.max(1, Math.round((totalAspect * target) / width));
    rowCount = Math.min(rowCount, Math.ceil(list.length / 1), Math.max(1, Math.ceil(list.length / 1)));
    // never ask for more rows than there are works, or fewer than fit per row
    rowCount = Math.max(rowCount, Math.ceil(list.length / maxPerRow));
    rowCount = Math.min(rowCount, list.length);

    // deal the widest first into whichever row is currently narrowest, which
    // balances the ratio sums and so evens the heights
    const rows = Array.from({ length: rowCount }, () => ({ items: [], sum: 0 }));
    for (const it of [...list].sort((a, b) => b._a - a._a)) {
      const open = rows.filter((r) => r.items.length < maxPerRow);
      const into = (open.length ? open : rows).reduce((a, b) => (a.sum <= b.sum ? a : b));
      into.items.push(it);
      into.sum += it._a;
    }

    const packed = rows.filter((r) => r.items.length).map((r) => {
      // within a row keep the order the works came in, so it is not sorted by
      // shape on the page
      const inRow = r.items.sort((a, b) => a._i - b._i);
      const height = (width - gutter * (inRow.length - 1)) / r.sum;
      return { items: inRow, height, sum: r.sum };
    });
    // rows in the order their earliest work came in
    packed.sort((a, b) => a.items[0]._i - b.items[0]._i);

    return packed.map((r) => {
      // a row that would have to be wildly taller or shorter than the rest is
      // not worth forcing to the full width; it keeps the target and centres
      const wild = r.height > target * 1.7 || r.height < target * 0.55;
      const height = wild ? Math.min(target, r.height) : r.height;
      return {
        items: r.items.map((it) => ({ ...it, w: it._a * height, h: height })),
        height,
        centre: wild,
      };
    });
  },

  /* ---------- justified rows ----------
     Cropping a painting to a square is a decision about the painting. These
     rows keep every ratio and solve for a shared height instead: fill a row
     until it is wide enough, then scale that row to the exact width. */
  justify(items, width, opts) {
    const o = opts || {};
    const target = o.target || 340;
    const gutter = o.gutter == null ? 10 : o.gutter;
    const maxPerRow = o.maxPerRow || 5;
    const rows = [];
    let row = [];
    let sum = 0;
    for (const it of items) {
      const a = it.aspect > 0 ? it.aspect : 1;
      row.push(it);
      sum += a;
      const height = (width - gutter * (row.length - 1)) / sum;
      if (height <= target || row.length >= maxPerRow) {
        // A row of one would otherwise be stretched to the full measure, which
        // for a portrait work means something taller than the screen.
        rows.push({ items: row, height: o.capHeight ? Math.min(target, height) : height });
        row = [];
        sum = 0;
      }
    }
    // a last short row keeps the target height rather than stretching to fill,
    // which would blow one painting up to twice the size of its neighbours
    if (row.length) {
      const height = Math.min(target, (width - gutter * (row.length - 1)) / sum);
      rows.push({ items: row, height, partial: true });
    }
    return rows.map((r) => ({
      ...r,
      items: r.items.map((it) => ({ ...it, w: (it.aspect > 0 ? it.aspect : 1) * r.height, h: r.height })),
    }));
  },

  /* ---------- a composed block ----------
     One primary on the left carrying the full height, a column of works
     stacked on its right whose heights sum to the same. Solved rather than
     guessed: with primary ratio p, gutter g and column ratios a[], the column
     width r satisfies r * sum(1/a) = H - g*(n-1), and p*H + g + r = W. */
  composed(primary, supporting, width, opts) {
    const o = opts || {};
    const g = o.gutter == null ? 10 : o.gutter;
    const p = primary.aspect > 0 ? primary.aspect : 1;
    const a = supporting.map((s) => (s.aspect > 0 ? s.aspect : 1));
    const k = a.reduce((n, x) => n + 1 / x, 0);
    const gaps = g * (a.length - 1);
    let H = (width - g + (gaps * 1) / k) / (p + 1 / k);
    if (o.maxHeight && H > o.maxHeight) H = o.maxHeight;
    const r = (H - gaps) / k;
    return {
      height: H,
      primary: { ...primary, w: p * H, h: H },
      column: supporting.map((s, i) => ({ ...s, w: r, h: r / a[i] })),
      width: p * H + g + r,
      gutter: g,
    };
  },

  // the block as markup, with a stacked fallback the CSS takes over on a phone
  paintComposed(el, primary, supporting, opts) {
    if (!el || !primary) return;
    const o = opts || {};
    const draw = () => {
      const cs = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      if (!(width > 0)) return;
      const stack = width < (o.stackBelow || 760);
      if (stack) {
        el.classList.add('block-stacked');
        el.innerHTML = [primary, ...supporting].map((it) => this.blockItem(it, null, width)).join('');
      } else {
        el.classList.remove('block-stacked');
        const b = this.composed(primary, supporting, width, o);
        el.innerHTML = `<div class="cblock" style="gap:${b.gutter}px">`
          + `<div class="cprimary">${this.blockItem(b.primary, b.primary.w, b.primary.h)}</div>`
          + `<div class="ccol" style="gap:${b.gutter}px">`
          + b.column.map((it) => this.blockItem(it, it.w, it.h)).join('')
          + `</div></div>`;
      }
      this.progress.watch(el);
    };
    draw();
    let t;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(draw, 150); });
  },

  blockItem(it, w, h) {
    const title = this.escape(it.title || 'Untitled');
    const href = it.id ? `/w/${encodeURIComponent(it.id)}` : null;
    const size = w ? ` style="width:${w.toFixed(2)}px"` : '';
    const shot = w
      ? `<div class="jshot" style="width:${w.toFixed(2)}px;height:${h.toFixed(2)}px">`
      : `<div class="jshot" style="aspect-ratio:${it.aspect > 0 ? it.aspect : 1}">`;
    const inner = `${shot}${this.img(it, Math.round((w || 900) * 2), { alt: it.title })}</div>`
      + `<div class="jcap">${title}</div>`;
    return href
      ? `<a class="jitem"${size} href="${href}">${inner}</a>`
      : `<div class="jitem"${size}>${inner}</div>`;
  },

  // Four works from the vault, no two the same piece. The vault holds editions,
  // so without the same collapse the page shows one artwork four times.
  async vaultPreview(n) {
    const col = await fetch('/data/c/the-vault.json').then((r) => r.json()).catch(() => null);
    if (!col) return [];
    const norm = (t) => (t || '').replace(/\s*#\s*\d+(\s*\/\s*\d+)?\s*$/, '').trim().toLowerCase();
    const want = n || 4;
    const seenPiece = new Set();
    const seenImage = new Set();
    const seenSet = new Set();
    const first = [];
    const rest = [];
    for (const w of col.works || []) {
      const image = w.assets && (w.assets.display || w.assets.image) ? (w.assets.display || w.assets.image) : w.image;
      if (!image) continue;
      const piece = `${norm(w.display_title || w.title)}|${w.image || ''}`;
      if (seenPiece.has(piece) || seenImage.has(image)) continue;
      seenPiece.add(piece);
      seenImage.add(image);
      // a preview of a vault should look like a vault, not like one collection
      // three times over
      const set = String(w.id || '').replace(/-\d+$/, '') || 'other';
      if (!seenSet.has(set)) { seenSet.add(set); first.push(w); }
      else rest.push(w);
    }
    return [...first, ...rest].slice(0, want);
  },

  // Paint a set of works as justified rows into an element, and keep them
  // justified when the window changes.
  paintRows(el, works, opts) {
    if (!el) return;
    const o = opts || {};
    const draw = () => {
      // the box has padding, and the rows are laid out inside it, so solving
      // for clientWidth overshoots by exactly that padding
      const cs = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      if (!(width > 0)) return;
      const gutter = o.gutter == null ? 10 : o.gutter;
      const target = width < 700 ? (o.targetSmall || 200) : (o.target || 340);
      // packing is the rule: rows are filled by composition rather than by the
      // order works happen to have been added
      const rows = o.mode === 'justify'
        ? this.justify(works, width, { ...o, target, gutter })
        : this.pack(works, width, { ...o, target, gutter });
      el.innerHTML = rows.map((r) => `<div class="jrow${o.center || r.centre ? ' jcentre' : ''}" style="gap:${gutter}px">`
        + r.items.map((it) => {
          const href = it.id ? `/w/${encodeURIComponent(it.id)}` : null;
          const title = this.escape(it.title || 'Untitled');
          const inner = `<div class="jshot" style="width:${it.w.toFixed(2)}px;height:${it.h.toFixed(2)}px">`
            + this.img(it, Math.round(it.w * 2), { alt: it.title })
            + `</div><div class="jcap">${title}</div>`;
          return href
            ? `<a class="jitem" style="width:${it.w.toFixed(2)}px" href="${href}">${inner}</a>`
            : `<div class="jitem" style="width:${it.w.toFixed(2)}px">${inner}</div>`;
        }).join('')
        + '</div>').join('');
      this.progress.watch(el);
    };
    draw();
    // rows are solved for a width, so they have to be solved again when it moves
    let t;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(draw, 150); });
  },

  /* The site designs, painted as the horizontal bands they are.
     A strip painting is a wall's width of colour and nothing else, so it takes
     the full measure and stacks, rather than being packed into a row beside
     photographs of rooms. The caption under each one is its spec, in mono. */
  stripBands(el, works, opts) {
    if (!el) return;
    const o = opts || {};
    el.innerHTML = (works || []).map((w) => {
      const ratio = w.aspect > 0 ? w.aspect : 4;
      const href = w.id && o.link !== false ? `/w/${encodeURIComponent(w.id)}` : null;
      const cap = this.escape(w.caption || w.title || '');
      const inner = `<div class="bshot" style="aspect-ratio:${ratio}">`
        + this.img(w, o.width || 2000, { alt: w.title })
        + `</div>${cap ? `<div class="bcap">${cap}</div>` : ''}`;
      return href
        ? `<a class="band" href="${href}">${inner}</a>`
        : `<div class="band">${inner}</div>`;
    }).join('');
    this.progress.watch(el);
  },

  // one tile of a vaulted work, which is a record rather than an offer
  vaultTile(w) {
    const title = (w.display_title || w.title || 'Untitled').trim();
    const shaped = { digital: { image: w.image }, assets: w.assets, title };
    const href = w.id ? `/w/${encodeURIComponent(w.id)}` : '/vault';
    return `<a class="card" href="${href}">
      <div class="shot">${this.img(shaped, 600, { alt: title })}</div>
      <div class="t">${this.escape(title)}</div>
      <div class="m"><span><span class="dot vaulted"></span> Vaulted</span></div>
    </a>`;
  },

  // an <img> that falls back to the master if the thumbnail source fails
  img(work, width, opts) {
    const o = opts || {};
    const thumb = this.thumbUrl(work, width);
    if (!thumb) return '';
    const master = this.imageUrl(work);
    // The animated version is the work, so the work page loads the SVG itself and
    // lets its own stylesheet run. If that source is unreachable, the browser
    // renders the child instead: a proxied still, which is the fallback, not the
    // default.
    // some works are a video rather than a picture of one
    if (this.isVideo(master)) {
      const alt = this.escape(o.alt != null ? o.alt : work.title || 'Work by MintFace');
      const light = work.assets && work.assets.animation_display
        ? `${ASSETS_BASE}/${work.assets.animation_display}` : master;
      const vChain = [master, this.masterAnimationUrl(work), this.originAnimationUrl(work), this.originUrl(work)]
        .filter((u, i, a) => u && u !== light && a.indexOf(u) === i);
      const vFallback = vChain.length ? ` data-fallback="${this.escape(vChain.join(' | '))}"` : '';
      return `<video src="${this.escape(light)}" aria-label="${alt}" class="in"${vFallback}`
        + ` controls playsinline loop preload="metadata"${o.eager ? ' autoplay muted' : ''}`
        + ` onerror="MF.mediaFallback(this)"></video>`;
    }
    if (o.live && this.isSVG(master)) {
      const alt = this.escape(o.alt != null ? o.alt : work.title || 'Work by MintFace');
      const ratio = work.digital && work.digital.aspect_ratio;
      const svgOrigin = this.originUrl(work);
      const inner = svgOrigin && svgOrigin !== master
        ? `<object type="image/svg+xml" data="${this.escape(svgOrigin)}" aria-label="${alt}" class="live">`
          + `<img src="${this.escape(thumb)}" alt="${alt}" loading="eager" decoding="async" onload="this.classList.add('in')">`
          + `</object>`
        : `<img src="${this.escape(thumb)}" alt="${alt}" loading="eager" decoding="async" onload="this.classList.add('in')">`;
      return `<object type="image/svg+xml" data="${this.escape(master)}" aria-label="${alt}" class="live"${ratio ? ` style="aspect-ratio:${this.escape(ratio)}"` : ''}>`
        + inner
        + `</object>`;
    }
    const alt = this.escape(o.alt != null ? o.alt : work.title || 'Work by MintFace');
    // display copy, then the master we mirrored, then wherever the chain says
    // it lives. Losing R2 should cost speed, not the picture.
    const chain = [master, this.originUrl(work)]
      .filter((u, i, a) => u && u !== thumb && a.indexOf(u) === i);
    const fallback = chain.length ? ` data-fallback="${this.escape(chain.join(' | '))}"` : '';
    return `<img src="${this.escape(thumb)}" alt="${alt}"${fallback}`
      + ` loading="${o.eager ? 'eager' : 'lazy'}" decoding="async"`
      + (o.eager ? ' fetchpriority="high"' : '')
      + ` onload="this.classList.add('in')" onerror="MF.imgFallback(this)"${o.cls ? ` class="${o.cls}"` : ''}>`;
  },

  // walks the chain one step at a time, so each source gets its own attempt
  nextSource(el) {
    const left = (el.getAttribute('data-fallback') || '').split(' | ').filter(Boolean);
    const next = left.shift();
    if (!next) { el.removeAttribute('data-fallback'); return null; }
    if (left.length) el.setAttribute('data-fallback', left.join(' | '));
    else el.removeAttribute('data-fallback');
    return next;
  },

  mediaFallback(el) {
    const next = this.nextSource(el);
    if (next) el.src = next;
  },

  imgFallback(el) {
    const next = this.nextSource(el);
    if (next) {
      el.src = next;
      return;
    }
    const shot = el.parentElement;
    el.remove();
    if (shot && shot.classList.contains('shot')) shot.classList.add('empty');
  },

  animationUrl(work) {
    // the transcoded copy starts playing straight away, the master does not
    if (work.assets && work.assets.animation_display) return `${ASSETS_BASE}/${work.assets.animation_display}`;
    if (work.assets && work.assets.animation) return `${ASSETS_BASE}/${work.assets.animation}`;
    return work.digital?.animation || null;
  },

  // the master film, for the fallback chain
  masterAnimationUrl(work) {
    if (work.assets && work.assets.animation) return `${ASSETS_BASE}/${work.assets.animation}`;
    return work.digital?.animation || null;
  },

  /* ---------- zoom ----------
     A painting is brushwork, and a 700px thumbnail is not the work. Clicking
     the art opens it on the same paper the site is made of: no dark overlay,
     no chrome, no caption. The image, and the room it needs. */
  zoom: {
    el: null, img: null, work: null,
    scale: 1, min: 1, max: 8, x: 0, y: 0,
    _drag: null, _pinch: null, _lastTap: 0, _lastAt: null, _moved: false,

    // the largest copy worth sending. A master can be ninety megabytes, so its
    // size is asked for before it is fetched.
    CAP_BYTES: 24 * 1024 * 1024,

    mount() {
      if (this.el) return this.el;
      const d = document.createElement('div');
      d.className = 'zoom';
      d.setAttribute('aria-hidden', 'true');
      d.innerHTML = '<img alt="">';
      document.body.appendChild(d);
      this.el = d;
      this.img = d.querySelector('img');
      this.wire();
      return d;
    },

    /* A picture that is not a work.
       The lightbox was built for the catalogue, where an image is one of many
       sizes of a known thing. A photograph somebody put in the room is one
       size of an unknown thing, and it opens the same way on the same paper,
       because that is what the lightbox is for. */
    show(src, alt) {
      this.mount();
      this.work = null;
      this.scale = 1; this.x = 0; this.y = 0;
      this.img.src = src;
      this.img.alt = alt || '';
      this.apply();
      this.el.classList.add('on');
      this.el.setAttribute('aria-hidden', 'false');
      document.body.classList.add('zooming');
      document.body.style.overflow = 'hidden';
    },

    async open(work, from) {
      this.mount();
      this.work = work;
      this.scale = 1; this.x = 0; this.y = 0;
      // whatever is already on screen shows instantly, from cache
      this.img.src = from || MF.thumbUrl(work, 1600) || MF.imageUrl(work);
      this.img.alt = work.title || 'Work by MintFace';
      this.apply();
      this.el.classList.add('on');
      this.el.setAttribute('aria-hidden', 'false');
      /* The nav goes with it. The work is the whole screen in here, and the one
         thing a bar that is always present must never do is sit over art. It is
         held in place rather than removed, so nothing reflows underneath while
         the page is covered. */
      document.body.classList.add('zooming');
      document.body.style.overflow = 'hidden';
      const big = this.best(work);
      // still the same work, and worth swapping for
      if (big && this.el.classList.contains('on') && this.work === work && big !== this.img.src) {
        const pre = new Image();
        pre.onload = () => {
          if (this.el.classList.contains('on') && this.work === work) this.img.src = big;
        };
        pre.src = big;
      }
    },

    /* The biggest copy worth sending, decided without asking the bucket
       anything: assets.mintface.art answers no CORS headers, so a HEAD from
       here is refused and an image load is not.

       A work photographed for the studio has one file in R2 and it is already
       web sized, so it is sent whole. A work mirrored from chain has its master
       there, and a master can be ninety megabytes, so its detail comes through
       the resizer at a size a screen can use. */
    best(work) {
      const a = work.assets || {};
      if (a.image) {
        const master = `${ASSETS_BASE}/${a.image}`;
        if (MF.isVideo(master) || MF.isSVG(master)) return null;
        return MF.thumbUrl({ ...work, assets: { ...a, display: null, thumb: null } }, 3000);
      }
      const own = MF.imageUrl(work);
      if (!own || own.startsWith('data:') || MF.isVideo(own) || MF.isSVG(own)) return null;
      return own;
    },

    close() {
      if (!this.el) return;
      this.el.classList.remove('on', 'zoomed');
      this.el.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('zooming');
      document.body.style.overflow = '';
      this.work = null;
      // back to rest, so the next work does not open half zoomed and off centre
      this.scale = 1; this.x = 0; this.y = 0;
      this.img.style.transform = '';
      this.img.removeAttribute('src');
    },

    apply() {
      this.img.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
      this.el.classList.toggle('zoomed', this.scale > 1.01);
    },

    // zoom about a point, so the thing under the finger stays under the finger
    to(scale, cx, cy) {
      const next = Math.max(this.min, Math.min(this.max, scale));
      const r = this.el.getBoundingClientRect();
      const px = cx - r.width / 2 - this.x;
      const py = cy - r.height / 2 - this.y;
      const k = next / this.scale;
      this.x -= px * (k - 1);
      this.y -= py * (k - 1);
      this.scale = next;
      if (this.scale <= 1.01) { this.x = 0; this.y = 0; this.scale = 1; }
      this.apply();
    },

    wire() {
      const el = this.el;

      // a click on the ground closes; a drag that happens to end on the ground
      // is not a click, and closing on it would make panning unusable
      el.addEventListener('click', (ev) => {
        if (this._moved) { this._moved = false; return; }
        if (ev.target === el) this.close();
      });
      document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && this.el && this.el.classList.contains('on')) this.close();
      });

      el.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        this.to(this.scale * (ev.deltaY < 0 ? 1.14 : 1 / 1.14), ev.clientX, ev.clientY);
      }, { passive: false });

      el.addEventListener('pointerdown', (ev) => {
        if (ev.pointerType === 'touch') return;
        this._drag = { x: ev.clientX, y: ev.clientY, ox: this.x, oy: this.y, moved: false };
        el.setPointerCapture(ev.pointerId);
      });
      el.addEventListener('pointermove', (ev) => {
        if (ev.pointerType === 'touch') return;
        if (!this._drag) return;
        const dx = ev.clientX - this._drag.x;
        const dy = ev.clientY - this._drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) { this._drag.moved = true; this._moved = true; }
        if (this.scale > 1.01) { this.x = this._drag.ox + dx; this.y = this._drag.oy + dy; this.apply(); }
      });
      el.addEventListener('pointerup', (ev) => {
        // touch has its own handlers below. Without this the pointer path
        // consumes the drag that touchstart set and zooms in, and the double
        // tap that follows then zooms straight back out.
        if (ev.pointerType === 'touch') return;
        const d = this._drag;
        this._drag = null;
        // a click on the picture that was not a drag closes at rest, zooms otherwise
        if (d && !d.moved && ev.target === this.img && this.scale <= 1.01) {
          this.to(2.4, ev.clientX, ev.clientY);
        }
      });

      // touch: pinch to zoom, one finger to pan, double tap to zoom to a point
      el.addEventListener('touchstart', (ev) => {
        if (ev.touches.length === 2) {
          const [a, b] = ev.touches;
          this._pinch = {
            d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
            s: this.scale,
            cx: (a.clientX + b.clientX) / 2,
            cy: (a.clientY + b.clientY) / 2,
          };
        } else if (ev.touches.length === 1) {
          const t = ev.touches[0];
          this._drag = { x: t.clientX, y: t.clientY, ox: this.x, oy: this.y, moved: false };
          // a double tap is two taps close in time and in place. Three
          // hundred milliseconds is tighter than a thumb, and without the
          // distance check two taps at opposite corners would count as one.
          const now = Date.now();
          const near = this._lastAt
            && Math.hypot(t.clientX - this._lastAt.x, t.clientY - this._lastAt.y) < 44;
          if (now - this._lastTap < 400 && near) {
            ev.preventDefault();
            this.to(this.scale > 1.01 ? 1 : 2.6, t.clientX, t.clientY);
            this._lastTap = 0;
            this._lastAt = null;
            this._drag = null;
          } else {
            this._lastTap = now;
            this._lastAt = { x: t.clientX, y: t.clientY };
          }
        }
      }, { passive: false });

      el.addEventListener('touchmove', (ev) => {
        if (this._pinch && ev.touches.length === 2) {
          ev.preventDefault();
          const [a, b] = ev.touches;
          const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          this.to(this._pinch.s * (d / this._pinch.d), this._pinch.cx, this._pinch.cy);
        } else if (this._drag && ev.touches.length === 1 && this.scale > 1.01) {
          ev.preventDefault();
          const t = ev.touches[0];
          this.x = this._drag.ox + (t.clientX - this._drag.x);
          this.y = this._drag.oy + (t.clientY - this._drag.y);
          this._drag.moved = true;
          this.apply();
        }
      }, { passive: false });

      el.addEventListener('touchend', (ev) => {
        if (!ev.touches.length) { this._pinch = null; this._drag = null; }
      });
    },
  },

  // A still can be looked into. A film or a living SVG is already doing
  // something, and taking it over would take that away.
  zoomable(work) {
    const url = this.imageUrl(work);
    if (!url) return false;
    if (this.isVideo(url) || this.isSVG(url)) return false;
    if (this.animationUrl(work) && this.isVideo(this.animationUrl(work))) return false;
    return true;
  },

  /* ---------- money ---------- */
  FX_TTL: 60 * 60 * 1000,

  async fx() {
    const cached = JSON.parse(localStorage.getItem('mf_fx') || 'null');
    if (cached && Date.now() - cached.at < this.FX_TTL) return cached;
    const out = { at: Date.now(), usd: null, eth: null };
    try {
      const r = await fetch('https://open.er-api.com/v6/latest/NZD').then((r) => r.json());
      out.usd = r?.rates?.USD || null;
    } catch (e) { /* offline, fall through */ }
    try {
      const r = await fetch('https://api.coinbase.com/v2/prices/ETH-NZD/spot').then((r) => r.json());
      const amount = Number(r?.data?.amount);
      if (amount > 0) out.eth = 1 / amount;
    } catch (e) { /* offline, fall through */ }
    if (out.usd || out.eth) localStorage.setItem('mf_fx', JSON.stringify(out));
    return cached && !out.usd && !out.eth ? cached : out;
  },

  money(nzd, currency, fx) {
    if (nzd == null) return null;
    const f = fx || {};
    if (currency === 'NZD') return 'NZ$' + Math.round(nzd).toLocaleString('en-NZ');
    if (currency === 'USD') return f.usd ? 'US$' + Math.round(nzd * f.usd).toLocaleString('en-US') : null;
    if (currency === 'ETH') {
      if (!f.eth) return null;
      const eth = nzd * f.eth;
      // two decimals hides a nine thousandth of an ether, which is a real price here
      const dp = eth >= 1 ? 2 : eth >= 0.1 ? 3 : 4;
      return Number(eth.toFixed(dp)) + ' ETH';
    }
    return null;
  },

  /* ---------- what the viewer is shown ----------
     NZD is what everything is stored and settled in. This is only the currency
     a price is read in, and it follows the viewer from page to page. */
  CURRENCIES: ['USD', 'NZD', 'ETH'],
  DEFAULT_CURRENCY: 'USD',

  currency() {
    try {
      const c = localStorage.getItem('mf_cur');
      return this.CURRENCIES.includes(c) ? c : this.DEFAULT_CURRENCY;
    } catch { return this.DEFAULT_CURRENCY; }
  },

  setCurrency(c) {
    if (!this.CURRENCIES.includes(c)) return;
    try { localStorage.setItem('mf_cur', c); } catch { /* private window, this page only */ }
    window.dispatchEvent(new CustomEvent('mf:currency', { detail: c }));
  },

  // the control itself, so every page offers the same one
  currencyBar(id) {
    const c = this.currency();
    return `<div class="cur" id="${id || 'cur'}" role="group" aria-label="Currency">`
      + this.CURRENCIES.map((x) =>
        `<button data-c="${x}" aria-pressed="${x === c}">${x}</button>`).join('')
      + '</div>';
  },

  // repaint anything carrying a stored NZD figure
  async paintPrices(root) {
    const fx = await this.fx();
    const c = this.currency();
    for (const el of (root || document).querySelectorAll('[data-nzd]')) {
      const nzd = Number(el.dataset.nzd);
      const out = this.money(nzd, c, fx);
      if (out) el.textContent = out;
    }
    return { fx, currency: c };
  },

  // one wiring for every currency control on a page
  wireCurrencyBar(el, after) {
    if (!el) return;
    el.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      this.setCurrency(b.dataset.c);
    });
    window.addEventListener('mf:currency', async (ev) => {
      for (const bar of document.querySelectorAll('.cur')) {
        for (const x of bar.querySelectorAll('button')) {
          x.setAttribute('aria-pressed', String(x.dataset.c === ev.detail));
        }
      }
      await this.paintPrices();
      if (after) after(ev.detail);
    });
  },

  /* ---------- display ---------- */
  STATUS: {
    available: { label: 'Available', dot: 'available' },
    reserved: { label: 'Reserved', dot: 'reserved' },
    pending: { label: 'At the checkout', dot: 'reserved' },
    acquired: { label: 'Collected', dot: 'acquired' },
    vaulted: { label: 'Vaulted', dot: 'vaulted' },
    sold_out: { label: 'Sold out', dot: 'acquired' },
    uninscribed: { label: 'Not yet inscribed', dot: 'uninscribed' },
    // On record, not on offer. No dot: the dots are the site's one green
    // and they say what a work costs to want. This one costs nothing yet.
    not_tokenized: { label: 'Not yet tokenized', dot: '' },
    burned: { label: 'Burned', dot: 'burned' },
  },

  // a release can be sold out and still have works back with the artist
  availability(collection) {
    const c = collection.counts || {};
    const available = c.available || 0;
    const badge = collection.sold_out ? (available ? 'Mint sold out' : 'Sold out') : null;
    return { badge, available };
  },

  // features and the vault have their own pages, everything else is a grid
  ROUTES: { genesis: '/genesis', '2022-10k': '/10k', 'the-vault': '/vault', frogdna: '/c/frogdna' },

  collectionHref(c) {
    return this.ROUTES[c.slug] || `/c/${encodeURIComponent(c.slug)}`;
  },

  collectionCard(c) {
    const e = this.escape;
    // the card is the whole page's weight, so it reads from the mirror too
    const cover = c.cover && (c.cover.image || c.cover.assets)
      ? { digital: { image: c.cover.image }, assets: c.cover.assets || null, title: c.title }
      : null;
    const n = c.counts.works || c.counts.child_works || 0;
    const bits = [c.year, c.genre, `${n} ${n === 1 ? 'work' : 'works'}`].filter(Boolean);
    if (c.counts.editions_minted) bits.push(`${c.counts.editions_minted} editions`);
    const a = this.availability(c);
    return `<a class="card" href="${this.collectionHref(c)}">
      <div class="shot">${cover ? this.img(cover, 600) : ''}</div>
      <div class="t">${e(c.title)}</div>
      <div class="m">
        ${bits.map((b) => `<span>${e(b)}</span>`).join('')}
        ${a.badge ? `<span class="badge">${e(a.badge)}</span>` : ''}
        ${a.available ? `<span><span class="dot available"></span> ${a.available} available</span>` : ''}
      </div>
      ${c.card_statement || c.statement ? `<div class="s">${e(c.card_statement || c.statement)}</div>` : ''}
    </a>`;
  },

  // The record so far, kept here rather than in the page so one edit changes it
  // everywhere it is quoted.
  // non-breaking inside each figure, so a line only ever breaks at a separator
  SALES_LINE: [
    'ATH digital sale 8.2 ETH (328 ed.)',
    'ATH painting sale $5,000 NZD',
    'av. edition 0.03 ETH',
    'av. 1/1 0.3 ETH',
  ].map((s) => s.replace(/ /g, '\u00a0')).join(' \u00b7 '),

  // groups, in the order the catalog gives them, with the locked geodetic run
  groupOrder: {
    core: ['pixelarcade', 'strip-paintings', 'artificial-flowers', 'patrimora', 'frogdna', 'composition-32', 'two-burdens', 'recursive-mind', 'hidden-landscapes', 'roads-and-rivers'],
    archive: ['seize-and-share', 'id-please'],
    geodetic: ['geodetic-onchain', 'geodetic-world', 'geodetica', 'geodetic-moments', 'geodetic-home', 'geodetic-memory'],
    studies: ['visual-language', 'panoptic', 'wallet', 'geodetic-illusions'],
    feature: ['genesis', '2022-10k'],
  },

  sortGroup(id, list) {
    const order = this.groupOrder[id];
    if (!order) return list;
    return [...list].sort((a, b) => {
      const ia = order.indexOf(a.slug), ib = order.indexOf(b.slug);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  },

  // The studies were split across two groups for no reason a reader would know.
  // They are four studies.
  STUDIES: { into: 'studies', title: 'Studies', from: ['ai-studies', 'geodetic-studies'] },

  groupsWithCollections(idx) {
    const by = {};
    for (const c of idx.collections) {
      // collector-tracked but not site canon: enumerated into the catalogue so
      // the collector register and the nightly sweep see it, never shown here
      if (c.display === false) continue;
      if (!(c.counts.works || c.counts.child_works)) continue;
      const g = this.STUDIES.from.includes(c.group) ? this.STUDIES.into : c.group;
      (by[g] = by[g] || []).push(c);
    }
    const groups = idx.groups.filter((g) => !this.STUDIES.from.includes(g.id));
    // the merged group sits where the first of its parts used to
    const at = idx.groups.findIndex((g) => this.STUDIES.from.includes(g.id));
    const merged = { id: this.STUDIES.into, title: this.STUDIES.title };
    if (at >= 0) {
      const before = idx.groups.slice(0, at).filter((g) => !this.STUDIES.from.includes(g.id)).length;
      groups.splice(before, 0, merged);
    } else {
      groups.push(merged);
    }
    return groups
      .map((g) => ({ ...g, collections: this.sortGroup(g.id, by[g.id] || []) }))
      .filter((g) => g.collections.length);
  },

  /* ---------- collectors ----------
     A small address -> slug map, so an attribution can link to the collector's
     page without loading the whole collector index to find out whether one
     exists. Someone below the threshold, or on the private list, simply has no
     entry and the name renders as plain text. */
  async collectorSlugs() {
    if (this._slugs !== undefined) return this._slugs;
    try {
      const r = await fetch('/data/collector-slugs.json');
      this._slugs = r.ok ? (await r.json()).slugs || {} : {};
    } catch (e) { this._slugs = {}; }
    return this._slugs;
  },

  collectorUrl(collector, slugs) {
    const a = collector && collector.address;
    const map = slugs || this._slugs;
    if (!a || !map) return null;
    const slug = map[a.toLowerCase()];
    return slug ? `https://collectors.mintface.art/${encodeURIComponent(slug)}` : null;
  },

  /* Names chosen since the catalogue was last built.
   *
   * The catalogue and the register are nightly files, and a name is not a
   * nightly thing: a collector sets one and expects to see it. So the ones set
   * since are published on their own ... a few kilobytes, cached at the edge
   * for half a minute ... and laid over the record the way the live TAO board
   * already is on a collector page.
   *
   * A page that cannot reach it shows the name the record was built with. A
   * little behind, and never wrong in kind. */
  async names() {
    if (this._names !== undefined) return this._names;
    try {
      const r = await fetch('https://mintface.art/api/names', { headers: { accept: 'application/json' } });
      this._names = r.ok ? (await r.json()).names || {} : {};
    } catch (e) { this._names = {}; }
    return this._names;
  },

  /**
   * What to call a collector.
   * The order is the register's, and it is the same everywhere: the name Ryan
   * wrote down, then the name they chose, then their ENS, then the address.
   * @param names  MF.names(), where the caller has awaited it
   */
  collectorName(collector, names) {
    if (!collector) return null;
    const chosen = (names || this._names || {})[String(collector.address || '').toLowerCase()];
    return collector.display_name || chosen || collector.ens || this.shortAddress(collector.address);
  },

  shortAddress(a) {
    return a ? a.slice(0, 6) + '...' + a.slice(-4) : null;
  },

  /* A phone or a tablet, for the one line that only makes sense there: the
     wallet is easiest linked on a computer, and then X is all you need here. */
  isMobile() {
    try { return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }
    catch (e) { return false; }
  },

  date(ts, opts) {
    if (!ts) return null;
    const d = new Date(ts);
    if (isNaN(d)) return null;
    return d.toLocaleDateString('en-NZ', opts || { day: 'numeric', month: 'long', year: 'numeric' });
  },

  year(work, collection) {
    if (work.year) return String(work.year);
    const m = work.minted_onchain || work.minted || work.digital?.genesis_timestamp;
    if (m) { const y = new Date(m).getFullYear(); if (!isNaN(y)) return String(y); }
    return collection?.year || null;
  },

  /* ---------- live listings ---------- */
  // The listing is the price. Where a work is listed on chain that figure wins
  // over the catalogue's NZD: the catalogue records what a work was offered at,
  // the listing is what someone can actually pay for it this minute. Written by
  // scripts/sync-listings.mjs. A missing or stale file is not an error, the page
  // simply falls back to the catalogue.
  async listings() {
    if (this._listings !== undefined) return this._listings;
    try {
      const r = await fetch('/data/listings.json');
      this._listings = r.ok ? await r.json() : null;
    } catch (e) { this._listings = null; }
    return this._listings;
  },

  listingFor(work, listings) {
    const L = listings || this._listings;
    if (!L || !L.works || !work) return null;
    return L.works[work.id] || null;
  },

  // listings are denominated in ETH; everything downstream thinks in NZD, so the
  // conversion happens once here and the rest of the money code is untouched
  listingNzd(listing, fx) {
    if (!listing || listing.price_eth == null) return null;
    const f = fx || {};
    if (!f.eth) return null;
    return listing.price_eth / f.eth;
  },

  /* ---------- marketplace marks ---------- */
  // The fine-print row at the foot of a work page: collect it where it trades,
  // verify it on chain. Ethereum only, because Etherscan is, and only once
  // there is a token to point at ... an unminted work has nothing to link to.
  marks(work) {
    const d = work.digital || {};
    if (d.chain !== 'ethereum' || !d.contract) return null;
    const isSet = work.token_ids && work.token_ids.length > 1;
    /* A lazy-minted work has no token on chain yet, but it does have a real
       item page: that page is where it is bought, and buying it is what mints
       it. So OpenSea still stands and Etherscan does not ... there is nothing
       there to verify until someone collects it. */
    const unminted = d.minted === false;
    return {
      // a set has no single item page, so both marks fall back to the contract
      opensea: isSet
        ? `https://opensea.io/assets/ethereum/${d.contract}`
        : (d.token_id != null ? `https://opensea.io/item/ethereum/${d.contract}/${d.token_id}` : null),
      etherscan: unminted ? null : (isSet
        ? `https://etherscan.io/token/${d.contract}`
        : `https://etherscan.io/token/${d.contract}?a=${d.token_id}`),
    };
  },

  /* ---------- chain links ---------- */
  links(work) {
    const d = work.digital || {};
    const out = [];
    const isSet = work.token_ids && work.token_ids.length > 1;
    if (d.chain === 'ethereum' && d.contract) {
      out.push(['Etherscan', isSet
        ? `https://etherscan.io/token/${d.contract}`
        : `https://etherscan.io/token/${d.contract}?a=${d.token_id}`]);
      out.push(['OpenSea', isSet
        ? `https://opensea.io/assets/ethereum/${d.contract}`
        : `https://opensea.io/item/ethereum/${d.contract}/${d.token_id}`]);
    }
    if (work.links && work.links.site) out.push(['Project site', work.links.site]);
    if (d.chain === 'bitcoin' && d.inscription_id) {
      out.push(['Ordinals', `https://ordinals.com/inscription/${d.inscription_id}`]);
      out.push(['Gamma', `https://gamma.io/inscription/${d.inscription_id}`]);
    }
    if (d.chain === 'bitcoin' && d.asset) {
      out.push(['Tokenscan', `https://cp20.tokenscan.io/asset/${d.asset}`]);
    }
    if (work.wrapped && work.wrapped.links) {
      if (work.wrapped.links.opensea) out.push(['OpenSea, wrapped', work.wrapped.links.opensea]);
      if (work.wrapped.links.emblem) out.push(['EmblemVault', work.wrapped.links.emblem]);
    }
    if (work.mint_tx && !isSet) out.push(['Mint transaction', `https://etherscan.io/tx/${work.mint_tx}`]);
    return out;
  },

  /* ---------- loading ---------- */
  // A hairline across the top and a small percentage. It counts the artwork,
  // not the page: images are what people wait for here.
  progress: {
    el: null, total: 0, done: 0,

    mount() {
      if (this.el) return this.el;
      const d = document.createElement('div');
      d.className = 'progress';
      d.innerHTML = '<div class="fill"></div><div class="pct"></div>';
      document.body.appendChild(d);
      this.el = d;
      return d;
    },

    watch(root) {
      const imgs = [...(root || document).querySelectorAll('img, object.live, video')];
      // Two things never resolve and would hold the bar open forever: a lazy
      // tile that is not scrolled to yet, and the still inside an <object>,
      // which a browser only loads if the object itself fails.
      const pending = imgs.filter((n) => {
        if (n.loading === 'lazy') return false;
        // anything nested inside an <object> is that object's fallback, and a
        // browser only loads fallback content when the object itself fails
        if (n.parentElement && n.parentElement.closest('object')) return false;
        return !(n.tagName === 'IMG' && n.complete);
      });
      if (!pending.length) return;
      this.mount().classList.add('on');
      this.total = pending.length;
      this.done = 0;
      this.paint();
      for (const n of pending) {
        const tick = () => this.tick();
        n.addEventListener('load', tick, { once: true });
        n.addEventListener('error', tick, { once: true });
        if (n.tagName === 'VIDEO') n.addEventListener('loadeddata', tick, { once: true });
      }
      // never leave the bar hanging on a source that answers slowly
      clearTimeout(this._giveUp);
      this._giveUp = setTimeout(() => this.finish(), 8000);
    },

    tick() {
      this.done += 1;
      this.paint();
      if (this.done >= this.total) setTimeout(() => this.finish(), 260);
    },

    paint() {
      if (!this.el) return;
      const pct = this.total ? Math.min(100, Math.round((this.done / this.total) * 100)) : 0;
      this.el.querySelector('.fill').style.width = pct + '%';
      this.el.querySelector('.pct').textContent = pct + '%';
    },

    finish() {
      clearTimeout(this._giveUp);
      if (!this.el) return;
      this.el.querySelector('.fill').style.width = '100%';
      this.el.querySelector('.pct').textContent = '';
      this.el.classList.remove('on');
      this.total = this.done = 0;
    },
  },


  /* ---------- wallet signing ----------
     Three features on this site ask a wallet to sign a sentence: the nudges,
     the notes and the room. They all come through here, because everything
     that goes wrong with signing goes wrong the same way for all three.

     Two things this does that a bare request does not.

     The message is hex-encoded first. personal_sign is specified to take hex,
     and MetaMask happens to accept a UTF-8 string and convert it, which is why
     handing it one appears to work. Anything relaying the call rather than
     handling it ... WalletConnect, a hardware bridge, a wallet behind another
     wallet ... is under no obligation to guess, and a request that cannot be
     decoded is a request that never reaches the device. The bytes signed are
     identical either way, so nothing the server verifies changes.

     And it says when it is waiting. A hardware wallet can sit on a request for
     half a minute, or forever if its prompt opened behind something, and a
     button that has gone quiet is indistinguishable from a button that is
     broken. The caller is told the moment the request goes out, told again if
     the wallet has said nothing for a while, and told exactly what happened if
     it refuses. */
  /* What a wallet actually said, dug out.
   *
   * A relayed refusal arrives wrapped: the useful sentence is often on
   * err.data or nested a level down, and the outer message is the generic one
   * the wallet showed the person ... `an error occurred`, which tells nobody
   * anything. Whatever is specific gets shown, with the code, because a code
   * is the one thing that can be looked up. */
  whyFailed(err) {
    const bits = [];
    const push = (v) => { const t = String(v || '').trim(); if (t && !bits.includes(t)) bits.push(t); };
    try {
      push(err && err.message);
      const d = err && err.data;
      if (d) { push(typeof d === 'string' ? d : d.message); }
      if (err && err.cause) push(err.cause.message || err.cause);
      if (err && err.code != null) push(`code ${err.code}`);
    } catch (e) { /* nothing more to say */ }
    return (bits.join(' · ') || String(err)).slice(0, 200);
  },

  /* ---------- EIP-55, because the spec says so ----------
   *
   * The address line of an EIP-4361 message is defined as an EIP-55
   * checksummed address. We were printing whatever spelling the wallet handed
   * back, which is exactly right for telling a wallet which of its accounts to
   * sign with and exactly wrong for a line whose shape is part of the grammar:
   * a wallet whose session returns lowercase gave us a message that is not
   * EIP-4361, and a wallet strict enough to check is one that shows it as
   * plain text and then refuses to sign it as a sign-in.
   *
   * So the checksum is computed here rather than trusted from anywhere, which
   * needs keccak-256 ... twenty bytes hashed once per sign-in, so it is
   * written to be obviously right rather than quick. Checked against the
   * EIP-55 vectors and against viem's getAddress over three thousand random
   * addresses in scripts/chat/test-siwe.mjs; the server uses viem, so the two
   * cannot drift without that failing.
   */
  keccak: (() => {
    const M = (1n << 64n) - 1n;
    const rotl = (x, n) => ((x << n) | (x >> (64n - n))) & M;
    const RC = [
      0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
      0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
      0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
      0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
      0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
      0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n];
    const ROT = [
      0n, 1n, 62n, 28n, 27n, 36n, 44n, 6n, 55n, 20n, 3n, 10n, 43n, 25n, 39n,
      41n, 45n, 15n, 21n, 8n, 18n, 2n, 61n, 56n, 14n];

    function f1600(A) {
      for (let r = 0; r < 24; r += 1) {
        const C = new Array(5);
        for (let x = 0; x < 5; x += 1) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
        for (let x = 0; x < 5; x += 1) {
          const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1n);
          for (let y = 0; y < 25; y += 5) A[x + y] ^= D;
        }
        const B = new Array(25);
        for (let x = 0; x < 5; x += 1) {
          for (let y = 0; y < 5; y += 1) {
            B[y + 5 * (((2 * x) + (3 * y)) % 5)] = rotl(A[x + (5 * y)], ROT[x + (5 * y)]);
          }
        }
        for (let y = 0; y < 25; y += 5) {
          for (let x = 0; x < 5; x += 1) {
            A[y + x] = B[y + x] ^ (~B[y + ((x + 1) % 5)] & B[y + ((x + 2) % 5)]) & M;
          }
        }
        A[0] ^= RC[r];
      }
    }

    function keccak256(bytes) {
      const RATE = 136;
      const A = new Array(25).fill(0n);
      const padded = new Uint8Array(Math.ceil((bytes.length + 1) / RATE) * RATE);
      padded.set(bytes);
      padded[bytes.length] = 0x01;
      padded[padded.length - 1] |= 0x80;
      for (let off = 0; off < padded.length; off += RATE) {
        for (let i = 0; i < RATE / 8; i += 1) {
          let lane = 0n;
          for (let b = 7; b >= 0; b -= 1) lane = (lane << 8n) | BigInt(padded[off + (i * 8) + b]);
          A[i] ^= lane;
        }
        f1600(A);
      }
      let out = '';
      for (let i = 0; i < 4; i += 1) {
        const le = A[i].toString(16).padStart(16, '0');
        for (let b = 7; b >= 0; b -= 1) out += le.slice(b * 2, (b * 2) + 2);
      }
      return out;
    }

    return keccak256;
  })(),

  /** Whether this page has been asked to keep evidence. */
  debugging() {
    try { return new URLSearchParams(location.search).get('debug') === '1'; } catch (e) { return false; }
  },

  /** What the wallet actually said, written where it can be read back. Never
      throws and never blocks: it is a note left behind a failure that has
      already been reported to the person in front of it. */
  report(shown, raw, what) {
    if (!this.debugging()) return;
    const pick = (v) => { try { return v == null ? null : String(v).slice(0, 400); } catch (e) { return null; } };
    const body = {
      action: 'note',
      what: what || 'sign',
      shown: pick(shown && shown.message),
      code: raw && (raw.code != null ? String(raw.code) : null),
      raw: pick(raw && raw.message),
      data: pick(raw && raw.data && (typeof raw.data === 'string' ? raw.data : raw.data.message)),
      cause: pick(raw && raw.cause && (raw.cause.message || raw.cause)),
      sent: this.lastSign || null,
      ua: pick(typeof navigator !== 'undefined' ? navigator.userAgent : null),
      at: new Date().toISOString(),
    };
    try {
      fetch(`${this.ART}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        credentials: 'include', keepalive: true, body: JSON.stringify(body),
      }).catch(() => {});
    } catch (e) { /* a note that cannot be left is still only a note */ }
  },

  /** An address as EIP-55 spells it. Anything that is not an address comes
      back untouched, because this is called on the way into a message and a
      sentence with a mangled address in it is worse than one with a plain
      address in it. */
  checksum(address) {
    const h = String(address || '').replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(h)) return String(address || '');
    const k = this.keccak(new TextEncoder().encode(h));
    let out = '0x';
    for (let i = 0; i < 40; i += 1) out += (parseInt(k[i], 16) >= 8 ? h[i].toUpperCase() : h[i]);
    return out;
  },

  toHex(text) {
    const bytes = new TextEncoder().encode(String(text));
    let out = '0x';
    for (const b of bytes) out += b.toString(16).padStart(2, '0');
    return out;
  },

  /* ---------- saying how it went ----------
   *
   * Every wallet step reports its outcome, and a failure may never leave the
   * page looking exactly as it did before. That rule is written here because
   * three separate features broke it in the same way and each looked like a
   * different bug: Studio's artist gate, a room that could not read a wallet's
   * standing, and "Is this you?" on a collector page ... which set its reason
   * into a line that only exists while the name editor is open, and threw it
   * away every other time. What a person sees in all three is a button that
   * does nothing, so they press it again. That is the loop.
   *
   * The hole was always the same shape: a page holding a message with nowhere
   * to put it. So the line is not something a page may forget to draw. Draw one
   * and this writes into it; draw none and this puts one where the message
   * belongs. A page chooses where its reasons appear, never whether they do.
   *
   * @param host  the element the line lives in, or its id
   * @param text  what happened, in one line. Empty clears it.
   */
  say(host, text, bad) {
    if (typeof document === 'undefined') return false;
    const at = typeof host === 'string' ? document.getElementById(host) : host;
    if (!at) return false;
    let el = at.matches && at.matches('[data-say]') ? at : at.querySelector('[data-say]');
    if (!el) {
      el = document.createElement('div');
      el.setAttribute('data-say', '');
      at.appendChild(el);
    }
    el.textContent = text || '';
    el.className = `said${bad ? ' bad' : ''}`;
    el.hidden = !text;
    return true;
  },

  /**
   * @param message  the sentence, as the server will rebuild it
   * @param address  the wallet, lowercased
   * @param onState  (state, detail) => void ... 'requested' | 'slow' | 'signed' | 'failed'
   */
  /**
   * Which chain the connected wallet is actually on, as a decimal string.
   *
   * WHY THIS IS NOT JUST 1. A wallet that parses EIP-4361 ... which is the
   * whole reason for sending EIP-4361 ... reads the Chain ID line and checks it
   * against the chain it is currently on. Say 1 to a wallet sitting on Base and
   * it draws the sheet perfectly, because the sheet is the message, and then
   * refuses at Confirm with a house error that names nothing.
   *
   * Nothing here cares what chain they are on. The signature is over a
   * sentence; no transaction follows it; the TAO is read from the register by
   * the server afterwards. So the message says where the wallet is rather than
   * asking it to be somewhere, and there is nothing left to mismatch.
   */
  async chain() {
    /* NOT OVER THE RELAY. The session already says which chain it is on ...
       its accounts are `eip155:1:0x...` ... and asking anyway sends an
       eth_chainId down the wire seconds before the signature. That method is
       not in the namespace this site negotiates, so the wallet is handed a
       request it never agreed to serve, immediately before the one it did.
       Some wallets answer it, some refuse it, and a refusal arriving in the
       middle of a sign-in is a wallet showing an error about something the
       person never asked for. Read what we already hold instead. */
    /* ON THE RELAY THE ANSWER IS THE CHAIN WE PINNED, and it has to be.
       The session is negotiated for eip155:1 and the request is routed to
       eip155:1 ... so a message naming any other chain names one the signature
       is not being asked for, and a wallet that validates the pair refuses it.
       That is what reading accounts[0] risked: a wallet answering with several
       chains puts whichever it likes first, and the message would have quietly
       followed it away from the request. The accounts are read only to say
       whether the chain we pinned is in there at all. */
    if (this.wc.is(this._wallet)) return this.wc.chainOf() === null ? '1' : this.wc.ROUTED;
    const provider = this._wallet && this._wallet.provider;
    try {
      const hex = await provider.request({ method: 'eth_chainId' });
      const n = typeof hex === 'string' && hex.startsWith('0x') ? parseInt(hex, 16) : Number(hex);
      if (Number.isFinite(n) && n > 0) return String(n);
    } catch (e) { /* a provider that will not say gets the one we always sent */ }
    return '1';
  },

  /**
   * Put the wallet on a chain before it signs, or stop. A transaction sent from
   * the wrong network still goes: it pays an address with no contract behind
   * it, on a chain nobody here is watching, and it can't be fetched back. So a
   * refused switch ends it here, and the wallet's own word is checked after.
   *
   * The relay is never asked, for the reason chain() gives. It's pinned to
   * mainnet, so mainnet needs nothing and anything else it can't reach.
   */
  async onChain(id) {
    const want = Number(id);
    const name = want === 1 ? 'Ethereum' : want === 11155111 ? 'Sepolia' : `chain ${want}`;
    const wrong = () => new Error(`Your wallet is on another network. Switch it to ${name} and try again.`);
    if (this.wc.is(this._wallet)) {
      if (want !== 1) throw wrong();
      return;
    }
    const provider = (this._wallet && this._wallet.provider) || window.ethereum;
    const now = async () => {
      const hex = await provider.request({ method: 'eth_chainId' });
      return typeof hex === 'string' && hex.startsWith('0x') ? parseInt(hex, 16) : Number(hex);
    };
    if ((await now()) === want) return;
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${want.toString(16)}` }] });
    } catch (e) { throw wrong(); }
    if ((await now()) !== want) throw wrong();
  },

  /**
   * How the connected wallet writes this address. Its own answer, asked for,
   * rather than a checksum computed here ... a wallet that returns lowercase
   * should be handed lowercase, and one that returns EIP-55 should be handed
   * that. Falls back to what it was given, which is what it always sent.
   */
  async spelling(address) {
    const want = String(address || '').toLowerCase();
    if (this.wc.is(this._wallet)) {
      const exact = this.wc.exact(address);
      if (exact) return exact;
    }
    /* And never over the relay either, for the same reason: eth_accounts is
       not in the namespace, and the session's own list is the better answer
       anyway. `exact` above has already read it; there is nothing left here
       for a WalletConnect wallet to be asked. */
    if (this.wc.is(this._wallet)) return address;
    const provider = this._wallet && this._wallet.provider;
    try {
      const accounts = await provider.request({ method: 'eth_accounts' });
      for (const a of accounts || []) {
        if (String(a).toLowerCase() === want) return String(a);
      }
    } catch (e) { /* a provider that will not say keeps the spelling it got */ }
    return address;
  },

  async sign(message, address, onState = () => {}) {
    /* The provider we connected through, not whatever holds window.ethereum by
       now. With two extensions installed those are routinely not the same
       object, and a signature sent to the one that does not hold the account is
       a request that goes out and never comes back. */
    const provider = (this._wallet && this._wallet.provider) || (typeof window !== 'undefined' ? window.ethereum : null);
    if (!provider) {
      const e = new Error('No wallet is answering in this browser.');
      onState('failed', e.message);
      throw e;
    }
    const data = this.toHex(message);
    const relay = this.wc.is(this._wallet);
    /* SPELLED THE WAY THE WALLET SPELLS IT, on every rail.
     *
     * This site lowercases addresses everywhere, because a wallet is one
     * wallet however it is written and a register keyed on mixed case is a
     * register with two of everybody in it. But `params[1]` of a personal_sign
     * is not ours to normalise: it is the wallet being told which of its
     * accounts to sign with, and a bridge that looks that up with `===`
     * against its own checksummed spelling simply does not find it.
     *
     * What that failure looks like is the whole reason this is here. The sheet
     * renders ... it is drawn from the message, and the message is fine ... and
     * then Confirm fails with a house error that names nothing, on a wallet
     * holding the key, which reads as the message being rejected when it is
     * the account lookup. Rainbow's in-app browser is where it was found; the
     * relay had the same bug and got the same fix one rail earlier.
     *
     * The message still says the lowercase spelling, because that is what the
     * server rebuilds and verifies. Only the account named on the request
     * changes, and a signature is over the message. */
    const who = await this.spelling(address);
    /* WHAT WE ACTUALLY SENT, KEPT.
     *
     * A wallet that fails with `an error occurred` has told us nothing, and on
     * a phone there is no console to go and look in. So the request is written
     * down as it went out ... the exact characters, the exact bytes, the exact
     * account named ... and hung on the failure, where a surface can put it
     * in front of somebody who can screenshot it. */
    this.lastSign = {
      message, hex: data, account: who, address,
      wallet: (this._wallet && this._wallet.info && this._wallet.info.name) || 'unknown',
      rail: relay ? 'walletconnect' : 'injected',
      bytes: (data.length - 2) / 2,
      at: new Date().toISOString(),
    };
    try { console.debug('[mintface] signing', this.lastSign); } catch (e) { /* no console */ }
    onState('requested');
    // a hardware wallet is slow, and a prompt that opened behind the window is
    // slower still. Say so rather than letting it read as a dead button.
    const slow = setTimeout(() => onState('slow'), 12000);
    try {
      /* THE CHAIN IS NAMED ON THE REQUEST, not left to a default.
         universal-provider routes a request to a chain in the session, and a
         request with no chain on it is one the relay has to guess the
         destination of ... which it declines to do. Every injected provider
         takes the two-argument form as one argument and ignores the rest, so
         this is one call either way. */
      let signature;
      if (relay) {
        /* THE WALLET IS OFFERED, NOT SUMMONED.
         *
         * This used to switch to the wallet app the instant the request was
         * started, which was a race and lost it: `provider.request` returns a
         * promise, the publish to the relay is still in flight, and iOS
         * freezes this page the moment another app comes forward. So the
         * wallet opened with nothing waiting for it and sat on `loading`
         * forever ... which is worse than the problem it was solving, because
         * a request nobody can answer never times out into anything either.
         *
         * A tap is the fix and also the better manners. The way back is
         * handed to the surface, which puts a button in front of somebody
         * once the request is genuinely on its way; a tap is a gesture, and
         * iOS trusts those with app switches in a way it does not trust a
         * page that decided by itself. */
        const ask = provider.request({ method: 'personal_sign', params: [data, who] }, `eip155:${MF.wc.ROUTED}`);
        /* IT WENT OUT, noted at the moment it went out rather than only if it
           comes back badly. The difference between `the wallet refused` and
           `the wallet never answered` is the whole diagnosis, and only one of
           those two ever reaches a catch. */
        this.report({ message: 'sent' }, null, 'sign-issued');
        const open = MF.touch() ? MF.wc.back() : null;
        if (open) onState('requested', null, { open, wallet: MF.wc.peerName() });
        /* AND A RELAY REQUEST CANNOT WAIT FOREVER.
         *
         * A wallet that shows its own error and answers nothing leaves this
         * promise pending for the life of the page: no catch runs, nothing is
         * said, and the page sits on `approve the sign-in` over a wallet that
         * has already given up. Three minutes is longer than anybody spends
         * reading a sentence and short enough to be a failure somebody is
         * still in front of. */
        signature = await Promise.race([ask, new Promise((_, no) => setTimeout(() => {
          const e = new Error(`${MF.wc.peerName()} never answered the signature. Open it and try again.`);
          e.code = 'no-answer';
          no(e);
        }, 180000))]);
      } else {
        signature = await provider.request({ method: 'personal_sign', params: [data, who] });
      }
      if (!signature || typeof signature !== 'string' || !signature.startsWith('0x')) {
        const e = new Error('The wallet answered without a signature.');
        e.code = 'no-signature';
        throw e;
      }
      onState('signed');
      return signature;
    } catch (err) {
      // EIP-1193 says what happened; wallets are inconsistent about the text
      const code = err && (err.code ?? (err.data && err.data.code));
      const why = code === 'no-signature' ? err.message
        : code === 4001 ? 'Signature refused in the wallet.'
        : code === -32002 ? 'The wallet already has a request waiting. Open it and answer that one first.'
          : code === 4900 || code === 4100 ? 'The wallet is not connected to this site. Reconnect and try again.'
            : `The wallet could not sign: ${this.whyFailed(err)}`;
      onState('failed', why);
      const out = new Error(why);
      out.code = code;
      out.sent = this.lastSign;
      /* EVIDENCE, WHEN IT IS ASKED FOR.
       *
       * A wallet that refuses with a house error has said nothing, and on a
       * phone there is no console to open. Five rounds of this have been spent
       * reasoning about what the wallet might have meant, which is the wrong
       * way to fix anything.
       *
       * So `?debug=1` on the URL, and the refusal is written down where it can
       * be read back: the wallet's own code, message and data, alongside the
       * sentence we composed. Off by default and opt-in by hand, because a
       * page that quietly posts what your wallet said to a server is a page
       * doing something nobody asked it to. Nothing private is in it ... the
       * message is the one the wallet just showed, and the address is on the
       * leaderboard. */
      this.report(out, err);
      throw out;
    } finally {
      clearTimeout(slow);
    }
  },

  /* ---------- finding the wallet ----------
     window.ethereum is a single slot and every extension wants it. Install two
     and they fight: one wins, one wraps the other, and the loser's accounts are
     unreachable through a name that looks like it should work. A request sent
     to the wrong provider does not error ... it goes somewhere and never comes
     back, which is exactly what a dead button looks like.

     EIP-6963 exists for this. Instead of reading the slot, we ask the page and
     every wallet that is listening announces itself, so two wallets are two
     entries rather than one collision. window.ethereum stays as the fallback
     for anything too old to answer, and if nothing answers at all we can say
     that plainly rather than guessing. */
  _found: null,

  listenForWallets() {
    if (this._found) return this._found;
    const found = new Map();
    this._found = found;
    try {
      window.addEventListener('eip6963:announceProvider', (ev) => {
        const d = ev && ev.detail;
        if (d && d.info && d.provider) found.set(d.info.uuid || d.info.rdns, d);
      });
      window.dispatchEvent(new Event('eip6963:requestProvider'));
    } catch (e) { /* an old browser, or none of this exists ... the fallback covers it */ }
    return found;
  },

  /* A PHONE IS NOT A BROWSER WITH A MISSING EXTENSION.
   *
   * Every wallet answer this file gives assumed a desktop: install one, switch
   * it on for this site, check it is not fighting another. On an iPhone none
   * of that is advice, it is a description of a thing that does not exist.
   * Safari has no extension to install and never will have this one, so a page
   * that says `no wallet is answering, check your extension` has told a
   * phone-first collector that the site is not for them. */
  touch() {
    try { return window.matchMedia('(hover: none) and (pointer: coarse)').matches; }
    catch (e) { return false; }
  },

  /* THE WAY IN, ON A PHONE, WITHOUT A RELAY.
   *
   * A wallet app on iOS carries its own browser, and every one of them takes a
   * link that opens this page inside it. There, window.ethereum exists and the
   * whole of the rest of this file works exactly as it does on a desktop: one
   * connect, one signature, and the board is writable from a phone.
   *
   * It is not WalletConnect. WalletConnect would keep the reader in Safari and
   * pair with the wallet over a relay, which is better and needs a project id
   * and an SDK this site does not have. This needs neither and unblocks the
   * same people today, which is the trade while the other is unbuilt.
   */
  walletLinks(url) {
    const here = String(url || (typeof location !== 'undefined' ? location.href : ''));
    let bare = here.replace(/^https?:\/\//, '');
    const enc = encodeURIComponent(here);
    return [
      { name: 'Rainbow', url: `https://rnbwapp.com/dapp?url=${enc}` },
      { name: 'MetaMask', url: `https://metamask.app.link/dapp/${bare}` },
      { name: 'Coinbase Wallet', url: `https://go.cb-w.com/dapp?cb_url=${enc}` },
      { name: 'Trust', url: `https://link.trustwallet.com/open_url?url=${enc}` },
    ];
  },

  /* What this browser looks like from inside the page, in one line somebody
     can read back over a message. Every wallet problem that is not the page is
     visible here: nothing installed, an extension switched off for this site,
     two fighting over one slot, or a page served insecurely. */
  async walletWhy() {
    const r = await this.walletReport();
    const bits = [];
    bits.push(r.announced.length ? `Wallets answering: ${r.announced.join(', ')}` : 'No wallet announced itself');
    bits.push(r.injected ? `window.ethereum: ${r.injectedName}${r.stacked ? `, with ${r.stacked} stacked behind it` : ''}` : 'window.ethereum: absent');
    if (!r.secure) bits.push('This page is not on a secure origin, which stops extensions injecting');
    if (!r.count) bits.push('Nothing to connect to. Check the extension is enabled for mintface.art, then reload.');
    return bits.join(' \u00b7 ');
  },

  /* ---------- WalletConnect, the second rail ----------
   *
   * THREE RAILS AND NO DEAD END AT ANY LAYER.
   *
   *   a wallet in the browser   ->  the picker, as it has always been
   *   none, and a relay         ->  WalletConnect: the reader stays here
   *   none, and no relay        ->  open this page inside the wallet's browser
   *
   * The middle one is the one that was missing, and it is the only one that
   * keeps somebody in Safari: they press CONNECT, their wallet opens, they
   * approve, and they come back to the page they were already reading with a
   * session on it. The third rail is what happens when the relay cannot be
   * reached, and it is a worse answer rather than no answer.
   *
   * The project id is public by design ... it identifies this dapp to the
   * relay and authorises nothing ... so it is here rather than in a build-time
   * substitution this static site has no step to perform. It is also set in
   * both Vercel projects as NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID, which is a
   * name from a framework this site does not use: nothing inlines it into a
   * static file, so the server can read it and the browser never could. The
   * constant below is what the browser actually uses; `window.MF_WC_PROJECT`
   * overrides it if a build step ever wants to.
   */
  wc: {
    PROJECT: 'aefe66ac50fb0c1c2de0e3e3c8e76d73',
    SRC: '/vendor/walletconnect.js',
    _sdk: null,
    _provider: null,

    id() {
      try { return String(window.MF_WC_PROJECT || this.PROJECT); } catch (e) { return this.PROJECT; }
    },

    /* Fetched the first time somebody needs it and never before: a reader with
       a wallet in their browser pays nothing for this at all. */
    load() {
      if (this._sdk) return this._sdk;
      this._sdk = new Promise((done, fail) => {
        if (window.MF_WC) { done(window.MF_WC); return; }
        const el = document.createElement('script');
        el.src = this.SRC;
        el.async = true;
        el.onload = () => (window.MF_WC ? done(window.MF_WC) : fail(new Error('WalletConnect did not load')));
        el.onerror = () => fail(new Error('WalletConnect did not load'));
        document.head.appendChild(el);
      }).catch((e) => { this._sdk = null; throw e; });
      return this._sdk;
    },

    async provider() {
      if (this._provider) return this._provider;
      const sdk = await this.load();
      this._provider = await sdk.UniversalProvider.init({
        projectId: this.id(),
        metadata: {
          name: 'MintFace',
          description: 'The Artist Virtual Studio',
          url: location.origin,
          icons: [`${location.origin}/apple-touch-icon.png`],
        },
      });
      return this._provider;
    },

    /* Where a wallet is sent, with the pairing it has to answer. The same four
       apps the third rail offers, because they are the same four wallets ...
       what changes is that this link carries a session to approve rather than
       a page to open. */
    links(uri) {
      const q = encodeURIComponent(uri);
      return [
        { name: 'Rainbow', url: `https://rnbwapp.com/wc?uri=${q}` },
        { name: 'MetaMask', url: `https://metamask.app.link/wc?uri=${q}` },
        { name: 'Coinbase Wallet', url: `https://go.cb-w.com/wc?uri=${q}` },
        { name: 'Trust', url: `https://link.trustwallet.com/wc?uri=${q}` },
      ];
    },

    /* WHICH WALLET, REMEMBERED ... and where to go to reach it again.
     *
     * A signature sent over the relay arrives in the wallet as a notification
     * and nothing more. On a desktop that is fine, the wallet is a window. On
     * a phone it means the page says `check your wallet` to somebody looking
     * at Safari, and the sheet they are being asked about is behind an app
     * they have to go and find. One tap becomes three, and the third one is a
     * guess.
     *
     * So the app that was used to pair is written down, and the signature step
     * goes back to it. Written on the press rather than inferred, because a
     * link somebody did not take is not a wallet they have. */
    WALLET_KEY: 'mf_wc_app',
    chose(name) {
      try { localStorage.setItem(this.WALLET_KEY, String(name)); } catch (e) { /* private mode */ }
    },
    /** WHERE THE WALLET ITSELF SAYS TO COME BACK TO.
     *
     * A session's peer metadata carries a redirect: a native scheme like
     * `rainbow://` and sometimes a universal link. That is the wallet telling
     * us how to reach it, and it beats any list we could keep ... it is right
     * for wallets we have never heard of, and it stays right when one of them
     * changes its links.
     *
     * The native scheme is the one to use. A custom scheme switches apps and
     * leaves this page exactly as it was, which matters enormously: the sign
     * request is a promise waiting on this page, and a page that goes away
     * takes the request with it. */
    back() {
      try {
        const r = this._provider && this._provider.session
          && this._provider.session.peer && this._provider.session.peer.metadata
          && this._provider.session.peer.metadata.redirect;
        if (r && r.native) return { url: String(r.native), scheme: true };
        if (r && r.universal) return { url: String(r.universal), scheme: false };
      } catch (e) { /* no session, or a wallet that said nothing */ }
      /* Nothing from the wallet: the app we were told was pressed, as its own
         scheme. Never the https homepage ... iOS hands a bare universal link
         back to Safari as often as to the app, and that navigation unloads
         this page and kills the request it was waiting on. */
      let name = null;
      try { name = localStorage.getItem(this.WALLET_KEY); } catch (e) { /* nothing kept */ }
      const scheme = ({
        Rainbow: 'rainbow://',
        MetaMask: 'metamask://',
        'Coinbase Wallet': 'cbwallet://',
        Trust: 'trust://',
      })[name];
      return scheme ? { url: scheme, scheme: true } : null;
    },


    /* ---------- COMING BACK ----------
     *
     * The whole rail turns on leaving this browser and returning to it, and
     * iOS does not leave a page running while you are gone. Safari freezes the
     * tab; the socket to the relay goes with it. So a wallet that approves
     * while you are looking at it publishes the approval to a relay this page
     * is no longer listening to, and when you come back the page is still
     * waiting for an answer that has already been given. Nothing errors.
     * Nothing advances. It is the quietest failure in the whole flow.
     *
     * `connect()` does not recover from this on its own, so on return the
     * relay is restarted and the session is looked for directly. Whichever
     * arrives first ... the original promise or what we find on waking ... is
     * the answer, and the loser is dropped.
     *
     * This lives here, once, because every surface has the same gap and none
     * of them should have to know about it.
     */
    async onReturn(p, ms = 25000) {
      const woke = [];
      const listen = (name, fn) => { window.addEventListener(name, fn); woke.push([name, fn]); };
      let nudge = () => {};
      const done = () => { for (const [n, f] of woke) window.removeEventListener(n, f); };
      /* pageshow catches a tab restored from the back/forward cache, which is
         what Safari often hands back; visibilitychange catches the ordinary
         app switch; focus catches the rest. All three, because which one fires
         is not a thing to be confident about across iOS versions. */
      const out = new Promise((settle) => {
        nudge = () => { if (!document.hidden) settle('woke'); };
        listen('pageshow', nudge);
        listen('visibilitychange', nudge);
        listen('focus', nudge);
      });
      const found = await Promise.race([out, new Promise((r) => setTimeout(() => r(null), ms))]);
      done();
      if (found !== 'woke') return null;
      /* Back in the foreground. Put the socket up again before asking what it
         knows, and do not let a relay that will not come back hold the page:
         the original promise is still running underneath this. */
      try {
        const relayer = p && p.client && p.client.core && p.client.core.relayer;
        if (relayer && !relayer.connected) {
          await Promise.race([relayer.restartTransport(), new Promise((r) => setTimeout(r, 6000))]);
        }
      } catch (e) { /* the poll below is the part that matters */ }
      /* And then simply look. An approval that landed while we were away is a
         session sitting in the client's own store, whether or not the promise
         that was waiting for it ever hears. */
      for (let i = 0; i < 40; i += 1) {
        const a = this.account(p);
        if (a && this.grants(p, 'personal_sign')) return a;
        try {
          const all = p && p.client && p.client.session && p.client.session.getAll();
          if (all && all.length) {
            const live = all[all.length - 1];
            if (live && live.topic) {
              try { await p.setDefaultChain(`eip155:${this.ROUTED}`); } catch (e2) { /* later */ }
              const acc = this.account(p);
              if (acc) return acc;
            }
          }
        } catch (e) { /* nothing in the store yet */ }
        await new Promise((r) => setTimeout(r, 500));
      }
      return null;
    },

    /**
     * Open a session, and hand the pairing out the moment the relay gives one.
     *
     * `onUri` is called with the wc: string and the four links built from it,
     * so the page can put a wallet in front of somebody while the relay is
     * still waiting to be answered. The promise settles when they approve, or
     * rejects when they refuse or the relay never answers.
     */
    async open(onUri) {
      const p = await this.provider();
      /* A session already approved and still alive: nothing to ask for ...
         unless it was granted under an older set of methods. A session is
         negotiated once and kept, so a wallet that agreed to a namespace this
         site has since changed will go on refusing the thing it never granted,
         and every retry looks like the same unexplained failure. Check what it
         actually gave us and pair again if personal_sign is not in it. */
      const already = this.account(p);
      if (already && this.grants(p, 'personal_sign')) { this.mark(true); return already; }
      if (already) { try { await p.disconnect(); } catch (e) { /* it is going anyway */ } }
      let handed = false;
      const hand = (uri) => {
        if (handed || !uri) return;
        handed = true;
        /* The links are handed out wrapped, so that whichever one is actually
           pressed is remembered. A signature over this relay has to be gone to
           ... the wallet does not come forward on its own ... and the only way
           to know which app to go to is that somebody just chose it. */
        const links = this.links(uri).map((w) => ({ ...w, choose: () => this.chose(w.name) }));
        MF.report({ message: 'pairing handed out' }, null, 'pairing-issued');
        try { onUri && onUri(uri, links); } catch (e) { /* the caller's problem */ }
      };
      p.on('display_uri', hand);
      const approved = p.connect({
        namespaces: {
          eip155: {
            /* NOT eth_sign. It is the deprecated one that signs arbitrary
               bytes, several wallets now refuse to grant it at all, and a
               session that asks for a method it will not give is a session
               that errors on the first thing it is asked to do. Nothing here
               has ever used it. */
            methods: ['personal_sign', 'eth_signTypedData', 'eth_signTypedData_v4', 'eth_sendTransaction'],
            chains: [`eip155:${this.ROUTED}`],
            events: ['chainChanged', 'accountsChanged'],
          },
        },
      });
      /* WHICHEVER GETS THERE FIRST. On a desktop the promise resolves and this
         is one line of nothing. On a phone the approval routinely lands while
         the tab is frozen, and then coming back is the only thing that will
         ever tell us. The promise is left running rather than cancelled: if
         the relay does recover on its own, it resolves into a session this has
         already found, which is harmless. */
      approved.catch(() => {});              // the loser must not go unhandled
      const byWaking = this.onReturn(p);
      const a = await Promise.race([
        approved.then(() => this.account(p)).catch(() => null),
        byWaking,
      ]) || this.account(p) || await byWaking;
      if (!a) {
        /* Neither the promise nor the return found anything. Distinguishable
           in the notes from `it approved and we missed it`, which is the
           whole reason the pairing is noted on its way out. */
        MF.report({ message: 'no session after pairing and return' }, null, 'pairing-lost');
        throw new Error('the wallet approved nothing');
      }
      MF.report({ message: 'session in hand' }, null, 'pairing-approved');
      try { p.setDefaultChain(`eip155:${this.ROUTED}`); } catch (e) { /* it has one already */ }
      /* Written only once a wallet has actually approved. A pairing nobody
         answered is not something to come back to. */
      this.mark(true);
      return a;
    },

    /**
     * THE SESSION'S OWN SPELLING OF AN ADDRESS.
     *
     * Everything on this site holds addresses in lower case, and rightly: they
     * are compared, stored and looked up, and a checksum is a display detail.
     * A wallet asked to sign is the one place that is not true. The relay
     * checks the address in a personal_sign against the accounts it granted,
     * and some wallets do it byte for byte ... so a lower-cased address on an
     * otherwise perfect request comes back as `an error occurred`, which is
     * the least useful sentence a wallet can say.
     */
    exact(address) {
      const want = String(address || '').toLowerCase();
      try {
        const acc = this._provider && this._provider.session
          && this._provider.session.namespaces.eip155.accounts;
        for (const a of acc || []) {
          const one = String(a).split(':').pop();
          if (one.toLowerCase() === want) return one;
        }
      } catch (e) { /* no session, so nothing to match */ }
      return null;
    },

    /** Whether a live session actually granted a method. */
    grants(p, method) {
      try {
        const m = p && p.session && p.session.namespaces
          && p.session.namespaces.eip155 && p.session.namespaces.eip155.methods;
        return Array.isArray(m) && m.includes(method);
      } catch (e) { return false; }
    },

    /** Whether a given provider is the relay's. */
    is(w) {
      return Boolean(w && w.info && w.info.rdns === 'walletconnect');
    },

    /** What the wallet on the other end calls itself, for a button that has to
        name it. Its own metadata rather than the link somebody pressed, which
        may not be the app that ended up answering. */
    peerName() {
      try {
        const n = this._provider && this._provider.session
          && this._provider.session.peer.metadata.name;
        if (n) return String(n);
      } catch (e) { /* nothing said */ }
      try { return localStorage.getItem(this.WALLET_KEY) || 'your wallet'; }
      catch (e) { return 'your wallet'; }
    },

    /* The one chain this site negotiates, routes on, and names in the
       sentence. Written once so those three cannot come apart. */
    ROUTED: '1',

    /** Whether the session carries the chain we routed on ... `eip155:1:0x...`
        somewhere in its accounts. Null when it has nothing to say at all. */
    chainOf() {
      try {
        const acc = this._provider && this._provider.session
          && this._provider.session.namespaces.eip155.accounts;
        if (!acc || !acc.length) return null;
        for (const a of acc) if (String(a).split(':')[1] === this.ROUTED) return this.ROUTED;
        /* A session with accounts but not on the chain we asked for. Nothing
           good comes of naming it, so the caller falls back to the routed one
           and the request and the sentence stay in step. */
        return null;
      } catch (e) { return null; }
    },

    /** The address on a live session, as the namespace spells it. */
    account(p) {
      try {
        const acc = p && p.session && p.session.namespaces
          && p.session.namespaces.eip155 && p.session.namespaces.eip155.accounts;
        const first = acc && acc[0];
        return first ? String(first.split(':').pop()).toLowerCase() : null;
      } catch (e) { return null; }
    },

    /* IS THERE A SESSION TO COME BACK TO?
     *
     * Asked of localStorage rather than of the SDK, because the answer decides
     * whether to fetch the SDK at all: a reader with no wallet anywhere must
     * not pay 143 kilobytes on every page of this site to be told so.
     *
     * It matters most on the platform this whole rail was built for. iOS
     * discards background tabs, so somebody who approves in Rainbow and comes
     * back can find Safari has reloaded the page underneath them ... the relay
     * session is still good, and without this the page would have forgotten
     * which provider to sign through and fallen back to a window.ethereum that
     * is not there. */
    MARK: 'mf_wc_session',

    has() {
      try {
        if (localStorage.getItem(this.MARK)) return true;
        /* And whatever the SDK itself left, for a session opened before this
           mark existed. It keeps its own state in IndexedDB rather than here,
           which is exactly why the mark is ours rather than a guess at its
           internals: a storage layout we do not own is not a thing to build a
           page-load decision on. */
        for (let i = 0; i < localStorage.length; i += 1) {
          const k = localStorage.key(i);
          if (!k || k.indexOf('wc@2:') !== 0) continue;
          const v = localStorage.getItem(k);
          if (v && v !== '[]' && v !== '{}' && v !== 'null') return true;
        }
      } catch (e) { /* storage switched off, so there is nothing kept */ }
      return false;
    },

    mark(on) {
      try {
        if (on) localStorage.setItem(this.MARK, '1');
        else localStorage.removeItem(this.MARK);
      } catch (e) { /* private mode: the session simply will not survive a reload */ }
    },

    /** Ended here as well as there, so CONNECT means connect again. */
    async forget() {
      const p = this._provider;
      this._provider = null;
      this.mark(false);
      if (!p) return;
      try { await p.disconnect(); } catch (e) { /* the relay will time it out */ }
    },
  },

  /** What an injected provider calls itself, for a legible choice. */
  walletName(p) {
    if (!p) return 'a wallet';
    if (p.isRabby) return 'Rabby';
    if (p.isMetaMask) return 'MetaMask';
    if (p.isCoinbaseWallet) return 'Coinbase Wallet';
    if (p.isBraveWallet) return 'Brave Wallet';
    if (p.isRainbow) return 'Rainbow';
    if (p.isTrust || p.isTrustWallet) return 'Trust';
    if (p.isFrame) return 'Frame';
    if (p.isPhantom) return 'Phantom';
    return 'an injected wallet';
  },

  /** Every wallet that answered, newest standard first, the old slot last. */
  async wallets() {
    const found = this.listenForWallets();
    // announcements arrive on the next turn, and a slow extension on the one
    // after that
    await new Promise((r) => setTimeout(r, 150));
    try { window.dispatchEvent(new Event('eip6963:requestProvider')); } catch (e) { /* fine */ }
    await new Promise((r) => setTimeout(r, 150));
    const list = [...found.values()];
    if (list.length) return list;
    const slot = typeof window !== 'undefined' ? window.ethereum : null;
    if (!slot) return [];
    /* Some extensions stack themselves under window.ethereum.providers rather
       than announcing. It is the older convention and worth reading. */
    const stacked = Array.isArray(slot.providers) ? slot.providers : [slot];
    return stacked.map((p, i) => ({
      info: { uuid: `injected-${i}`, rdns: 'window.ethereum', name: this.walletName(p) },
      provider: p,
    }));
  },

  /* Who is here, without asking anybody anything.
     eth_accounts prompts nothing: a wallet already connected to this site
     answers, and one that is not returns an empty list. It is the only way a
     page can know whether to offer a writer their pen before they have said
     they want it ... and offering it only to people who can use it is the
     difference between an affordance and an advertisement. */
  async knownAccount() {
    try {
      const list = await this.wallets();
      for (const w of list) {
        try {
          const accounts = await w.provider.request({ method: 'eth_accounts' });
          if (accounts && accounts[0]) { this._wallet = w; return String(accounts[0]).toLowerCase(); }
        } catch (e) { /* a provider that will not answer is not the one */ }
      }
      /* And a relay session from before this page was loaded, which on iOS is
         the ordinary case rather than the unusual one: approving in a wallet
         app can cost you the tab you approved from. Only ever asked when
         something was actually kept, so nobody else fetches the SDK. */
      if (this.wc.has()) {
        try {
          const p = await this.wc.provider();
          const a = this.wc.account(p);
          if (a && !this.wc.grants(p, 'personal_sign')) {
            /* Granted under an older namespace: not a session this site can
               use, so it is not one to silently adopt. */
            this.wc.mark(false);
          } else if (a) {
            this._wallet = { info: { uuid: 'walletconnect', rdns: 'walletconnect', name: 'WalletConnect' }, provider: p };
            try { p.setDefaultChain('eip155:1'); } catch (e) { /* it has one */ }
            return a;
          }
          /* Marked, but the relay has nothing: the session expired or was
             ended in the wallet. Clear the mark so the next page load is not
             fetching the SDK to be told the same thing again. */
          this.wc.mark(false);
        } catch (e) { /* the relay is not reachable; the other rails remain */ }
      }
    } catch (e) { /* no wallet here at all */ }
    return null;
  },

  /** What this browser looks like, in words a person can read back to us. */
  async walletReport() {
    const list = await this.wallets();
    const slot = typeof window !== 'undefined' ? window.ethereum : null;
    return {
      announced: list.filter((w) => w.info.rdns !== 'window.ethereum').map((w) => `${w.info.name} (${w.info.rdns})`),
      injected: Boolean(slot),
      injectedName: slot ? this.walletName(slot) : null,
      stacked: slot && Array.isArray(slot.providers) ? slot.providers.length : 0,
      secure: typeof window === 'undefined' || window.isSecureContext !== false,
      count: list.length,
    };
  },

  /**
   * Who is already here, without asking anybody anything.
   *
   * eth_accounts prompts nothing and opens nothing: it answers only where this
   * site has already been authorised, and answers empty otherwise. That is
   * exactly the question a page wants when it is deciding whether to offer
   * somebody an edit on their own record ... asking a wallet to unlock so the
   * page can decide whether to show a button would be the wrong way round.
   *
   * @returns the lowercased address, or null
   */
  async quiet() {
    const list = await this.wallets().catch(() => []);
    for (const w of list) {
      try {
        const accounts = await w.provider.request({ method: 'eth_accounts' });
        if (accounts && accounts[0]) { this._wallet = w; return String(accounts[0]).toLowerCase(); }
      } catch (e) { /* a provider that will not answer is not the one */ }
    }
    return null;
  },

  /**
   * eth_requestAccounts, on a provider we chose on purpose.
   * @param choice  uuid or rdns from wallets(), or nothing for the only one
   */
  /**
   * ONE CONNECT, WORN TWO WAYS.
   *
   * The rails were always shared; the SEQUENCE around them was not, and that
   * is where the two surfaces came apart. The room ran a wallet picker, a slow
   * timer and a diagnostic; the bar ran none of them, and sent anybody with
   * two wallets installed to another page instead of asking which. So the
   * sequence lives here now and the surfaces only draw it: `onState` for what
   * is happening, `onUri` for a pairing to approve, and one shaped error for
   * everything that can go wrong. A surface that renders those three renders
   * the whole of connecting.
   */
  async connect(choice, opts) {
    const o = opts || {};
    const say = typeof o.onState === 'function' ? o.onState : () => {};
    /* A wallet prompt can open behind the window, and a hardware wallet can be
       in a drawer. Said once, by the layer that knows how long it has been,
       rather than by whichever surface remembered to set a timer. */
    let slow = setTimeout(() => say('slow'), 8000);
    const done = () => { clearTimeout(slow); slow = null; };
    try {
      const a = await this._connect(choice, o, say);
      done();
      return a;
    } catch (err) { done(); throw err; }
  },

  /* ---------- ONE WAY IN ----------
   *
   * Connecting and signing are one act. They were written as two because they
   * are two requests, and every surface then grew its own choreography around
   * the seam: the room asked you to press a button, redrew itself, and asked
   * you to press a second one; the bar chained them; a collector page did
   * something else again. Three surfaces, three behaviours, and every fix to
   * any part of it landing one, two or three times depending on which.
   *
   * So the act lives here and the surfaces render it. One vocabulary of
   * states, small enough to hold in the head:
   *
   *   connecting  the wallet is being asked for an account
   *   slow        it has said nothing for a while
   *   signing     the signature request is in front of them
   *   done        there is a session
   *
   * Nothing here navigates. A surface that wants to redraw redraws; the one
   * thing no rail of this may ever do is take somebody off the page they are
   * standing on, which is how a button comes to look like a reload.
   */
  async enter(opts) {
    const o = opts || {};
    const tell = typeof o.onState === 'function' ? o.onState : () => {};
    /* Said once per change. The two layers underneath each announce their own
       start, and both map to the same word up here ... a surface that redrew
       on every call would redraw twice for one thing happening, which on a
       phone is a flicker somebody reads as the page restarting. */
    let last = null;
    const say = (state, extra) => {
      /* Deduped on the state, but a detail arriving later still goes through:
         the way into the wallet turns up after `signing` has already been
         said, and a surface that never heard it has no button to draw. */
      if (state !== last || extra) { last = state; tell(state, extra); }
    };
    say('connecting');
    const address = await this.connect(o.choice || null, {
      /* The connect layer's words, said in this layer's vocabulary. A surface
         should never have to know that `asking` and `requested` came from two
         different places and mean the same thing to a person. */
      onState: (state) => say(state === 'asking' ? 'connecting' : state),
      onUri: o.onUri,
    });
    /* Already signed in as this wallet: nothing to ask for. Connecting again
       is how somebody switches wallets, and it must not cost a signature when
       they have simply pressed it twice. */
    const had = MF.session.current();
    if (had && had.address === address) { say('done'); return { address, until: had.until, already: true }; }
    say('signing');
    /* What the room asks for, asked once: how long a session runs and which
       sentence it wants signed. A surface holding its own opinion of either is
       a surface that can disagree with the route about what was signed. */
    const d = await MF.session.who(address).catch(() => null);
    const days = Number(d && d.session_days) || 30;
    if (d && d.sign_format) MF.session.format = d.sign_format;
    let j;
    try {
      j = await MF.session.open(address, days, (state, why, extra) => {
        if (state === 'requested') say('signing', extra);
        if (state === 'slow') say('slow');
      });
    } catch (err) {
      /* THE WHOLE ACT, NOT JUST THE WALLET STEP. The wallet's own refusal is
         noted where it happens; this catches everything after it ... a route
         that would not take the signature, a message the two halves built
         differently, a session that could not be opened ... none of which ever
         touches the signing catch, and all of which look identical to somebody
         holding a phone. */
      this.report(err, err, 'sign-in');
      throw err;
    }
    say('done');
    return { address, until: j.until, days };
  },

  async _connect(choice, o, say) {
    const list = await this.wallets();
    if (!list.length) {
      /* RAIL TWO. Nothing in the browser, so the wallet is somewhere else and
         WalletConnect is how it is reached without leaving this page. The
         reader stays in the browser they opened; only the approval happens in
         the wallet, and they come back to a session on the page they were
         already reading. */
      try {
        const a = await this.wc.open(o.onUri);
        this._wallet = { info: { uuid: 'walletconnect', rdns: 'walletconnect', name: 'WalletConnect' },
          provider: await this.wc.provider() };
        return a;
      } catch (err) {
        /* A refusal in the wallet is an answer, and repeating the question by
           falling through to another rail would be arguing with it. */
        const code = err && (err.code || err.message);
        if (String(code).includes('rejected') || err && err.code === 5000) {
          const no = new Error('Connection refused in your wallet.');
          no.code = 'wc-refused';
          throw no;
        }
        /* RAIL THREE. The relay could not be reached, or the SDK could not be
           served. A worse answer, never no answer: the wallet's own browser
           will open this page with a provider in it. */
        const e = new Error(this.touch()
          ? 'Could not reach WalletConnect. Open this page in your wallet instead.'
          : 'Could not reach WalletConnect, and no wallet is answering in this browser.');
        e.code = this.touch() ? 'no-provider-mobile' : 'no-provider';
        e.links = this.walletLinks();
        e.because = String((err && err.message) || err).slice(0, 120);
        /* The same sentence at both surfaces. The room used to fetch this for
           itself and the bar never did, so one failure read as two different
           problems depending on which button raised it. */
        if (e.code === 'no-provider') {
          try { e.report = await this.walletWhy(); } catch (x) { /* nothing to add */ }
        }
        throw e;
      }
    }
    say('asking');
    const hit = choice ? list.find((w) => w.info.uuid === choice || w.info.rdns === choice) : null;
    if (choice && !hit) throw new Error('That wallet is no longer answering. Try again.');
    /* More than one answering and no choice made. Before asking a person to
       pick, ask the wallets: eth_accounts is silent, prompts nothing, and says
       which of them already has this site authorised. One does, almost always,
       and that one is the answer. Only a genuine tie is worth a question. */
    let chosen = hit;
    if (!chosen && list.length > 1) {
      const live = [];
      for (const w of list) {
        try {
          const accounts = await w.provider.request({ method: 'eth_accounts' });
          if (accounts && accounts.length) live.push(w);
        } catch (e) { /* a provider that will not answer is not the one */ }
      }
      if (live.length === 1) chosen = live[0];
      else {
        const e = new Error(`More than one wallet is answering: ${list.map((w) => w.info.name).join(', ')}. Choose one.`);
        e.code = 'many-providers';
        e.wallets = list.map((w) => ({ uuid: w.info.uuid, rdns: w.info.rdns, name: w.info.name }));
        throw e;
      }
    }
    if (!chosen) chosen = list[0];
    this._wallet = chosen;
    try {
      const accounts = await chosen.provider.request({ method: 'eth_requestAccounts' });
      const a = accounts && accounts[0];
      if (!a) throw new Error('the wallet returned no account');
      return String(a).toLowerCase();
    } catch (err) {
      const code = err && err.code;
      const out = new Error(code === 4001 ? `Connection refused in ${chosen.info.name}.`
        : code === -32002 ? `${chosen.info.name} already has a request waiting. Open it and answer that one first.`
          : `${chosen.info.name} did not connect: ${String((err && err.message) || err).slice(0, 160)}`);
      out.code = code;
      throw out;
    }
  },

  escape(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  /* ---------- colour, as the eye reads it ----------
   *
   * The collectors' palette is chosen twelve times over, and each colour has
   * to stand clear of the ones already locked. "Clear" is a perceptual
   * distance, in OKLab, on a scale where black to white is exactly 1 ... naive
   * RGB would refuse a plainly different colour and pass a barely different
   * one, which is not a thing to get approximately right on a rule that turns
   * somebody's proposal away.
   *
   * The same arithmetic runs on the server, in api/_lib/palette.js, and that
   * is the copy that decides. This one is here so the picker can say no before
   * anybody signs, which is the difference between a constraint and a refusal.
   */
  colour: {
    _lin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); },
    oklab(hex) {
      const h = String(hex).replace('#', '');
      const [r, g, b] = [0, 2, 4].map((i) => this._lin(parseInt(h.slice(i, i + 2), 16) / 255));
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
      ];
    },
    oklch(hex) {
      const [L, a, b] = this.oklab(hex);
      return { l: L, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
    },
    deltaE(a, b) {
      const x = this.oklab(a);
      const y = this.oklab(b);
      return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
    },
    /* The distance that counts: to the nearest one. A colour is only as
       distinct as its closest neighbour on the wall. */
    nearest(hex, against) {
      let best = null;
      for (const other of against || []) {
        const d = this.deltaE(hex, other);
        if (!best || d < best.distance) best = { hex: String(other).toUpperCase(), distance: d };
      }
      return best;
    },
    inSpace(hex, space) {
      const s = space || { l: [0.2, 0.9], chroma: 0.18 };
      const { l, c } = this.oklch(hex);
      if (l < s.l[0]) return { ok: false, why: 'darker than anything on these walls' };
      if (l > s.l[1]) return { ok: false, why: 'lighter than anything on these walls' };
      if (c > s.chroma) return { ok: false, why: 'more saturated than a streetscape colour' };
      return { ok: true };
    },
    /* Whether a colour may go on a constrained board, and what to say if not.
       The wording matches the server's, so a picker that says yes and a route
       that says no cannot disagree about why. */
    check(hex, bound) {
      const h = String(hex).toUpperCase();
      if (!bound) return { ok: true, hex: h };
      const hexOf = (a) => String(typeof a === 'string' ? a : a.hex).toUpperCase();
      /* Named is what may be said back: the community's colours. Clearance is
         what the floor is actually measured from, which also holds the red
         line. The two differ so the picker can refuse exactly what the route
         refuses without ever naming the studio's constant ... a picker that
         said yes where the route says no is the one thing this must not be. */
      const named = (bound.against || []).map(hexOf);
      const against = (bound.clearance || []).map(hexOf);
      const all = against.length ? against : named;
      const place = this.inSpace(h, bound.space);
      if (!place.ok) {
        return { ok: false, hex: h, why: `${h} is ${place.why}. The palette is sampled from the street, so it stays in that range.` };
      }
      const near = this.nearest(h, all);
      const floor = Number(bound.floor) || 0;
      const sayable = named.includes(near && near.hex);
      if (near && near.distance < floor) {
        return { ok: false, hex: h, nearest: sayable ? near.hex : null, distance: near.distance,
          why: sayable
            ? `${h} is ${near.distance.toFixed(2)} from ${near.hex}, and a colour here has to stand `
              + `${floor.toFixed(2)} clear of everything already locked.`
            : `${h} is too close to a colour these paintings already carry. A colour here has to stand `
              + `${floor.toFixed(2)} clear.` };
      }
      const say = this.nearest(h, named);
      return { ok: true, hex: h, nearest: say ? say.hex : null, distance: say ? say.distance : null };
    },
  },
};

window.MF = MF;

/* ---------- a colour, named ----------
 *
 * A hex is exact and unsayable. Twelve of them in a row is a palette nobody
 * can talk about, and these colours go on a wall by people who have to refer
 * to them out loud ... so every swatch carries the nearest name in a system a
 * painter or a printer already holds: Pantone solid coated first, the CSS
 * names after it for the ground the Pantone set does not reach.
 *
 * Nearest is measured the way everything else here is, in OKLab, because the
 * nearest name in RGB is regularly not the one the eye would pick.
 *
 * The Pantone values are the published sRGB renderings, which are themselves
 * an approximation of an ink under a light. So the name is offered as the
 * closest one and marked with a ≈ unless the hex is that colour exactly. A
 * reference said as though it were exact is worse than no reference.
 */
MF.colour.NAMES = [
  ['#DA291C', 'Pantone 485 C'], ['#E03C31', 'Pantone 179 C'], ['#C8102E', 'Pantone 186 C'],
  ['#A6192E', 'Pantone 187 C'], ['#9D2235', 'Pantone 201 C'], ['#862633', 'Pantone 202 C'],
  ['#EF3340', 'Pantone Red 032 C'], ['#F9423A', 'Pantone Warm Red C'], ['#D22630', 'Pantone 1795 C'],
  ['#CB333B', 'Pantone 1797 C'], ['#7C2529', 'Pantone 188 C'], ['#6C1D45', 'Pantone 229 C'],
  ['#FE5000', 'Pantone Orange 021 C'], ['#FF6A13', 'Pantone 165 C'], ['#E35205', 'Pantone 166 C'],
  ['#FA4616', 'Pantone 172 C'], ['#CF4520', 'Pantone 173 C'], ['#963821', 'Pantone 174 C'],
  ['#E87722', 'Pantone 158 C'], ['#FF8200', 'Pantone 151 C'], ['#ED8B00', 'Pantone 144 C'],
  ['#FFA300', 'Pantone 137 C'], ['#F2A900', 'Pantone 130 C'], ['#FFC72C', 'Pantone 123 C'],
  ['#FFCD00', 'Pantone 116 C'], ['#FFD100', 'Pantone 109 C'], ['#FEDD00', 'Pantone Yellow C'],
  ['#F3E500', 'Pantone 3945 C'], ['#D0DF00', 'Pantone 388 C'], ['#97D700', 'Pantone 375 C'],
  ['#78BE20', 'Pantone 368 C'], ['#43B02A', 'Pantone 361 C'], ['#009639', 'Pantone 355 C'],
  ['#00843D', 'Pantone 348 C'], ['#046A38', 'Pantone 349 C'], ['#007A53', 'Pantone 341 C'],
  ['#00594C', 'Pantone 335 C'], ['#154734', 'Pantone 3435 C'], ['#658D1B', 'Pantone 370 C'],
  ['#7A9A01', 'Pantone 377 C'], ['#A8AD00', 'Pantone 383 C'], ['#C4D600', 'Pantone 397 C'],
  ['#00B08B', 'Pantone 339 C'], ['#00A499', 'Pantone 326 C'], ['#007672', 'Pantone 322 C'],
  ['#007377', 'Pantone 315 C'], ['#00677F', 'Pantone 308 C'], ['#00838F', 'Pantone 3145 C'],
  ['#006269', 'Pantone 3165 C'], ['#008C95', 'Pantone 314 C'], ['#00A3E0', 'Pantone 299 C'],
  ['#41B6E6', 'Pantone 298 C'], ['#71C5E8', 'Pantone 297 C'], ['#0072CE', 'Pantone 285 C'],
  ['#0033A0', 'Pantone 286 C'], ['#003087', 'Pantone 287 C'], ['#002D72', 'Pantone 288 C'],
  ['#002B5C', 'Pantone 289 C'], ['#003057', 'Pantone 2955 C'], ['#003865', 'Pantone 540 C'],
  ['#003DA5', 'Pantone 541 C'], ['#005EB8', 'Pantone 300 C'], ['#004B87', 'Pantone 301 C'],
  ['#1D4F91', 'Pantone 7687 C'], ['#001489', 'Pantone Reflex Blue C'], ['#10069F', 'Pantone Blue 072 C'],
  ['#500778', 'Pantone 2735 C'], ['#440099', 'Pantone Violet C'], ['#5F259F', 'Pantone 267 C'],
  ['#582C83', 'Pantone 268 C'], ['#512D6D', 'Pantone 269 C'], ['#702F8A', 'Pantone 526 C'],
  ['#9B26B6', 'Pantone 254 C'], ['#CE0058', 'Pantone Rubine Red C'], ['#D0006F', 'Pantone 226 C'],
  ['#E10098', 'Pantone Rhodamine Red C'], ['#DA1884', 'Pantone 219 C'], ['#F04E98', 'Pantone 212 C'],
  ['#E31C79', 'Pantone 1915 C'], ['#F1B2DC', 'Pantone 516 C'],
  ['#4E3629', 'Pantone 476 C'], ['#623B2A', 'Pantone 477 C'], ['#72351C', 'Pantone 478 C'],
  ['#693F23', 'Pantone 469 C'], ['#5C4830', 'Pantone 462 C'], ['#6E4C1E', 'Pantone 463 C'],
  ['#653024', 'Pantone 483 C'], ['#9A3324', 'Pantone 484 C'], ['#56342B', 'Pantone 4695 C'],
  ['#7A5647', 'Pantone 4705 C'], ['#653819', 'Pantone 168 C'], ['#603D20', 'Pantone 161 C'],
  ['#E56A54', 'Pantone 7416 C'], ['#E04E39', 'Pantone 7417 C'], ['#E8927C', 'Pantone 486 C'],
  ['#FF8D6D', 'Pantone 163 C'], ['#A45248', 'Pantone 7522 C'], ['#C08A3E', 'Pantone 7510 C'],
  ['#B9975B', 'Pantone 465 C'], ['#C6AA76', 'Pantone 466 C'], ['#D3BC8D', 'Pantone 467 C'],
  ['#DDCBA4', 'Pantone 468 C'], ['#D3BF96', 'Pantone 7502 C'], ['#A79D96', 'Pantone 7503 C'],
  ['#D6D2C4', 'Pantone 7527 C'], ['#B7B09C', 'Pantone 7530 C'], ['#63513D', 'Pantone 7532 C'],
  ['#473729', 'Pantone 7533 C'], ['#B7A99A', 'Pantone 7535 C'], ['#A69F88', 'Pantone 7536 C'],
  ['#D9D9D6', 'Pantone Cool Gray 1 C'], ['#D0D0CE', 'Pantone Cool Gray 2 C'],
  ['#C8C9C7', 'Pantone Cool Gray 3 C'], ['#BBBCBC', 'Pantone Cool Gray 4 C'],
  ['#B1B3B3', 'Pantone Cool Gray 5 C'], ['#A7A8AA', 'Pantone Cool Gray 6 C'],
  ['#97999B', 'Pantone Cool Gray 7 C'], ['#888B8D', 'Pantone Cool Gray 8 C'],
  ['#75787B', 'Pantone Cool Gray 9 C'], ['#63666A', 'Pantone Cool Gray 10 C'],
  ['#53565A', 'Pantone Cool Gray 11 C'], ['#D7D2CB', 'Pantone Warm Gray 1 C'],
  ['#BFB8AF', 'Pantone Warm Gray 3 C'], ['#ACA39A', 'Pantone Warm Gray 5 C'],
  ['#968C83', 'Pantone Warm Gray 7 C'], ['#8C8279', 'Pantone Warm Gray 8 C'],
  ['#83786F', 'Pantone Warm Gray 9 C'], ['#796E65', 'Pantone Warm Gray 10 C'],
  ['#6E6259', 'Pantone Warm Gray 11 C'], ['#2D2926', 'Pantone Black C'],
  ['#212322', 'Pantone Black 3 C'], ['#31261D', 'Pantone Black 4 C'], ['#101820', 'Pantone Black 6 C'],
  ['#231F20', 'Pantone Process Black C'], ['#333F48', 'Pantone 432 C'], ['#1D252D', 'Pantone 433 C'],
  ['#425563', 'Pantone 7545 C'], ['#98A4AE', 'Pantone 7543 C'], ['#8DB9CA', 'Pantone 549 C'],
  ['#7BAFD4', 'Pantone 542 C'], ['#9BB8D3', 'Pantone 645 C'], ['#C6DAE7', 'Pantone 290 C'],
  ['#A4BCC2', 'Pantone 5445 C'], ['#7C9BA6', 'Pantone 5435 C'], ['#4F758B', 'Pantone 5405 C'],
  ['#5B7F95', 'Pantone 5415 C'], ['#2C5234', 'Pantone 5535 C'], ['#93B1A7', 'Pantone 5575 C'],
  ['#B5C9C3', 'Pantone 5595 C'], ['#A2AAAD', 'Pantone 429 C'],
  ['#F0F8FF', 'Alice Blue'], ['#FAEBD7', 'Antique White'], ['#00FFFF', 'Aqua'], ['#7FFFD4', 'Aquamarine'],
  ['#F0FFFF', 'Azure'], ['#F5F5DC', 'Beige'], ['#FFE4C4', 'Bisque'], ['#000000', 'Black'],
  ['#FFEBCD', 'Blanched Almond'], ['#0000FF', 'Blue'], ['#8A2BE2', 'Blue Violet'], ['#A52A2A', 'Brown'],
  ['#DEB887', 'Burlywood'], ['#5F9EA0', 'Cadet Blue'], ['#7FFF00', 'Chartreuse'], ['#D2691E', 'Chocolate'],
  ['#FF7F50', 'Coral'], ['#6495ED', 'Cornflower Blue'], ['#FFF8DC', 'Cornsilk'], ['#DC143C', 'Crimson'],
  ['#00008B', 'Dark Blue'], ['#008B8B', 'Dark Cyan'], ['#B8860B', 'Dark Goldenrod'], ['#A9A9A9', 'Dark Gray'],
  ['#006400', 'Dark Green'], ['#BDB76B', 'Dark Khaki'], ['#8B008B', 'Dark Magenta'],
  ['#556B2F', 'Dark Olive Green'], ['#FF8C00', 'Dark Orange'], ['#9932CC', 'Dark Orchid'],
  ['#8B0000', 'Dark Red'], ['#E9967A', 'Dark Salmon'], ['#8FBC8F', 'Dark Sea Green'],
  ['#483D8B', 'Dark Slate Blue'], ['#2F4F4F', 'Dark Slate Gray'], ['#00CED1', 'Dark Turquoise'],
  ['#9400D3', 'Dark Violet'], ['#FF1493', 'Deep Pink'], ['#00BFFF', 'Deep Sky Blue'], ['#696969', 'Dim Gray'],
  ['#1E90FF', 'Dodger Blue'], ['#B22222', 'Firebrick'], ['#FFFAF0', 'Floral White'],
  ['#228B22', 'Forest Green'], ['#DCDCDC', 'Gainsboro'], ['#FFD700', 'Gold'], ['#DAA520', 'Goldenrod'],
  ['#808080', 'Gray'], ['#008000', 'Green'], ['#ADFF2F', 'Green Yellow'], ['#F0FFF0', 'Honeydew'],
  ['#FF69B4', 'Hot Pink'], ['#CD5C5C', 'Indian Red'], ['#4B0082', 'Indigo'], ['#FFFFF0', 'Ivory'],
  ['#F0E68C', 'Khaki'], ['#E6E6FA', 'Lavender'], ['#FFF0F5', 'Lavender Blush'], ['#7CFC00', 'Lawn Green'],
  ['#FFFACD', 'Lemon Chiffon'], ['#ADD8E6', 'Light Blue'], ['#F08080', 'Light Coral'],
  ['#E0FFFF', 'Light Cyan'], ['#FAFAD2', 'Light Goldenrod Yellow'], ['#D3D3D3', 'Light Gray'],
  ['#90EE90', 'Light Green'], ['#FFB6C1', 'Light Pink'], ['#FFA07A', 'Light Salmon'],
  ['#20B2AA', 'Light Sea Green'], ['#87CEFA', 'Light Sky Blue'], ['#778899', 'Light Slate Gray'],
  ['#B0C4DE', 'Light Steel Blue'], ['#FFFFE0', 'Light Yellow'], ['#00FF00', 'Lime'],
  ['#32CD32', 'Lime Green'], ['#FAF0E6', 'Linen'], ['#FF00FF', 'Magenta'], ['#800000', 'Maroon'],
  ['#66CDAA', 'Medium Aquamarine'], ['#0000CD', 'Medium Blue'], ['#BA55D3', 'Medium Orchid'],
  ['#9370DB', 'Medium Purple'], ['#3CB371', 'Medium Sea Green'], ['#7B68EE', 'Medium Slate Blue'],
  ['#00FA9A', 'Medium Spring Green'], ['#48D1CC', 'Medium Turquoise'], ['#C71585', 'Medium Violet Red'],
  ['#191970', 'Midnight Blue'], ['#F5FFFA', 'Mint Cream'], ['#FFE4E1', 'Misty Rose'], ['#FFE4B5', 'Moccasin'],
  ['#FFDEAD', 'Navajo White'], ['#000080', 'Navy'], ['#FDF5E6', 'Old Lace'], ['#808000', 'Olive'],
  ['#6B8E23', 'Olive Drab'], ['#FFA500', 'Orange'], ['#FF4500', 'Orange Red'], ['#DA70D6', 'Orchid'],
  ['#EEE8AA', 'Pale Goldenrod'], ['#98FB98', 'Pale Green'], ['#AFEEEE', 'Pale Turquoise'],
  ['#DB7093', 'Pale Violet Red'], ['#FFEFD5', 'Papaya Whip'], ['#FFDAB9', 'Peach Puff'], ['#CD853F', 'Peru'],
  ['#FFC0CB', 'Pink'], ['#DDA0DD', 'Plum'], ['#B0E0E6', 'Powder Blue'], ['#800080', 'Purple'],
  ['#663399', 'Rebecca Purple'], ['#FF0000', 'Red'], ['#BC8F8F', 'Rosy Brown'], ['#4169E1', 'Royal Blue'],
  ['#8B4513', 'Saddle Brown'], ['#FA8072', 'Salmon'], ['#F4A460', 'Sandy Brown'], ['#2E8B57', 'Sea Green'],
  ['#FFF5EE', 'Seashell'], ['#A0522D', 'Sienna'], ['#C0C0C0', 'Silver'], ['#87CEEB', 'Sky Blue'],
  ['#6A5ACD', 'Slate Blue'], ['#708090', 'Slate Gray'], ['#FFFAFA', 'Snow'], ['#00FF7F', 'Spring Green'],
  ['#4682B4', 'Steel Blue'], ['#D2B48C', 'Tan'], ['#008080', 'Teal'], ['#D8BFD8', 'Thistle'],
  ['#FF6347', 'Tomato'], ['#40E0D0', 'Turquoise'], ['#EE82EE', 'Violet'], ['#F5DEB3', 'Wheat'],
  ['#FFFFFF', 'White'], ['#F5F5F5', 'White Smoke'], ['#FFFF00', 'Yellow'], ['#9ACD32', 'Yellow Green'],
];

MF.colour._named = new Map();

/**
 * The nearest name to a colour, and how near it is.
 *
 * `label` is the thing to print: the name on its own where the hex is that
 * colour exactly, and "≈ Pantone 485 C" everywhere else, because everywhere
 * else it is the closest one rather than the one.
 */
MF.colour.name = function name(hex) {
  const h = String(hex || '').trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(h)) return null;
  if (this._named.has(h)) return this._named.get(h);
  let best = null;
  for (const [ref, nm] of this.NAMES) {
    const d = this.deltaE(h, ref);
    if (!best || d < best.distance) best = { name: nm, hex: ref, distance: d };
  }
  const label = best.hex === h ? best.name : `≈ ${best.name}`;
  const out = best && {
    ...best,
    exact: best.hex === h,
    label,
    /* The same thing in the width a swatch caption has. PMS is what a printer
       and a signwriter both call it out loud anyway, and a caption that wraps
       a lone "C" onto its own line is a caption nobody reads twice. */
    short: label.replace('Pantone ', 'PMS '),
  };
  this._named.set(h, out);
  return out;
};

/* ---------- the collectors' palette, drawn ----------
 *
 * One component, one order, every surface that draws the strip: /studio, the
 * Strip Paintings collection page and the maker. It is here rather than in
 * three pages because the order is the meaning, and three copies of a meaning
 * is a meaning that drifts.
 *
 * The order is the arc's own: slot 1 is the colour Nudge #1 locked, slots 2
 * to 12 fill as the series runs, empty ones drawn rather than hidden because
 * three swatches would read as a palette of three.
 *
 * Twelve, and nothing else. The red line was drawn here once, set apart at
 * the end, and even set apart it read as a thirteenth thing the collectors
 * had a say in. They do not: it is the artist's constant, sixteen strips up
 * on every one of these paintings, and its home is the Strip Painting Maker
 * and the paintings. It still holds the clash floor, silently, where the
 * arithmetic is ... it is simply not part of this conversation.
 */
MF.palette = {
  /* The twelve, in slot order, whatever order they arrived in. Sorted here
     rather than trusted, because a lineup that depends on a route staying
     polite about ordering is a lineup that will quietly stop being one. */
  slots(series) {
    const s = series || {};
    const count = Math.max(0, Math.floor(Number(s.slots) || 12));
    const by = new Map();
    for (const v of s.board || []) {
      const n = Math.floor(Number(v.slot) || 0);
      if (n >= 1 && n <= count) by.set(n, v);
    }
    /* A caller holding the locked colours but not a board ... the maker asks
       for the series, not for a drawing of it ... still gets the twelve in
       this order rather than a row of whatever it happens to hold. */
    for (const v of s.locked || []) {
      const n = Math.floor(Number(v.slot) || 0);
      if (n >= 1 && n <= count && !by.has(n)) by.set(n, { ...v, state: 'locked' });
    }
    const out = [];
    for (let i = 1; i <= count; i += 1) out.push(by.get(i) || { slot: i, state: 'empty' });
    return out;
  },

  /* Where a slot points. The strip is drawn on three pages and the nudge it
     leads to lives on one of them. */
  href(v, opts) {
    const o = opts || {};
    if (o.link === false || !v.nudge) return null;
    return `${o.base || ''}#nudge-${encodeURIComponent(v.nudge)}`;
  },

  cell(v, opts) {
    const e = MF.escape;
    const n = String(v.slot).padStart(2, '0');
    const hex = v.hex ? String(v.hex).toUpperCase() : null;
    const nm = hex ? MF.colour.name(hex) : null;
    const byArtist = v.state === 'locked' && v.locked_by === 'artist';
    const atClose = v.state === 'locked' && v.locked_by === 'close';
    /* A slot says its number first and the nudge that answered it second. The
       number is the part that was going missing: it is what makes the twelve
       a sequence rather than a row, and the reason the red could pass for the
       second of them. */
    const inner = v.state === 'empty'
      ? `<span class="pal-band"></span>
        <span class="pal-lab">${n}</span>
        <span class="pal-hex">&mdash;</span>`
      : `<span class="pal-band"${hex ? ` style="background:${e(hex)}"` : ''}></span>
        <span class="pal-lab">${n} &middot; Nudge #${e(v.number)}</span>
        <span class="pal-hex">${hex ? e(hex) : 'Open'}</span>
        ${nm ? `<span class="pal-name">${e(nm.short)}</span>` : ''}
        ${byArtist ? '<span class="pal-by">Artist\u2019s call</span>' : ''}`;
    /* Settled, being asked, or waiting ... and, where it was settled, by whom.
       A colour the thresholds carried and a colour the studio locked over them
       are different facts about the same pottle, and the palette is where
       somebody looks to see what the collectors chose. Leaving the second one
       looking like the first would make this strip quietly overstate them. */
    const cls = `pal-slot ${{ locked: 'filled', open: 'live' }[v.state] || 'empty'}${byArtist ? ' by-artist' : ''}`;
    const href = this.href(v, opts);
    const title = hex
      ? ` title="Slot ${n} &middot; ${e(hex)}${nm ? ` &middot; ${e(nm.label)}` : ''}`
        + `${byArtist ? ' &middot; locked by the artist, not by the thresholds' : ''}`
        + `${atClose ? ' &middot; led on TAO at close, short of the thresholds' : ''}"`
      : '';
    return href
      ? `<a class="${cls}" href="${e(href)}"${title}>${inner}</a>`
      : `<span class="${cls}"${title}>${inner}</span>`;
  },

  /* The whole strip: the twelve, and only the twelve. */
  strip(series, opts) {
    return `<div class="pal-strip">${this.slots(series || {}).map((v) => this.cell(v, opts)).join('')}</div>`;
  },

  /* What a colour is drawn against, in the strip's order: the community's
     slots locked before it, lowest first. The route sends only those; they
     are put in order again here so one component owns the order rather than
     two of them agreeing about it. */
  against(constraint) {
    return ((constraint || {}).against || []).map((a) => {
      const hex = String(a.hex).toUpperCase();
      const slot = Math.floor(Number(a.slot) || 0);
      return {
        ...a,
        hex,
        slot: slot || null,
        name: MF.colour.name(hex),
        caption: `${slot ? `${String(slot).padStart(2, '0')} · ` : ''}${a.label || 'Locked'}`,
      };
    }).sort((a, b) => (a.slot || 0) - (b.slot || 0));
  },

  /* The same lineup as slivers, beside a candidate, so the pair is read as a
     pair rather than as two swatches in different parts of the page. */
  slivers(constraint) {
    const e = MF.escape;
    return this.against(constraint).map((a) =>
      `<span class="lk" style="background:${e(a.hex)}"
        title="${e(a.caption)} &middot; ${e(a.hex)}${a.name ? ` &middot; ${e(a.name.label)}` : ''}"></span>`).join('');
  },
};

/* ═════════════════════════════════════════════════════════════
   THE SESSION, AND THE NAV
   One component, two deploys. mintface.art and collectors.mintface.art load
   this file and mintface.css, so the bar at the top of both is the same bar
   and changing it is one edit in one place.
   ═════════════════════════════════════════════════════════════ */

/* Where the room is, from wherever this page is served.
 *
 * On mintface.art and on any preview of it these stay relative, so a preview
 * talks to its own API and links to its own pages. On collectors they become
 * absolute, because the room and the catalogue live on the other deploy. */
const AT_PEOPLE = location.hostname === 'collectors.mintface.art';
MF.ART = AT_PEOPLE ? 'https://mintface.art' : '';
MF.PEOPLE = AT_PEOPLE ? '' : 'https://collectors.mintface.art';

/* ---------- the session ----------
 *
 * One signature says this browser may speak as you until a stated date, and
 * the sentence approved in the wallet says exactly that. It opened as the
 * room's own rig; it is the site's now, because the nav signs in with it and
 * the nav is on every page.
 *
 * It is one sign-in across both hosts. The token is a cookie scoped to
 * .mintface.art, which the two of them share, so signing in on the catalogue
 * signs you in on the register and the other way about. Same registrable
 * domain, so SameSite=Lax carries it and nothing here is a third-party cookie.
 *
 * The token itself is HttpOnly and this file never sees it again ... which is
 * a straight improvement on the localStorage it replaces, where any script on
 * the page could read a month of somebody's session. What is left readable is
 * a companion cookie carrying the two public facts the nav needs to draw
 * itself: which wallet, and until when.
 */
MF.session = {
  OLD_KEY: 'mintface.room.session',
  WHO: 'mf_who',
  /* The sentence format the room is asking for, learned from the room. The
     safe default is the one every wallet has always signed; the route accepts
     both, so a page that never learned is a page that still signs in. */
  format: 'house',
  api() { return `${MF.ART}/api/chat`; },

  cookie(name) {
    const raw = document.cookie || '';
    for (const bit of raw.split(';')) {
      const s = bit.trim();
      if (s.startsWith(`${name}=`)) return decodeURIComponent(s.slice(name.length + 1));
    }
    return null;
  },

  /** The session this browser holds, or nothing. A month that has run out is
      nothing, and the credential behind this is the server's business. */
  current() {
    /* A session from before the cookie existed is in localStorage, on one host
       only, and cannot be moved to the other without a signature anyway. It is
       dropped rather than half-honoured: one re-login, and then it follows you
       across both. */
    try { if (localStorage.getItem(this.OLD_KEY)) localStorage.removeItem(this.OLD_KEY); }
    catch (err) { /* storage switched off, nothing to clear */ }
    const v = this.cookie(this.WHO);
    if (!v) return null;
    /* Three fields, pipe-separated: the subject, the expiry, and ... on a wallet
       that has linked X ... the verified handle. An ISO date carries no pipe and
       a handle carries none, so a plain split is unambiguous. */
    const parts = v.split('|');
    const head = parts[0];
    const until = parts[1] || null;
    const linked = parts[2] || null;
    if (until && Date.parse(until) < Date.now()) return null;
    /* An X-only sign-in reads as `x:<handle>` where a wallet reads as its
       address. A spectator can be here, and can act on nothing, until a wallet
       is linked ... so it carries no address, and the pages that gate on one
       keep gating exactly as they did. */
    if (head.startsWith('x:')) {
      return { address: null, handle: head.slice(2), spectator: true, until };
    }
    const address = head.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) return null;
    return { address, until, handle: linked || null };
  },
  /* Signing out is the server's to do: it holds the token and it is the only
     thing that can unset an HttpOnly cookie. This is only for a browser that
     could not reach it. */
  forget() {
    const dead = 'Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/';
    try {
      document.cookie = `${this.WHO}=; ${dead}`;
      document.cookie = `${this.WHO}=; Domain=.mintface.art; ${dead}`;
    } catch (err) { /* nothing to do */ }
  },

  /** The sentence a wallet signs. The same one api/_lib/chat.js builds, to the
      character ... which is why it is written once here rather than in every
      page that needs to sign something. */
  sentence({ action, text, target, address, issued, until, reply, emoji, domain, image }) {
    return [
      'MintFace ... Studio',
      '',
      `Action: ${action}`,
      ...(domain ? [`Domain: ${domain}`] : []),
      ...(text != null ? [`Message: ${text}`] : []),
      ...(reply != null && reply !== '' ? [`Replying to: ${reply}`] : []),
      ...(image ? [`Picture: ${image}`] : []),
      ...(emoji ? [`Reaction: ${emoji}`] : []),
      ...(target ? [`Subject: ${target}`] : []),
      `Wallet: ${address}`,
      ...(until ? [`Until: ${until}`] : []),
      `Issued: ${issued}`,
      '',
      ...(action === 'sign in'
        ? ['Signing opens Studio until the date above. It moves nothing and spends nothing.',
          'Until then this browser can speak here, and weigh your TAO on the',
          "studio's nudges, without asking again."]
        : action === 'react'
          ? ['Signing leaves a reaction in Studio. It moves nothing and spends nothing.']
          : ['Signing speaks in Studio. It moves nothing and spends nothing.']),
    ].join('\n');
  },

  async post(body) {
    /* A picture travels as the file itself, beside the rest as one JSON field:
       base64 would add a third to it, and the room takes 4.5MB a request. */
    const { upload, ...rest } = body || {};
    let init;
    if (upload) {
      const form = new FormData();
      form.set('payload', JSON.stringify(rest));
      form.set('image', upload.blob, upload.name || 'picture');
      init = { body: form };
    } else {
      init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify(rest) };
    }
    const r = await fetch(this.api(), {
      method: 'POST',
      /* The cookie rides along, which on the register means a cross-origin
         request that is not a cross-site one. The room answers those with its
         own origin echoed rather than a wildcard, because a wildcard and
         credentials are not allowed together and should not be. */
      credentials: 'include',
      ...init,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const err = new Error(j.error || 'that did not go through'); err.expired = Boolean(j.expired); throw err; }
    return j;
  },

  /** Who the room says you are, and what waited for you. No messages: a nav
      does not need a page of the log to put a name in a corner. */
  async who(address) {
    const q = new URLSearchParams({ me: '1' });
    if (address) q.set('viewer', address);
    const r = await fetch(`${this.api()}?${q}`,
      { headers: { accept: 'application/json' }, credentials: 'include' });
    return r.ok ? r.json() : null;
  },

  /* EIP-4361, MIRRORED FROM api/_lib/siwe.js, character for character.
   *
   * The house sentence signs fine in every extension, because personal_sign
   * takes bytes and does not care what they spell. A phone is a different
   * proposition: mobile wallets sniff a message for 4361 and, finding it, hand
   * it to a signing path a million sign-ins have been down ... and finding
   * anything else, hand it to the generic one, which is where Rainbow's `an
   * error occurred` lives.
   *
   * So the same promise, serialized to the grammar. The copy is not lost: it
   * is the statement, which every wallet draws, and the two resources say what
   * the session may do. Built here and rebuilt on the server from the fields
   * that come with it, so the sentence somebody approved is the sentence that
   * gets verified.
   *
   * scripts/chat/test-siwe.mjs fails if this and the server's copy drift.
   */
  siwe(f) {
    const lines = [
      `${f.domain} wants you to sign in with your Ethereum account:`,
      f.address,
      '',
    ];
    if (f.statement) lines.push(f.statement, '');
    lines.push(
      `URI: ${f.uri}`,
      'Version: 1',
      `Chain ID: ${f.chainId}`,
      `Nonce: ${f.nonce}`,
      `Issued At: ${f.issuedAt}`,
    );
    if (f.expirationTime) lines.push(`Expiration Time: ${f.expirationTime}`);
    if (f.notBefore) lines.push(`Not Before: ${f.notBefore}`);
    if (f.requestId) lines.push(`Request ID: ${f.requestId}`);
    if (f.resources && f.resources.length) {
      lines.push('Resources:');
      for (const r of f.resources) lines.push(`- ${r}`);
    }
    return lines.join('\n');
  },

  /** Alphanumeric, 8 or more, per the grammar. From the browser's own CSPRNG,
      because a nonce that can be guessed is a nonce that can be spent. */
  nonce() {
    const b = new Uint8Array(16);
    (crypto.getRandomValues ? crypto : window.crypto).getRandomValues(b);
    return [...b].map((n) => n.toString(16).padStart(2, '0')).join('');
  },

  /** The one signature. It names the site it was asked on, so a signature
      collected somewhere else cannot be spent here. */
  async open(address, days, onState = () => {}, format) {
    /* Which sentence, decided by the room and not by the caller. Four call
       sites ask for a sign-in and none of them should have an opinion about
       the wire format ... one of them having a stale opinion is how the page
       and the route come to disagree about what was signed. */
    const use = format !== undefined ? format : this.format;
    const issued = new Date().toISOString();
    /* THE AUTHORITY, WHICH INCLUDES THE PORT. 4361 says `domain` is an RFC
       3986 authority, and `location.host` is exactly that where `hostname` is
       the authority with the port quietly removed. On mintface.art the two are
       the same string and this reads as pedantry; anywhere with a port ... a
       preview, a laptop ... hostname makes the domain line and the URI line
       disagree, which is the mismatch a phone refuses and says nothing about. */
    const domain = location.host;
    const until = new Date(Date.parse(issued) + Number(days) * 86400000).toISOString();
    if (String(use) === '4361') {
      /* COMPUTED, NOT ASKED FOR. The address line of a 4361 message is defined
         as EIP-55, and the wallet's own spelling is only the same thing when
         the wallet happens to spell it that way ... a session that hands back
         lowercase accounts made every message we sent not-EIP-4361, which is a
         wallet showing plain text where it meant to show a sign-in, and
         refusing it at the last step. The server computes the same line from
         the same address with viem, so there is nothing on the wire for the
         two of them to disagree about. */
      const spelled = MF.checksum(address);
      const chainId = await MF.chain();
      const nonce = this.nonce();
      /* DOMAIN AND URI OUT OF ONE SOURCE.
       *
       * The classic 4361 failure on a phone is these two disagreeing: a domain
       * written by hand as the apex while the wallet browser loaded www, or a
       * URI with a scheme the page is not actually on, or one with a trailing
       * slash the other does not have. A wallet that checks them against the
       * origin it loaded refuses, and says nothing useful about why.
       *
       * They cannot disagree here, because they are the same `location`: the
       * authority of the page, and the page. No query and no fragment ... those
       * are not part of what is being signed in to, and a session link with a
       * tracking parameter on it should not sign a different sentence. */
      const uri = `${location.origin}${location.pathname}`;
      const message = this.siwe({
        domain,
        address: spelled,
        /* One line, and short. The grammar allows one line and a mobile
           wallet renders the header and the address as its own chrome, so a
           statement long enough to need a second look is a statement nobody
           reads. `days` comes from the room's config, as every other sentence
           here does, so the number cannot drift from the expiry above it. */
        statement: `Sign in to MintFace for ${Number(days)} days.`,
        uri,
        chainId,
        nonce,
        issuedAt: issued,
        expirationTime: until,
        /* Where the session is spent, named. Written out rather than built
           from MF.ART, which is empty on mintface.art itself and would make
           this a relative path ... which the grammar refuses, and which the
           server would not have built the same way. Both halves say the
           literal, and scripts/chat/test-siwe.mjs fails if they ever differ. */
        resources: ['https://mintface.art/studio'],
      });
      const signature = await MF.sign(message, address, onState);
      /* `spelled` used to ride along so the route could rebuild the address
         line. It computes that line itself now, from the address, the way the
         spec defines it ... so the field is gone rather than left on the wire
         as something a route might one day be tempted to trust. */
      /* The exact bytes the wallet signed, posted whole. The route verifies
         the signature against this string and reads domain/nonce/expiry out of
         it ... it never rebuilds the sentence from fields, which is where a
         WalletConnect sign-in used to die on a Chain ID the rebuild dropped. */
      return this.post({ action: 'sign in', format: '4361', address, message, signature });
    }
    const houseMessage = this.sentence({ action: 'sign in', address, issued, until, domain });
    const signature = await MF.sign(houseMessage, address, onState);
    // Same shape as the 4361 rail: the exact signed message, verified whole.
    return this.post({ action: 'sign in', format: 'house', address, message: houseMessage, signature });
  },

  async close() {
    try { await this.post({ action: 'sign out' }); } catch (err) { /* say so anyway */ }
    /* A WalletConnect session outlives the page it was opened on, so signing
       out of the site has to end it there as well or CONNECT would silently
       reuse the wallet somebody has just signed out of. */
    try { await MF.wc.forget(); } catch (err) { /* nothing was open */ }
    this.forget();
  },
};

/* ---------- a picture, made fit to send ----------
 *
 * Everything here happens before a single byte leaves the browser, and the
 * order of it is the point. The file is decoded, drawn onto a canvas at the
 * size the room wants, and re-encoded off that canvas ... and a canvas has no
 * idea what EXIF is. So the resize IS the strip: the GPS coordinates a phone
 * writes into every photograph never leave the phone, not because anything
 * went looking for them but because nothing carried them across.
 *
 * The orientation is the one piece of that metadata that has to survive, and
 * it survives by being applied rather than copied: the bitmap is decoded with
 * the rotation already baked in, so a photograph taken sideways arrives the
 * way up it was taken and nothing downstream has to know why.
 */
MF.picture = {
  LONG_EDGE: 2000,
  /* What goes up, and how big it may be.
   *
   * THE SERVER STRIPS NOW. Every picture is decoded, turned upright, resized
   * and written out without metadata on the server before it is kept
   * (api/_lib/images.js), so the page no longer strips anything and no longer
   * says it has. It sends the file as it is ... HEIC straight off an iPhone
   * included ... and only makes it smaller when it is too big to send at all:
   * a function takes 4.5MB, so a bigger photograph is drawn down to 2000 on
   * its long edge first. That is a size step, not a privacy step. */
  SEND_MAX: 4.2 * 1024 * 1024,
  IN_MAX: 12 * 1024 * 1024,
  KINDS: /^image\/(jpeg|png|webp|heic|heif)$/i,
  async prepare(file) {
    if (!file) throw new Error('that is not an image');
    const heic = /\.(heic|heif)$/i.test(file.name || '') || /^image\/hei[cf]$/i.test(file.type || '');
    if (!this.KINDS.test(file.type || '') && !heic) throw new Error('Studio takes JPEG, PNG, WebP and HEIC pictures');
    if (file.size > this.IN_MAX) throw new Error(`${(file.size / 1048576).toFixed(1)}MB, and Studio takes pictures up to 12MB`);
    /* Its size, where this browser can read it. A HEIC in a browser that
       cannot decode one still goes up whole; it simply has no size to show. */
    let bitmap = null;
    try { bitmap = await this.decode(file); } catch (err) { bitmap = null; }
    const dims = bitmap ? { w: bitmap.width, h: bitmap.height } : { w: null, h: null };
    if (file.size <= this.SEND_MAX) {
      if (bitmap && bitmap.close) bitmap.close();
      return { blob: file, name: file.name || 'picture', ...dims, bytes: file.size, shown: Boolean(bitmap) };
    }
    if (!bitmap) {
      throw new Error(`${(file.size / 1048576).toFixed(1)}MB, which is more than this browser can send, and it cannot open this picture to make it smaller. Choose a smaller one, or share it as a JPEG.`);
    }
    const scale = Math.min(1, this.LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    if (bitmap.close) bitmap.close();
    for (const q of [0.9, 0.84, 0.76]) {
      const blob = await this.encode(canvas, 'image/jpeg', q);
      if (blob && blob.size <= this.SEND_MAX) return { blob, name: 'picture.jpg', w, h, bytes: blob.size, shown: true };
    }
    throw new Error('that picture will not come down to a size the room can send');
  },
  /** "1500×2000 · 652KB", or just the size where the browser could not read it. */
  said(p) {
    const size = p.bytes >= 1048576 ? `${(p.bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(p.bytes / 1024))}KB`;
    return p.w && p.h ? `${p.w}\u00d7${p.h} \u00b7 ${size}` : size;
  },

  /* Decoded with the rotation applied. createImageBitmap does it properly and
     everywhere that matters; the <img> fallback is for a browser that has no
     createImageBitmap, which by now also has no EXIF orientation problem. */
  async decode(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch (err) { /* an option it does not know: fall through */ }
      try { return await createImageBitmap(file); } catch (err) { /* and fall further */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => rej(new Error('that image would not open'));
        el.src = url;
      });
      return img;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  },

  /* toBlob, with a limit on how long it may say nothing.
     It has no failure path of its own: an encoder that cannot do the job
     simply never calls back, and the page waits for it forever. */
  ENCODE_MS: 15000,
  encode(canvas, type, quality) {
    return new Promise((res) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; res(v); } };
      setTimeout(() => finish(null), this.ENCODE_MS);
      try { canvas.toBlob((b) => finish(b || null), type, quality); }
      catch (err) { finish(null); }
    });
  },

  /* The same fingerprint api/_lib/images.js computes, so a wallet signing
     words with a picture attached is signing both. */
  async fingerprint(blob) {
    const buf = await blob.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  },
};

/* ---------- faces ----------
 *
 * A hexagon for every collector (PFP.md), drawn by this and nothing else, at
 * whatever size the page asks: 120 on a profile, 32 in the register and the
 * ledger, 28 and 22 in the room and the nav.
 *
 * Two small files make every face on a page. The pictures, wallet to key name,
 * from the picture service; and the work each collector has held longest, which
 * is what somebody with no picture is drawn as, faintly, and what a picture
 * turns into when it is held down. Both are fetched after the page has painted,
 * into boxes that were already the right size, so nothing moves when they land.
 *
 * Every picture is ours: kept in R2, made there from wherever it came from. A
 * face never points at OpenSea or X.
 */
MF.pfp = {
  map: null,
  base: `${ASSETS_BASE}/pfp`,
  small: 128,
  held: null,
  _load: null,
  /* A press long enough to mean it, and a hover long enough not to happen by
     accident on the way across a row. */
  HOLD_TOUCH: 450,
  HOLD_HOVER: 600,
  SEEN: 'mf_pfp_seen',

  load() {
    if (this._load) return this._load;
    const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    this.wire();
    this._load = Promise.all([get(`${MF.ART}/api/pfp?all=1`), get(`${MF.ART}/data/collectors-held.json`)])
      .then(([p, h]) => {
        this.map = (p && p.map) || {};
        if (p && p.base) this.base = p.base;
        if (p && p.small) this.small = p.small;
        if (p && p.alias) this.alias = p.alias;
        this.held = (h && h.held) || {};
        this.fill(document);
      });
    return this._load;
  },
  ready() { return Boolean(this.map && this.held); },

  /* MintFace is one face: every artist wallet draws the one kept under
     mintface.eth, which the service names here. */
  alias: {},
  whose(address) { return (this.alias && this.alias[address]) || address; },
  urlOf(address, small) {
    const a = this.whose(address);
    const h = this.map && this.map[a];
    return h ? `${this.base}/${a}/${h}${small ? `-${this.small}` : ''}.webp` : null;
  },

  /* What they have held longest, and for how long. */
  heldOf(address) {
    const h = this.held && this.held[address];
    if (!h) return null;
    const [id, label, image, since] = h;
    const days = since ? Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 86400000)) : null;
    return { id, label, image, since, days };
  },
  /* Sized by the resizer the grids already use: a thirty-two pixel placeholder
     has no business fetching a display copy. */
  heldSrc(h, size) {
    if (!h || !h.image) return null;
    const url = /^[a-z][a-z0-9+.-]*:|^\/\//i.test(h.image) ? h.image : `${ASSETS_BASE}/${h.image}`;
    if (url.startsWith('data:')) return MF.safeData(url);
    if (!THUMB_PROXY) return url;
    /* The first frame only. A face is still, and every frame of a large
       animated GIF is more than the resizer will take. */
    return THUMB_PROXY.replace('{url}', encodeURIComponent(url.replace(/^https?:\/\//, '')))
      .replace('{w}', String(Math.min(480, size * 2))).replace(/&n=-1/, '');
  },
  caption(h) {
    const label = String(h.label || '').replace(/#/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
    return h.days == null ? `HELD · ${label}` : `HELD ${h.days.toLocaleString('en-NZ')} DAY${h.days === 1 ? '' : 'S'} · ${label}`;
  },

  /**
   * A face, as markup a page can put straight into its own template.
   *   hold  it turns into what they have held longest when pressed or hovered
   *   href  a tap on it goes there (the row's own link, beside it)
   *   mine  their own: tap to change, and ADD A PICTURE under a placeholder
   *   panel where the controls go when it is changed (a selector), else after it
   * Drawn empty and exactly the right size until the two files have arrived.
   */
  html(address, size, opts = {}) {
    const a = String(address || '').toLowerCase();
    const e = MF.escape;
    const on = this.ready();
    const mine = opts.mine ? ' data-mine="1" role="button" tabindex="0" aria-label="Change your picture"' : ' aria-hidden="true"';
    return `<span class="pfp${opts.mine ? ' mine' : ''}" data-pfp="${e(a)}" data-s="${Number(size) || 32}"`
      + `${opts.hold ? ' data-hold="1"' : ''}${opts.href ? ` data-href="${e(opts.href)}"` : ''}`
      + `${opts.panel ? ` data-panel="${e(opts.panel)}"` : ''}${mine}`
      + `${on ? ' data-on="1"' : ''} style="--s:${Number(size) || 32}px">${on ? this.inner(a, Number(size) || 32, opts) : ''}</span>`;
  },

  inner(a, size, opts = {}) {
    const e = MF.escape;
    const full = this.urlOf(a, false);
    const small = size <= 48 && full ? this.urlOf(a, true) : null;
    const h = this.heldOf(a);
    let face;
    if (full) {
      const src = small
        ? `src="${e(small)}" srcset="${e(small)} ${this.small}w, ${e(full)} 512w" sizes="${size}px"`
        : `src="${e(full)}"`;
      face = `<span class="face"><img ${src} alt="" width="${size}" height="${size}" loading="lazy" decoding="async" draggable="false"></span>`;
    } else {
      const ph = this.heldSrc(h, size);
      face = `<span class="face none">${ph ? `<img src="${e(ph)}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async" draggable="false">` : ''}</span>`;
    }
    /* The outline is drawn a pixel wide at every size, which in a hundred-unit
       box is a different number at each one. */
    const edge = `<svg class="edge" viewBox="0 0 100 100" aria-hidden="true"><polygon pathLength="100"
      points="50,0 93.3,25 93.3,75 50,100 6.7,75 6.7,25" stroke-width="${(100 / size).toFixed(3)}"/></svg>`;
    const cap = full && opts.hold && h ? `<span class="cap hold">${e(this.caption(h))}</span>`
      : (!full && opts.mine && size >= 96 ? '<span class="cap add">Add a picture</span>' : '');
    return face + edge + cap;
  },

  optsOf(el) {
    return { hold: Boolean(el.dataset.hold), href: el.dataset.href || null, mine: Boolean(el.dataset.mine),
      panel: el.dataset.panel || null };
  },

  /** Every empty box under root, painted. Boxes drawn after the files arrived
      were painted as they were drawn and are left alone. */
  fill(root) {
    if (!this.ready() || !root || !root.querySelectorAll) return;
    root.querySelectorAll('.pfp[data-pfp]:not([data-on])').forEach((el) => {
      el.innerHTML = this.inner(el.dataset.pfp, Number(el.dataset.s) || 32, this.optsOf(el));
      el.dataset.on = '1';
    });
  },

  /** A new picture, or none, everywhere it is drawn on this page, faded in. */
  set(address, pfp) {
    /* Kept under whoever the service says it belongs to, and redrawn on every
       face that is theirs: an artist wallet's change is MintFace's. */
    const a = String((pfp && pfp.address) || this.whose(String(address || '').toLowerCase())).toLowerCase();
    if (!this.map) this.map = {};
    const m = pfp && pfp.url ? /\/([0-9a-f]+)\.webp$/.exec(pfp.url) : null;
    if (m) this.map[a] = m[1]; else delete this.map[a];
    if (!this.ready()) return;
    [...document.querySelectorAll('.pfp[data-pfp]')].filter((el) => this.whose(el.dataset.pfp) === a).forEach((el) => {
      el.innerHTML = this.inner(a, Number(el.dataset.s) || 32, this.optsOf(el));
      el.dataset.on = '1';
      const img = el.querySelector('.face img');
      if (img && !img.complete) {
        img.style.opacity = '0';
        const show = () => { img.style.opacity = ''; };
        img.addEventListener('load', show, { once: true });
        img.addEventListener('error', show, { once: true });
      }
    });
    if (m) this.seen(a, m[1]);
  },

  /* The first reveal: the first time somebody is shown the face the site found
     for them, its outline draws once, unprompted, and never again. */
  seen(address, hash) {
    try {
      const all = JSON.parse(localStorage.getItem(this.SEEN) || '{}');
      const was = all[address];
      all[address] = hash;
      localStorage.setItem(this.SEEN, JSON.stringify(all));
      return was;
    } catch (err) { return true; }
  },
  reveal(el) {
    if (!el || !this.ready()) return;
    const a = this.whose(el.dataset.pfp);
    const hash = this.map[a];
    if (!hash) return;
    const was = this.seen(a, hash);
    if (was) return;
    el.classList.add('reveal');
    setTimeout(() => el.classList.remove('reveal'), 1600);
  },

  canHold(el) {
    return Boolean(el && el.dataset.hold && this.ready() && this.map[this.whose(el.dataset.pfp)] && this.heldOf(el.dataset.pfp));
  },
  /* The held work goes in when it is first wanted, not with the page: a
     register of three thousand faces is not three thousand more pictures. */
  prime(el) {
    if (el.querySelector('.face.held')) return;
    const h = this.heldOf(el.dataset.pfp);
    const src = this.heldSrc(h, Number(el.dataset.s) || 32);
    if (!src) return;
    const f = document.createElement('span');
    f.className = 'face held';
    f.innerHTML = `<img src="${MF.escape(src)}" alt="" decoding="async" draggable="false">`;
    el.insertBefore(f, el.querySelector('.edge'));
  },

  wire() {
    if (this._wired || typeof document === 'undefined') return;
    this._wired = true;
    let timer = null;
    let holding = null;
    let wanted = null;
    let pressed = null;
    let swallow = false;
    const stop = () => {
      clearTimeout(timer);
      timer = null;
      wanted = null;
      if (holding) holding.classList.remove('holding');
      holding = null;
    };
    /* The crossfade waits for the work to have arrived: a face that fades to
       an empty hexagon and then fills is worse than one that waits a moment. */
    const start = (el, ms, touch) => {
      stop();
      this.prime(el);
      wanted = el;
      timer = setTimeout(() => {
        timer = null;
        if (touch) swallow = true;
        const img = el.querySelector('.face.held img');
        const show = () => { if (wanted === el) { holding = el; el.classList.add('holding'); } };
        if (!img || img.complete) show();
        else img.addEventListener('load', show, { once: true });
      }, ms);
    };
    const faceOf = (t) => (t && t.closest ? t.closest('.pfp') : null);
    document.addEventListener('pointerover', (ev) => {
      if (ev.pointerType !== 'mouse') return;
      const el = faceOf(ev.target);
      if (!el || (ev.relatedTarget && el.contains(ev.relatedTarget)) || el.classList.contains('cropping')) return;
      if (this.canHold(el)) start(el, this.HOLD_HOVER, false);
    });
    document.addEventListener('pointerout', (ev) => {
      if (ev.pointerType !== 'mouse') return;
      const el = faceOf(ev.target);
      if (!el || (ev.relatedTarget && el.contains(ev.relatedTarget))) return;
      stop();
    });
    /* Touch: the outline draws while the finger is down, as it does under a
       pointer, and a long press turns the face into what they have kept. */
    document.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse') return;
      const el = faceOf(ev.target);
      if (!el || el.classList.contains('cropping')) return;
      swallow = false;
      pressed = el;
      el.classList.add('on');
      if (this.canHold(el)) start(el, this.HOLD_TOUCH, true);
    });
    const up = () => {
      if (pressed) pressed.classList.remove('on');
      pressed = null;
      if (timer || holding || wanted) stop();
    };
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    /* A long press on a picture is the phone's cue for its own menu. */
    document.addEventListener('contextmenu', (ev) => {
      const el = faceOf(ev.target);
      if (el && el.dataset.hold) ev.preventDefault();
    });
    document.addEventListener('click', (ev) => {
      const el = faceOf(ev.target);
      if (!el || el.classList.contains('cropping') || ev.target.closest('.pfp-panel')) return;
      if (swallow) { swallow = false; ev.preventDefault(); ev.stopPropagation(); return; }
      if (el.dataset.mine) { ev.preventDefault(); this.editor(el); return; }
      if (el.dataset.href) { ev.preventDefault(); location.href = el.dataset.href; }
    }, true);
    /* A picture that will not come leaves the hexagon as paper, not as the
       browser's broken-image mark. */
    document.addEventListener('error', (ev) => {
      const t = ev.target;
      if (t && t.tagName === 'IMG' && t.closest && t.closest('.pfp') && !t.classList.contains('crop')) t.style.visibility = 'hidden';
    }, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const el = faceOf(ev.target);
      if (el && el.dataset.mine && ev.target === el) { ev.preventDefault(); this.editor(el); }
    });
  },

  /* ---------- changing it ----------
   *
   * In the hexagon itself. Tap your own face and the picker opens; choose a
   * picture and it lands inside the face, to be dragged into place and pinched
   * or scrolled to size, then saved. The picture goes up first and comes back
   * made safe ... upright, stripped, a JPEG ... so the crop is drawn over what
   * the server will actually cut, even from a HEIC this browser cannot show.
   *
   * A face too small to crop in (the nav's) opens its own, at 120, in a panel.
   */
  async post(body, upload) {
    let init;
    if (upload) {
      const form = new FormData();
      form.set('payload', JSON.stringify(body));
      form.set('image', upload.blob, upload.name || 'picture');
      init = { body: form };
    } else init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch(`${MF.ART}/api/pfp`, { method: 'POST', credentials: 'include', ...init });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(j.error || 'That did not go through.');
      err.signin = Boolean(j.signin);
      throw err;
    }
    return j;
  },

  editor(at, opts = {}) {
    if (this.open) this.open.close();
    const address = at.dataset.pfp;
    const artist = Boolean(opts.artist);
    const e = MF.escape;
    const panel = document.createElement('div');
    panel.className = 'pfp-panel';
    let face = at;
    const big = (Number(at.dataset.s) || 32) >= 96;
    if (!big) {
      /* The nav's face is twenty-two pixels. The crop happens in a proper one. */
      panel.classList.add('float');
      panel.innerHTML = this.html(address, 120, {});
      face = panel.firstElementChild;
      document.body.appendChild(panel);
    } else {
      const host = opts.host || (at.dataset.panel ? document.querySelector(at.dataset.panel) : null);
      if (host) host.appendChild(panel); else at.insertAdjacentElement('afterend', panel);
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';
    input.hidden = true;
    panel.appendChild(input);
    const row = document.createElement('div');
    row.className = 'pfp-acts';
    panel.appendChild(row);
    const said = document.createElement('p');
    said.className = 'pfp-say';
    said.setAttribute('role', 'status');
    panel.appendChild(said);

    const st = { tmp: null, w: 0, h: 0, cx: 0.5, cy: 0.5, zoom: 1, busy: false };
    const was = face.innerHTML;
    const say = (t, bad) => { said.textContent = t || ''; said.classList.toggle('bad', Boolean(bad)); };
    const draw = () => {
      row.innerHTML = [
        st.tmp ? '<button type="button" data-p="save">Save</button>' : '<button type="button" data-p="choose">Choose a picture</button>',
        '<button type="button" data-p="opensea">Use OpenSea</button>',
        '<button type="button" data-p="ens">Use ENS</button>',
        '<button type="button" data-p="x">Use X</button>',
        '<button type="button" data-p="remove">Remove</button>',
        '<button type="button" data-p="cancel">Cancel</button>',
      ].join('');
      row.querySelectorAll('button').forEach((b) => { b.disabled = st.busy; });
    };

    /* The crop, as the server will cut it: the largest square that fits,
       divided by the zoom, centred where cx and cy say. */
    const S = () => Number(face.dataset.s) || 120;
    const place = () => {
      const img = face.querySelector('img.crop');
      if (!img || !st.w) return;
      const side = Math.min(st.w, st.h) / st.zoom;
      st.cx = Math.min(1 - side / 2 / st.w, Math.max(side / 2 / st.w, st.cx));
      st.cy = Math.min(1 - side / 2 / st.h, Math.max(side / 2 / st.h, st.cy));
      const k = S() / side;
      img.style.width = `${st.w * k}px`;
      img.style.height = `${st.h * k}px`;
      img.style.left = `${S() / 2 - st.cx * st.w * k}px`;
      img.style.top = `${S() / 2 - st.cy * st.h * k}px`;
    };
    const pts = new Map();
    let pinch = null;
    const onDown = (ev) => {
      if (!st.tmp) return;
      ev.preventDefault();
      face.setPointerCapture(ev.pointerId);
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pts.size === 2) {
        const [p, q] = [...pts.values()];
        pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), zoom: st.zoom };
      }
    };
    const onMove = (ev) => {
      const prev = pts.get(ev.pointerId);
      if (!prev || !st.tmp) return;
      const now = { x: ev.clientX, y: ev.clientY };
      pts.set(ev.pointerId, now);
      if (pts.size >= 2 && pinch) {
        const [p, q] = [...pts.values()];
        st.zoom = Math.min(8, Math.max(1, pinch.zoom * (Math.hypot(p.x - q.x, p.y - q.y) / (pinch.d || 1))));
      } else {
        const side = Math.min(st.w, st.h) / st.zoom;
        const k = S() / side;
        st.cx -= (now.x - prev.x) / (st.w * k);
        st.cy -= (now.y - prev.y) / (st.h * k);
      }
      place();
    };
    const onUp = (ev) => { pts.delete(ev.pointerId); if (pts.size < 2) pinch = null; };
    const onWheel = (ev) => {
      if (!st.tmp) return;
      ev.preventDefault();
      st.zoom = Math.min(8, Math.max(1, st.zoom * Math.exp(-ev.deltaY / 400)));
      place();
    };
    face.addEventListener('pointerdown', onDown);
    face.addEventListener('pointermove', onMove);
    face.addEventListener('pointerup', onUp);
    face.addEventListener('pointercancel', onUp);
    face.addEventListener('wheel', onWheel, { passive: false });

    const close = () => {
      face.removeEventListener('pointerdown', onDown);
      face.removeEventListener('pointermove', onMove);
      face.removeEventListener('pointerup', onUp);
      face.removeEventListener('pointercancel', onUp);
      face.removeEventListener('wheel', onWheel);
      face.classList.remove('cropping');
      if (big && st.tmp) { face.innerHTML = was; }
      panel.remove();
      if (this.open === api) this.open = null;
    };
    const failed = (err) => {
      st.busy = false;
      draw();
      if (err && err.signin && MF.nav && MF.nav.el) {
        say('Sign in with your wallet to change your picture.', true);
        MF.nav.note = { signin: true };
        MF.nav.draw();
        return;
      }
      say(String((err && err.message) || err), true);
    };
    const done = (j) => {
      st.tmp = null;
      close();
      this.set(address, j.pfp);
      if (opts.onDone) opts.onDone(j.pfp);
    };
    const run = async (fn) => {
      st.busy = true;
      draw();
      try { await fn(); } catch (err) { failed(err); }
    };
    const body = (x) => (artist ? { ...x, address } : x);

    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      input.value = '';
      run(async () => {
        say('Reading the picture ...');
        const up = await MF.picture.prepare(file);
        say('Sending it ...');
        const j = await this.post(body({ action: 'stage' }), up);
        Object.assign(st, { tmp: j.tmp, w: j.w, h: j.h, cx: 0.5, cy: 0.5, zoom: 1, busy: false });
        face.classList.add('cropping');
        face.innerHTML = `<span class="face"><img class="crop" src="${e(j.url)}" alt="" draggable="false"></span>${
          face.querySelector('.edge') ? face.querySelector('.edge').outerHTML : ''}`;
        place();
        say('Drag to place it. Pinch or scroll to size it.');
        draw();
      });
    });
    row.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-p]');
      if (!b || st.busy) return;
      const p = b.dataset.p;
      if (p === 'choose') { input.click(); return; }
      if (p === 'cancel') { close(); return; }
      if (p === 'save') {
        run(async () => {
          say('Saving ...');
          const crop = { cx: +st.cx.toFixed(4), cy: +st.cy.toFixed(4), zoom: +st.zoom.toFixed(3) };
          done(await this.post(body({ action: 'save', tmp: st.tmp, crop })));
        });
        return;
      }
      if (p === 'remove') {
        run(async () => { say('Removing ...'); done(await this.post(body({ action: 'remove' }))); });
        return;
      }
      const name = { opensea: 'OpenSea', ens: 'ENS', x: 'X' }[p];
      run(async () => {
        say(`Asking ${name} ...`);
        done(await this.post(body({ action: 'use', source: p })));
      });
    });

    const api = { close, panel };
    this.open = api;
    draw();
    /* Straight to the picker from the tap that opened this, where the browser
       still counts it as the reader's own gesture. */
    if (opts.pick !== false) input.click();
    return api;
  },
};

/* ---------- day and night ----------
 *
 * One choice, two deploys, and it has to be settled before the first pixel.
 *
 * Most of that does not happen here. The stylesheet's own default is
 * prefers-color-scheme, so a browser that has never been told anything gets
 * night out of CSS alone, on the first paint, with no script anywhere in the
 * path. What this adds is the override: a reader who wants day on a dark
 * machine, or the other way about.
 *
 * The override is written twice. A cookie on .mintface.art, because that is
 * the one thing mintface.art and collectors.mintface.art both read, and it is
 * where the session already lives ... so the one choice follows you across.
 * And localStorage, because a browser with cookies switched off should still
 * keep its own preference on its own site.
 *
 * Reading it back before paint is four lines inline in every page's head,
 * which is the only place it can sit and still beat the first pixel. It sets
 * data-theme on <html> and stops. Everything below is what happens after.
 */
MF.theme = {
  KEY: 'mf_theme',
  DARK: '(prefers-color-scheme: dark)',
  watchers: [],

  /** The choice somebody made, or nothing, which means follow the machine. */
  saved() {
    const c = MF.session.cookie(this.KEY);
    if (c === 'day' || c === 'night') return c;
    try {
      const v = localStorage.getItem(this.KEY);
      if (v === 'day' || v === 'night') return v;
    } catch (err) { /* storage switched off, and the cookie already said no */ }
    return null;
  },

  system() {
    try { return matchMedia(this.DARK).matches ? 'night' : 'day'; }
    catch (err) { return 'day'; }
  },

  /** What is actually on the screen. */
  current() { return this.saved() || this.system(); },

  set(theme) {
    const t = theme === 'night' ? 'night' : 'day';
    /* A year, on the registrable domain when we are really on it. A preview
       deploy or a localhost would have Domain=.mintface.art rejected outright,
       so there it stays host-only and simply does not travel. */
    const shared = /(^|\.)mintface\.art$/.test(location.hostname);
    const bits = [`${this.KEY}=${t}`, 'Path=/', 'Max-Age=31536000', 'SameSite=Lax'];
    if (shared) bits.push('Domain=.mintface.art');
    if (location.protocol === 'https:') bits.push('Secure');
    try { document.cookie = bits.join('; '); } catch (err) { /* nothing to do */ }
    try { localStorage.setItem(this.KEY, t); } catch (err) { /* nothing to do */ }
    this.apply();
  },

  /** Put what is stored onto the page. No attribute means follow the machine,
      which is what the stylesheet does on its own. */
  apply() {
    const t = this.saved();
    const root = document.documentElement;
    if (t) root.setAttribute('data-theme', t);
    else root.removeAttribute('data-theme');
    /* the chrome around the page too, or a phone is left with one white band
       at the top of a dark screen */
    const ground = this.current() === 'night' ? '#1a1814' : '#faf9f6';
    let m = document.querySelector('meta[name="theme-color"]:not([media])');
    if (!m) {
      m = document.createElement('meta');
      m.setAttribute('name', 'theme-color');
      document.head.appendChild(m);
    }
    m.setAttribute('content', ground);
    for (const fn of this.watchers) {
      try { fn(this.current()); } catch (err) { /* a watcher is not the theme's problem */ }
    }
  },

  /** Told whenever what is on the screen changes, for whatever reason. */
  onChange(fn) { this.watchers.push(fn); },

  start() {
    this.apply();
    /* the machine changing its mind, while nobody has overruled it */
    try {
      const mq = matchMedia(this.DARK);
      const react = () => { if (!this.saved()) this.apply(); };
      if (mq.addEventListener) mq.addEventListener('change', react);
      else if (mq.addListener) mq.addListener(react);
    } catch (err) { /* no matchMedia, no machine preference to follow */ }
    /* and another tab on this origin choosing. The other deploy finds out on
       its next navigation, out of the cookie, which is as live as a cookie
       gets and is the right liveness for a reading preference. */
    try {
      addEventListener('storage', (ev) => { if (ev.key === this.KEY) this.apply(); });
    } catch (err) { /* nothing to do */ }
  },
};

/* ---------- the nav ----------
 *
 * A rule with words on it. The mark, two places to go, and then who you are
 * and what waited for you. Sticky, slim, no shadow, nothing about it changing
 * on scroll: it is always there and it is never an event.
 *
 * The cherry used to live in the room's own header, which meant being named
 * only reached you if you were already in the room. It lives here now, so a
 * mention finds you halfway down a collection page and takes you to it.
 */
MF.nav = {
  el: null,
  me: null,
  /* WHICH WALLET `me` IS ABOUT. The bar caches what the room said about the
     signed-in wallet, and the signed-in wallet can change under it: sign out,
     connect another, and the cached answer is somebody else's name sitting
     over somebody else's session. So the cache carries its own subject, and
     the bar draws it only while the two still agree. */
  meFor: null,
  /* The menu behind the name, and a counter so a slow answer for a wallet that
     is no longer signed in cannot land on top of a fast one for the wallet
     that is. */
  menu: false,
  /* What went wrong, shown under the control that raised it and nowhere else. */
  note: null,
  seq: 0,
  days: 30,
  unseen: 0,
  next: null,
  busy: null,          // the label to show while a wallet is being asked
  /* A page may take the cherry for itself. The room does: it is already
     showing the messages, so it scrolls to the mention rather than reloading
     the page it is on. Everywhere else the cherry is a link into the room. */
  onCherry: null,

  mount() {
    /* No body, nothing to mount into. That happens where this file is read
       rather than served ... a harness evaluating it to get at MF.sign ... and
       it would happen for real if the script were ever moved into the head. */
    if (typeof document === 'undefined' || !document.body) return null;
    if (document.body.dataset.nav === 'off') return null;
    let el = document.querySelector('header.nav');
    if (!el) {
      el = document.createElement('header');
      el.className = 'nav';
      document.body.insertBefore(el, document.body.firstChild);
    }
    el.id = el.id || 'nav';
    this.el = el;
    this.draw();
    this.wire();
    this.refresh();
    return el;
  },

  /* Drawn from what is known now, and drawn again when the room answers. A
     browser holding a session knows its own address before anything is asked,
     so somebody signed in never sees CONNECT flash in their own nav. */
  draw() {
    if (!this.el) return;
    const e = MF.escape;
    // /collections and /collections.html are the same page wearing two names
    const here = location.pathname.replace(/\.html$/, '').replace(/\/$/, '');
    const on = (path) => (!AT_PEOPLE && here === path ? ' aria-current="page"' : '');
    const s = MF.session.current();
    /* Only while the cached answer is about the wallet that is actually signed
       in. Otherwise the address, which is always true of whoever this is. */
    const mine = s && this.me && this.meFor === s.address ? this.me : null;
    const name = mine && mine.name ? mine.name
      : (s ? (s.spectator ? `@${s.handle}` : MF.shortAddress(s.address)) : null);
    const url = mine && mine.url ? mine.url : null;

    let right;
    /* THE SLOT HOLDS TWO THINGS EVER: Connect, or who you are. `true` means
       something is in progress ... the slot goes quiet and disabled and says
       the same word it said before, and what is actually happening is drawn
       in the panel beneath, where a sentence fits. A progress line rendered
       here comes out as STILL WAITIN... in a slot the eye reads as a name. A
       string is still allowed, for the one or two labels short enough to
       belong in a slot, and never for a sentence. */
    if (this.busy === true) {
      right = s
        ? `<span class="me"><button type="button" class="you" disabled>${e(name)}</button></span>`
        : '<button type="button" data-nav="wait" disabled>Connect</button>';
    } else if (this.busy) right = `<button type="button" data-nav="wait" disabled>${e(this.busy)}</button>`;
    else if (!s) {
      /* SIGNED OUT — two ways in, X first. The choice opens inline in the panel
         beneath (the same note the wallet flow already uses), never a modal.
         "X to sign in · wallet to prove your art." */
      right = '<button type="button" data-nav="signin">Sign in</button>';
    } else {
      /* THE NAME IS A DOOR, not a link. It was a link to the collector's own
         page, which meant a signed-in reader had nowhere at all to sign out
         from except the room ... and switching wallets, which is the first
         thing anybody testing this does, meant finding that one page first.
         Two lines, the bar's own smallcaps, on a hairline. */
      /* Your face beside your name, and a tap on it changes it. Asked for
         once the page has settled: a bar is not worth holding a page up. */
      const face = s.spectator ? '' : MF.pfp.html(s.address, 22, { mine: true });
      if (!s.spectator && !MF.pfp._load) {
        (window.requestIdleCallback || ((f) => setTimeout(f, 300)))(() => MF.pfp.load());
      }
      right = `<span class="me">${face}
        <button type="button" class="you" data-nav="menu"
          aria-haspopup="true" aria-expanded="${this.menu ? 'true' : 'false'}">${e(name)}</button>
        ${this.menu ? `<span class="menu" role="menu">
          ${s.spectator
            ? '<button type="button" role="menuitem" data-nav="linkwallet">Connect a wallet to weigh in</button>'
            : `${url ? `<a role="menuitem" href="${e(url)}">Your page</a>` : ''}
               ${s.handle
                 ? `<a role="menuitem" class="xrow" href="https://x.com/${e(s.handle)}" target="_blank" rel="noopener">@${e(s.handle)}</a>
                    <button type="button" role="menuitem" class="unlinkx" data-nav="unlinkx">Unlink X</button>`
                 : '<button type="button" role="menuitem" data-nav="linkx">Connect X</button>'}`}
          <button type="button" role="menuitem" data-nav="signout">Sign out</button>
        </span>` : ''}
      </span>`;
    }
    /* AMBIENT DISCOVERY. Plenty of collectors delegated to their hot wallet
       years ago, for some other project, and have never heard of this feature.
       Their COMBO simply forms, and the bar says so once, quietly, beside
       their name ... and leads to the page that explains what it is. Nobody is
       asked to opt in to something they already did. */
    const combo = this.me && this.me.combo;
    if (s && combo) {
      right += `<a class="combo" href="${MF.ART}/combo" title="What is this?">${e(combo.mark)}</a>`;
    }

    this.el.innerHTML = `
      <a class="wordmark" href="${MF.ART || '/'}" aria-label="MintFace"
        ><img class="mark-day" src="${MF.ART}/assets/MintFace-Logo-Black.png"
          alt="MintFace" width="1450" height="380"
        ><img class="mark-night" src="${MF.ART}/assets/MintFace-Logo-White.png"
          alt="" aria-hidden="true" width="1450" height="380"></a>
      <a href="${MF.ART}/collections"${on('/collections')}>Collections</a>
      <a href="${MF.PEOPLE || '/'}"${AT_PEOPLE && here === '' ? ' aria-current="page"' : ''}>Collectors</a>
      <a href="${MF.ART}/studio"${on('/studio')}>Studio</a>
      <a href="${MF.ART}/prose"${on('/prose')}>Prose</a>
      <span class="right">${this.brightness()}${this.cherry()}
        <span class="me">${right}${this.note ? `<span class="menu note${this.note.signin ? ' signin' : ''}" role="${this.note.signin ? 'group' : 'status'}">
          ${this.note.signin ? `
            <button type="button" class="x" data-nav="x"><span class="xg" aria-hidden="true">𝕏</span> Continue with X</button>
            <button type="button" class="wallet" data-nav="connect">Connect wallet</button>
            <span class="under">X to sign in · wallet to prove your art</span>
            ${MF.isMobile() ? '<span class="hint">Easiest on a computer — then X is all you need here.</span>' : ''}
          ` : `<span class="say">${e(this.note.text)}</span>
          ${(this.note.links || []).map((w) => `<a href="${e(w.url)}" data-wallet="${e(w.name)}">${e(w.name)}</a>`).join('')}
          ${(this.note.wallets || []).map((w) => `<button type="button" data-nav="pick"
            data-uuid="${e(w.uuid)}">${e(w.name)}</button>`).join('')}`}
        </span>` : ''}</span></span>`;
  },

  /* One mark, beside the cherry, showing the ground you are going to rather
     than the one you are in ... which is the only reading that makes a single
     control unambiguous. A moon while it is day, a sun while it is night.
     Not a lit-and-unlit pair. Two words in a bar this full were a fifth label
     to read every time you looked at it, and the whole point of this control
     is that most readers should never notice it. It is set as text rather
     than emoji so it takes the ink of everything else here and stays quiet
     next to the cherry, which is the one thing in this bar allowed colour.
     The word is in the title and the accessible name, where it belongs. */
  brightness() {
    const night = MF.theme.current() === 'night';
    const to = night ? 'day' : 'night';
    /* U+FE0E holds these to their text shapes. Without it a platform is free
       to hand back a full colour sun, which is the one thing this is not. */
    const glyph = night ? '\u2600\uFE0E' : '\u263E\uFE0E';
    return `<button type="button" class="theme" data-nav="${to}"
      aria-label="Read this in ${to}" title="Read this in ${to}">${glyph}</button>`;
  },

  /* Dormant it is not a button at all: there is nowhere for it to take you,
     and a control that does nothing is worse than a mark that says nothing. */
  cherry() {
    const n = this.unseen || 0;
    const fruit = '<span class="fruit" aria-hidden="true">&#127826;</span>';
    if (!n) {
      const why = MF.session.current()
        ? 'Nobody has said your name in Studio since you last looked.'
        : 'Studio tells you here when somebody says your name.';
      return `<span class="cherry" title="${why}">${fruit}</span>`;
    }
    return `<button type="button" class="cherry" data-nav="cherry"
      title="Go to the first of them in Studio"
      aria-label="${n} unread mention${n === 1 ? '' : 's'} in Studio. Go to the first of them.">${fruit}<span class="n">${n}</span></button>`;
  },

  wire() {
    if (this._wired) return;
    this._wired = true;
    /* ONE LISTENER, AND EVERY QUESTION ASKED BEFORE ANYTHING IS REDRAWN.
     *
     * This was two: one to open the menu, one to close it on a press
     * elsewhere. They ran on the same press, in order, and the first redrew
     * the bar ... which detaches the node that was pressed, so the second
     * asked `was this inside the bar?` of an element that no longer had the
     * bar as an ancestor, decided no, and shut the menu it had just opened.
     * The menu could not be opened at all. So: read the press, decide, then
     * act, and never look at the DOM after touching it. */
    document.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-nav]');
      const mine = Boolean(b && this.el && this.el.contains(b));
      const act = mine ? b.dataset.nav : null;
      /* A press that belongs to the menu: the name that opens it, or anything
         inside it. Both selectors stand on their own rather than on an
         ancestor that is about to be replaced. */
      const keep = act === 'menu' || act === 'signout' || act === 'pick' || Boolean(ev.target.closest('.menu'));
      const shut = this.menu && !keep;
      /* A notice stands until the next press anywhere that is not inside it. */
      if (this.note && !ev.target.closest('.nav .note')) { this.note = null; this.draw(); }

      if (act === 'menu') { ev.preventDefault(); this.menu = !this.menu; this.draw(); return; }
      if (act === 'signout') { ev.preventDefault(); void this.signOut(); return; }
      if (shut) { this.menu = false; this.draw(); }
      if (!mine) return;
      /* SIGN IN opens the two-way choice inline; X (and Connect X) hand off to
         the OAuth start, always on mintface.art, carrying where to come back to;
         Connect a wallet runs the same wallet flow, which the sign-in route
         links to the current account. */
      if (act === 'signin') { ev.preventDefault(); this.note = { signin: true }; this.draw(); return; }
      if (act === 'x' || act === 'linkx') {
        ev.preventDefault();
        location.href = `${MF.ART}/api/auth/x?return=${encodeURIComponent(location.href)}`;
        return;
      }
      if (act === 'linkwallet') { ev.preventDefault(); this.menu = false; this.startConnect(); return; }
      if (act === 'unlinkx') {
        ev.preventDefault();
        this.menu = false; this.busy = true; this.draw();
        (async () => {
          try { await fetch(`${MF.ART}/api/auth/x/unlink`, { method: 'POST', credentials: 'include' }); }
          catch (err) { /* the cookie is the truth; a failed call just leaves it */ }
          this.busy = false;
          this.draw();            // re-reads mf_who, now without the handle -> CONNECT X returns
          void this.refresh();
        })();
        return;
      }
      if (act === 'connect') { ev.preventDefault(); this.startConnect(); }
      if (act === 'pick') { ev.preventDefault(); this.startConnect(b.dataset.uuid); }
      if (act === 'cherry') { ev.preventDefault(); this.toMention(); }
      if (act === 'day' || act === 'night') { ev.preventDefault(); MF.theme.set(act); }
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && (this.menu || this.note)) { this.menu = false; this.note = null; this.draw(); }
    });
    /* which mark is showing follows the theme however it changed ... this bar,
       the other tab, or the machine at sunset */
    MF.theme.onChange(() => this.draw());
  },

  /** What the room says about the wallet this browser is signed in as. */
  async refresh() {
    const s = MF.session.current();
    if (!s) { this.me = null; this.meFor = null; this.unseen = 0; this.next = null; this.draw(); return; }
    const mine = (this.seq += 1);
    const asked = s.address;
    let d = null;
    try { d = await MF.session.who(asked); } catch (err) { d = null; }
    /* Overtaken, or answered for a wallet that has since signed out. Either
       way this answer is about somebody who is not here and is dropped. */
    if (mine !== this.seq) return;
    const now = MF.session.current();
    if (!now || now.address !== asked) return;
    if (!d) return;                       // the nav stands with what it had
    if (d.session_days) this.days = d.session_days;
    this.me = d.me || null;
    this.meFor = asked;
    const m = (d.me && d.me.mentions) || null;
    this.unseen = m ? (m.unseen || 0) : 0;
    this.next = m ? m.next : null;
    this.draw();
  },

  /**
   * Signing out, once, for the whole site.
   *
   * The session is a cookie on .mintface.art, which both deploys share, so
   * clearing it is clearing it everywhere: one sign-out, signed out on the
   * catalogue and in the room and on the collectors' side. The server does the
   * clearing because the token cookie is HttpOnly and nothing here can touch
   * it; `forget()` behind it is only for a browser that could not reach us.
   *
   * IT DOES NOT TOUCH THE WALLET. Disconnecting a wallet from a site is the
   * wallet's own business and its own UI, and a button here that pretended to
   * do it would be lying about somebody's security posture. This ends OUR
   * session and says so.
   *
   * The room has a SIGN OUT of its own and calls this, so there is one
   * implementation and the two can never drift.
   */
  async signOut() {
    this.menu = false;
    this.busy = 'Signing out';
    this.draw();
    try { await MF.session.close(); } catch (err) { /* forget() ran regardless */ }
    /* Everything cached about who that was goes with the session. */
    this.me = null;
    this.meFor = null;
    this.unseen = 0;
    this.next = null;
    this.busy = null;
    this.seq += 1;
    this.draw();
    /* Pages watching the session hear it at once rather than on their next
       poll: the room has a composer to take down and /combo a COMBO to stop
       showing. */
    try { document.dispatchEvent(new CustomEvent('mf:session', { detail: { address: null } })); }
    catch (err) { /* an old browser simply misses the hint */ }
  },

  /** Set from outside, by a page that is watching the room in real time. */
  mentions(unseen, next) {
    this.unseen = Math.max(0, Number(unseen) || 0);
    this.next = next == null ? null : Number(next);
    this.draw();
  },

  toMention() {
    const n = this.next;
    if (this.onCherry) { this.onCherry(n); return; }
    location.href = n == null ? `${MF.ART}/studio` : `${MF.ART}/studio#m-${n}`;
  },

  /* Connecting, and then the one signature. The happy path happens here,
     because making somebody leave the page they are on to say who they are is
     the seam this bar exists to remove. Anything that needs more than a
     sentence to explain ... two wallets answering at once, nothing answering
     at all ... is handed to the room, where that apparatus already lives. */
  /* THE BAR SAYS CONNECT OR IT SAYS WHO YOU ARE. It never says anything else.
   *
   * A failed connect was being poured into `busy`, which is drawn as the
   * control itself ... so an error sentence took the name slot and ran the
   * width of the bar, on every page of the site, as a disabled button. A bar
   * is furniture. What went wrong belongs at the surface that raised it, which
   * here is a panel under the control that was pressed: the same hairline the
   * sign-out menu uses, in the same place, dismissed the same way. */
  /* WHAT WAS SENT, WHERE A PHONE CAN SEE IT. A wallet that refuses with a
     house error has said nothing, and there is no console on a phone to go and
     look in. MF.sign keeps the request as it went out; this puts it under the
     failure, folded, so an ordinary cancel is still one line. */
  sentReport(err) {
    const x = err && err.sent;
    if (!x || !this.el) return;
    const panel = this.el.querySelector('.menu.note');
    if (!panel) return;
    const d = document.createElement('details');
    d.className = 'sent';
    d.innerHTML = '<summary>What was sent to the wallet</summary><pre></pre>';
    d.querySelector('pre').textContent = [
      `wallet    ${x.wallet}`,
      `rail      ${x.rail}`,
      `account   ${x.account}`,
      `address   ${x.address}`,
      `bytes     ${x.bytes}`,
      `at        ${x.at}`,
      '',
      x.message,
    ].join('\n');
    panel.appendChild(d);
  },

  notice(text, links, wallets) {
    this.busy = null;
    this.menu = false;
    this.note = text
      ? { text: String(text), links: links || null, wallets: wallets || null }
      : null;
    this.draw();
  },

  /**
   * The bar's rendering of the one connect sequence. It takes a `choice` now,
   * because the thing it was missing was the ability to be asked one.
   *
   * WHAT THIS USED TO DO WITH TWO WALLETS INSTALLED: send you to /studio. On
   * any other page that is being thrown off the page you were reading; on
   * /studio itself it is a reload, which looks exactly like a button that does
   * nothing. The room had asked which wallet since the day it was written. The
   * bar now asks the same question in the same words.
   */
  /* NOT `connect`. This is the bar's RENDERING of the one connect sequence,
     and a second method called connect on a second object is how a page grows
     a second way of connecting without anybody deciding to. There is one
     implementation, MF.connect, and every surface starts it. */
  async startConnect(choice) {
    /* THE SLOT SAYS CONNECT OR IT SAYS WHO YOU ARE, and progress is not
       either of those. `Still waiting` rendered into the name slot and came
       out as STILL WAITIN..., which is a bar telling somebody their name is
       broken. What is happening goes in the panel, which is the place with
       room for a sentence; the slot only ever goes quiet. */
    const say = (label) => { this.busy = true; this.note = { text: label, links: null, wallets: null }; this.draw(); };
    const WORDS = {
      connecting: 'Connecting ... check your wallet.',
      slow: 'Still waiting on the wallet. Its prompt may have opened behind this window.',
      signing: 'Check your wallet, and approve the sign-in.',
      done: 'Signing in ...',
    };
    say(WORDS.connecting);
    try {
      await MF.enter({
        choice: choice || null,
        onState: (state, extra) => {
          /* The way into the wallet, once the request is actually on its way
             ... offered as a link somebody taps, never as a jump this page
             decides on. A tap is a gesture, and iOS trusts those. */
          if (extra && extra.open) {
            this.busy = true;
            this.note = { text: `Approve the sign-in in ${extra.wallet}.`,
              links: [{ name: extra.wallet, url: extra.open.url }], wallets: null };
            this.draw();
            return;
          }
          say(WORDS[state] || WORDS.connecting);
        },
        /* The pairing, the moment the relay hands one over: a wallet in front
           of somebody while it is still waiting to be answered, rather than a
           bar that says `Connecting` at them until it times out. */
        onUri: (uri, links) => this.notice('Choose your wallet to approve the connection.', links),
      });
      this.busy = null;
      this.note = null;
      /* Drawn here rather than left to refresh(). The panel says `approve this
         in your wallet` and it is down the moment that is done ... leaning on
         another method to notice would leave it standing over a signed-in bar
         if that method ever failed or returned early. */
      this.draw();
      await this.refresh();
      /* And the page hears it, as it hears a sign-out: a profile that has just
         learned it is yours has a face to offer to change. */
      try {
        const now = MF.session.current();
        document.dispatchEvent(new CustomEvent('mf:session', { detail: { address: now ? now.address : null } }));
      } catch (err) { /* an old browser simply misses the hint */ }
    } catch (err) {
      this.busy = null;
      /* More than one answering and none of them already authorised here. The
         page cannot guess, and guessing sends the request to a wallet that
         will never answer it ... which is the failure that looks like nothing
         happening at all. */
      if (err && err.code === 'many-providers') {
        this.notice('More than one wallet is answering. Which one?', null, err.wallets);
        return;
      }
      /* On a phone this is not a failure, it is the next step. */
      this.notice(String((err && err.message) || err)
        + (err && err.report ? ` \u00b7 ${err.report}` : ''), err && err.links);
      /* And what actually went to the wallet, folded under it. The room has
         had this since the first refusal that named nothing; the bar is the
         surface somebody is more likely to be standing on when it happens. */
      this.sentReport(err);
    }
  },
};

/* WHICH WALLET THEY ACTUALLY PRESSED, caught once for the whole site.
 *
 * Any surface that draws a wallet link marks it `data-wallet` and gets this
 * for nothing: the app is written down on the press, and the signature step
 * knows where to go back to. A second listener per page, and each of them
 * remembering in a slightly different way, is the shape of bug this whole
 * pass exists to stop. */
if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    const a = ev.target && ev.target.closest && ev.target.closest('a[data-wallet]');
    if (a) MF.wc.chose(a.dataset.wallet);
  }, true);
}

if (typeof document !== 'undefined') {
  /* The head script already set the attribute; this reconciles the rest of it
     (the chrome colour, the listeners) and is harmless if it agrees. */
  MF.theme.start();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => MF.nav.mount());
  else MF.nav.mount();
}
