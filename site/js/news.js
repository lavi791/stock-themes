/* 📰 News (#/news): the latest headlines for your watchlist, portfolio and theme stocks (from the detail files
   data/stocks/<T>.json; headlines are fetched only for stocks in the built-in themes), newest first, each with an
   AI tag 🟢 good / 🔴 bad / ⚪ neutral and a one-line reason from the stock-themes-alerts Worker (POST /news-tag).
   Tags load lazily as rows scroll into view, in batches of up to 15, and are cached in this browser (and for 7
   days on the Worker). Also tags the "Recent news" list in the stock detail view. Relies on window.ST. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) { console.error('news.js: window.ST missing'); return; }
  const { esc } = ST;
  const API = ST.alertsApi || 'https://stock-themes-alerts.barberpro-nj.workers.dev';
  const K_TAGS = 'st.newsTags.v1';
  const K_FILTER = 'st.newsFilter.v1';
  const TTL = 7 * 86400e3;
  const PAGE = 40;
  const DISCLAIMER = 'Tags are AI-generated from the headline only (not the article), can be wrong, and are not financial advice.';
  const ld = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
  const sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } };

  // ---------- tag cache + batched requests ----------
  const keyOf = (tk, title) => {
    let h = 5381; const s = tk + '|' + title.toLowerCase();
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return tk + ':' + h.toString(36) + ':' + s.length;
  };
  let tags = (() => {
    const t = ld(K_TAGS, {}); const now = Date.now(); const out = {};
    Object.entries(t || {}).forEach(([k, v]) => { if (v && now - v.t < TTL) out[k] = v; });
    return out;
  })();
  let saveTimer = null;
  const saveTags = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const keys = Object.keys(tags);
      if (keys.length > 900) keys.sort((a, b) => tags[a].t - tags[b].t).slice(0, keys.length - 900).forEach((k) => delete tags[k]);
      sv(K_TAGS, tags);
    }, 400);
  };
  const queue = new Map();      // key -> item
  const waiters = new Map();    // key -> [callbacks]
  const failed = new Map();     // key -> error code (this session)
  let busy = false, flushTimer = null;
  function want(item, cb) {
    const k = item.key;
    if (tags[k]) { cb(tags[k]); return; }
    if (failed.has(k)) { cb({ error: failed.get(k) }); return; }
    if (!waiters.has(k)) waiters.set(k, []);
    waiters.get(k).push(cb);
    queue.set(k, item);
    clearTimeout(flushTimer); flushTimer = setTimeout(flush, 200);
  }
  async function flush() {
    if (busy || !queue.size) return;
    busy = true;
    const batch = [...queue.values()].slice(0, 15);
    batch.forEach((it) => queue.delete(it.key));
    const done = (k, v) => { (waiters.get(k) || []).forEach((cb) => cb(v)); waiters.delete(k); };
    try {
      if (navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'offline' });
      const res = await fetch(API + '/news-tag', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: batch.map((it) => ({ id: it.key, ticker: it.ticker, title: it.title, publisher: it.publisher, name: it.name })) }) });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || !j.ok) throw Object.assign(new Error('http'), { code: (j && j.error) || 'http_' + res.status });
      const byId = new Map(j.items.map((x) => [x.id, x]));
      batch.forEach((it) => {
        const r = byId.get(it.key);
        if (r && r.tag) { tags[it.key] = { tag: r.tag, why: r.why || '', t: Date.now() }; done(it.key, tags[it.key]); }
        else { const code = (r && r.error) || 'unavailable'; failed.set(it.key, code); done(it.key, { error: code }); }
      });
      saveTags();
    } catch (e) {
      batch.forEach((it) => { failed.set(it.key, e.code || 'network'); done(it.key, { error: e.code || 'network' }); });
    } finally {
      busy = false;
      if (queue.size) setTimeout(flush, 50);
    }
  }

  const TAG_UI = { good: ['🟢', 'Good news', 'good'], bad: ['🔴', 'Bad news', 'bad'], neutral: ['⚪', 'Neutral', 'neutral'] };
  const ERR_TEXT = { daily_cap: 'AI tags have hit today’s limit; try tomorrow.', rate_limited: 'Too many tag requests; try again later.', offline: 'Offline: no AI tag.', network: 'Couldn’t reach the AI tagger.' };
  /** Paint a tag result into a .nw-tag element and its .nw-why sibling line. */
  function paintTag(row, v) {
    const tagEl = row.querySelector('.nw-tag'), whyEl = row.querySelector('.nw-why');
    if (!tagEl) return;
    if (v && v.tag && TAG_UI[v.tag]) {
      const [icon, label, cls] = TAG_UI[v.tag];
      tagEl.className = 'nw-tag ' + cls; tagEl.textContent = icon; tagEl.title = label; tagEl.setAttribute('aria-label', label);
      if (whyEl) { whyEl.textContent = v.why || label; whyEl.hidden = false; }
    } else {
      tagEl.className = 'nw-tag none'; tagEl.textContent = '⚪'; tagEl.title = 'No AI tag'; tagEl.setAttribute('aria-label', 'No AI tag');
      if (whyEl) { whyEl.textContent = ERR_TEXT[v && v.error] || 'No AI tag for this headline right now.'; whyEl.hidden = false; whyEl.classList.add('muted'); }
    }
    row.dataset.tagged = '1';
  }
  /** Tag rows ([data-nk]) as they scroll into view (or all at once when eager). items: key -> item */
  function observe(root, items, eager) {
    const rows = [...root.querySelectorAll('[data-nk]:not([data-tagged])')];
    const go = (row) => { const it = items.get(row.dataset.nk); if (it) want(it, (v) => paintTag(row, v)); };
    if (eager || !('IntersectionObserver' in window)) { rows.forEach(go); return; }
    const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); go(e.target); } }), { rootMargin: '200px 0px' });
    rows.forEach((r) => { if (tags[r.dataset.nk]) paintTag(r, tags[r.dataset.nk]); else io.observe(r); });
  }

  // ---------- data ----------
  function myTickers() {
    const w = ST.watchlist ? ST.watchlist() : [];
    let p = [];
    try { p = (ST.myTickers && ST.myTickers.portfolio && ST.myTickers.portfolio()) || []; } catch (e) { /* ignore */ }
    if (!p.length) { const pf = ld('st.portfolio.v1', null); if (pf && Array.isArray(pf.holdings)) p = pf.holdings.map((h) => h && h.ticker).filter(Boolean); }
    return [...new Set([...w, ...p])];
  }
  function themeTickers(name) {
    const cats = (ST.categories && ST.categories()) || {};
    return name ? (cats[name] || []) : [...new Set(Object.values(cats).flat())];
  }
  /** Load detail files with limited concurrency; returns [{ticker, title, link, publisher, date}]. */
  async function headlines(tickers) {
    const list = tickers.filter((t) => ST.stock(t));
    const out = [];
    let i = 0;
    const worker = async () => {
      while (i < list.length) {
        const tk = list[i++];
        const d = await ST.loadDetail(tk);
        ((d && d.news) || []).forEach((n) => { if (n && n.title && n.link) out.push({ ticker: tk, title: n.title, link: n.link, publisher: n.publisher || '', date: n.date || '' }); });
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    // The same story often appears under several tickers: show it once, tagged for the first, listing the others.
    const byLink = new Map();
    out.forEach((n) => {
      const k = n.link || n.title;
      const prev = byLink.get(k);
      if (!prev) byLink.set(k, Object.assign(n, { also: [] }));
      else if (prev.ticker !== n.ticker && !prev.also.includes(n.ticker)) prev.also.push(n.ticker);
    });
    return [...byLink.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }
  const toItem = (n) => {
    const s = ST.stock(n.ticker);
    return Object.assign({}, n, { key: keyOf(n.ticker, n.title), name: s ? s.name : '' });
  };
  const safeLink = (u) => /^https?:\/\//i.test(u) ? u : '#';
  function rowHtml(it, showTicker) {
    const t = tags[it.key];
    return `<li class="nw-row" data-nk="${esc(it.key)}">
      <span class="nw-tag loading" role="img" aria-label="Loading AI tag" title="Loading AI tag">${t ? '' : '<i></i>'}</span>
      <div class="nw-body">
        <a class="nw-title" href="${esc(safeLink(it.link))}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
        <div class="nw-meta">${showTicker ? [it.ticker, ...(it.also || [])].map((t) => `<a class="nw-tk" href="#/stock/${encodeURIComponent(t)}">${esc(t)}</a>`).join(', ') + ' · ' : ''}${esc(it.publisher)}${it.date ? ` · <time datetime="${esc(it.date)}" title="${esc(ST.fmtWhen ? ST.fmtWhen(it.date) : it.date)}">${esc(ST.timeAgo(it.date))}</time>` : ''}</div>
        <div class="nw-why" hidden></div>
      </div>
    </li>`;
  }

  // ---------- page ----------
  let renderToken = 0;
  function render($app, arg, query) {
    ST.setNav('news');
    const cats = (ST.categories && ST.categories()) || {};
    let f = (query && query.get('f')) || ld(K_FILTER, 'mine');
    if (f !== 'mine' && f !== 'all' && !cats[f]) f = 'all';
    const mine = myTickers();
    if (f === 'mine' && !mine.length && !(query && query.get('f'))) f = 'all';
    const chip = (val, label, cnt) => `<button type="button" class="pick-chip${f === val ? ' on' : ''}" data-f="${esc(val)}">${label}${cnt != null ? ` <span class="cnt">${cnt}</span>` : ''}</button>`;
    $app.innerHTML = `
      <div class="page-head"><div><h1>📰 News</h1><p>Latest headlines for your stocks and the theme stocks, newest first, with an AI read of each headline.</p></div></div>
      <div class="chips pick-chips nw-filters" role="group" aria-label="Filter headlines">
        ${chip('mine', '⭐ My stocks', mine.length)}${chip('all', '🌐 All')}
        ${Object.keys(cats).map((n) => chip(n, `${esc(ST.iconFor(n))} ${esc(n)}`)).join('')}
      </div>
      <p class="ins-disclaimer nw-disc">🤖 ${esc(DISCLAIMER)} <span class="nw-legend"><span>🟢 good</span><span>🔴 bad</span><span>⚪ neutral / unclear</span></span></p>
      <section class="panel nw-panel"><div id="nwList"><div class="loading" style="padding:24px 0">Loading headlines…</div></div></section>`;
    $app.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
      sv(K_FILTER, b.dataset.f);
      location.hash = '#/news?f=' + encodeURIComponent(b.dataset.f);
    }));
    const tickers = f === 'mine' ? mine : f === 'all' ? [...new Set([...mine, ...themeTickers()])] : themeTickers(f);
    const token = ++renderToken;
    headlines(tickers).then((list) => {
      const el = document.getElementById('nwList');
      if (!el || token !== renderToken) return;
      if (!list.length) {
        el.innerHTML = `<div class="empty-state" style="padding:28px 12px"><h2>No headlines here yet</h2><p>${f === 'mine' ? (mine.length ? 'Headlines are fetched only for stocks in the built-in themes, and none of your stocks have any right now.' : 'Star stocks (⭐) or add them to your portfolio to see their news here.') : 'No headlines right now. They refresh with the hourly data.'}</p><a class="btn" href="#/news?f=all">See all headlines</a></div>`;
        return;
      }
      const items = new Map();
      list.forEach((n) => { const it = toItem(n); items.set(it.key, it); });
      const all = [...items.values()];
      let shown = 0;
      const more = () => {
        const next = all.slice(shown, shown + PAGE); shown += next.length;
        const ul = el.querySelector('ul.nw-list');
        ul.insertAdjacentHTML('beforeend', next.map((it) => rowHtml(it, true)).join(''));
        el.querySelector('.nw-more').hidden = shown >= all.length;
        el.querySelector('.nw-count').textContent = `${shown} of ${all.length} headlines`;
        observe(el, items);
      };
      el.innerHTML = `<ul class="nw-list"></ul><div class="nw-foot"><span class="fine nw-count"></span><button class="btn sm nw-more" type="button">Show more</button></div>`;
      el.querySelector('.nw-more').addEventListener('click', more);
      more();
    });
  }
  const view = { title: 'News', render };
  if (ST.registerView) ST.registerView('news', view); else ST.views.news = view;

  // ---------- Stock detail: tag the "Recent news" list ----------
  if (ST.onStock) ST.onStock((tk, root, det) => {
    if (!det || !Array.isArray(det.news) || !det.news.length) return;
    const ul = root.querySelector('ul.news');
    if (!ul || ul.dataset.tagged) return;
    ul.dataset.tagged = '1';
    const items = new Map();
    const lis = [...ul.children];
    det.news.forEach((n, i) => {
      const li = lis[i];
      if (!li || !n || !n.title) return;
      const it = toItem({ ticker: tk, title: n.title, link: n.link, publisher: n.publisher, date: n.date });
      items.set(it.key, it);
      li.classList.add('nw-row', 'nw-in-modal');
      li.dataset.nk = it.key;
      li.insertAdjacentHTML('afterbegin', '<span class="nw-tag loading" role="img" aria-label="Loading AI tag"><i></i></span>');
      const a = li.querySelector('a');
      if (a) a.insertAdjacentHTML('beforeend', '<div class="nw-why" hidden></div>');
    });
    ul.insertAdjacentHTML('afterend', `<p class="ins-disclaimer nw-disc">🤖 ${esc(DISCLAIMER)}</p>`);
    observe(ul, items, true); // one small batch (a stock has at most ~10 headlines)
  });
})();
