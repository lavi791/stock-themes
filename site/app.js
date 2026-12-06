/* Stock Themes: static, hash-routed dashboard. Data comes from data/summary.json (every ticker, table fields
   + a small sparkline), data/stocks/<TICKER>.json (detail, loaded lazily) and data/insights.json (lazily),
   all written by scripts/fetch_data.py. Theme edits, stars and filters live in localStorage only. */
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
  const K_ETF_FILTERS = 'st.etfFilters.v1';
  const K_WATCH = 'st.watchlist.v1';
  const K_PERIOD = 'st.lbPeriod.v1';
  const K_LBMODE = 'st.lbMode.v1';
  const K_ALLSP = 'st.allSpOnly.v1';
  const K_EXPLORE = 'st.explore.v1';

  const DEFAULT_ICONS = {
    Gaming: '🎮', Winter: '❄️', Clothes: '👕', Food: '🍔',
    'Nuclear Energy': '⚛️', Travel: '✈️', 'Movies & Streaming': '🎬', 'Sports & Fitness': '🏃',
    'Electric Cars & Energy': '⚡', 'AI & Tech': '🤖',
  };
  const SECTOR_ICONS = {
    'Information Technology': '💻', 'Health Care': '🩺', Financials: '🏦', 'Consumer Discretionary': '🛍️',
    'Consumer Staples': '🛒', 'Communication Services': '📡', Industrials: '🏭', Energy: '🛢️',
    Utilities: '💡', 'Real Estate': '🏢', Materials: '⛏️',
  };
  const ETF_ICONS = {
    'Broad US market': '🇺🇸', 'International & Emerging': '🌍', Sectors: '🧩', Themes: '💡',
    'Dividend & Income': '💵', Bonds: '🏛️', 'Commodities & Gold': '🥇', Crypto: '🪙',
    'Real estate': '🏠', 'Leveraged & Inverse (risky)': '⚠️',
  };
  const LEVERAGED = 'Leveraged & Inverse (risky)';
  // Hand-picked ETFs that track roughly the same idea as a built-in theme.
  const RELATED_ETFS = {
    Gaming: ['ESPO', 'HERO'], Clothes: ['XRT', 'XLY'], Food: ['PBJ', 'XLP'],
    'Nuclear Energy': ['URA', 'NLR', 'URNM'], Travel: ['JETS', 'AWAY', 'PEJ'],
    'Movies & Streaming': ['XLC', 'PEJ', 'SOCL'], 'Sports & Fitness': ['BETZ', 'XLY'],
    'Electric Cars & Energy': ['DRIV', 'LIT', 'ICLN', 'TAN'], 'AI & Tech': ['AIQ', 'BOTZ', 'SMH', 'QQQ'],
    Winter: ['XLY'],
  };

  let DATA = null;           // summary.json
  let categories = {};       // effective theme -> tickers
  let icons = {};
  let charts = [];           // live chart instances to dispose on re-render
  let baseRoute = '#/';      // view shown under the stock modal
  let navigatedInApp = false;
  const sortState = {};      // table key -> {key, dir}
  const DEFAULT_FILTERS = { q: '', maxPe: '', minCap: '0', div: false };
  const DEFAULT_ETF_FILTERS = { q: '', maxEr: '', minAum: '0' };
  let filters = Object.assign({}, DEFAULT_FILTERS, store.get(K_FILTERS, {}));
  let etfFilters = Object.assign({}, DEFAULT_ETF_FILTERS, store.get(K_ETF_FILTERS, {}));
  let watch = (() => { const w = store.get(K_WATCH, []); return Array.isArray(w) ? w.filter((t) => typeof t === 'string') : []; })();

  const $app = document.getElementById('app');
  const $modal = document.getElementById('modalRoot');

  // ---------- Formatting ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const DASH = '<span class="muted">—</span>';
  const CUR_SYM = { USD: '$', ILS: '₪', EUR: '€', GBP: '£' };
  const curSym = (cur) => CUR_SYM[cur || 'USD'] || '';
  function fmtPrice(v, cur) {
    if (!isNum(v)) return DASH;
    const sym = curSym(cur);
    return sym + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (sym ? '' : ' ' + cur);
  }
  function fmtCap(v, cur) {
    if (!isNum(v)) return DASH;
    const sym = curSym(cur) || '';
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']];
    for (const [n, u] of units) if (v >= n) return sym + (v / n).toFixed(v / n >= 100 ? 0 : 1) + u + (sym ? '' : ' ' + cur);
    return sym + Math.round(v).toLocaleString('en-US') + (sym ? '' : ' ' + cur);
  }
  const signClass = (v) => (!isNum(v) ? 'flat' : v > 0.005 ? 'up' : v < -0.005 ? 'down' : 'flat');
  const signed = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%';
  function fmtPct(v, digits = 2) {
    if (!isNum(v)) return DASH;
    return `<span class="${signClass(v)}">${signed(v, digits)}</span>`;
  }
  const pill = (v, d = 2) => isNum(v) ? `<span class="pill ${signClass(v)}">${signed(v, d)}</span>` : DASH;
  const fmtNum = (v, d = 1) => isNum(v) ? v.toFixed(d) : DASH;
  const fmtDiv = (v) => isNum(v) && v > 0 ? v.toFixed(2) + '%' : DASH;
  const fmtEr = (v) => isNum(v) ? v.toFixed(2) + '%' : DASH;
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
  const isEtf = (s) => !!(s && s.type === 'etf');
  const iconFor = (name) => icons[name] || DEFAULT_ICONS[name] || '📈';
  const avg = (arr) => { const v = arr.filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const median = (arr) => { const v = arr.filter(isNum).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  /** Convert an amount in a stock's currency to dollars (for sorting/filtering mixed lists). */
  const toUsd = (v, cur) => {
    if (!isNum(v) || !cur || cur === 'USD') return v;
    const r = DATA.fx && DATA.fx[cur];
    return isNum(r) && r > 0 ? v / r : null;
  };
  const capUsd = (s) => s && (isNum(s.market_cap) ? toUsd(s.market_cap, s.currency) : s.aum);
  const ISRAEL_THEME = 'Israel';
  const IL_TABS = { tase: 'Tel Aviv (TASE)', us: 'Israeli stocks in the US' };
  const israelTickers = (tab) => Object.values(DATA.stocks).filter((s) => s.il && (!tab || s.il === tab));
  /** Explore's "Israel" option: the TA-35 plus the 20 largest Israeli companies listed in the US. */
  function israelExploreTickers() {
    const ta35 = israelTickers('tase').filter((s) => s.ta_index === 'TA-35').sort((a, b) => (capUsd(b) || 0) - (capUsd(a) || 0));
    const us = israelTickers('us').sort((a, b) => (capUsd(b) || 0) - (capUsd(a) || 0)).slice(0, 20);
    return [...us, ...ta35].map((s) => s.ticker);
  }
  const exploreTickers = (name) => (name === ISRAEL_THEME && !categories[ISRAEL_THEME] ? israelExploreTickers() : categories[name] || []);

  function loadCategories() {
    const saved = store.get(K_CATS, null);
    categories = saved && typeof saved === 'object' ? saved : JSON.parse(JSON.stringify(DATA.categories));
    icons = Object.assign({}, DEFAULT_ICONS, store.get(K_ICONS, {}));
  }
  const isCustomized = () => store.get(K_CATS, null) !== null;
  function saveCategories() { store.set(K_CATS, categories); store.set(K_ICONS, icons); indexCache.clear(); }

  // Lazy detail files and insights.
  const detailCache = new Map();
  function loadDetail(tk) {
    if (!detailCache.has(tk)) {
      detailCache.set(tk, fetch('data/stocks/' + encodeURIComponent(tk) + '.json', { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null));
    }
    return detailCache.get(tk);
  }
  let insightsPromise = null;
  let INSIGHTS = null;
  function loadInsights() {
    if (!insightsPromise) {
      insightsPromise = fetch('data/insights.json', { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((j) => { INSIGHTS = j && j.stocks ? j : { stocks: {} }; return INSIGHTS; });
    }
    return insightsPromise;
  }

  /** All tickers in summary.json grouped by something (S&P 500 sector, ETF group). Cached. */
  const groupCache = {};
  function sectorGroups() {
    if (groupCache.sectors) return groupCache.sectors;
    const g = {};
    Object.values(DATA.stocks).forEach((s) => { if (s.sp500 && s.sector) (g[s.sector] = g[s.sector] || []).push(s.ticker); });
    groupCache.sectors = Object.fromEntries(Object.keys(g).sort().map((k) => [k, g[k]]));
    return groupCache.sectors;
  }
  function etfGroups() {
    if (groupCache.etfs) return groupCache.etfs;
    const g = {};
    Object.entries(DATA.etf_groups || {}).forEach(([name, tks]) => { const have = tks.filter((t) => isEtf(stock(t))); if (have.length) g[name] = have; });
    groupCache.etfs = g;
    return g;
  }
  const allStocks = () => groupCache.stocks || (groupCache.stocks = Object.values(DATA.stocks).filter((s) => !isEtf(s) && (s.sp500 || s.themes)));
  const allEtfs = () => groupCache.etfList || (groupCache.etfList = Object.values(DATA.stocks).filter(isEtf));
  function sectorMedianPe(sector) {
    groupCache.pe = groupCache.pe || {};
    if (!(sector in groupCache.pe)) {
      groupCache.pe[sector] = median((sectorGroups()[sector] || []).map(stock).map((s) => s && s.pe).filter((v) => isNum(v) && v > 0 && v < 300));
    }
    return groupCache.pe[sector];
  }

  /** Equal-weight index (start 100). Uses the server's daily index for unedited file themes, otherwise
      builds one in the browser from the shared ~60-point sparklines (edited and new themes). */
  const indexCache = new Map();
  function themeIndex(tickers, name) {
    const key = tickers.join(',');
    if (indexCache.has(key)) return indexCache.get(key);
    const file = name && DATA.categories[name];
    const srv = name && DATA.themes[name] && DATA.themes[name].index_1y;
    if (file && srv && srv.length && file.join(',') === key) { indexCache.set(key, srv); return srv; }
    const dates = DATA.spark_dates || [];
    const series = tickers.map(stock).filter((s) => s && s.spark && s.spark.length === dates.length).map((s) => s.spark);
    if (!series.length || dates.length < 2) { indexCache.set(key, []); return []; }
    let level = 100; const out = [[dates[0], 100]];
    for (let i = 1; i < dates.length; i++) {
      const rets = series.map((v) => (isNum(v[i]) && isNum(v[i - 1]) && v[i - 1] ? v[i] / v[i - 1] - 1 : null)).filter(isNum);
      if (rets.length) level *= 1 + rets.reduce((a, b) => a + b, 0) / rets.length;
      out.push([dates[i], level]);
    }
    indexCache.set(key, out);
    return out;
  }
  function themeSummary(name) {
    const tks = categories[name] || [];
    const members = tks.map(stock).filter(Boolean);
    const idx = themeIndex(tks, name);
    return {
      count: tks.length, withData: members.length,
      avg1d: avg(members.map((s) => s.change_1d)),
      avg1y: avg(members.map((s) => s.return_1y)),
      index: idx,
      indexReturn: idx.length > 1 ? idx[idx.length - 1][1] - 100 : null,
    };
  }
  const themesOf = (tk) => Object.keys(categories).filter((n) => categories[n].includes(tk));
  /** US ticker whose dual listing is this Tel Aviv line, if any. */
  function dualOf(tk) {
    if (!groupCache.dualRev) {
      groupCache.dualRev = {};
      Object.values(DATA.stocks).forEach((s) => { if (s.dual) groupCache.dualRev[s.dual] = s.ticker; });
    }
    return groupCache.dualRev[tk] || null;
  }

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

  // ---------- Random stock ----------
  /** Pool for 🎲: respects the sector/category picked on the page under the modal. */
  function randomPool(currentTk) {
    const { view, query } = parse(baseRoute);
    if (view === 'etfs') {
      const g = query.get('cat');
      return (g && etfGroups()[g]) || allEtfs().map((s) => s.ticker);
    }
    if (view === 'israel') return israelFiltered(query).map((s) => s.ticker);
    const cur = stock(currentTk);
    if (view !== 'all' && isEtf(cur)) return allEtfs().map((s) => s.ticker);
    if (view !== 'all' && cur && cur.il) return israelTickers(cur.il).map((s) => s.ticker);
    const sector = view === 'all' ? query.get('sector') : null;
    if (sector && sectorGroups()[sector]) return sectorGroups()[sector];
    return Object.values(sectorGroups()).flat();
  }
  function goRandom() {
    const cur = parse(location.hash).view === 'stock' ? parse(location.hash).arg.toUpperCase() : null;
    const pool = randomPool(cur).filter((t) => t !== cur && stock(t));
    if (!pool.length) return;
    const tk = pick(pool);
    if (cur) location.replace('#/stock/' + encodeURIComponent(tk)); // swap the modal, Back still closes it
    else location.hash = '#/stock/' + encodeURIComponent(tk);
  }
  function randomLabel() {
    const { view, query } = parse(baseRoute);
    if (view === 'etfs') return query.get('cat') ? `Random ${query.get('cat')} ETF` : 'Random ETF';
    if (view === 'all' && query.get('sector')) return `Random ${query.get('sector')} stock`;
    if (view === 'israel') return 'Random Israeli stock';
    return 'Random S&P 500 stock';
  }
  document.getElementById('randomBtn').addEventListener('click', () => { if (DATA) goRandom(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-random]');
    if (b) { e.preventDefault(); goRandom(); }
  });

  // ---------- Leaderboard ----------
  const PERIODS = [
    { key: '1d', label: 'Today', long: 'today', field: 'change_1d', months: 0 },
    { key: '1m', label: '1 Month', long: 'over 1 month', field: 'return_1m', months: 1 },
    { key: 'ytd', label: 'YTD', long: 'year to date', field: 'return_ytd', months: null },
    { key: '1y', label: '1 Year', long: 'over 1 year', field: 'return_1y', months: 12 },
  ];
  /** SPY return for a period; falls back to its 1y history if the field is missing. */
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
  function leaderboard(field, groups) {
    return Object.keys(groups).map((name) => {
      const members = (groups[name] || []).map(stock).filter((s) => s && isNum(s[field]));
      const ranked = members.slice().sort((a, b) => b[field] - a[field]);
      return {
        name, count: (groups[name] || []).length, n: members.length,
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
  /** Table sparklines are drawn only when their row scrolls into view. */
  const sparkObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      fillSpark(en.target);
      sparkObserver.unobserve(en.target);
    });
  }, { rootMargin: '200px 0px' }) : null;
  function fillSpark(el) {
    const s = stock(el.dataset.spark);
    el.innerHTML = sparkline(s && s.spark, { w: el.clientWidth || 110, h: 30 });
    el.removeAttribute('data-spark');
  }
  function observeSparks(root) {
    root.querySelectorAll('[data-spark]').forEach((el) => (sparkObserver ? sparkObserver.observe(el) : fillSpark(el)));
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
  /** Heatmap tile background for a daily move: green/red, stronger with size (caps at ±2.5%). */
  function heat(v) {
    if (!isNum(v)) return 'var(--surface)';
    const k = Math.min(1, Math.abs(v) / 2.5);
    return `color-mix(in srgb, var(${v >= 0 ? '--up' : '--down'}) ${Math.round(10 + k * 42)}%, var(--surface))`;
  }

  // ---------- Insights (what it does / good / risk) ----------
  function shortDoes(text, limit = 200) {
    if (!text) return null;
    const first = text.match(/^.{40,}?[.!?](\s|$)/);
    if (first && first[0].length <= limit + 20) return first[0].trim();
    return text.length <= limit ? text : text.slice(0, limit).replace(/\s+\S*$/, '') + '…';
  }
  /** Automatic, data-based strength and risk: the most notable candidate of each. */
  function autoLines(s) {
    const good = [], bad = [];
    const etf = isEtf(s);
    const pos = isNum(s.low_52w) && s.high_52w > s.low_52w ? (s.price - s.low_52w) / (s.high_52w - s.low_52w) : null;
    const r1 = s.return_1y, ytd = s.return_ytd;
    if (isNum(r1) && r1 >= 20) good.push([r1 / 20, `Up ${r1.toFixed(0)}% over the past year`]);
    if (isNum(ytd) && ytd >= 15 && !(isNum(r1) && r1 >= 20)) good.push([ytd / 15, `Up ${ytd.toFixed(0)}% this year`]);
    if (isNum(s.dividend_yield) && s.dividend_yield >= 2) good.push([s.dividend_yield / 2, `${etf ? 'Yields' : 'Pays a'} ${s.dividend_yield.toFixed(1)}%${etf ? ' a year' : ' dividend'}`]);
    if (isNum(pos) && pos >= 0.9 && isNum(r1) && r1 > 0) good.push([1, 'Trading near its 52-week high']);
    if (isNum(s.change_1d) && s.change_1d >= 3) good.push([0.9, `Up ${s.change_1d.toFixed(1)}% today`]);
    if (isNum(r1) && r1 > 0) good.push([0.4, `Up ${r1.toFixed(0)}% over the past year`]);
    if (isNum(r1) && r1 <= -15) bad.push([Math.abs(r1) / 15, `Down ${Math.abs(r1).toFixed(0)}% over the past year`]);
    if (isNum(ytd) && ytd <= -15 && !(isNum(r1) && r1 <= -15)) bad.push([Math.abs(ytd) / 15, `Down ${Math.abs(ytd).toFixed(0)}% this year`]);
    if (isNum(pos) && pos <= 0.15) bad.push([1.2, 'Trading near its 52-week low']);
    if (isNum(r1) && r1 >= 30) bad.push([0.5 + r1 / 200, `Up ${r1.toFixed(0)}% in a year: a lot of good news may already be priced in`]);
    if (isNum(s.change_1d) && s.change_1d <= -3) bad.push([0.9, `Down ${Math.abs(s.change_1d).toFixed(1)}% today`]);
    if (etf) {
      if (isNum(s.expense_ratio) && s.expense_ratio <= 0.1) good.push([1.6, `Very low fees (${s.expense_ratio.toFixed(2)}% a year)`]);
      if (isNum(s.aum) && s.aum >= 1e10) good.push([1.1, `Large and liquid (${fmtCap(s.aum)} in assets)`]);
      if (isNum(s.expense_ratio) && s.expense_ratio >= 0.5) bad.push([0.6 + s.expense_ratio / 0.5, `High expense ratio (${s.expense_ratio.toFixed(2)}%)`]);
      if (s.etf_group === LEVERAGED) bad.push([5, 'Leveraged or inverse: daily resets make losses compound fast']);
      if (isNum(s.aum) && s.aum < 2e8) bad.push([1, `Small fund (${fmtCap(s.aum)} in assets)`]);
    } else {
      const sp = s.sp500 && s.sector ? sectorMedianPe(s.sector) : null; // S&P medians only make sense for S&P stocks
      if (isNum(s.pe) && s.pe > 0 && isNum(sp) && s.pe < 0.75 * sp) good.push([1 + sp / s.pe / 3, `P/E of ${s.pe.toFixed(0)}, cheaper than its sector (median ${sp.toFixed(0)})`]);
      const cu = capUsd(s);
      if (isNum(cu) && cu >= 2e11) good.push([1.05, `Giant company (${fmtCap(s.market_cap, s.currency)} market value)`]);
      else if (s.il && isNum(cu) && cu >= 1e10) good.push([0.8, `One of Israel’s largest companies (${fmtCap(s.market_cap, s.currency)})`]);
      if (!isNum(s.pe)) bad.push([1.5, 'Not profitable (no P/E)']);
      else if (s.pe > 60) bad.push([s.pe / 50, `Pricey: P/E of ${s.pe.toFixed(0)}`]);
      else if (isNum(sp) && s.pe > 1.4 * sp) bad.push([0.8 + s.pe / sp / 4, `P/E of ${s.pe.toFixed(0)}, above its sector (median ${sp.toFixed(0)})`]);
      if (!(s.dividend_yield > 0)) bad.push([0.3, 'Pays no dividend']);
    }
    good.sort((a, b) => b[0] - a[0]); bad.sort((a, b) => b[0] - a[0]);
    return {
      good: good.length ? good[0][1] : 'Part of a widely followed market list',
      bad: bad.length ? bad[0][1] : 'Prices can fall: past returns don’t predict future ones',
    };
  }
  /** {does, good, bad, autoDoes, autoGood, autoBad}; detail is optional (only needed for the fallback "does"). */
  function insightFor(tk, s, detail) {
    const i = INSIGHTS && INSIGHTS.stocks[tk];
    const auto = s ? autoLines(s) : { good: null, bad: null };
    let does = i && i.does, autoDoes = false;
    if (!does) {
      autoDoes = true;
      does = shortDoes(detail && detail.summary);
      if (!does && isEtf(s)) does = [s.category, s.etf_group].filter(Boolean).join(' · ') + ' ETF';
    }
    return {
      does, autoDoes,
      good: (i && i.good) || auto.good, autoGood: !(i && i.good),
      bad: (i && i.bad) || auto.bad, autoBad: !(i && i.bad),
    };
  }
  const AUTO_TAG = '<span class="auto-tag" title="Generated automatically from the numbers">auto</span>';
  function insightHtml(x, opts = {}) {
    const does = x.does ? `${esc(x.does)}${x.autoDoes ? ' ' + AUTO_TAG : ''}` : `<span class="muted">${opts.loading ? 'Loading…' : 'No description available.'}</span>`;
    return `<div class="insight${opts.compact ? ' compact' : ''}">
      <div class="ins-does"${opts.tk ? ` data-does="${esc(opts.tk)}"` : ''}>${opts.compact ? '' : '<span class="ins-k">What it does</span>'}${does}</div>
      ${x.good ? `<div class="ins-line good"><span class="ins-ico" aria-hidden="true">👍</span><span><b>Good:</b> ${esc(x.good)}${x.autoGood ? ' ' + AUTO_TAG : ''}</span></div>` : ''}
      ${x.bad ? `<div class="ins-line bad"><span class="ins-ico" aria-hidden="true">👎</span><span><b>Risk:</b> ${esc(x.bad)}${x.autoBad ? ' ' + AUTO_TAG : ''}</span></div>` : ''}
    </div>`;
  }
  const disclaimerHtml = () => `<p class="ins-disclaimer">${esc((INSIGHTS && INSIGHTS.disclaimer) || 'Summaries may be incomplete or outdated. Not financial advice.')} Lines tagged ${AUTO_TAG} are generated automatically from the price and fundamentals data.</p>`;

  // ---------- Views ----------
  function setNav(active) {
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === active));
  }

  function themeChipsHtml(selected, hrefFor, withIsrael) {
    const names = Object.keys(categories);
    if (withIsrael && !categories[ISRAEL_THEME] && israelTickers().length) names.push(ISRAEL_THEME);
    return names.map((n) => `<a class="pick-chip${n === selected ? ' on' : ''}" href="${esc(hrefFor(n))}" data-pick="${esc(n)}"${n === selected ? ' aria-current="true"' : ''}><span aria-hidden="true">${esc(n === ISRAEL_THEME && !categories[n] ? '🇮🇱' : iconFor(n))}</span>${esc(n)}</a>`).join('');
  }

  /** Card per stock with what it does / good / risk. Fills fallback descriptions from detail files lazily. */
  function exploreCardsHtml(name) {
    const tks = exploreTickers(name);
    if (!tks.length) return '<div class="empty" style="padding:28px 0">This theme has no stocks yet. Add some in <a href="#/edit" style="text-decoration:underline">My themes</a>.</div>';
    return `<div class="ex-grid">${tks.map((tk) => {
      const s = stock(tk);
      if (!s) {
        return `<div class="ex-card nodata" data-href="#/stock/${encodeURIComponent(tk)}"><div class="ex-head"><div class="cell-tk"><b>${esc(tk)}</b><span>${failed(tk) ? 'Fetch failed at last refresh' : 'No data yet'}</span></div>${starBtn(tk)}</div><p class="muted" style="margin:0;font-size:13px">Fetched on the next data refresh.</p></div>`;
      }
      const x = insightFor(tk, s, null);
      return `<div class="ex-card" data-href="#/stock/${encodeURIComponent(tk)}" tabindex="0" role="link" aria-label="${esc(s.name)} details">
        <div class="ex-head"><div class="cell-tk"><b>${esc(tk)}</b><span title="${esc(s.name)}">${esc(s.name)}</span>${s.name_he ? `<span class="he" dir="rtl" lang="he">${esc(s.name_he)}</span>` : ''}</div>${starBtn(tk)}</div>
        <div class="ex-quote"><span class="num ex-px">${fmtPrice(s.price, s.currency)}</span>${pill(s.change_1d)}<span class="ex-1y">1Y ${fmtPct(s.return_1y, 1)}</span></div>
        <div class="ex-spark">${sparkline(s.spark, { w: 300, h: 40 })}</div>
        ${insightHtml(x, { compact: true, tk, loading: !x.does })}
      </div>`;
    }).join('')}</div>`;
  }
  function bindExploreCards(root) {
    root.querySelectorAll('.ex-card[data-href]').forEach((c) => {
      const go = (e) => { if (e.target.closest('a, button')) return; location.hash = c.dataset.href; };
      c.addEventListener('click', go);
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(e); });
    });
    root.querySelectorAll('[data-does]').forEach((el) => {
      const tk = el.dataset.does;
      if (INSIGHTS && INSIGHTS.stocks[tk] && INSIGHTS.stocks[tk].does) return;
      loadDetail(tk).then((d) => {
        const x = insightFor(tk, stock(tk), d);
        el.innerHTML = x.does ? `${esc(x.does)} ${AUTO_TAG}` : '<span class="muted">No description available.</span>';
      });
    });
  }

  function sectorTilesHtml() {
    const groups = sectorGroups();
    return Object.keys(groups).map((sec) => {
      const v = avg(groups[sec].map((t) => stock(t).change_1d));
      return `<a class="sec-tile" href="#/all?sector=${encodeURIComponent(sec)}" style="background:${heat(v)}"><span class="sec-name"><span aria-hidden="true">${SECTOR_ICONS[sec] || '📊'}</span> ${esc(sec)}</span><span class="sec-val num">${isNum(v) ? signed(v, 2) : '—'}</span><span class="sec-n">${groups[sec].length} stocks</span></a>`;
    }).join('');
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
    const top3 = leaderboard('return_ytd', categories).filter((r) => isNum(r.value)).slice(0, 3);
    const nStocks = allStocks().length, nEtfs = allEtfs().length;

    $app.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Themes</h1>
          <p>${names.length} themes · ${all.length} theme tickers · ${nStocks} stocks and ${nEtfs} ETFs in total${isCustomized() ? ' · <span class="muted">using your edited themes</span>' : ''}</p>
        </div>
        <button class="btn" type="button" data-random>🎲 Random stock</button>
      </div>
      <section class="panel picker" aria-label="Explore a theme">
        <div class="picker-head"><h3>🔎 Explore a theme <span class="muted">· what each company does, one strength, one risk</span></h3><a class="muted" href="#/explore" id="pickFull">Open full page →</a></div>
        <div class="pick-chips" id="homePick">${themeChipsHtml(null, (n) => '#/explore?theme=' + encodeURIComponent(n), true)}</div>
        <div id="homeExplore"></div>
      </section>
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
      <div class="section-title" style="margin-top:28px"><h2>S&amp;P 500 sectors today</h2><a class="muted" href="#/all">All stocks →</a></div>
      <div class="sec-grid">${sectorTilesHtml()}</div>
      ${sorted.length ? `<div class="movers">
        <div class="panel"><h3>Top gainers today</h3>${sorted.slice(0, 5).map(moverRow).join('')}</div>
        <div class="panel"><h3>Top decliners today</h3>${sorted.slice(-5).reverse().map(moverRow).join('')}</div>
      </div>` : ''}`;

    // Inline explore on the home page: picking a chip shows the cards right here.
    const pickEl = document.getElementById('homePick');
    const out = document.getElementById('homeExplore');
    let open = null;
    pickEl.addEventListener('click', (e) => {
      const a = e.target.closest('[data-pick]');
      if (!a) return;
      e.preventDefault();
      open = open === a.dataset.pick ? null : a.dataset.pick;
      pickEl.querySelectorAll('[data-pick]').forEach((c) => { const on = c.dataset.pick === open; c.classList.toggle('on', on); if (on) c.setAttribute('aria-current', 'true'); else c.removeAttribute('aria-current'); });
      document.getElementById('pickFull').setAttribute('href', open ? '#/explore?theme=' + encodeURIComponent(open) : '#/explore');
      if (!open) { out.innerHTML = ''; return; }
      out.innerHTML = '<div class="loading" style="padding:24px 0">Loading…</div>';
      const name = open;
      loadInsights().then(() => {
        if (open !== name) return;
        const il = name === ISRAEL_THEME && !categories[name];
        out.innerHTML = `<div class="ex-bar"><b>${il ? '🇮🇱' : esc(iconFor(name))} ${esc(name)}${il ? ' <span class="muted" style="font-weight:500;font-size:12.5px">· top US-listed + TA-35</span>' : ''}</b><a class="muted" href="${il ? '#/israel' : '#/theme/' + encodeURIComponent(name)}">${il ? 'Israel page' : 'Theme page'} →</a></div>${exploreCardsHtml(name)}${disclaimerHtml()}`;
        bindExploreCards(out);
      });
    });
  }

  function viewExplore(query) {
    setNav('home');
    const names = Object.keys(categories);
    const ok = (n) => n && (categories[n] || (n === ISRAEL_THEME && israelTickers().length));
    let name = query.get('theme');
    if (!ok(name)) name = store.get(K_EXPLORE, null);
    if (!ok(name)) name = names[0];
    const il = name === ISRAEL_THEME && !categories[name];
    if (name) store.set(K_EXPLORE, name);
    $app.innerHTML = `
      <div class="crumbs"><a href="#/">Themes</a> / Explore</div>
      <div class="page-head">
        <div><h1>Explore a theme</h1><p>Pick a theme: each company in one line, with one strength and one risk.</p></div>
        <button class="btn" type="button" data-random>🎲 Random stock</button>
      </div>
      <section class="panel picker"><div class="pick-chips">${themeChipsHtml(name, (n) => '#/explore?theme=' + encodeURIComponent(n), true)}<a class="pick-chip add" href="#/edit">＋ New theme</a></div></section>
      ${name ? `<div class="ex-bar big"><h2>${il ? '🇮🇱' : esc(iconFor(name))} ${esc(name)}</h2><a class="btn ghost sm" href="${il ? '#/israel' : '#/theme/' + encodeURIComponent(name)}">${il ? 'Israel page' : 'Theme page'} →</a></div>${il ? '<p class="muted" style="margin:-6px 0 14px;font-size:13px">The 20 largest Israeli companies listed in the US, then the TA-35 in Tel Aviv (prices in ₪).</p>' : ''}<div id="exOut"><div class="loading" style="padding:24px 0">Loading…</div></div>` : '<div class="empty">No themes yet.</div>'}`;
    if (!name) return;
    loadInsights().then(() => {
      const out = document.getElementById('exOut');
      if (!out || parse(baseRoute).view !== 'explore') return;
      out.innerHTML = exploreCardsHtml(name) + disclaimerHtml();
      bindExploreCards(out);
    });
  }

  const COLS = [
    { key: 'ticker', label: 'Ticker', l: true, get: (s, tk) => tk },
    { key: 'themes', label: 'Themes', l: true, nosort: true },
    { key: 'sector', label: 'Sector', l: true, get: (s) => s && s.sector },
    { key: 'price', label: 'Price', get: (s) => s && toUsd(s.price, s.currency) },
    { key: 'change_1d', label: '1D', get: (s) => s && s.change_1d },
    { key: 'return_1m', label: '1M', get: (s) => s && s.return_1m },
    { key: 'return_ytd', label: 'YTD', get: (s) => s && s.return_ytd },
    { key: 'return_1y', label: '1Y', get: (s) => s && s.return_1y },
    { key: 'market_cap', label: 'Mkt cap', get: (s) => capUsd(s) },
    { key: 'aum', label: 'AUM', get: (s) => s && s.aum },
    { key: 'expense_ratio', label: 'Expense', get: (s) => s && s.expense_ratio },
    { key: 'pe', label: 'P/E', get: (s) => s && s.pe },
    { key: 'dividend_yield', label: 'Div yield', get: (s) => s && s.dividend_yield },
    { key: 'yield', label: 'Yield', get: (s) => s && s.dividend_yield },
    { key: 'range', label: '52W range', get: (s) => s && isNum(s.low_52w) && s.high_52w > s.low_52w ? (s.price - s.low_52w) / (s.high_52w - s.low_52w) : null },
    { key: 'spark', label: '1Y trend', nosort: true },
  ];
  const cols = (...keys) => keys.map((k) => COLS.find((c) => c.key === k));
  const STOCK_KEYS = ['ticker', 'price', 'change_1d', 'return_1m', 'return_1y', 'market_cap', 'pe', 'dividend_yield', 'range', 'spark'];
  const colsFor = (withThemes) => cols(...(withThemes ? ['ticker', 'themes', ...STOCK_KEYS.slice(1)] : STOCK_KEYS));
  const ETF_COLS = cols('ticker', 'price', 'change_1d', 'return_1m', 'return_ytd', 'return_1y', 'aum', 'expense_ratio', 'yield', 'range', 'spark');

  function cellHtml(key, tk, s) {
    switch (key) {
      case 'ticker': {
        const dual = s && s.dual && stock(s.dual) ? `<a class="dual-link" href="#/stock/${encodeURIComponent(s.dual)}" title="Same company on the Tel Aviv Stock Exchange (${esc(s.dual)})">also on TASE</a>` : '';
        return `<td><div class="tk-cell">${starBtn(tk)}<div class="cell-tk"><b>${esc(tk)}${isEtf(s) ? ' <span class="etf-tag">ETF</span>' : ''}${dual}</b><span title="${esc(s ? s.name : '')}">${s ? esc(s.name) : '—'}</span>${s && s.name_he ? `<span class="he" dir="rtl" lang="he">${esc(s.name_he)}</span>` : ''}</div></div></td>`;
      }
      case 'themes': {
        const ts = themesOf(tk);
        return `<td class="l themes-cell"><div class="row-chips">${ts.length ? ts.map((n) => `<a class="chip sm" href="#/theme/${encodeURIComponent(n)}">${esc(iconFor(n))} ${esc(n)}</a>`).join('') : `<span class="muted" style="font-size:12px">${isEtf(s) ? esc(s.etf_group || 'ETF') : s && s.il ? '🇮🇱 ' + esc(IL_TABS[s.il]) : esc((s && s.sector) || 'Not in a theme')}</span>`}</div></td>`;
      }
      case 'sector': return `<td class="l sector-cell" title="${esc(s.industry || '')}">${esc(s.sector || '—')}</td>`;
      case 'price': return `<td>${fmtPrice(s.price, s.currency)}</td>`;
      case 'change_1d': return `<td>${fmtPct(s.change_1d)}</td>`;
      case 'return_1m': return `<td>${fmtPct(s.return_1m, 1)}</td>`;
      case 'return_ytd': return `<td>${fmtPct(s.return_ytd, 1)}</td>`;
      case 'return_1y': return `<td>${fmtPct(s.return_1y, 1)}</td>`;
      case 'market_cap': return `<td${!isNum(s.market_cap) && isNum(s.aum) ? ' title="ETF: total assets"' : ''}>${isNum(s.market_cap) ? fmtCap(s.market_cap, s.currency) : fmtCap(s.aum)}</td>`;
      case 'aum': return `<td>${fmtCap(s.aum)}</td>`;
      case 'expense_ratio': return `<td>${fmtEr(s.expense_ratio)}</td>`;
      case 'pe': return `<td>${fmtNum(s.pe)}</td>`;
      case 'dividend_yield': case 'yield': return `<td>${fmtDiv(s.dividend_yield)}</td>`;
      case 'range': {
        if (!(isNum(s.low_52w) && isNum(s.high_52w))) return `<td>${DASH}</td>`;
        const pos = s.high_52w > s.low_52w ? Math.min(100, Math.max(0, ((s.price - s.low_52w) / (s.high_52w - s.low_52w)) * 100)) : 50;
        const cs = s.currency && s.currency !== 'USD' ? curSym(s.currency) : '';
        return `<td><span class="range" title="52-week low ${cs}${s.low_52w.toFixed(2)} · high ${cs}${s.high_52w.toFixed(2)}"><span class="range-bar"><span class="range-dot" style="left:${pos.toFixed(1)}%"></span></span><span class="range-lbl"><span>${cs}${s.low_52w.toFixed(2)}</span><span>${cs}${s.high_52w.toFixed(2)}</span></span></span></td>`;
      }
      case 'spark': return `<td class="spark-cell"><span class="spark-slot" data-spark="${esc(tk)}"></span></td>`;
      default: return '<td></td>';
    }
  }

  /** Shared sortable stock table. Returns {html, mount(getList)}; getList returns [{tk, s}] already filtered.
      With pageSize, rows are rendered in pages (more load as you scroll, or via the button). */
  function stockTable(id, tcols, sortKey, { pageSize = 0, defaultSort = 'market_cap' } = {}) {
    if (!sortState[sortKey]) sortState[sortKey] = { key: defaultSort, dir: -1 };
    const withThemes = tcols.some((c) => c.key === 'themes');
    const html = `<div class="table-wrap"><table class="stocks${withThemes ? ' with-themes' : ''}${tcols.length > 11 ? ' compact' : ''}" id="${id}"><thead><tr>
        ${tcols.map((c) => `<th class="${c.l ? 'l ' : ''}${c.nosort ? '' : 'sortable'}" data-key="${c.key}" ${c.nosort ? '' : 'tabindex="0" role="button"'}>${c.label} <span class="arrow"></span></th>`).join('')}
      </tr></thead><tbody></tbody></table></div>${pageSize ? `<div class="table-more" id="${id}More"></div>` : ''}`;
    function mount(getList, emptyHtml) {
      const table = document.getElementById(id);
      const rowsEl = table.querySelector('tbody');
      const moreEl = pageSize ? document.getElementById(id + 'More') : null;
      let list = [], shown = 0, io = null;
      const lead = withThemes ? 2 : 1;
      const rowHtml = ({ tk, s }) => {
        if (!s) return `<tr class="nodata" data-tk="${esc(tk)}">${tcols.slice(0, lead).map((c) => cellHtml(c.key, tk, null)).join('')}<td colspan="${tcols.length - lead - 1}" class="l">${failed(tk) ? '<span class="badge">Fetch failed</span> <span style="font-size:12.5px">Yahoo returned no usable data at the last refresh (delisted or renamed?)</span>' : '<span class="badge">No data yet</span> <span style="font-size:12.5px">Fetched on next data refresh</span>'}</td><td></td></tr>`;
        return `<tr data-tk="${esc(tk)}">${tcols.map((c) => cellHtml(c.key, tk, s)).join('')}</tr>`;
      };
      const drawMore = () => {
        if (!moreEl) return;
        if (io) { io.disconnect(); io = null; }
        const left = list.length - shown;
        moreEl.innerHTML = left > 0 ? `<button class="btn ghost" type="button">Show ${Math.min(left, pageSize)} more <span class="muted">· ${left} left</span></button>` : (list.length > pageSize ? `<span class="muted">All ${list.length} shown</span>` : '');
        if (left > 0 && 'IntersectionObserver' in window) {
          io = new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting)) more(); }, { rootMargin: '300px 0px' });
          io.observe(moreEl);
        }
      };
      const more = () => {
        const next = list.slice(shown, shown + pageSize);
        if (!next.length) return;
        shown += next.length;
        const tmp = document.createElement('tbody');
        tmp.innerHTML = next.map(rowHtml).join('');
        observeSparks(tmp);
        rowsEl.append(...tmp.children);
        drawMore();
      };
      if (moreEl) moreEl.addEventListener('click', (e) => { if (e.target.closest('button')) more(); });
      const render = () => {
        const st = sortState[sortKey];
        const col = tcols.find((c) => c.key === st.key) || tcols[0];
        list = getList().slice().sort((a, b) => {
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
        shown = pageSize ? Math.min(pageSize, list.length) : list.length;
        rowsEl.innerHTML = list.length ? list.slice(0, shown).map(rowHtml).join('') : `<tr><td colspan="${tcols.length}" class="l" style="position:static">${emptyHtml || '<div class="empty" style="padding:28px 0">No stocks match these filters.</div>'}</td></tr>`;
        observeSparks(rowsEl);
        drawMore();
        return list.length;
      };
      table.querySelectorAll('th.sortable').forEach((th) => {
        const act = () => {
          const st = sortState[sortKey];
          if (st.key === th.dataset.key) st.dir = -st.dir;
          else { st.key = th.dataset.key; st.dir = ['ticker', 'sector', 'expense_ratio', 'pe'].includes(th.dataset.key) ? 1 : -1; }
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

  // Stock filters (search, max P/E, min cap, pays dividend), shared by theme pages and All stocks.
  const SEARCH_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="muted"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  function stockFilterBar(extra = '') {
    return `<div class="filters">
        <div class="field search">${SEARCH_ICON}<input id="fQ" type="search" placeholder="Search ticker, name, industry" value="${esc(filters.q)}" aria-label="Search"></div>
        <div class="field"><label for="fPe">Max P/E</label><input id="fPe" type="number" min="0" step="1" placeholder="any" value="${esc(filters.maxPe)}"></div>
        <div class="field"><label for="fCap">Min cap</label><select id="fCap">
          ${[['0', 'Any'], ['1e9', '$1B'], ['1e10', '$10B'], ['5e10', '$50B'], ['1e11', '$100B'], ['5e11', '$500B']].map(([v, l]) => `<option value="${v}"${filters.minCap === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select></div>
        <label class="toggle"><input id="fDiv" type="checkbox"${filters.div ? ' checked' : ''}><span class="knob"></span>Pays dividend</label>
        ${extra}
        <button class="btn ghost sm" id="fReset" type="button">Reset</button>
        <span class="result-count" id="fCount"></span>
      </div>`;
  }
  function passStockFilters(tk, s) {
    const q = filters.q.trim().toLowerCase();
    const maxPe = parseFloat(filters.maxPe);
    const minCap = parseFloat(filters.minCap) || 0;
    if (q && !(tk.toLowerCase().includes(q) || (s && [s.name, s.industry, s.sector].some((x) => x && x.toLowerCase().includes(q))))) return false;
    if (!s) return !(isNum(maxPe) || minCap > 0 || filters.div); // keep "no data yet" rows unless a numeric filter is active
    if (isNum(maxPe) && !(isNum(s.pe) && s.pe <= maxPe)) return false;
    if (minCap > 0 && !(isNum(capUsd(s)) && capUsd(s) >= minCap)) return false;
    if (filters.div && !(s.dividend_yield > 0)) return false;
    return true;
  }
  function bindStockFilters(rerender, onReset) {
    const saveF = () => { store.set(K_FILTERS, filters); rerender(); };
    document.getElementById('fQ').addEventListener('input', (e) => { filters.q = e.target.value; saveF(); });
    document.getElementById('fPe').addEventListener('input', (e) => { filters.maxPe = e.target.value; saveF(); });
    document.getElementById('fCap').addEventListener('change', (e) => { filters.minCap = e.target.value; saveF(); });
    document.getElementById('fDiv').addEventListener('change', (e) => { filters.div = e.target.checked; saveF(); });
    document.getElementById('fReset').addEventListener('click', () => { filters = Object.assign({}, DEFAULT_FILTERS); store.del(K_FILTERS); onReset(); });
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
    const related = (RELATED_ETFS[name] || []).map(stock).filter(Boolean);

    $app.innerHTML = `
      <div class="crumbs"><a href="#/">Themes</a> / ${esc(name)}</div>
      <div class="page-head">
        <div class="title-row"><span class="emoji-badge">${esc(iconFor(name))}</span><div><h1>${esc(name)}</h1><p>${t.count} stocks · equal-weight theme index vs S&amp;P 500</p></div></div>
        <div class="toolbar"><a class="btn ghost" href="#/explore?theme=${encodeURIComponent(name)}">🔎 Explore</a><a class="btn ghost" href="#/edit">Edit theme</a></div>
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
      ${related.length ? `<div class="related"><span class="related-k">Related ETFs</span>${related.map((s) => `<a class="chip" href="#/stock/${encodeURIComponent(s.ticker)}" title="${esc(s.name)}"><b style="font-family:var(--mono);font-weight:500">${esc(s.ticker)}</b> ${pill(s.return_1y, 1)}</a>`).join('')}</div>` : ''}
      ${stockFilterBar()}
      ${table.html}
      ${t.count > t.withData ? `<p class="muted" style="font-size:12.5px;margin-top:10px">Tickers marked “no data yet” are fetched on the next data refresh (<code>python3 scripts/fetch_data.py</code>).</p>` : ''}`;

    renderCompareChart(document.getElementById('cmpChart'), t.index, spy && spy.history_1y);
    const render = table.mount(() => categories[name].map((tk) => ({ tk, s: stock(tk) })).filter(({ tk, s }) => passStockFilters(tk, s)));
    const renderRows = () => { const n = render(); document.getElementById('fCount').textContent = `${n} of ${categories[name].length}`; };
    renderRows();
    bindStockFilters(renderRows, () => viewTheme(name));
  }

  /** Replace the URL's query on a list page without a hashchange (keeps scroll and history clean). */
  function setQuery(view, params) {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    const hash = `#/${view}${q.toString() ? '?' + q.toString() : ''}`;
    history.replaceState(null, '', hash);
    baseRoute = hash; renderedBase = hash;
    return hash;
  }

  // ---------- All stocks (S&P 500 + theme stocks) ----------
  function viewAll(query) {
    setNav('all');
    const groups = sectorGroups();
    let sector = query.get('sector');
    if (sector && !groups[sector]) sector = null;
    let spOnly = !!store.get(K_ALLSP, false);
    const universe = () => allStocks().filter((s) => !spOnly || s.sp500);
    const table = stockTable('allTable', cols('ticker', ...(sector ? [] : ['sector']), 'price', 'change_1d', 'return_1m', 'return_ytd', 'return_1y', 'market_cap', 'pe', 'dividend_yield', 'range', 'spark'), '__all', { pageSize: 50 });

    const base = universe();
    const counts = {};
    base.forEach((s) => { if (s.sector) counts[s.sector] = (counts[s.sector] || 0) + 1; });
    const inSector = sector ? base.filter((s) => s.sector === sector) : base;
    const a1d = avg(inSector.map((s) => s.change_1d)), a1y = avg(inSector.map((s) => s.return_1y)), aytd = avg(inSector.map((s) => s.return_ytd));
    const up = inSector.filter((s) => s.change_1d > 0).length, down = inSector.filter((s) => s.change_1d < 0).length;
    const sectors = Object.keys(counts).sort();
    const spy = DATA.benchmark;

    $app.innerHTML = `
      <div class="page-head">
        <div><h1>${sector ? `${SECTOR_ICONS[sector] || ''} ${esc(sector)}` : 'All stocks'}</h1><p>${spOnly ? 'S&amp;P 500 companies' : 'S&amp;P 500 companies plus every theme stock'}, grouped by GICS sector · ${inSector.length} stocks</p></div>
        <button class="btn primary" type="button" data-random title="${esc(randomLabel())}">🎲 ${sector ? 'Random from ' + esc(sector) : 'Random S&amp;P 500 stock'}</button>
      </div>
      <div class="sector-chips" role="tablist" aria-label="Sector">
        <button type="button" role="tab" class="pick-chip${!sector ? ' on' : ''}" data-sector="" aria-selected="${!sector}">All <span class="cnt">${base.length}</span></button>
        ${sectors.map((sec) => `<button type="button" role="tab" class="pick-chip${sec === sector ? ' on' : ''}" data-sector="${esc(sec)}" aria-selected="${sec === sector}"><span aria-hidden="true">${SECTOR_ICONS[sec] || ''}</span>${esc(sec)} <span class="cnt">${counts[sec]}</span></button>`).join('')}
      </div>
      <div class="strip">
        <div class="stat"><div class="label">${sector ? 'Sector' : 'All'} today (avg)</div><div class="value num">${fmtPct(a1d)}</div><div class="sub">SPY ${spy ? fmtPct(spy.change_1d) : '—'}</div></div>
        <div class="stat"><div class="label">${sector ? 'Sector' : 'All'} 1 year (avg)</div><div class="value num">${fmtPct(a1y, 1)}</div><div class="sub">SPY ${spy ? fmtPct(spy.return_1y, 1) : '—'}</div></div>
        <div class="stat"><div class="label">YTD (avg)</div><div class="value num">${fmtPct(aytd, 1)}</div><div class="sub">SPY ${spy ? fmtPct(spy.return_ytd, 1) : '—'}</div></div>
        <div class="stat"><div class="label">Up / down today</div><div class="value"><span class="up">${up}</span> <span class="muted">/</span> <span class="down">${down}</span></div><div class="sub">of ${inSector.length}</div></div>
      </div>
      ${stockFilterBar(`<label class="toggle"><input id="fSp" type="checkbox"${spOnly ? ' checked' : ''}><span class="knob"></span>S&amp;P 500 only</label>`)}
      ${table.html}`;

    const render = table.mount(() => inSector.map((s) => ({ tk: s.ticker, s })).filter(({ tk, s }) => passStockFilters(tk, s)));
    const renderRows = () => { const n = render(); document.getElementById('fCount').textContent = `${n} of ${inSector.length}`; };
    renderRows();
    bindStockFilters(renderRows, () => viewAll(parse(baseRoute).query));
    document.getElementById('fSp').addEventListener('change', (e) => { spOnly = e.target.checked; store.set(K_ALLSP, spOnly); viewAll(parse(baseRoute).query); });
    document.querySelectorAll('[data-sector]').forEach((b) => b.addEventListener('click', () => {
      const hash = setQuery('all', { sector: b.dataset.sector });
      document.title = (b.dataset.sector || 'All stocks') + ' · Stock Themes';
      viewAll(parse(hash).query);
    }));
  }

  // ---------- ETFs ----------
  function viewEtfs(query) {
    setNav('etfs');
    const groups = etfGroups();
    let cat = query.get('cat');
    if (cat && !groups[cat]) cat = null;
    const list = cat ? groups[cat].map(stock) : allEtfs();
    const table = stockTable('etfTable', ETF_COLS, '__etfs', { pageSize: 50, defaultSort: 'aum' });
    const up = list.filter((s) => s.change_1d > 0).length, down = list.filter((s) => s.change_1d < 0).length;
    const total = allEtfs().length;
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>${cat ? `${ETF_ICONS[cat] || ''} ${esc(cat)}` : 'ETFs'}</h1><p>${total} popular US-listed ETFs in ${Object.keys(groups).length} groups${cat ? ` · ${list.length} in this group` : ''}</p></div>
        <button class="btn primary" type="button" data-random>🎲 ${cat ? 'Random from this group' : 'Random ETF'}</button>
      </div>
      <div class="sector-chips" role="tablist" aria-label="ETF category">
        <button type="button" role="tab" class="pick-chip${!cat ? ' on' : ''}" data-cat="" aria-selected="${!cat}">All <span class="cnt">${total}</span></button>
        ${Object.keys(groups).map((g) => `<button type="button" role="tab" class="pick-chip${g === cat ? ' on' : ''}${g === LEVERAGED ? ' risky' : ''}" data-cat="${esc(g)}" aria-selected="${g === cat}"><span aria-hidden="true">${ETF_ICONS[g] || ''}</span>${esc(g)} <span class="cnt">${groups[g].length}</span></button>`).join('')}
      </div>
      ${cat === LEVERAGED ? '<div class="notice"><span>⚠️</span><span><b>Risky.</b> Leveraged and inverse ETFs reset daily, so over weeks or months their returns can differ a lot from 2× or 3× (or −1×) the index, and losses can compound fast. They’re built for short-term trading.</span></div>' : ''}
      <div class="strip">
        <div class="stat"><div class="label">Today (avg)</div><div class="value num">${fmtPct(avg(list.map((s) => s.change_1d)))}</div><div class="sub">SPY ${DATA.benchmark ? fmtPct(DATA.benchmark.change_1d) : '—'}</div></div>
        <div class="stat"><div class="label">1 year (avg)</div><div class="value num">${fmtPct(avg(list.map((s) => s.return_1y)), 1)}</div><div class="sub">SPY ${DATA.benchmark ? fmtPct(DATA.benchmark.return_1y, 1) : '—'}</div></div>
        <div class="stat"><div class="label">Median expense</div><div class="value num">${fmtEr(median(list.map((s) => s.expense_ratio)))}</div><div class="sub">per year</div></div>
        <div class="stat"><div class="label">Up / down today</div><div class="value"><span class="up">${up}</span> <span class="muted">/</span> <span class="down">${down}</span></div><div class="sub">of ${list.length}</div></div>
      </div>
      <div class="filters">
        <div class="field search">${SEARCH_ICON}<input id="eQ" type="search" placeholder="Search ticker, name, category" value="${esc(etfFilters.q)}" aria-label="Search ETFs"></div>
        <div class="field"><label for="eEr">Max expense %</label><input id="eEr" type="number" min="0" step="0.05" placeholder="any" value="${esc(etfFilters.maxEr)}"></div>
        <div class="field"><label for="eAum">Min AUM</label><select id="eAum">
          ${[['0', 'Any'], ['1e8', '$100M'], ['1e9', '$1B'], ['1e10', '$10B'], ['5e10', '$50B'], ['1e11', '$100B']].map(([v, l]) => `<option value="${v}"${etfFilters.minAum === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select></div>
        <button class="btn ghost sm" id="eReset" type="button">Reset</button>
        <span class="result-count" id="eCount"></span>
      </div>
      ${table.html}`;
    const getList = () => {
      const q = etfFilters.q.trim().toLowerCase();
      const maxEr = parseFloat(etfFilters.maxEr), minAum = parseFloat(etfFilters.minAum) || 0;
      return list.filter((s) => {
        if (q && !(s.ticker.toLowerCase().includes(q) || [s.name, s.category, s.etf_group].some((x) => x && x.toLowerCase().includes(q)))) return false;
        if (isNum(maxEr) && !(isNum(s.expense_ratio) && s.expense_ratio <= maxEr)) return false;
        if (minAum > 0 && !(isNum(s.aum) && s.aum >= minAum)) return false;
        return true;
      }).map((s) => ({ tk: s.ticker, s }));
    };
    const render = table.mount(getList, '<div class="empty" style="padding:28px 0">No ETFs match these filters.</div>');
    const renderRows = () => { const n = render(); document.getElementById('eCount').textContent = `${n} of ${list.length}`; };
    renderRows();
    const saveF = () => { store.set(K_ETF_FILTERS, etfFilters); renderRows(); };
    document.getElementById('eQ').addEventListener('input', (e) => { etfFilters.q = e.target.value; saveF(); });
    document.getElementById('eEr').addEventListener('input', (e) => { etfFilters.maxEr = e.target.value; saveF(); });
    document.getElementById('eAum').addEventListener('change', (e) => { etfFilters.minAum = e.target.value; saveF(); });
    document.getElementById('eReset').addEventListener('click', () => { etfFilters = Object.assign({}, DEFAULT_ETF_FILTERS); store.del(K_ETF_FILTERS); viewEtfs(parse(baseRoute).query); });
    document.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
      const hash = setQuery('etfs', { cat: b.dataset.cat });
      document.title = (b.dataset.cat || 'ETFs') + ' · Stock Themes';
      viewEtfs(parse(hash).query);
    }));
  }

  // ---------- Israel ----------
  function israelFiltered(query) {
    const tab = query.get('tab') === 'us' ? 'us' : 'tase';
    const idx = tab === 'tase' && query.get('idx') === 'ta35';
    const sector = query.get('sector');
    return israelTickers(tab).filter((s) => (!idx || s.ta_index === 'TA-35') && (!sector || s.sector === sector));
  }
  function viewIsrael(query) {
    setNav('israel');
    const tab = query.get('tab') === 'us' ? 'us' : 'tase';
    const idx = tab === 'tase' && query.get('idx') === 'ta35' ? 'ta35' : '';
    const inTab = israelTickers(tab).filter((s) => !idx || s.ta_index === 'TA-35');
    const counts = {};
    inTab.forEach((s) => { if (s.sector) counts[s.sector] = (counts[s.sector] || 0) + 1; });
    let sector = query.get('sector');
    if (sector && !counts[sector]) sector = null;
    const list = inTab.filter((s) => !sector || s.sector === sector);
    const table = stockTable('ilTable', cols('ticker', ...(sector ? [] : ['sector']), 'price', 'change_1d', 'return_1m', 'return_ytd', 'return_1y', 'market_cap', 'pe', 'dividend_yield', 'range', 'spark'), '__israel_' + tab, { pageSize: 50 });
    const up = list.filter((s) => s.change_1d > 0).length, down = list.filter((s) => s.change_1d < 0).length;
    const fx = DATA.fx && DATA.fx.ILS;
    const go = (params) => { const hash = setQuery('israel', Object.assign({ tab: tab === 'us' ? 'us' : '', idx, sector: sector || '' }, params)); viewIsrael(parse(hash).query); };
    const nTase = israelTickers('tase').length, nUs = israelTickers('us').length;
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>🇮🇱 Israel</h1><p>${nTase} Tel Aviv stocks (TA-125) and ${nUs} Israeli companies listed in the US · Tel Aviv prices in shekels (₪)</p></div>
        <button class="btn primary" type="button" data-random>🎲 Random Israeli stock</button>
      </div>
      <div class="seg il-tabs" role="tablist" aria-label="Market">
        <button type="button" role="tab" data-tab="tase" class="${tab === 'tase' ? 'on' : ''}" aria-selected="${tab === 'tase'}">Tel Aviv (TASE) <span class="cnt">${nTase}</span></button>
        <button type="button" role="tab" data-tab="us" class="${tab === 'us' ? 'on' : ''}" aria-selected="${tab === 'us'}">Israeli stocks in the US <span class="cnt">${nUs}</span></button>
      </div>
      ${tab === 'tase' ? `<div class="sector-chips" aria-label="Index">
        <button type="button" class="pick-chip${!idx ? ' on' : ''}" data-idx="">All TA-125 <span class="cnt">${nTase}</span></button>
        <button type="button" class="pick-chip${idx ? ' on' : ''}" data-idx="ta35">TA-35 <span class="cnt">${israelTickers('tase').filter((s) => s.ta_index === 'TA-35').length}</span></button>
      </div>` : ''}
      <div class="sector-chips" role="tablist" aria-label="Sector">
        <button type="button" role="tab" class="pick-chip${!sector ? ' on' : ''}" data-ilsec="" aria-selected="${!sector}">All sectors <span class="cnt">${inTab.length}</span></button>
        ${Object.keys(counts).sort().map((sec) => `<button type="button" role="tab" class="pick-chip${sec === sector ? ' on' : ''}" data-ilsec="${esc(sec)}" aria-selected="${sec === sector}"><span aria-hidden="true">${SECTOR_ICONS[sec] || ''}</span>${esc(sec)} <span class="cnt">${counts[sec]}</span></button>`).join('')}
      </div>
      <div class="strip">
        <div class="stat"><div class="label">Today (avg)</div><div class="value num">${fmtPct(avg(list.map((s) => s.change_1d)))}</div><div class="sub">SPY ${DATA.benchmark ? fmtPct(DATA.benchmark.change_1d) : '—'}</div></div>
        <div class="stat"><div class="label">1 year (avg)</div><div class="value num">${fmtPct(avg(list.map((s) => s.return_1y)), 1)}</div><div class="sub">in local currency</div></div>
        <div class="stat"><div class="label">Up / down today</div><div class="value"><span class="up">${up}</span> <span class="muted">/</span> <span class="down">${down}</span></div><div class="sub">of ${list.length}</div></div>
        <div class="stat"><div class="label">USD / ILS</div><div class="value num">${isNum(fx) ? '₪' + fx.toFixed(3) : DASH}</div><div class="sub">shekels per dollar</div></div>
      </div>
      ${stockFilterBar()}
      ${table.html}
      <p class="muted" style="font-size:12.5px;margin-top:10px">Yahoo quotes Tel Aviv stocks in agorot; they are shown here in shekels (÷100). Market caps are in each stock’s own currency; sorting and the min-cap filter convert to dollars at the current rate. Returns are in local currency.</p>`;
    const render = table.mount(() => list.map((s) => ({ tk: s.ticker, s })).filter(({ tk, s }) => passStockFilters(tk, s)));
    const renderRows = () => { const n = render(); document.getElementById('fCount').textContent = `${n} of ${list.length}`; };
    renderRows();
    bindStockFilters(renderRows, () => viewIsrael(parse(baseRoute).query));
    document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { const hash = setQuery('israel', { tab: b.dataset.tab === 'us' ? 'us' : '' }); viewIsrael(parse(hash).query); }));
    document.querySelectorAll('[data-idx]').forEach((b) => b.addEventListener('click', () => go({ idx: b.dataset.idx, sector: '' })));
    document.querySelectorAll('[data-ilsec]').forEach((b) => b.addEventListener('click', () => go({ sector: b.dataset.ilsec })));
  }

  // ---------- Watchlist ----------
  function viewWatchlist() {
    setNav('watchlist');
    const list = watch.map((tk) => ({ tk, s: stock(tk) }));
    const withData = list.map((x) => x.s).filter(Boolean);
    if (!list.length) {
      $app.innerHTML = `
        <div class="page-head"><div><h1>Watchlist</h1><p>Your starred stocks and ETFs, saved in this browser.</p></div></div>
        <div class="panel empty-state">
          <div class="es-icon" aria-hidden="true">${STAR_SVG}</div>
          <h2>Nothing starred yet</h2>
          <p>Tap the star next to any stock or ETF to keep an eye on it here: in any table, in today’s top gainers and decliners on the home page, or at the top of a stock’s detail view.</p>
          <div class="es-demo" aria-hidden="true"><span class="star-btn on">${STAR_SVG}</span><span class="cell-tk"><b>NVDA</b><span>NVIDIA Corporation</span></span></div>
          <div class="toolbar" style="justify-content:center"><a class="btn primary" href="#/">Browse themes</a><a class="btn ghost" href="#/all">All stocks</a><a class="btn ghost" href="#/etfs">ETFs</a></div>
        </div>`;
      return;
    }
    const up = withData.filter((s) => s.change_1d > 0).length, down = withData.filter((s) => s.change_1d < 0).length;
    const table = stockTable('watchTable', colsFor(true), '__watchlist');
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>Watchlist</h1><p>${list.length} starred · saved in this browser · tap a star to remove</p></div>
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
    let mode = store.get(K_LBMODE, 'themes') === 'sectors' ? 'sectors' : 'themes';
    $app.innerHTML = `
      <div class="page-head">
        <div><h1 id="lbTitle"></h1><p id="lbSub"></p></div>
        <div class="toolbar lb-controls">
          <div class="seg" role="tablist" aria-label="Rank">${[['themes', 'Themes'], ['sectors', 'Sectors']].map(([k, l]) => `<button type="button" role="tab" data-mode="${k}">${l}</button>`).join('')}</div>
          <div class="seg" role="tablist" aria-label="Period">${PERIODS.map((p) => `<button type="button" role="tab" data-period="${p.key}">${p.label}</button>`).join('')}</div>
        </div>
      </div>
      <div class="lb panel" id="lb"></div>
      <p class="muted" id="lbNote" style="font-size:12.5px;margin-top:10px"></p>`;
    const el = document.getElementById('lb');
    const draw = () => {
      const p = PERIODS.find((x) => x.key === pk);
      const sectors = mode === 'sectors';
      document.querySelectorAll('[data-period]').forEach((b) => { const on = b.dataset.period === pk; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      document.querySelectorAll('[data-mode]').forEach((b) => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      document.getElementById('lbTitle').textContent = sectors ? 'Sector leaderboard' : 'Theme leaderboard';
      document.getElementById('lbSub').innerHTML = sectors ? 'The 11 S&amp;P 500 sectors ranked by the equal-weight average return of their stocks, with SPY as the benchmark.' : 'Every theme ranked by the equal-weight average return of its stocks, with the S&amp;P 500 as the benchmark.';
      document.getElementById('lbNote').innerHTML = sectors ? 'Sectors use the GICS classification of the S&amp;P 500 list. Click a sector to browse its stocks.' : 'Includes themes you created in <a href="#/edit" style="text-decoration:underline">My themes</a>. Stocks without data are left out of the average.';
      const rows = leaderboard(p.field, sectors ? sectorGroups() : categories);
      const icon = (n) => (sectors ? SECTOR_ICONS[n] || '📊' : iconFor(n));
      const hrefOf = (n) => (sectors ? '#/all?sector=' : '#/theme/') + encodeURIComponent(n);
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
        const href = hrefOf(r.name);
        return pre + `<div class="lb-row" data-href="${esc(href)}">
          <div class="lb-rank">${isNum(r.value) ? ++rank : '–'}</div>
          <a class="lb-name" href="${esc(href)}"><span class="emoji-badge sm">${esc(icon(r.name))}</span><span class="nm"><b>${esc(r.name)}</b><small>${r.n} of ${r.count} stock${r.count === 1 ? '' : 's'}${isNum(spy) && isNum(r.value) ? ` · ${r.value >= spy ? 'beats' : 'trails'} SPY` : ''}</small></span></a>
          <div class="lb-bar">${bar(r.value)}</div>
          <div class="lb-val num">${isNum(r.value) ? fmtPct(r.value, 1) : '<span class="muted">No data</span>'}</div>
          <div class="lb-best">${stockRef(r.best, 'Best')}</div>
          <div class="lb-worst">${stockRef(r.worst, 'Worst')}</div>
        </div>`;
      }).join('') + (spyDone ? '' : spyRow());
      el.innerHTML = `<div class="lb-row lb-head" aria-hidden="true"><div class="lb-rank">#</div><div class="lb-name">${sectors ? 'Sector' : 'Theme'}</div><div class="lb-bar">Avg return ${esc(p.long)}</div><div class="lb-val"></div><div class="lb-best">Best stock</div><div class="lb-worst">Worst stock</div></div>${body}`;
    };
    document.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { pk = b.dataset.period; store.set(K_PERIOD, pk); draw(); }));
    document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; store.set(K_LBMODE, mode); draw(); }));
    el.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      const row = e.target.closest('.lb-row[data-href]');
      if (row) location.hash = row.dataset.href;
    });
    draw();
  }

  // ---------- Stock detail modal ----------
  let modalChart = null;
  let modalTk = null;
  function closeModal() {
    if (modalChart) { try { modalChart.remove(); } catch (e) { /* ignore */ } modalChart = null; }
    $modal.innerHTML = '';
    modalTk = null;
    document.body.style.overflow = '';
  }
  function leaveModal() {
    if (navigatedInApp) history.back(); else location.hash = baseRoute;
  }

  function addToThemeHtml(tk) {
    const names = Object.keys(categories);
    return `<select class="btn sm add-theme" data-add-theme aria-label="Add ${esc(tk)} to a theme">
      <option value="">＋ Add to theme…</option>
      ${names.map((n) => { const has = categories[n].includes(tk); return `<option value="${esc(n)}"${has ? ' disabled' : ''}>${esc(iconFor(n))} ${esc(n)}${has ? ' ✓' : ''}</option>`; }).join('')}
      <option value="__new">＋ New theme…</option>
    </select>`;
  }
  function addToTheme(tk, name) {
    if (name === '__new') {
      const n = (prompt(`New theme for ${tk}: name?`) || '').trim().replace(/\s+/g, ' ');
      if (!n) return false;
      if (Object.keys(categories).some((x) => x.toLowerCase() === n.toLowerCase())) { toast('A theme with that name already exists'); return false; }
      categories[n] = []; icons[n] = '📈'; name = n;
    }
    if (!categories[name] || categories[name].includes(tk)) return false;
    categories[name].push(tk);
    saveCategories();
    // Refresh the page under the modal (theme cards, tables) without losing its scroll position.
    const y = window.scrollY;
    renderBase(baseRoute); renderedBase = baseRoute; window.scrollTo(0, y);
    toast(`Added ${tk} to ${name}`);
    return true;
  }

  function viewStock(tk) {
    modalTk = tk;
    document.body.style.overflow = 'hidden';
    renderStockModal(tk, null);
    const s = stock(tk);
    if (!s) return;
    Promise.all([loadDetail(tk), loadInsights()]).then(([det]) => {
      if (modalTk !== tk) return;
      renderStockModal(tk, det || {}, true);
    });
  }

  function renderStockModal(tk, det, keepScroll) {
    const s = stock(tk);
    const inThemes = themesOf(tk);
    const bd0 = $modal.querySelector('[data-backdrop]');
    const scroll = keepScroll && bd0 ? bd0.scrollTop : 0;
    if (modalChart) { try { modalChart.remove(); } catch (e) { /* ignore */ } modalChart = null; }
    const head = (title, meta) => `<div class="modal-head"><div style="min-width:0"><h2>${title}</h2><div class="meta">${meta}</div></div><div class="modal-actions">${starBtn(tk, true)}<button class="close-btn" type="button" data-close aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div></div>`;
    const themeChips = inThemes.map((n) => `<a class="chip" href="#/theme/${encodeURIComponent(n)}">${esc(iconFor(n))} ${esc(n)}</a>`).join('');
    const actions = `<div class="detail-actions"><button class="btn sm" type="button" data-random>🎲 Another random one</button>${addToThemeHtml(tk)}</div>`;

    if (!s) {
      $modal.innerHTML = `<div class="modal-backdrop" data-backdrop><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(tk)}">
        ${head(esc(tk), failed(tk) ? 'Fetch failed at last refresh' : 'No data yet')}
        <div class="modal-body"><div class="notice"><span>⏳</span><span>${failed(tk) ? `The last data refresh could not get usable data for <b>${esc(tk)}</b> from Yahoo Finance (it may be delisted, acquired or renamed). It will be retried on the next refresh.` : `There is no data for <b>${esc(tk)}</b> yet.`} ${failed(tk) ? '' : 'It will be fetched on the next data refresh (<code>python3 scripts/fetch_data.py</code>).'}</span></div>
        ${themeChips ? `<div class="chips">${themeChips}</div>` : ''}${actions}</div></div></div>`;
      bindModal(tk);
      return;
    }

    const etf = isEtf(s);
    const d = Object.assign({}, det || {}, s);
    const loading = !det;
    const stat = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;
    const pos = s.high_52w > s.low_52w ? ((s.price - s.low_52w) / (s.high_52w - s.low_52w)) * 100 : null;
    const L = loading ? '<span class="muted">…</span>' : DASH;
    const tags = [
      etf ? (s.etf_group ? `<a class="chip" href="#/etfs?cat=${encodeURIComponent(s.etf_group)}">${ETF_ICONS[s.etf_group] || '📦'} ${esc(s.etf_group)}</a>` : '<span class="chip">ETF</span>')
        : (s.sector ? `<a class="chip" href="#/all?sector=${encodeURIComponent(s.sector)}">${SECTOR_ICONS[s.sector] || '📊'} ${esc(s.sector)}</a>` : ''),
      s.sp500 ? '<span class="chip sp">S&amp;P 500</span>' : '',
      s.il ? `<a class="chip" href="#/israel?tab=${s.il}">🇮🇱 ${esc(IL_TABS[s.il])}${s.ta_index === 'TA-35' ? ' · TA-35' : s.ta_index ? ' · TA-125' : ''}</a>` : '',
      s.dual && stock(s.dual) ? `<a class="chip" href="#/stock/${encodeURIComponent(s.dual)}">Also on TASE: ${esc(s.dual)}</a>` : '',
      dualOf(tk) ? `<a class="chip" href="#/stock/${encodeURIComponent(dualOf(tk))}">Also in the US: ${esc(dualOf(tk))}</a>` : '',
      themeChips || `<span class="chip muted-chip">Not in any of your themes</span>`,
    ].join('');
    const statsHtml = etf ? [
      stat('Total assets (AUM)', fmtCap(s.aum)),
      stat('Expense ratio', fmtEr(s.expense_ratio)),
      stat('Yield', fmtDiv(s.dividend_yield)),
      stat('Category', `<span title="${esc(s.category || '')}">${esc(s.category || '—')}</span>`),
      stat('Fund family', d.fund_family ? esc(d.fund_family) : L),
      stat('Beta (3Y)', isNum(d.beta) ? fmtNum(d.beta, 2) : L),
      stat('52W low', fmtPrice(s.low_52w, s.currency)),
      stat('52W high', fmtPrice(s.high_52w, s.currency)),
      stat('52W position', isNum(pos) ? pos.toFixed(0) + '% of range' : DASH),
      stat('1 month', fmtPct(s.return_1m, 1)),
      stat('YTD', fmtPct(s.return_ytd, 1)),
      stat('1 year', fmtPct(s.return_1y, 1)),
      stat('5 years', loading ? L : fmtPct(d.return_5y, 0)),
    ].join('') : [
      stat('Market cap', fmtCap(s.market_cap, s.currency)),
      stat('P/E (TTM)', fmtNum(s.pe)),
      stat('Forward P/E', isNum(d.forward_pe) ? fmtNum(d.forward_pe) : L),
      stat('Dividend yield', fmtDiv(s.dividend_yield)),
      stat('52W low', fmtPrice(s.low_52w, s.currency)),
      stat('52W high', fmtPrice(s.high_52w, s.currency)),
      stat('52W position', isNum(pos) ? pos.toFixed(0) + '% of range' : DASH),
      stat('Beta', isNum(d.beta) ? fmtNum(d.beta, 2) : L),
      stat('1 month', fmtPct(s.return_1m, 1)),
      stat('YTD', fmtPct(s.return_ytd, 1)),
      stat('1 year', fmtPct(s.return_1y, 1)),
      stat('5 years', loading ? L : fmtPct(d.return_5y, 0)),
      stat('Sector', esc(s.sector || '—')),
      stat('Industry', `<span title="${esc(s.industry || '')}">${esc(s.industry || '—')}</span>`),
      stat('Employees', isNum(d.employees) ? d.employees.toLocaleString('en-US') : L),
    ].join('');
    const holdings = etf && d.holdings && d.holdings.length ? `<h4 class="sub">Top holdings</h4><ul class="holdings">${d.holdings.map(([sym, name, p]) => {
      const inData = stock(sym);
      const label = `<span class="h-sym">${esc(sym)}</span><span class="h-name">${esc(name)}</span>`;
      return `<li>${inData ? `<a href="#/stock/${encodeURIComponent(sym)}">${label}</a>` : `<span class="h-row">${label}</span>`}<span class="h-bar"><span style="width:${Math.min(100, (p || 0) * 4).toFixed(1)}%"></span></span><span class="h-pct num">${isNum(p) ? p.toFixed(1) + '%' : ''}</span></li>`;
    }).join('')}</ul>` : '';
    const newsHtml = loading ? '<p class="muted">Loading…</p>'
      : d.news && d.news.length ? `<ul class="news">${d.news.map((n) => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer"><div class="nt">${esc(n.title)}</div><div class="nm">${esc(n.publisher || '')}${n.date ? ' · ' + esc(timeAgo(n.date)) : ''}</div></a></li>`).join('')}</ul>`
      : `<p class="muted">${d.news ? 'No headlines available.' : 'Headlines are fetched only for stocks in the built-in themes.'}</p>`;
    const ins = insightFor(tk, s, loading ? null : d);
    const meta = `${s.name_he ? `<span class="he-title" dir="rtl" lang="he">${esc(s.name_he)}</span> · ` : ''}<span style="font-family:var(--mono)">${esc(tk)}</span>${d.exchange ? ' · ' + esc(d.exchange) : ''}${etf ? ' · ETF' : s.sector ? ' · ' + esc(s.sector) : ''}${s.currency && s.currency !== 'USD' ? ' · prices in ' + esc(s.currency) + (s.currency === 'ILS' ? ' (₪)' : '') : ''}`;

    $modal.innerHTML = `<div class="modal-backdrop" data-backdrop><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(s.name)}">
      ${head(esc(s.name), meta)}
      <div class="modal-body">
        <div class="chips tag-row">${tags}</div>
        ${actions}
        <div class="insight-panel">${insightHtml(ins, { loading })}${INSIGHTS ? disclaimerHtml() : ''}</div>
        <div class="quote"><span class="px num" id="qPx">${fmtPrice(s.price, s.currency)}</span><span id="qChg">${pill(s.change_1d)} <span class="muted" style="font-size:13px">today</span></span><span class="hover-read" id="qHover">Close ${esc(s.last_close_date || '')}</span></div>
        <div class="chart-head"><div class="seg" role="tablist">${['1M', '6M', '1Y', '5Y'].map((r) => `<button type="button" data-range="${r}" class="${r === '1Y' ? 'on' : ''}">${r}</button>`).join('')}</div><span id="rangeRet" class="num"></span></div>
        <div class="chart" id="pxChart"></div>
        <div class="grid-stats">${statsHtml}</div>
        ${d.summary ? `<h4 class="sub">About</h4><p class="about">${esc(d.summary)}</p>` : ''}
        ${d.website ? `<a class="muted" href="${esc(d.website)}" target="_blank" rel="noopener noreferrer" style="font-size:13px">${esc(d.website.replace(/^https?:\/\/(www\.)?/, ''))} ↗</a>` : ''}
        ${holdings}
        <h4 class="sub">Recent news</h4>
        ${newsHtml}
      </div></div></div>`;
    bindModal(tk);
    const bd = $modal.querySelector('[data-backdrop]');
    if (scroll) bd.scrollTop = scroll;

    const el = document.getElementById('pxChart');
    if (loading) { el.innerHTML = `<div class="chart-fallback chart-loading">${sparkline(s.spark, { w: 800, h: 280 })}</div>`; const svg = el.querySelector('svg'); svg.style.width = '100%'; svg.style.height = '100%'; return; }
    const setRange = (r) => {
      $modal.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('on', b.dataset.range === r));
      const h1 = d.history_1y || [];
      let pts;
      if (r === '5Y') pts = d.history_5y_weekly && d.history_5y_weekly.length ? d.history_5y_weekly : h1;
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
      const dd = p && p.time && p.seriesData && p.seriesData.get(series);
      hover.textContent = dd ? `${p.time} · ${dd.value.toFixed(2)}` : def;
    });
  }

  function bindModal(tk) {
    const bd = $modal.querySelector('[data-backdrop]');
    bd.addEventListener('click', (e) => { if (e.target === bd) leaveModal(); });
    $modal.querySelector('[data-close]').addEventListener('click', leaveModal);
    const sel = $modal.querySelector('[data-add-theme]');
    if (sel) sel.addEventListener('change', () => {
      const v = sel.value;
      sel.value = '';
      if (v && addToTheme(tk, v)) viewStockRefresh(tk);
    });
    const dlg = $modal.querySelector('.modal'); dlg.setAttribute('tabindex', '-1'); dlg.focus({ preventScroll: true });
  }
  /** Re-render the open modal after a change (e.g. added to a theme), reusing the cached detail. */
  function viewStockRefresh(tk) {
    if (!stock(tk)) { renderStockModal(tk, null, true); return; }
    loadDetail(tk).then((det) => { if (modalTk === tk) renderStockModal(tk, det || {}, true); });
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
      <div class="notice info"><span>ℹ️</span><span>This site is static, so edits live only in this browser’s storage. To make them permanent, export <code>categories.json</code>, replace the file in the project root, then run <code>python3 scripts/fetch_data.py</code>. Any S&amp;P 500 stock or listed ETF already has data; other new tickers show as <span class="badge">No data yet</span> until that refresh.</span></div>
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
        categories[name].push(...added); saveCategories();
        viewEditor(`Added ${added.join(', ')} to ${name}` + (added.some((t) => !stock(t)) ? ' (data on next refresh)' : ''));
        const again = document.querySelector(`.ed-card[data-theme="${CSS.escape(name)}"] input`);
        if (again) again.focus();
      });
      card.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
        categories[name] = categories[name].filter((t) => t !== b.dataset.rm); saveCategories();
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
    const raw = (hash || '#/').replace(/^#\/?/, '');
    const qi = raw.indexOf('?');
    const path = qi >= 0 ? raw.slice(0, qi) : raw;
    const parts = path.split('/').map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } });
    return { view: parts[0] || 'home', arg: parts.slice(1).join('/'), query: new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : '') };
  }
  function renderBase(hash) {
    disposeCharts();
    const { view, arg, query } = parse(hash);
    if (view === 'theme') viewTheme(arg);
    else if (view === 'all') viewAll(query);
    else if (view === 'etfs') viewEtfs(query);
    else if (view === 'israel') viewIsrael(query);
    else if (view === 'explore') viewExplore(query);
    else if (view === 'edit') viewEditor();
    else if (view === 'watchlist') viewWatchlist();
    else if (view === 'leaderboard') viewLeaderboard();
    else viewHome();
  }
  let renderedBase = null;
  function route() {
    const hash = location.hash || '#/';
    const { view, arg, query } = parse(hash);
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
    const titles = { edit: 'My themes', watchlist: 'Watchlist', leaderboard: 'Leaderboard', all: query.get('sector') || 'All stocks', etfs: query.get('cat') || 'ETFs', explore: 'Explore', israel: 'Israel' };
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
  fetch('data/summary.json', { cache: 'no-cache' })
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
