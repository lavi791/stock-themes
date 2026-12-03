/* Stock Themes: static, hash-routed dashboard. Data comes from data/stocks.json
   (written by scripts/fetch_data.py). Theme edits live in localStorage only. */
(function () {
  'use strict';

  // ---------- Storage (always guarded) ----------
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; } },
    del(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } },
  };
  const K_CATS = 'st.categories.v1';
  const K_ICONS = 'st.icons.v1';
  const K_FILTERS = 'st.filters.v1';
  const K_WATCH = 'st.watchlist.v1';
  const K_PERIOD = 'st.lbPeriod.v1';

  const DEFAULT_ICONS = {
    Gaming: '🎮', Winter: '❄️', Clothes: '👕', Food: '🍔',
    'Nuclear Energy': '⚛️', Travel: '✈️', 'Movies & Streaming': '🎬', 'Sports & Fitness': '🏃',
    'Electric Cars & Energy': '⚡', 'AI & Tech': '🤖',
  };

  let DATA = null;           // stocks.json
  let categories = {};       // effective theme -> tickers
  let icons = {};
  let charts = [];           // live chart instances to dispose on re-render
  let baseRoute = '#/';      // view shown under the stock modal
  let navigatedInApp = false;
  const sortState = {};      // theme -> {key, dir}
  let filters = Object.assign({ q: '', maxPe: '', minCap: '0', div: false }, store.get(K_FILTERS, {}));
  let watch = (() => { const w = store.get(K_WATCH, []); return Array.isArray(w) ? w.filter((t) => typeof t === 'string') : []; })();

  const $app = document.getElementById('app');
  const $modal = document.getElementById('modalRoot');

  // ---------- Formatting ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const DASH = '<span class="muted">—</span>';
  function fmtPrice(v, cur) {
    if (!isNum(v)) return DASH;
    const sym = !cur || cur === 'USD' ? '$' : '';
    return sym + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (sym ? '' : ' ' + cur);
  }
  function fmtCap(v) {
    if (!isNum(v)) return DASH;
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']];
    for (const [n, u] of units) if (v >= n) return '$' + (v / n).toFixed(v / n >= 100 ? 0 : 1) + u;
    return '$' + Math.round(v).toLocaleString('en-US');
  }
  const signClass = (v) => (!isNum(v) ? 'flat' : v > 0.005 ? 'up' : v < -0.005 ? 'down' : 'flat');
  function fmtPct(v, digits = 2) {
    if (!isNum(v)) return DASH;
    const s = (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(digits) + '%';
    return `<span class="${signClass(v)}">${s}</span>`;
  }
  const pill = (v, d = 2) => isNum(v) ? `<span class="pill ${signClass(v)}">${(v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d)}%</span>` : DASH;
  const fmtNum = (v, d = 1) => isNum(v) ? v.toFixed(d) : DASH;
  const fmtDiv = (v) => isNum(v) && v > 0 ? v.toFixed(2) + '%' : DASH;
  function fmtWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function timeAgo(iso) {
    const d = new Date(iso); if (isNaN(d)) return '';
    const s = (Date.now() - d) / 1000;
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  }
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // ---------- Data helpers ----------
  const failed = (tk) => !!(DATA && (DATA.failed || []).includes(tk));
  const stock = (tk) => (DATA && DATA.stocks[tk]) || null;
  const iconFor = (name) => icons[name] || DEFAULT_ICONS[name] || '📈';
  const avg = (arr) => { const v = arr.filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

  function loadCategories() {
    const saved = store.get(K_CATS, null);
    categories = saved && typeof saved === 'object' ? saved : JSON.parse(JSON.stringify(DATA.categories));
    icons = Object.assign({}, DEFAULT_ICONS, store.get(K_ICONS, {}));
  }
  const isCustomized = () => store.get(K_CATS, null) !== null;
  function saveCategories() { store.set(K_CATS, categories); store.set(K_ICONS, icons); }

  /** Equal-weight index (start 100) from members' daily returns; computed client-side so edited themes work too. */
  const indexCache = new Map();
  function themeIndex(tickers) {
    const key = tickers.join(',');
    if (indexCache.has(key)) return indexCache.get(key);
    const series = tickers.map(stock).filter((s) => s && s.history_1y && s.history_1y.length > 1)
      .map((s) => new Map(s.history_1y));
    if (!series.length) { indexCache.set(key, []); return []; }
    const dates = [...new Set(series.flatMap((m) => [...m.keys()]))].sort();
    const prev = series.map(() => null);
    let level = 100; const out = [];
    dates.forEach((d, i) => {
      const rets = [];
      series.forEach((m, j) => {
        const c = m.get(d);
        if (c != null) { if (prev[j] != null) rets.push(c / prev[j] - 1); prev[j] = c; }
      });
      if (i > 0 && rets.length) level *= 1 + rets.reduce((a, b) => a + b, 0) / rets.length;
      out.push([d, level]);
    });
    indexCache.set(key, out);
    return out;
  }
  function themeSummary(name) {
    const tks = categories[name] || [];
    const members = tks.map(stock).filter(Boolean);
    const idx = themeIndex(tks);
    return {
      count: tks.length, withData: members.length,
      avg1d: avg(members.map((s) => s.change_1d)),
      avg1y: avg(members.map((s) => s.return_1y)),
      index: idx,
      indexReturn: idx.length > 1 ? idx[idx.length - 1][1] - 100 : null,
    };
  }
  const themesOf = (tk) => Object.keys(categories).filter((n) => categories[n].includes(tk));

  // ---------- Watchlist (stars) ----------
  const isStarred = (tk) => watch.includes(tk);
  const STAR_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  function starBtn(tk, big) {
    const on = isStarred(tk);
    return `<button type="button" class="star-btn${big ? ' big' : ''}${on ? ' on' : ''}" data-star="${esc(tk)}" aria-pressed="${on}" aria-label="${on ? 'Remove' : 'Add'} ${esc(tk)} ${on ? 'from' : 'to'} watchlist" title="${on ? 'Remove from watchlist' : 'Add to watchlist'}">${STAR_SVG}</button>`;
  }
  function updateWatchCount() {
    const el = document.getElementById('watchCount');
    if (el) { el.textContent = watch.length; el.hidden = !watch.length; }
  }
  function toggleStar(tk) {
    const on = !isStarred(tk);
    watch = on ? [...watch, tk] : watch.filter((t) => t !== tk);
    store.set(K_WATCH, watch);
    document.querySelectorAll(`[data-star="${CSS.escape(tk)}"]`).forEach((b) => {
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', `${on ? 'Remove' : 'Add'} ${tk} ${on ? 'from' : 'to'} watchlist`);
      b.title = on ? 'Remove from watchlist' : 'Add to watchlist';
    });
    updateWatchCount();
    if (parse(baseRoute).view === 'watchlist') { renderedBase = null; renderBase(baseRoute); renderedBase = baseRoute; }
    toast(on ? `★ Added ${tk} to your watchlist` : `Removed ${tk} from your watchlist`);
  }
  // Capture phase so a star inside a clickable row or link never triggers the row/link.
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-star]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    toggleStar(b.dataset.star);
  }, true);

  // ---------- Leaderboard ----------
  const PERIODS = [
    { key: '1d', label: 'Today', long: 'today', field: 'change_1d', months: 0 },
    { key: '1m', label: '1 Month', long: 'over 1 month', field: 'return_1m', months: 1 },
    { key: 'ytd', label: 'YTD', long: 'year to date', field: 'return_ytd', months: null },
    { key: '1y', label: '1 Year', long: 'over 1 year', field: 'return_1y', months: 12 },
  ];
  /** SPY return for a period; falls back to its 1y history if stocks.json predates the field. */
  function spyReturn(p) {
    const b = DATA.benchmark;
    if (!b) return null;
    if (isNum(b[p.field])) return b[p.field];
    const h = b.history_1y || [];
    if (h.length < 2) return null;
    const last = h[h.length - 1];
    let cut;
    if (p.months === 0) cut = h[h.length - 2][0];
    else if (p.months == null) cut = (+last[0].slice(0, 4) - 1) + '-12-31';
    else { const d = new Date(last[0]); d.setMonth(d.getMonth() - p.months); cut = d.toISOString().slice(0, 10); }
    const base = [...h].reverse().find((x) => x[0] <= cut);
    return base ? (last[1] / base[1] - 1) * 100 : null;
  }
  function leaderboard(field) {
    return Object.keys(categories).map((name) => {
      const members = (categories[name] || []).map(stock).filter((s) => s && isNum(s[field]));
      const ranked = members.slice().sort((a, b) => b[field] - a[field]);
      return {
        name, count: (categories[name] || []).length, n: members.length,
        value: avg(members.map((s) => s[field])),
        best: ranked[0] || null, worst: ranked.length > 1 ? ranked[ranked.length - 1] : null,
      };
    }).sort((a, b) => {
      if (!isNum(a.value) && !isNum(b.value)) return a.name.localeCompare(b.name);
      if (!isNum(a.value)) return 1; if (!isNum(b.value)) return -1;
      return b.value - a.value;
    });
  }

  // ---------- SVG sparkline ----------
  let sparkId = 0;
  function sparkline(points, { w = 120, h = 32, fill = true, color } = {}) {
    const vals = (points || []).map((p) => (Array.isArray(p) ? p[1] : p)).filter(isNum);
    if (vals.length < 2) return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="var(--border-strong)" stroke-dasharray="3 3"/></svg>`;
    const step = Math.max(1, Math.floor(vals.length / 120));
    const v = vals.filter((_, i) => i % step === 0 || i === vals.length - 1);
    const min = Math.min(...v), max = Math.max(...v), pad = 2;
    const sx = (i) => (i / (v.length - 1)) * w;
    const sy = (x) => max === min ? h / 2 : pad + (1 - (x - min) / (max - min)) * (h - pad * 2);
    const d = v.map((x, i) => (i ? 'L' : 'M') + sx(i).toFixed(1) + ' ' + sy(x).toFixed(1)).join('');
    const up = v[v.length - 1] >= v[0];
    const col = color || (up ? 'var(--up)' : 'var(--down)');
    const id = 'sg' + (++sparkId);
    const area = fill ? `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${w} ${h}L0 ${h}Z" fill="url(#${id})"/>` : '';
    return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${area}<path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }

  // ---------- Charts (Lightweight Charts, with SVG fallback) ----------
  function disposeCharts() { charts.forEach((c) => { try { c.remove(); } catch (e) { /* ignore */ } }); charts = []; }
  const hasLW = () => typeof window.LightweightCharts !== 'undefined';
  function makeChart(el, extra = {}) {
    const chart = LightweightCharts.createChart(el, Object.assign({
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: cssVar('--muted'), fontFamily: 'Inter, system-ui, sans-serif', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: cssVar('--border') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.08 } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: 1, vertLine: { color: cssVar('--border-strong'), labelBackgroundColor: cssVar('--surface-2') }, horzLine: { color: cssVar('--border-strong'), labelBackgroundColor: cssVar('--surface-2') } },
      handleScroll: false, handleScale: false,
    }, extra));
    charts.push(chart);
    return chart;
  }
  const toLW = (pts) => pts.map(([time, value]) => ({ time, value }));

  function renderCompareChart(el, idx, spy) {
    if (!idx.length) { el.innerHTML = '<div class="empty">No price data for this theme yet.</div>'; return; }
    const start = idx[0][0];
    const spyPts = (spy || []).filter((p) => p[0] >= start);
    const spyNorm = spyPts.length ? spyPts.map(([d, v]) => [d, (v / spyPts[0][1]) * 100]) : [];
    if (!hasLW()) {
      el.innerHTML = `<div class="chart-fallback">${sparkline(idx, { w: 800, h: 280, color: 'var(--accent)' })}</div>`;
      el.querySelector('svg').style.width = '100%'; el.querySelector('svg').style.height = '100%';
      return;
    }
    const chart = makeChart(el, { localization: { priceFormatter: (p) => p.toFixed(1) } });
    const s1 = chart.addAreaSeries({ lineColor: cssVar('--accent'), topColor: hexA(cssVar('--accent'), 0.25), bottomColor: hexA(cssVar('--accent'), 0), lineWidth: 2, priceLineVisible: false });
    s1.setData(toLW(idx.map(([d, v]) => [d, +v.toFixed(2)])));
    if (spyNorm.length) {
      const s2 = chart.addLineSeries({ color: cssVar('--bench'), lineWidth: 2, lineStyle: 2, priceLineVisible: false });
      s2.setData(toLW(spyNorm.map(([d, v]) => [d, +v.toFixed(2)])));
    }
    chart.timeScale().fitContent();
  }

  function hexA(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(16,185,129,${a})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // ---------- Views ----------
  function setNav(active) {
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === active));
  }

  function viewHome() {
    setNav('home');
    const names = Object.keys(categories);
    const all = [...new Set(names.flatMap((n) => categories[n]))];
    const withData = all.map(stock).filter(Boolean);
    const spy = DATA.benchmark;
    const best = names.map((n) => [n, themeSummary(n).avg1d]).filter((x) => isNum(x[1])).sort((a, b) => b[1] - a[1])[0];
    const sorted = withData.filter((s) => isNum(s.change_1d)).sort((a, b) => b.change_1d - a.change_1d);
    const moverRow = (s) => `<div class="mover"><a class="mover-link" href="#/stock/${encodeURIComponent(s.ticker)}"><span class="mv-tk">${esc(s.ticker)}</span><span class="mv-name">${esc(s.name)}</span><span class="num mv-px">${fmtPrice(s.price, s.currency)}</span>${pill(s.change_1d)}</a>${starBtn(s.ticker)}</div>`;
    const top3 = leaderboard('return_ytd').filter((r) => isNum(r.value)).slice(0, 3);

    $app.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Themes</h1>
          <p>${names.length} themes · ${all.length} tickers tracked${isCustomized() ? ' · <span class="muted">using your edited themes</span>' : ''}</p>
        </div>
      </div>
      <div class="strip">
        <div class="stat"><div class="label">S&amp;P 500 (SPY) today</div><div class="value">${spy ? fmtPct(spy.change_1d) : DASH}</div><div class="sub">1Y ${spy ? fmtPct(spy.return_1y, 1) : '—'}</div></div>
        <div class="stat"><div class="label">Best theme today</div><div class="value">${best ? esc(iconFor(best[0]) + ' ' + best[0]) : DASH}</div><div class="sub">${best ? fmtPct(best[1]) + ' avg move' : ''}</div></div>
        <div class="stat"><div class="label">Advancers / decliners</div><div class="value"><span class="up">${withData.filter((s) => s.change_1d > 0).length}</span> <span class="muted">/</span> <span class="down">${withData.filter((s) => s.change_1d < 0).length}</span></div><div class="sub">across all themes</div></div>
        <div class="stat"><div class="label">Last data refresh</div><div class="value" style="font-size:16px;padding-top:5px">${esc(timeAgo(DATA.updated_at))}</div><div class="sub">${esc(fmtWhen(DATA.updated_at))}</div></div>
      </div>
      ${top3.length ? `<section class="panel teaser" aria-label="Top themes this year">
        <div class="teaser-head"><h3>🏆 Top 3 themes this year <span class="muted">· YTD, equal-weight avg</span></h3><a class="muted" href="#/leaderboard">Full leaderboard →</a></div>
        <div class="teaser-list">${top3.map((r, i) => `<a class="teaser-item" href="#/theme/${encodeURIComponent(r.name)}"><span class="medal m${i + 1}">${i + 1}</span><span class="t-emoji">${esc(iconFor(r.name))}</span><span class="t-name">${esc(r.name)}</span>${pill(r.value, 1)}</a>`).join('')}</div>
      </section>` : ''}
      <div class="section-title"><h2>Your themes</h2><a class="muted" href="#/edit">Edit themes →</a></div>
      <div class="cards">
        ${names.map((n) => {
          const t = themeSummary(n);
          const missing = t.count - t.withData;
          return `<a class="card" href="#/theme/${encodeURIComponent(n)}">
            <div class="card-head"><span class="emoji-badge">${esc(iconFor(n))}</span><div class="card-title"><h3>${esc(n)}</h3><div class="count">${t.count} stock${t.count === 1 ? '' : 's'}${missing ? ` · ${missing} without data` : ''}</div></div></div>
            <div class="card-metrics">
              <div class="metric"><div class="k">Today (avg)</div><div class="v num">${fmtPct(t.avg1d)}</div></div>
              <div class="metric"><div class="k">1 year (avg)</div><div class="v num">${fmtPct(t.avg1y, 1)}</div></div>
            </div>
            ${sparkline(t.index, { w: 300, h: 56 })}
            <div class="card-tickers">${(categories[n] || []).map((tk) => `<span class="tk${stock(tk) ? '' : ' nodata'}" title="${stock(tk) ? '' : failed(tk) ? 'Fetch failed at last refresh' : 'No data yet'}">${esc(tk)}</span>`).join('')}</div>
          </a>`;
        }).join('')}
        <a class="card add" href="#/edit"><div><div class="plus">+</div><div><b>New theme</b></div><div class="muted" style="font-size:12.5px">Group any tickers you like</div></div></a>
      </div>
      ${sorted.length ? `<div class="movers">
        <div class="panel"><h3>Top gainers today</h3>${sorted.slice(0, 5).map(moverRow).join('')}</div>
        <div class="panel"><h3>Top decliners today</h3>${sorted.slice(-5).reverse().map(moverRow).join('')}</div>
      </div>` : ''}`;
  }

  const COLS = [
    { key: 'ticker', label: 'Ticker', l: true, get: (s, tk) => tk },
    { key: 'themes', label: 'Themes', l: true, nosort: true },
    { key: 'price', label: 'Price', get: (s) => s && s.price },
    { key: 'change_1d', label: '1D', get: (s) => s && s.change_1d },
    { key: 'return_1m', label: '1M', get: (s) => s && s.return_1m },
    { key: 'return_1y', label: '1Y', get: (s) => s && s.return_1y },
    { key: 'market_cap', label: 'Mkt cap', get: (s) => s && s.market_cap },
    { key: 'pe', label: 'P/E', get: (s) => s && s.pe },
    { key: 'dividend_yield', label: 'Div yield', get: (s) => s && s.dividend_yield },
    { key: 'range', label: '52W range', get: (s) => s && isNum(s.low_52w) && s.high_52w > s.low_52w ? (s.price - s.low_52w) / (s.high_52w - s.low_52w) : null },
    { key: 'spark', label: '1Y trend', nosort: true },
  ];
  const colsFor = (withThemes) => COLS.filter((c) => withThemes || c.key !== 'themes');

  function cellHtml(key, tk, s) {
    switch (key) {
      case 'ticker': return `<td><div class="tk-cell">${starBtn(tk)}<div class="cell-tk"><b>${esc(tk)}</b><span title="${esc(s ? s.name : '')}">${s ? esc(s.name) : '—'}</span></div></div></td>`;
      case 'themes': {
        const ts = themesOf(tk);
        return `<td class="l themes-cell"><div class="row-chips">${ts.length ? ts.map((n) => `<a class="chip sm" href="#/theme/${encodeURIComponent(n)}">${esc(iconFor(n))} ${esc(n)}</a>`).join('') : '<span class="muted" style="font-size:12px">Not in a theme</span>'}</div></td>`;
      }
      case 'price': return `<td>${fmtPrice(s.price, s.currency)}</td>`;
      case 'change_1d': return `<td>${fmtPct(s.change_1d)}</td>`;
      case 'return_1m': return `<td>${fmtPct(s.return_1m, 1)}</td>`;
      case 'return_1y': return `<td>${fmtPct(s.return_1y, 1)}</td>`;
      case 'market_cap': return `<td>${fmtCap(s.market_cap)}</td>`;
      case 'pe': return `<td>${fmtNum(s.pe)}</td>`;
      case 'dividend_yield': return `<td>${fmtDiv(s.dividend_yield)}</td>`;
      case 'range': {
        if (!(isNum(s.low_52w) && isNum(s.high_52w))) return `<td>${DASH}</td>`;
        const pos = s.high_52w > s.low_52w ? Math.min(100, Math.max(0, ((s.price - s.low_52w) / (s.high_52w - s.low_52w)) * 100)) : 50;
        return `<td><span class="range" title="52-week low ${s.low_52w.toFixed(2)} · high ${s.high_52w.toFixed(2)}"><span class="range-bar"><span class="range-dot" style="left:${pos.toFixed(1)}%"></span></span><span class="range-lbl"><span>${s.low_52w.toFixed(2)}</span><span>${s.high_52w.toFixed(2)}</span></span></span></td>`;
      }
      case 'spark': return `<td class="spark-cell">${sparkline(s.history_1y, { w: 110, h: 30 })}</td>`;
      default: return '<td></td>';
    }
  }

  /** Shared sortable stock table. Returns {html, mount(getList)}; getList returns [{tk, s}] already filtered. */
  function stockTable(id, cols, sortKey) {
    if (!sortState[sortKey]) sortState[sortKey] = { key: 'market_cap', dir: -1 };
    const withThemes = cols.some((c) => c.key === 'themes');
    const html = `<div class="table-wrap"><table class="stocks${withThemes ? ' with-themes' : ''}" id="${id}"><thead><tr>
        ${cols.map((c) => `<th class="${c.l ? 'l ' : ''}${c.nosort ? '' : 'sortable'}" data-key="${c.key}" ${c.nosort ? '' : 'tabindex="0" role="button"'}>${c.label} <span class="arrow"></span></th>`).join('')}
      </tr></thead><tbody></tbody></table></div>`;
    function mount(getList, emptyHtml) {
      const table = document.getElementById(id);
      const rowsEl = table.querySelector('tbody');
      const render = () => {
        const st = sortState[sortKey];
        const col = cols.find((c) => c.key === st.key) || cols[0];
        const list = getList().slice().sort((a, b) => {
          const va = col.get(a.s, a.tk), vb = col.get(b.s, b.tk);
          const na = va == null || (typeof va === 'number' && !isFinite(va)), nb = vb == null || (typeof vb === 'number' && !isFinite(vb));
          if (na && nb) return a.tk.localeCompare(b.tk);
          if (na) return 1; if (nb) return -1;
          return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * st.dir;
        });
        table.querySelectorAll('th[data-key]').forEach((th) => {
          const on = th.dataset.key === st.key;
          th.classList.toggle('sorted', on);
          th.setAttribute('aria-sort', on ? (st.dir > 0 ? 'ascending' : 'descending') : 'none');
          th.querySelector('.arrow').textContent = on ? (st.dir > 0 ? '▲' : '▼') : '';
        });
        const lead = withThemes ? 2 : 1;
        rowsEl.innerHTML = list.length ? list.map(({ tk, s }) => {
          if (!s) return `<tr class="nodata" data-tk="${esc(tk)}">${cols.slice(0, lead).map((c) => cellHtml(c.key, tk, null)).join('')}<td colspan="${cols.length - lead - 1}" class="l">${failed(tk) ? '<span class="badge">Fetch failed</span> <span style="font-size:12.5px">Yahoo returned no usable data at the last refresh (delisted or renamed?)</span>' : '<span class="badge">No data yet</span> <span style="font-size:12.5px">Fetched on next data refresh</span>'}</td><td></td></tr>`;
          return `<tr data-tk="${esc(tk)}">${cols.map((c) => cellHtml(c.key, tk, s)).join('')}</tr>`;
        }).join('') : `<tr><td colspan="${cols.length}" class="l" style="position:static">${emptyHtml || '<div class="empty" style="padding:28px 0">No stocks match these filters.</div>'}</td></tr>`;
        return list.length;
      };
      table.querySelectorAll('th.sortable').forEach((th) => {
        const act = () => {
          const st = sortState[sortKey];
          if (st.key === th.dataset.key) st.dir = -st.dir;
          else { st.key = th.dataset.key; st.dir = th.dataset.key === 'ticker' ? 1 : -1; }
          render();
        };
        th.addEventListener('click', act);
        th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
      });
      rowsEl.addEventListener('click', (e) => {
        if (e.target.closest('a, button')) return; // theme chips and stars handle themselves
        const tr = e.target.closest('tr[data-tk]');
        if (tr) location.hash = '#/stock/' + encodeURIComponent(tr.dataset.tk);
      });
      return render;
    }
    return { html, mount };
  }

  function viewTheme(name) {
    setNav('home');
    if (!categories[name]) {
      $app.innerHTML = `<div class="empty"><p>No theme called “${esc(name)}”.</p><a class="btn" href="#/">Back to themes</a></div>`;
      return;
    }
    const t = themeSummary(name);
    const spy = DATA.benchmark;
    const spyRet = spy && t.index.length && spy.history_1y ? (() => {
      const pts = spy.history_1y.filter((p) => p[0] >= t.index[0][0]);
      return pts.length > 1 ? (pts[pts.length - 1][1] / pts[0][1] - 1) * 100 : null;
    })() : null;
    const table = stockTable('themeTable', colsFor(false), name);

    $app.innerHTML = `
      <div class="crumbs"><a href="#/">Themes</a> / ${esc(name)}</div>
      <div class="page-head">
        <div class="title-row"><span class="emoji-badge">${esc(iconFor(name))}</span><div><h1>${esc(name)}</h1><p>${t.count} stocks · equal-weight theme index vs S&amp;P 500</p></div></div>
        <a class="btn ghost" href="#/edit">Edit theme</a>
      </div>
      <div class="strip">
        <div class="stat"><div class="label">Today (avg)</div><div class="value num">${fmtPct(t.avg1d)}</div><div class="sub">SPY ${spy ? fmtPct(spy.change_1d) : '—'}</div></div>
        <div class="stat"><div class="label">1 year (avg)</div><div class="value num">${fmtPct(t.avg1y, 1)}</div><div class="sub">mean of member returns</div></div>
        <div class="stat"><div class="label">Theme index 1Y</div><div class="value num">${fmtPct(t.indexReturn, 1)}</div><div class="sub">SPY ${fmtPct(spyRet, 1)}</div></div>
        <div class="stat"><div class="label">vs S&amp;P 500</div><div class="value num">${isNum(t.indexReturn) && isNum(spyRet) ? fmtPct(t.indexReturn - spyRet, 1) : DASH}</div><div class="sub">index minus SPY, 1Y</div></div>
      </div>
      <div class="panel chart-panel">
        <div class="chart-head"><h3 style="margin:0">Theme index vs SPY · normalized to 100</h3>
          <div class="legend"><span><span class="sw" style="background:var(--accent)"></span>${esc(name)} (equal weight)</span><span><span class="sw" style="background:var(--bench)"></span>SPY</span></div></div>
        <div class="chart" id="cmpChart"></div>
      </div>
      <div class="filters">
        <div class="field search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="muted"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="fQ" type="search" placeholder="Search ticker, name, industry" value="${esc(filters.q)}" aria-label="Search"></div>
        <div class="field"><label for="fPe">Max P/E</label><input id="fPe" type="number" min="0" step="1" placeholder="any" value="${esc(filters.maxPe)}"></div>
        <div class="field"><label for="fCap">Min cap</label><select id="fCap">
          ${[['0', 'Any'], ['1e9', '$1B'], ['1e10', '$10B'], ['5e10', '$50B'], ['1e11', '$100B'], ['5e11', '$500B']].map(([v, l]) => `<option value="${v}"${filters.minCap === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select></div>
        <label class="toggle"><input id="fDiv" type="checkbox"${filters.div ? ' checked' : ''}><span class="knob"></span>Pays dividend</label>
        <button class="btn ghost sm" id="fReset" type="button">Reset</button>
        <span class="result-count" id="fCount"></span>
      </div>
      ${table.html}
      ${t.count > t.withData ? `<p class="muted" style="font-size:12.5px;margin-top:10px">Tickers marked “no data yet” are fetched on the next data refresh (<code>python3 scripts/fetch_data.py</code>).</p>` : ''}`;

    renderCompareChart(document.getElementById('cmpChart'), t.index, spy && spy.history_1y);

    const getList = () => {
      const q = filters.q.trim().toLowerCase();
      const maxPe = parseFloat(filters.maxPe);
      const minCap = parseFloat(filters.minCap) || 0;
      return categories[name].map((tk) => ({ tk, s: stock(tk) })).filter(({ tk, s }) => {
        if (q && !(tk.toLowerCase().includes(q) || (s && [s.name, s.industry, s.sector].some((x) => x && x.toLowerCase().includes(q))))) return false;
        if (!s) return !(isNum(maxPe) || minCap > 0 || filters.div); // keep "no data yet" rows unless a numeric filter is active
        if (isNum(maxPe) && !(isNum(s.pe) && s.pe <= maxPe)) return false;
        if (minCap > 0 && !(isNum(s.market_cap) && s.market_cap >= minCap)) return false;
        if (filters.div && !(s.dividend_yield > 0)) return false;
        return true;
      });
    };
    const render = table.mount(getList);
    const renderRows = () => { const n = render(); document.getElementById('fCount').textContent = `${n} of ${categories[name].length}`; };
    renderRows();

    const saveF = () => { store.set(K_FILTERS, filters); renderRows(); };
    document.getElementById('fQ').addEventListener('input', (e) => { filters.q = e.target.value; saveF(); });
    document.getElementById('fPe').addEventListener('input', (e) => { filters.maxPe = e.target.value; saveF(); });
    document.getElementById('fCap').addEventListener('change', (e) => { filters.minCap = e.target.value; saveF(); });
    document.getElementById('fDiv').addEventListener('change', (e) => { filters.div = e.target.checked; saveF(); });
    document.getElementById('fReset').addEventListener('click', () => { filters = { q: '', maxPe: '', minCap: '0', div: false }; store.del(K_FILTERS); viewTheme(name); });
  }

  // ---------- Watchlist ----------
  function viewWatchlist() {
    setNav('watchlist');
    const list = watch.map((tk) => ({ tk, s: stock(tk) }));
    const withData = list.map((x) => x.s).filter(Boolean);
    if (!list.length) {
      $app.innerHTML = `
        <div class="page-head"><div><h1>Watchlist</h1><p>Your starred stocks, saved in this browser.</p></div></div>
        <div class="panel empty-state">
          <div class="es-icon" aria-hidden="true">${STAR_SVG}</div>
          <h2>No stocks starred yet</h2>
          <p>Tap the star next to any stock to keep an eye on it here: in a theme’s table, in today’s top gainers and decliners on the home page, or at the top of a stock’s detail view.</p>
          <div class="es-demo" aria-hidden="true"><span class="star-btn on">${STAR_SVG}</span><span class="cell-tk"><b>NVDA</b><span>NVIDIA Corporation</span></span></div>
          <div class="toolbar" style="justify-content:center"><a class="btn primary" href="#/">Browse themes</a><a class="btn ghost" href="#/leaderboard">See the leaderboard</a></div>
        </div>`;
      return;
    }
    const up = withData.filter((s) => s.change_1d > 0).length, down = withData.filter((s) => s.change_1d < 0).length;
    const table = stockTable('watchTable', colsFor(true), '__watchlist');
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>Watchlist</h1><p>${list.length} starred stock${list.length === 1 ? '' : 's'} · saved in this browser · tap a star to remove</p></div>
      </div>
      <div class="strip">
        <div class="stat"><div class="label">Today (avg)</div><div class="value num">${fmtPct(avg(withData.map((s) => s.change_1d)))}</div><div class="sub">SPY ${DATA.benchmark ? fmtPct(DATA.benchmark.change_1d) : '—'}</div></div>
        <div class="stat"><div class="label">1 month (avg)</div><div class="value num">${fmtPct(avg(withData.map((s) => s.return_1m)), 1)}</div><div class="sub">SPY ${fmtPct(spyReturn(PERIODS[1]), 1)}</div></div>
        <div class="stat"><div class="label">1 year (avg)</div><div class="value num">${fmtPct(avg(withData.map((s) => s.return_1y)), 1)}</div><div class="sub">SPY ${fmtPct(spyReturn(PERIODS[3]), 1)}</div></div>
        <div class="stat"><div class="label">Up / down today</div><div class="value"><span class="up">${up}</span> <span class="muted">/</span> <span class="down">${down}</span></div><div class="sub">of ${list.length} starred</div></div>
      </div>
      ${table.html}`;
    table.mount(() => watch.map((tk) => ({ tk, s: stock(tk) })))();
  }

  // ---------- Leaderboard ----------
  function viewLeaderboard() {
    setNav('leaderboard');
    let pk = store.get(K_PERIOD, 'ytd');
    if (!PERIODS.some((p) => p.key === pk)) pk = 'ytd';
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>Theme leaderboard</h1><p>Every theme ranked by the equal-weight average return of its stocks, with the S&amp;P 500 as the benchmark.</p></div>
        <div class="seg" role="tablist" aria-label="Period">${PERIODS.map((p) => `<button type="button" role="tab" data-period="${p.key}">${p.label}</button>`).join('')}</div>
      </div>
      <div class="lb panel" id="lb"></div>
      <p class="muted" style="font-size:12.5px;margin-top:10px">Includes themes you created in <a href="#/edit" style="text-decoration:underline">My themes</a>. Stocks without data are left out of the average.</p>`;
    const el = document.getElementById('lb');
    const draw = () => {
      const p = PERIODS.find((x) => x.key === pk);
      document.querySelectorAll('[data-period]').forEach((b) => { const on = b.dataset.period === pk; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      const rows = leaderboard(p.field);
      const spy = spyReturn(p);
      const vals = rows.map((r) => r.value).concat([spy]).filter(isNum);
      const scale = Math.max(1e-9, ...vals.map(Math.abs));
      const hasNeg = vals.some((v) => v < 0), hasPos = vals.some((v) => v > 0);
      const zero = hasNeg && hasPos ? 50 : hasNeg ? 100 : 0;
      const span = hasNeg && hasPos ? 50 : 100;
      const bar = (v, bench) => {
        if (!isNum(v)) return '<div class="lb-track"></div>';
        const w = (Math.abs(v) / scale) * span;
        const left = v >= 0 ? zero : zero - w;
        return `<div class="lb-track">${hasNeg && hasPos ? `<span class="lb-zero" style="left:${zero}%"></span>` : ''}<span class="lb-fill ${bench ? 'bench' : v >= 0 ? 'up' : 'down'}" style="left:${left.toFixed(2)}%;width:${Math.max(w, 0.6).toFixed(2)}%"></span></div>`;
      };
      const stockRef = (s, label) => s ? `<a class="lb-stock" href="#/stock/${encodeURIComponent(s.ticker)}" title="${esc(s.name)}"><span class="k">${label}</span><span class="t">${esc(s.ticker)}</span>${fmtPct(s[p.field], 1)}</a>` : `<span class="lb-stock muted"><span class="k">${label}</span>—</span>`;
      let rank = 0, spyDone = !isNum(spy);
      const spyRow = () => `<div class="lb-row bench"><div class="lb-rank">—</div>
          <div class="lb-name"><span class="emoji-badge sm">📊</span><span class="nm"><b>S&amp;P 500 (SPY)</b><small>Benchmark</small></span></div>
          <div class="lb-bar">${bar(spy, true)}</div><div class="lb-val num">${fmtPct(spy, 1)}</div>
          <div class="lb-best"><span class="lb-stock muted">Benchmark</span></div><div class="lb-worst"></div></div>`;
      const body = rows.map((r) => {
        let pre = '';
        if (!spyDone && (!isNum(r.value) || r.value < spy)) { pre = spyRow(); spyDone = true; }
        const href = '#/theme/' + encodeURIComponent(r.name);
        return pre + `<div class="lb-row" data-href="${esc(href)}">
          <div class="lb-rank">${isNum(r.value) ? ++rank : '–'}</div>
          <a class="lb-name" href="${esc(href)}"><span class="emoji-badge sm">${esc(iconFor(r.name))}</span><span class="nm"><b>${esc(r.name)}</b><small>${r.n} of ${r.count} stock${r.count === 1 ? '' : 's'}${isNum(spy) && isNum(r.value) ? ` · ${r.value >= spy ? 'beats' : 'trails'} SPY` : ''}</small></span></a>
          <div class="lb-bar">${bar(r.value)}</div>
          <div class="lb-val num">${isNum(r.value) ? fmtPct(r.value, 1) : '<span class="muted">No data</span>'}</div>
          <div class="lb-best">${stockRef(r.best, 'Best')}</div>
          <div class="lb-worst">${stockRef(r.worst, 'Worst')}</div>
        </div>`;
      }).join('') + (spyDone ? '' : spyRow());
      el.innerHTML = `<div class="lb-row lb-head" aria-hidden="true"><div class="lb-rank">#</div><div class="lb-name">Theme</div><div class="lb-bar">Avg return ${esc(p.long)}</div><div class="lb-val"></div><div class="lb-best">Best stock</div><div class="lb-worst">Worst stock</div></div>${body}`;
    };
    document.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { pk = b.dataset.period; store.set(K_PERIOD, pk); draw(); }));
    el.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      const row = e.target.closest('.lb-row[data-href]');
      if (row) location.hash = row.dataset.href;
    });
    draw();
  }

  // ---------- Stock detail modal ----------
  let modalChart = null;
  function closeModal() {
    if (modalChart) { try { modalChart.remove(); } catch (e) { /* ignore */ } modalChart = null; }
    $modal.innerHTML = '';
    document.body.style.overflow = '';
  }
  function leaveModal() {
    if (navigatedInApp) history.back(); else location.hash = baseRoute;
  }

  function viewStock(tk) {
    const s = stock(tk);
    const inThemes = themesOf(tk);
    document.body.style.overflow = 'hidden';
    const head = (title, meta) => `<div class="modal-head"><div style="min-width:0"><h2>${title}</h2><div class="meta">${meta}</div></div><div class="modal-actions">${starBtn(tk, true)}<button class="close-btn" type="button" data-close aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div></div>`;
    const chips = inThemes.length ? `<div class="chips">${inThemes.map((n) => `<a class="chip" href="#/theme/${encodeURIComponent(n)}">${esc(iconFor(n))} ${esc(n)}</a>`).join('')}</div>` : '';

    if (!s) {
      $modal.innerHTML = `<div class="modal-backdrop" data-backdrop><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(tk)}">
        ${head(esc(tk), failed(tk) ? 'Fetch failed at last refresh' : 'No data yet')}
        <div class="modal-body"><div class="notice"><span>⏳</span><span>${failed(tk) ? `The last data refresh could not get usable data for <b>${esc(tk)}</b> from Yahoo Finance (it may be delisted, acquired or renamed). It will be retried on the next refresh.` : `There is no data for <b>${esc(tk)}</b> yet.`} ${failed(tk) ? '' : 'It will be fetched on the next data refresh (<code>python3 scripts/fetch_data.py</code>).'}</span></div>${chips}</div></div></div>`;
      bindModal();
      return;
    }

    const stat = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;
    const pos = s.high_52w > s.low_52w ? ((s.price - s.low_52w) / (s.high_52w - s.low_52w)) * 100 : null;
    $modal.innerHTML = `<div class="modal-backdrop" data-backdrop><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(s.name)}">
      ${head(`${esc(s.name)}`, `<span style="font-family:var(--mono)">${esc(tk)}</span>${s.exchange ? ' · ' + esc(s.exchange) : ''}${s.sector ? ' · ' + esc(s.sector) : ''}`)}
      <div class="modal-body">
        <div class="quote"><span class="px num" id="qPx">${fmtPrice(s.price, s.currency)}</span><span id="qChg">${pill(s.change_1d)} <span class="muted" style="font-size:13px">today</span></span><span class="hover-read" id="qHover">Close ${esc(s.last_close_date || '')}</span></div>
        <div class="chart-head"><div class="seg" role="tablist">${['1M', '6M', '1Y', '5Y'].map((r) => `<button type="button" data-range="${r}" class="${r === '1Y' ? 'on' : ''}">${r}</button>`).join('')}</div><span id="rangeRet" class="num"></span></div>
        <div class="chart" id="pxChart"></div>
        <div class="grid-stats">
          ${stat('Market cap', fmtCap(s.market_cap))}
          ${stat('P/E (TTM)', fmtNum(s.pe))}
          ${stat('Forward P/E', fmtNum(s.forward_pe))}
          ${stat('Dividend yield', fmtDiv(s.dividend_yield))}
          ${stat('52W low', fmtPrice(s.low_52w, s.currency))}
          ${stat('52W high', fmtPrice(s.high_52w, s.currency))}
          ${stat('52W position', isNum(pos) ? pos.toFixed(0) + '% of range' : DASH)}
          ${stat('Beta', fmtNum(s.beta, 2))}
          ${stat('1 month', fmtPct(s.return_1m, 1))}
          ${stat('YTD', fmtPct(s.return_ytd, 1))}
          ${stat('1 year', fmtPct(s.return_1y, 1))}
          ${stat('5 years', fmtPct(s.return_5y, 0))}
          ${stat('Sector', esc(s.sector || '—'))}
          ${stat('Industry', `<span title="${esc(s.industry || '')}">${esc(s.industry || '—')}</span>`)}
          ${stat('Employees', isNum(s.employees) ? s.employees.toLocaleString('en-US') : DASH)}
        </div>
        ${s.summary ? `<h4 class="sub">About</h4><p class="about">${esc(s.summary)}</p>` : ''}
        ${s.website ? `<a class="muted" href="${esc(s.website)}" target="_blank" rel="noopener noreferrer" style="font-size:13px">${esc(s.website.replace(/^https?:\/\/(www\.)?/, ''))} ↗</a>` : ''}
        ${chips ? `<h4 class="sub">In your themes</h4>${chips}` : ''}
        <h4 class="sub">Recent news</h4>
        ${s.news && s.news.length ? `<ul class="news">${s.news.map((n) => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer"><div class="nt">${esc(n.title)}</div><div class="nm">${esc(n.publisher || '')}${n.date ? ' · ' + esc(timeAgo(n.date)) : ''}</div></a></li>`).join('')}</ul>` : '<p class="muted">No headlines available.</p>'}
      </div></div></div>`;
    bindModal();

    const el = document.getElementById('pxChart');
    const setRange = (r) => {
      $modal.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('on', b.dataset.range === r));
      const h1 = s.history_1y || [];
      let pts;
      if (r === '5Y') pts = s.history_5y_weekly && s.history_5y_weekly.length ? s.history_5y_weekly : h1;
      else {
        const months = { '1M': 1, '6M': 6, '1Y': 12 }[r];
        const last = h1.length ? new Date(h1[h1.length - 1][0]) : new Date();
        last.setMonth(last.getMonth() - months);
        const cut = last.toISOString().slice(0, 10);
        const startIdx = Math.max(0, h1.findIndex((p) => p[0] > cut) - 1); // include the close on/before the cutoff, like the stats
        pts = h1.slice(startIdx);
      }
      const ret = pts.length > 1 ? (pts[pts.length - 1][1] / pts[0][1] - 1) * 100 : null;
      document.getElementById('rangeRet').innerHTML = isNum(ret) ? `${fmtPct(ret, 1)} <span class="muted" style="font-size:12.5px">over ${r}</span>` : '';
      drawPriceChart(el, pts, ret);
    };
    $modal.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.range)));
    setRange('1Y');
  }

  function drawPriceChart(el, pts, ret) {
    if (modalChart) { try { modalChart.remove(); } catch (e) { /* ignore */ } modalChart = null; }
    el.innerHTML = '';
    if (!pts.length) { el.innerHTML = '<div class="empty">No price history.</div>'; return; }
    const col = cssVar(isNum(ret) && ret < 0 ? '--down' : '--up');
    if (!hasLW()) {
      el.innerHTML = `<div class="chart-fallback">${sparkline(pts, { w: 800, h: 280 })}</div>`;
      const svg = el.querySelector('svg'); svg.style.width = '100%'; svg.style.height = '100%';
      return;
    }
    const chart = LightweightCharts.createChart(el, {
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: cssVar('--muted'), fontFamily: 'Inter, system-ui, sans-serif', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: cssVar('--border') } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: 1, vertLine: { color: cssVar('--border-strong'), labelBackgroundColor: cssVar('--surface-2') }, horzLine: { color: cssVar('--border-strong'), labelBackgroundColor: cssVar('--surface-2') } },
      handleScroll: false, handleScale: false,
    });
    modalChart = chart;
    const series = chart.addAreaSeries({ lineColor: col, topColor: hexA(col, 0.28), bottomColor: hexA(col, 0), lineWidth: 2, priceLineVisible: false });
    series.setData(toLW(pts));
    chart.timeScale().fitContent();
    const hover = document.getElementById('qHover');
    const def = hover.textContent;
    chart.subscribeCrosshairMove((p) => {
      const d = p && p.time && p.seriesData && p.seriesData.get(series);
      hover.textContent = d ? `${p.time} · ${d.value.toFixed(2)}` : def;
    });
  }

  function bindModal() {
    const bd = $modal.querySelector('[data-backdrop]');
    bd.addEventListener('click', (e) => { if (e.target === bd) leaveModal(); });
    $modal.querySelector('[data-close]').addEventListener('click', leaveModal);
    const dlg = $modal.querySelector('.modal'); dlg.setAttribute('tabindex', '-1'); dlg.focus({ preventScroll: true });
  }

  // ---------- Editor ----------
  const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-=^]{0,11}$/;
  function viewEditor(flash) {
    setNav('edit');
    const names = Object.keys(categories);
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>My themes</h1><p>Create themes and add or remove tickers. Changes are saved in this browser.</p></div>
        <div class="toolbar">
          <button class="btn" id="exportBtn" type="button">⬇ Export categories.json</button>
          ${isCustomized() ? '<button class="btn ghost danger" id="resetBtn" type="button">Reset to file</button>' : ''}
        </div>
      </div>
      <div class="notice info"><span>ℹ️</span><span>This site is static, so edits live only in this browser’s storage. To make them permanent, export <code>categories.json</code>, replace the file in the project root, then run <code>python3 scripts/fetch_data.py</code>. Newly added tickers show as <span class="badge">No data yet</span> until that refresh.</span></div>
      <form class="new-theme" id="newTheme" autocomplete="off">
        <div class="field emoji"><label for="ntEmoji">Icon</label><input id="ntEmoji" maxlength="4" value="📈" aria-label="Theme icon (emoji)"></div>
        <div class="field name"><label for="ntName">New theme</label><input id="ntName" maxlength="40" placeholder="e.g. Pets, Coffee, Space"></div>
        <button class="btn primary" type="submit">Create theme</button>
        <div class="err" id="ntErr" style="flex-basis:100%"></div>
      </form>
      <div class="editor-grid">
        ${names.map((n) => `<div class="ed-card" data-theme="${esc(n)}">
          <div class="ed-head"><span class="emoji-badge" style="width:38px;height:38px;font-size:20px">${esc(iconFor(n))}</span><h3>${esc(n)}</h3>
            <a class="btn sm ghost" href="#/theme/${encodeURIComponent(n)}">View</a>
            <button class="btn sm ghost danger" type="button" data-del-theme>Delete</button></div>
          <div class="ed-chips">${categories[n].length ? categories[n].map((tk) => `<span class="ed-chip${stock(tk) ? '' : ' nodata'}" title="${stock(tk) ? esc(stock(tk).name) : 'No data yet: fetched on next refresh'}">${esc(tk)}<button type="button" data-rm="${esc(tk)}" aria-label="Remove ${esc(tk)}">×</button></span>`).join('') : '<span class="muted" style="font-size:13px">No tickers yet.</span>'}</div>
          <form class="ed-add" data-add autocomplete="off"><div class="field"><input name="tk" placeholder="Add ticker, e.g. AAPL" aria-label="Add ticker to ${esc(n)}"></div><button class="btn" type="submit">Add</button></form>
          <div class="err" data-err></div>
        </div>`).join('')}
      </div>`;
    if (flash) toast(flash);

    document.getElementById('newTheme').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('ntName').value.trim().replace(/\s+/g, ' ');
      const emoji = document.getElementById('ntEmoji').value.trim() || '📈';
      const err = document.getElementById('ntErr');
      if (!name) { err.textContent = 'Give the theme a name.'; return; }
      if (Object.keys(categories).some((n) => n.toLowerCase() === name.toLowerCase())) { err.textContent = 'A theme with that name already exists.'; return; }
      categories[name] = []; icons[name] = emoji; saveCategories();
      viewEditor(`Created “${name}”`);
      const card = document.querySelector(`.ed-card[data-theme="${CSS.escape(name)}"] input`);
      if (card) card.focus();
    });
    document.getElementById('exportBtn').addEventListener('click', exportCategories);
    const reset = document.getElementById('resetBtn');
    if (reset) reset.addEventListener('click', () => {
      if (!confirm('Discard your edits and go back to the themes in categories.json?')) return;
      store.del(K_CATS); store.del(K_ICONS); loadCategories(); indexCache.clear(); viewEditor('Reset to categories.json');
    });
    document.querySelectorAll('.ed-card').forEach((card) => {
      const name = card.dataset.theme;
      const err = card.querySelector('[data-err]');
      card.querySelector('[data-add]').addEventListener('submit', (e) => {
        e.preventDefault();
        const input = e.target.elements.tk;
        const raw = input.value.toUpperCase().split(/[\s,]+/).filter(Boolean);
        if (!raw.length) return;
        const bad = raw.filter((t) => !TICKER_RE.test(t));
        if (bad.length) { err.textContent = `Not a valid ticker: ${bad.join(', ')}`; return; }
        const added = raw.filter((t) => !categories[name].includes(t));
        if (!added.length) { err.textContent = 'Already in this theme.'; return; }
        categories[name].push(...added); saveCategories(); indexCache.clear();
        viewEditor(`Added ${added.join(', ')} to ${name}` + (added.some((t) => !stock(t)) ? ' (data on next refresh)' : ''));
        const again = document.querySelector(`.ed-card[data-theme="${CSS.escape(name)}"] input`);
        if (again) again.focus();
      });
      card.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
        categories[name] = categories[name].filter((t) => t !== b.dataset.rm); saveCategories(); indexCache.clear();
        viewEditor(`Removed ${b.dataset.rm} from ${name}`);
      }));
      card.querySelector('[data-del-theme]').addEventListener('click', () => {
        if (!confirm(`Delete the theme “${name}”?`)) return;
        delete categories[name]; saveCategories(); viewEditor(`Deleted “${name}”`);
      });
    });
  }

  function exportCategories() {
    const blob = new Blob([JSON.stringify(categories, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'categories.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Downloaded categories.json');
  }

  let toastTimer;
  function toast(msg) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
    document.body.appendChild(t);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 2600);
  }

  // ---------- Router ----------
  function parse(hash) {
    const parts = (hash || '#/').replace(/^#\/?/, '').split('/').map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } });
    return { view: parts[0] || 'home', arg: parts.slice(1).join('/') };
  }
  function renderBase(hash) {
    disposeCharts();
    const { view, arg } = parse(hash);
    if (view === 'theme') viewTheme(arg);
    else if (view === 'edit') viewEditor();
    else if (view === 'watchlist') viewWatchlist();
    else if (view === 'leaderboard') viewLeaderboard();
    else viewHome();
  }
  let renderedBase = null;
  function route() {
    const hash = location.hash || '#/';
    const { view, arg } = parse(hash);
    if (view === 'stock') {
      if (renderedBase === null) { renderBase(baseRoute); renderedBase = baseRoute; }
      viewStock(arg.toUpperCase());
      document.title = `${arg.toUpperCase()} · Stock Themes`;
      return;
    }
    closeModal();
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    baseRoute = hash;
    if (renderedBase !== hash) { renderBase(hash); renderedBase = hash; window.scrollTo(0, 0); }
    const titles = { edit: 'My themes', watchlist: 'Watchlist', leaderboard: 'Leaderboard' };
    document.title = view === 'theme' ? `${arg} · Stock Themes` : titles[view] ? `${titles[view]} · Stock Themes` : 'Stock Themes';
  }
  window.addEventListener('hashchange', () => { navigatedInApp = true; route(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $modal.firstChild) leaveModal(); });

  // ---------- Light/dark toggle ----------
  document.getElementById('themeToggle').addEventListener('click', () => {
    const root = document.documentElement;
    const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    const next = current === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('st.theme', next); } catch (e) { /* ignore */ }
    // Charts read colors at creation: redraw.
    renderedBase = null;
    const hash = location.hash || '#/';
    if (parse(hash).view === 'stock') { renderBase(baseRoute); renderedBase = baseRoute; viewStock(parse(hash).arg.toUpperCase()); }
    else route();
  });

  // ---------- Boot ----------
  fetch('data/stocks.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((json) => {
      DATA = json;
      loadCategories();
      updateWatchCount();
      document.getElementById('updated').textContent = 'Last updated ' + fmtWhen(DATA.updated_at);
      route();
    })
    .catch((err) => {
      $app.innerHTML = `<div class="empty"><h2>Couldn’t load data</h2><p>${esc(err.message)}. Run <code>python3 scripts/fetch_data.py</code>, then serve the <code>site/</code> folder with <code>python3 -m http.server</code>.</p></div>`;
    });
})();
