/* Stock Themes: static, hash-routed dashboard. Data comes from data/summary.json (every ticker, table fields
   + a small sparkline), data/stocks/<TICKER>.json (detail, loaded lazily) and data/insights.json (lazily),
   all written by scripts/fetch_data.py. Theme edits, stars and filters live in localStorage only.
   AI features (chart analysis, the Value Coach chat, "add a ticker") call the Cloudflare Worker in worker/ (AI_BASE). */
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
  function saveCategories() { store.set(K_CATS, categories); store.set(K_ICONS, icons); indexCache.clear(); searchIndex = null; }

  // Lazy detail files and insights.
  const detailCache = new Map();
  const detailData = new Map();   // resolved detail files (the chat reads them synchronously)
  function loadDetail(tk) {
    if (!detailCache.has(tk)) {
      detailCache.set(tk, fetch('data/stocks/' + encodeURIComponent(tk) + '.json', { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((j) => { if (j) detailData.set(tk, j); return j; }));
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
  const allStocks = () => groupCache.stocks || (groupCache.stocks = Object.values(DATA.stocks).filter((s) => !isEtf(s) && (s.sp500 || s.themes || s.added)));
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
    window.dispatchEvent(new CustomEvent('st:watchlist', { detail: watch.slice() })); // js/alerts.js syncs the daily summary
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
    { key: 'group', label: 'Sector / group', l: true, get: (s) => s && (isEtf(s) ? s.etf_group || s.category : s.sector) },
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
      case 'group': return `<td class="l sector-cell" title="${esc((isEtf(s) ? s.category : s.industry) || '')}">${isEtf(s) ? '<span class="etf-tag">ETF</span> ' : ''}${esc((isEtf(s) ? s.etf_group || s.category : s.sector) || '—')}</td>`;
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
        ${tcols.map((c) => `<th class="${c.l ? 'l ' : ''}${c.nosort ? '' : 'sortable'}" data-key="${c.key}" >${c.nosort ? c.label : `<span class="th-btn" tabindex="0" role="button">${c.label} <span class="arrow"></span></span>`}</th>`).join('')}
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
          const arrow = th.querySelector('.arrow'); if (arrow) arrow.textContent = on ? (st.dir > 0 ? '▲' : '▼') : '';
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
          else { st.key = th.dataset.key; st.dir = ['ticker', 'sector', 'group', 'expense_ratio', 'pe'].includes(th.dataset.key) ? 1 : -1; }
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
        <div><h1>${sector ? `${SECTOR_ICONS[sector] || ''} ${esc(sector)}` : 'All stocks'}</h1><p>${spOnly ? 'S&amp;P 500 companies' : 'S&amp;P 500 companies plus every theme stock and the stocks added by you'}, grouped by GICS sector · ${inSector.length} stocks</p></div>
        <div class="toolbar"><a class="btn ghost" href="#/added">➕ Added by you${(DATA.added || []).length ? ` <span class="cnt muted">${DATA.added.length}</span>` : ''}</a><button class="btn primary" type="button" data-random title="${esc(randomLabel())}">🎲 ${sector ? 'Random from ' + esc(sector) : 'Random S&amp;P 500 stock'}</button></div>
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
    if (modalTk !== tk) modalRange = '1Y';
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
        <div class="chart-head"><div class="seg" role="group" aria-label="Chart period">${['1M', '6M', '1Y', '5Y'].map((r) => `<button type="button" data-range="${r}" class="${r === modalRange ? 'on' : ''}">${r}</button>`).join('')}</div><span id="rangeRet" class="num"></span></div>
        <div class="chart" id="pxChart"></div>
        ${loading ? '' : `<div class="ai-bar">
          <button class="btn sm ai-btn" type="button" id="aiChartBtn">🤖 Analyze chart with AI <span class="muted" id="aiRangeLbl">(${modalRange})</span></button>
          <label class="toggle sm" title="Draw the 50- and 200-day moving averages and the support/resistance levels the AI uses"><input type="checkbox" id="ovChk"${overlayOn ? ' checked' : ''}><span class="knob"></span>Averages &amp; levels</label>
          <span class="ov-legend" id="ovLegend"${overlayOn ? '' : ' hidden'}><span><i class="sw sma50"></i>50-day</span><span><i class="sw sma200"></i>200-day</span><span><i class="sw sup"></i>support</span><span><i class="sw res"></i>resistance</span></span>
        </div>
        <div id="aiChartOut" aria-live="polite"></div>
        <a class="ai-upload-link" href="#/upload?note=${encodeURIComponent(tk)}">📷 Have a chart from somewhere else? <u>Upload it</u></a>`}
        <div class="grid-stats">${statsHtml}</div>
        ${d.summary ? `<h4 class="sub">About</h4><p class="about">${esc(d.summary)}</p>` : ''}
        ${d.website ? `<a class="muted" href="${esc(d.website)}" target="_blank" rel="noopener noreferrer" style="font-size:13px">${esc(d.website.replace(/^https?:\/\/(www\.)?/, ''))} ↗</a>` : ''}
        ${holdings}
        <h4 class="sub">Recent news</h4>
        ${newsHtml}
      </div></div></div>`;
    bindModal(tk);
    stockHooks.forEach((fn) => { try { fn(tk, $modal, det); } catch (e) { console.error(e); } });
    const bd = $modal.querySelector('[data-backdrop]');
    if (scroll) bd.scrollTop = scroll;

    const el = document.getElementById('pxChart');
    if (loading) { el.innerHTML = `<div class="chart-fallback chart-loading">${sparkline(s.spark, { w: 800, h: 280 })}</div>`; const svg = el.querySelector('svg'); svg.style.width = '100%'; svg.style.height = '100%'; return; }
    let tech = null;
    const setRange = (r) => {
      modalRange = r;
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
      tech = techSummary(s, d, r, pts);
      drawPriceChart(el, pts, ret, overlayOn && tech ? tech.overlay : null);
      showChartAi(tk, s, r, tech);
    };
    $modal.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.range)));
    document.getElementById('ovChk').addEventListener('change', (e) => {
      overlayOn = e.target.checked; store.set(K_OVERLAY, overlayOn);
      document.getElementById('ovLegend').hidden = !overlayOn;
      setRange(modalRange);
    });
    document.getElementById('aiChartBtn').addEventListener('click', () => runChartAi(tk, s, modalRange, tech, () => {
      if (!overlayOn) { overlayOn = true; store.set(K_OVERLAY, true); const c = document.getElementById('ovChk'); if (c) c.checked = true; document.getElementById('ovLegend').hidden = false; setRange(modalRange); }
    }));
    setRange(modalRange);
  }

  // ---------- AI chart analyzer (per ticker + range + close date, cached in sessionStorage) ----------
  const K_OVERLAY = 'st.chartOverlay.v1';
  let overlayOn = !!store.get(K_OVERLAY, false);
  let modalRange = '1Y';
  const chartAiKey = (tk, s, r) => `st.ai.chart.v1:${tk}:${r}:${s.last_close_date || ''}`;
  const chartAiInflight = new Map();
  function showChartAi(tk, s, r, tech) {
    const out = document.getElementById('aiChartOut');
    const lbl = document.getElementById('aiRangeLbl');
    const btn = document.getElementById('aiChartBtn');
    if (!out || modalTk !== tk) return;
    if (lbl) lbl.textContent = `(${r})`;
    const key = chartAiKey(tk, s, r);
    const cached = sess.get(key, null);
    if (btn) { btn.disabled = chartAiInflight.has(key) || !tech; btn.hidden = !!cached; }
    if (cached) out.innerHTML = aiChartHtml(cached, cached.payload);
    else if (chartAiInflight.has(key)) out.innerHTML = `<div class="ai-panel ai-loading"><span class="ai-spin" aria-hidden="true"></span><div><b>Reading the ${esc(r)} chart…</b><div class="muted">The AI looks at trend, momentum, key levels and volatility. This takes about 10 seconds.</div></div></div>`;
    else out.innerHTML = '';
  }
  async function runChartAi(tk, s, r, tech, onDone) {
    if (!tech) return;
    const key = chartAiKey(tk, s, r);
    if (chartAiInflight.has(key)) return;
    chartAiInflight.set(key, true);
    showChartAi(tk, s, r, tech);
    let err = null;
    try {
      const res = await aiPost('/analyze-chart', tech.payload);
      const j = await res.json();
      if (!j.ok || !(j.sections && j.sections.length)) throw aiErr('empty', 'The AI didn’t return an analysis. Please try again.');
      sess.set(key, { range: r, sections: j.sections, summary: j.summary, model: j.model, generated_at: j.generated_at, payload: tech.payload });
    } catch (e) { err = e; }
    chartAiInflight.delete(key);
    if (modalTk !== tk || modalRange !== r) return;
    showChartAi(tk, s, r, tech);
    if (err) {
      const out = document.getElementById('aiChartOut');
      if (out) out.innerHTML = `<div class="ai-panel ai-error" role="alert"><span aria-hidden="true">⚠️</span><div><b>Couldn’t analyze the chart.</b><div>${esc(err.message)}</div></div></div>`;
    } else if (onDone) onDone();
  }

  function drawPriceChart(el, pts, ret, overlay) {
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
    if (overlay) {
      const line = (color, data, style) => {
        if (data.length < 2) return;
        const ls = chart.addLineSeries({ color, lineWidth: 1.5, lineStyle: style || 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        ls.setData(toLW(data.map(([d, v]) => [d, +v.toFixed(4)])));
      };
      line(cssVar('--sma50') || '#f59e0b', overlay.sma50);
      line(cssVar('--sma200') || '#8b5cf6', overlay.sma200);
      overlay.support.forEach((p) => series.createPriceLine({ price: p, color: cssVar('--up'), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'support' }));
      overlay.resistance.forEach((p) => series.createPriceLine({ price: p, color: cssVar('--down'), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'resistance' }));
    }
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

  // ---------- AI backend (Cloudflare Worker in worker/: chart analysis, Value Coach chat, ticker requests) ----------
  const AI_BASE = 'https://stock-themes-ai.barberpro-nj.workers.dev';
  const AI_LABEL = 'AI-generated, educational only, may be wrong, not financial advice';
  const sess = {
    get(key, fallback) { try { const v = sessionStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } },
    set(key, val) { try { sessionStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* full or blocked */ } },
    del(key) { try { sessionStorage.removeItem(key); } catch (e) { /* ignore */ } },
  };
  const aiErr = (code, message) => Object.assign(new Error(message), { code });
  const OFFLINE_MSG = 'You seem to be offline. Check your connection and try again.';
  /** POST JSON to the Worker; throws an Error with a friendly message (rate limits, offline, server errors). */
  async function aiPost(path, body, signal) {
    if (navigator.onLine === false) throw aiErr('offline', OFFLINE_MSG);
    let res;
    try {
      res = await fetch(AI_BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw aiErr('network', navigator.onLine === false ? OFFLINE_MSG : 'Couldn’t reach the AI service. Check your connection, or try again in a minute.');
    }
    if (!res.ok) {
      let j = null;
      try { j = await res.json(); } catch (e) { /* not JSON */ }
      throw aiErr((j && j.error) || 'http_' + res.status, (j && j.message) || `The AI service had a problem (error ${res.status}). Please try again.`);
    }
    return res;
  }

  /** Tiny, safe Markdown: the text is HTML-escaped first, then **bold**, *italic*, `code`, headings and lists. */
  function mdInline(s) {
    return s.replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_]+?)__/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_(?!\s)([^_]+?)_(?!\w)/g, '$1<em>$2</em>');
  }
  function mdToHtml(md) {
    const lines = esc(md || '').replace(/\r/g, '').split('\n');
    let html = '', list = null, para = [];
    const flush = () => { if (para.length) { html += `<p>${mdInline(para.join(' '))}</p>`; para = []; } };
    const close = () => { if (list) { html += `</${list}>`; list = null; } };
    for (const raw of lines) {
      const line = raw.trimEnd();
      let m;
      if (!line.trim()) { flush(); close(); continue; }
      if ((m = /^\s*#{1,6}\s+(.*)$/.exec(line))) { flush(); close(); html += `<h5>${mdInline(m[1].replace(/\*\*/g, ''))}</h5>`; continue; }
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flush(); close(); continue; }
      if ((m = /^\s*[-*•+]\s+(.*)$/.exec(line))) { flush(); if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${mdInline(m[1])}</li>`; continue; }
      if ((m = /^\s*\d{1,2}[.)]\s+(.*)$/.exec(line))) { flush(); if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${mdInline(m[1])}</li>`; continue; }
      if (list && /^\s{2,}\S/.test(raw)) { html = html.replace(/<\/li>$/, ' ' + mdInline(line.trim()) + '</li>'); continue; }
      close(); para.push(line.trim());
    }
    flush(); close();
    return html;
  }

  // ---------- Added by you (ticker requests) ----------
  const REQ_RE = /^(?:[A-Z]{1,5}(?:-[A-Z]{1,2})?|[A-Z0-9]{1,8}\.TA)$/;
  const looksLikeTicker = (q) => { const t = q.trim().toUpperCase(); return t.length <= 12 && REQ_RE.test(t); };
  const K_REQ = 'st.requested.v1';
  let remoteRequested = null;
  let requestedPromise = null;
  function loadRequested(force) {
    if (!requestedPromise || force) {
      requestedPromise = fetch(AI_BASE + '/requested-tickers' + (force ? '?t=' + Date.now() : ''), { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { remoteRequested = j && Array.isArray(j.tickers) ? j.tickers : []; return remoteRequested; })
        .catch(() => { requestedPromise = null; return null; });
    }
    return requestedPromise;
  }
  const localRequested = () => { const v = store.get(K_REQ, []); return Array.isArray(v) ? v.filter((x) => x && typeof x.ticker === 'string') : []; };
  function addedStatus(tk) {
    if (stock(tk)) return 'live';
    const a = (DATA.added || []).find((x) => x.ticker === tk);
    if ((a && a.status === 'not_found') || failed(tk)) return 'not_found';
    return 'pending';
  }
  /** Everything requested: from summary.json (last refresh), the Worker's list and this browser's own requests. */
  function addedList() {
    const m = new Map();
    const put = (tk, at, src) => { if (!tk) return; const cur = m.get(tk); if (!cur) m.set(tk, { ticker: tk, added_at: at || null, source: src }); else if (!cur.added_at && at) cur.added_at = at; };
    (DATA.added || []).forEach((a) => put(a.ticker, a.added_at, a.source));
    (remoteRequested || []).forEach((a) => put(a.ticker, a.added_at, 'request'));
    localRequested().forEach((a) => put(a.ticker, a.at, 'request'));
    return [...m.values()].map((a) => Object.assign(a, { status: addedStatus(a.ticker) }))
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || '') || a.ticker.localeCompare(b.ticker));
  }
  const NEXT_UPDATE_NOTE = 'New tickers show up after the next hourly data update: within about an hour, and only while updates run (Monday to Friday, 06:35–21:35 UTC, around market hours).';
  /** Ask the Worker to add a ticker. Resolves {ok, message}. */
  async function requestTicker(raw) {
    const tk = String(raw || '').trim().toUpperCase();
    if (!looksLikeTicker(tk)) return { ok: false, message: 'That doesn’t look like a ticker. Use a US symbol like SOFI or BRK-B, or a Tel Aviv one like TEVA.TA.' };
    if (stock(tk)) return { ok: true, live: true, message: `${tk} is already on the site.` };
    try {
      const res = await aiPost('/request-ticker', { ticker: tk });
      const j = await res.json();
      const list = localRequested().filter((x) => x.ticker !== tk);
      list.push({ ticker: tk, at: j.added_at || new Date().toISOString() });
      store.set(K_REQ, list.slice(-300));
      loadRequested(true);
      const st = addedStatus(tk);
      if (st === 'not_found') return { ok: true, message: `${tk} was requested before, but Yahoo Finance had no data for it at the last update. Check the symbol (Tel Aviv stocks end in .TA).` };
      return { ok: true, message: `${j.already ? `${tk} is already on the request list.` : `✅ Requested ${tk}.`} ${NEXT_UPDATE_NOTE}` };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  }
  const STATUS_BADGE = {
    live: '<span class="st-badge live">On the site</span>',
    pending: '<span class="st-badge pending">Waiting for the next update</span>',
    not_found: '<span class="st-badge nf">Not found on Yahoo</span>',
  };

  function viewAdded() {
    setNav('all');
    const render = () => {
      const list = addedList();
      const live = list.filter((a) => a.status === 'live');
      const other = list.filter((a) => a.status !== 'live');
      const table = stockTable('addedTable', cols('ticker', 'group', 'price', 'change_1d', 'return_1m', 'return_ytd', 'return_1y', 'market_cap', 'pe', 'dividend_yield', 'range', 'spark'), '__added', { defaultSort: 'ticker' });
      if (!sortState.__added.key || sortState.__added.key === 'ticker') sortState.__added.dir = 1;
      $app.innerHTML = `
        <div class="crumbs"><a href="#/all">All stocks</a> / Added by you</div>
        <div class="page-head">
          <div><h1>➕ Added by you</h1><p>Tickers people asked for with the search box (and any in <code>extra_tickers.json</code>). ${esc(NEXT_UPDATE_NOTE)}</p></div>
        </div>
        <form class="new-theme add-form" id="addForm" autocomplete="off">
          <div class="field name"><label for="addTk">Ticker</label><input id="addTk" maxlength="12" placeholder="e.g. SOFI, BRK-B, TEVA.TA" style="text-transform:uppercase" spellcheck="false"></div>
          <button class="btn primary" type="submit">➕ Add to the site</button>
          <div class="add-msg" id="addMsg" role="status"></div>
        </form>
        ${other.length ? `<div class="panel req-list"><h3>Requested, not on the site yet <span class="muted">· ${other.length}</span></h3>
          ${other.map((a) => `<div class="req-row"><span class="req-tk">${esc(a.ticker)}</span>${STATUS_BADGE[a.status]}<span class="muted req-when">${a.added_at ? 'requested ' + esc(timeAgo(a.added_at)) : a.source === 'file' ? 'from extra_tickers.json' : ''}</span></div>`).join('')}
        </div>` : ''}
        <div class="section-title" style="margin-top:18px"><h2>On the site <span class="muted" style="font-weight:500">· ${live.length}</span></h2></div>
        ${live.length ? table.html : '<div class="panel empty" style="padding:28px 16px">Nothing added yet. Search for any ticker with the search box (press <kbd>/</kbd>) and pick “➕ Add”.</div>'}`;
      if (live.length) table.mount(() => live.map((a) => ({ tk: a.ticker, s: stock(a.ticker) })))();
      document.getElementById('addForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const inp = document.getElementById('addTk');
        const msg = document.getElementById('addMsg');
        msg.textContent = 'Sending…'; msg.className = 'add-msg';
        const r = await requestTicker(inp.value);
        if (parse(baseRoute).view !== 'added') return;
        if (r.ok && !r.live) { render(); const m2 = document.getElementById('addMsg'); m2.textContent = r.message; m2.className = 'add-msg ok'; }
        else { msg.textContent = r.message; msg.className = 'add-msg ' + (r.ok ? 'ok' : 'bad'); }
      });
    };
    render();
    loadRequested().then(() => { if (parse(baseRoute).view === 'added' && !$app.querySelector('#addTk:focus')) render(); });
  }

  // ---------- Search (header button, "/" or Ctrl+K) ----------
  let searchIndex = null;
  let searchOpen = false;
  const HE_RE = /[֐-׿]/;
  const normHe = (s) => String(s || '').replace(/[֑-ׇ"'׳״\-.]/g, '').replace(/\s+/g, ' ').trim();
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function buildSearchIndex() {
    const items = Object.values(DATA.stocks).map((s) => ({
      kind: isEtf(s) ? 'etf' : 'stock', id: s.ticker, tk: s.ticker.toLowerCase(), tkBase: s.ticker.toLowerCase().replace(/\.ta$/, ''),
      nl: (s.name || '').toLowerCase(), he: normHe(s.name_he), s, weight: Math.log10(1 + (capUsd(s) || 0)),
    }));
    Object.keys(categories).forEach((n) => items.push({ kind: 'theme', id: n, tk: '', tkBase: '', nl: n.toLowerCase(), he: '', weight: 13 }));
    searchIndex = items;
  }
  /** Characters of q in order inside hay, packed tightly: a simple typo-tolerant match ("nvdia" -> "nvidia"). */
  function fuzzySpan(hay, q) {
    let best = 0;
    for (let start = hay.indexOf(q[0]); start >= 0 && start < hay.length; start = hay.indexOf(q[0], start + 1)) {
      let j = start, ok = true;
      for (let i = 1; i < q.length; i++) { j = hay.indexOf(q[i], j + 1); if (j < 0) { ok = false; break; } }
      if (!ok) break;
      const span = j - start + 1;
      if (span <= q.length * 1.7) { const sc = 260 - span * 4 + (start === 0 || hay[start - 1] === ' ' ? 40 : 0); best = Math.max(best, sc); }
    }
    return best;
  }
  function scoreItem(it, q, qHe) {
    let sc = 0;
    if (it.tk) {
      if (it.tk === q || it.tkBase === q) sc = 1000;
      else if (it.tk.startsWith(q)) sc = 820 - (it.tk.length - q.length) * 12;
      else if (q.length >= 2 && it.tk.includes(q)) sc = 420;
    }
    if (it.nl && !qHe) {
      if (it.nl.startsWith(q)) sc = Math.max(sc, 720);
      else if (new RegExp('(^|[\\s\\-&(.])' + escRe(q)).test(it.nl)) sc = Math.max(sc, 620);
      else if (q.length >= 3 && it.nl.includes(q)) sc = Math.max(sc, 380);
      else if (q.length >= 3 && !sc) sc = fuzzySpan(it.nl, q);
    }
    if (qHe && it.he) {
      if (it.he.startsWith(qHe)) sc = Math.max(sc, 760);
      else if (it.he.includes(' ' + qHe)) sc = Math.max(sc, 640);
      else if (it.he.includes(qHe)) sc = Math.max(sc, 500);
      else if (qHe.length >= 3) sc = Math.max(sc, fuzzySpan(it.he, qHe));
    }
    if (sc <= 0) return 0;
    return sc + it.weight * 4 + (it.kind === 'theme' ? 30 : 0);
  }
  function searchResults(raw) {
    const q = raw.trim().toLowerCase();
    if (!searchIndex) buildSearchIndex();
    if (!q) {
      const starred = watch.map((tk) => searchIndex.find((it) => it.id === tk)).filter(Boolean).slice(0, 5);
      const big = searchIndex.filter((it) => it.kind === 'stock' && it.s.sp500).sort((a, b) => b.weight - a.weight).filter((it) => !starred.includes(it)).slice(0, 7 - starred.length);
      return [...starred, ...big];
    }
    const qHe = HE_RE.test(q) ? normHe(q) : '';
    return searchIndex.map((it) => [it, scoreItem(it, q, qHe)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 12).map((x) => x[0]);
  }
  function badgesHtml(it) {
    if (it.kind === 'theme') return '<span class="s-badge theme">Theme</span>';
    const s = it.s, b = [];
    b.push(isEtf(s) ? '<span class="s-badge etf">ETF</span>' : '<span class="s-badge">Stock</span>');
    if (s.il) b.push(`<span class="s-badge il" title="${esc(IL_TABS[s.il])}">🇮🇱</span>`);
    if (s.added) b.push('<span class="s-badge added">Added</span>');
    return b.join('');
  }
  function openSearch(prefill) {
    if (!DATA) return;
    if (searchOpen) { document.getElementById('sInput').focus(); return; }
    searchOpen = true;
    const root = document.createElement('div');
    root.id = 'searchRoot';
    root.innerHTML = `<div class="search-backdrop" data-sbd><div class="search-panel" role="dialog" aria-modal="true" aria-label="Search stocks, ETFs and themes">
      <div class="search-input">${SEARCH_ICON}<input id="sInput" type="text" placeholder="Search a ticker, company or theme… (English or עברית)" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="sList" aria-autocomplete="list"><button type="button" class="s-esc" data-sclose aria-label="Close search">Esc</button></div>
      <div class="s-head" id="sHead"></div>
      <ul class="search-list" id="sList" role="listbox" aria-label="Results"></ul>
      <div class="s-status" id="sStatus" role="status" hidden></div>
      <div class="search-foot"><span class="s-keys"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close</span><a href="#/added" data-sgo>➕ Added by you →</a></div>
    </div></div>`;
    document.body.appendChild(root);
    const input = document.getElementById('sInput');
    const list = document.getElementById('sList');
    const head = document.getElementById('sHead');
    const status = document.getElementById('sStatus');
    let items = [], sel = 0;
    const draw = () => {
      const q = input.value;
      const res = searchResults(q);
      const tq = q.trim().toUpperCase();
      items = res.map((it) => ({ type: 'go', it }));
      const exact = res.some((it) => it.kind !== 'theme' && (it.id === tq));
      if (tq && looksLikeTicker(tq) && !exact && !stock(tq)) items.push({ type: 'add', tk: tq });
      head.textContent = q.trim() ? (res.length ? '' : 'No matches') : (watch.length ? 'Your watchlist and the biggest companies' : 'Biggest companies');
      head.hidden = !head.textContent;
      sel = Math.min(sel, Math.max(0, items.length - 1));
      list.innerHTML = items.map((x, i) => {
        if (x.type === 'add') {
          const st = addedStatus(x.tk);
          const pend = addedList().some((a) => a.ticker === x.tk);
          const sub = st === 'not_found' ? 'requested before, but Yahoo had no data for it' : pend ? 'already requested · waiting for the next hourly update' : 'not on the site yet · added on the next hourly update';
          return `<li role="option" id="sopt${i}" class="s-item s-add${i === sel ? ' on' : ''}" data-i="${i}" aria-selected="${i === sel}"><span class="s-plus" aria-hidden="true">➕</span><span class="s-name"><b>Add ${esc(x.tk)} to the site</b><small>${esc(sub)}</small></span></li>`;
        }
        const it = x.it;
        if (it.kind === 'theme') {
          const t = themeSummary(it.id);
          return `<li role="option" id="sopt${i}" class="s-item${i === sel ? ' on' : ''}" data-i="${i}" aria-selected="${i === sel}"><span class="s-tk s-emoji" aria-hidden="true">${esc(iconFor(it.id))}</span><span class="s-name"><b>${esc(it.id)}</b><small>${t.count} stocks · 1Y avg ${isNum(t.avg1y) ? signed(t.avg1y, 1) : '—'}</small></span><span class="s-badges">${badgesHtml(it)}</span><span class="s-px"></span></li>`;
        }
        const s = it.s;
        return `<li role="option" id="sopt${i}" class="s-item${i === sel ? ' on' : ''}" data-i="${i}" aria-selected="${i === sel}"><span class="s-tk">${esc(s.ticker)}</span><span class="s-name"><b>${esc(s.name)}</b>${s.name_he ? `<small class="he" dir="rtl" lang="he">${esc(s.name_he)}</small>` : `<small>${esc(isEtf(s) ? (s.etf_group || s.category || 'ETF') : (s.sector || ''))}</small>`}</span><span class="s-badges">${badgesHtml(it)}</span><span class="s-px">${pill(s.change_1d)}</span></li>`;
      }).join('');
      input.setAttribute('aria-activedescendant', items.length ? 'sopt' + sel : '');
      status.hidden = true;
    };
    const move = (d) => {
      if (!items.length) return;
      sel = (sel + d + items.length) % items.length;
      list.querySelectorAll('.s-item').forEach((li) => { const on = +li.dataset.i === sel; li.classList.toggle('on', on); li.setAttribute('aria-selected', String(on)); });
      input.setAttribute('aria-activedescendant', 'sopt' + sel);
      const el = document.getElementById('sopt' + sel); if (el) el.scrollIntoView({ block: 'nearest' });
    };
    const choose = async (i) => {
      const x = items[i];
      if (!x) return;
      if (x.type === 'add') {
        status.hidden = false; status.className = 's-status'; status.textContent = `Requesting ${x.tk}…`;
        const r = await requestTicker(x.tk);
        if (!searchOpen) return;
        status.className = 's-status ' + (r.ok ? 'ok' : 'bad');
        status.innerHTML = `${esc(r.message)} ${r.ok ? '<a href="#/added" data-sgo>See “Added by you” →</a>' : ''}`;
        return;
      }
      closeSearch();
      location.hash = x.it.kind === 'theme' ? '#/theme/' + encodeURIComponent(x.it.id) : '#/stock/' + encodeURIComponent(x.it.id);
    };
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
    });
    list.addEventListener('mousemove', (e) => { const li = e.target.closest('.s-item'); if (li && +li.dataset.i !== sel) { sel = +li.dataset.i; move(0); } });
    list.addEventListener('click', (e) => { const li = e.target.closest('.s-item'); if (li) choose(+li.dataset.i); });
    root.addEventListener('click', (e) => {
      if (e.target.matches('[data-sbd]') || e.target.closest('[data-sclose]')) closeSearch();
      else if (e.target.closest('[data-sgo]')) closeSearch();
    });
    if (prefill) input.value = prefill;
    draw();
    input.focus();
    loadRequested();
  }
  function closeSearch() {
    const r = document.getElementById('searchRoot');
    if (r) r.remove();
    searchOpen = false;
  }
  document.getElementById('searchBtn').addEventListener('click', () => openSearch());
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey) && !e.altKey) { e.preventDefault(); if (searchOpen) closeSearch(); else openSearch(); return; }
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openSearch(); }
  });

  // ---------- Screener ----------
  const K_SCREENS = 'st.screens.v1';
  const SC_KEYS = ['type', 'grp', 'peMin', 'peMax', 'divMin', 'capMin', 'd1Min', 'd1Max', 'm1Min', 'm1Max', 'ytdMin', 'ytdMax', 'y1Min', 'y1Max', 'hiMin', 'hiMax', 'loMin', 'loMax', 'erMax', 'ma'];
  const SC_PRESETS = [
    { id: 'cheap-div', label: '💵 Cheap & paying dividends', desc: 'Stocks with a P/E between 0 and 15 that yield 3% or more.', rules: { type: 'stock', peMin: '0', peMax: '15', divMin: '3' } },
    { id: 'near-low', label: '📉 Near 52-week low', desc: 'Stocks trading within 10% of their 52-week low.', rules: { type: 'stock', loMax: '10' } },
    { id: 'momentum', label: '🚀 Strong momentum', desc: 'Up 25%+ over a year, up over the last month, above the 50-day average and within 10% of the 52-week high.', rules: { type: 'stock', y1Min: '25', m1Min: '0', hiMax: '10', ma: 'above50' } },
    { id: 'big-steady', label: '🏛️ Big & steady', desc: 'Over $100B in market value, a 1%+ dividend, P/E under 30 and a 1-year move between −10% and +40%.', rules: { type: 'stock', capMin: '1e11', divMin: '1', peMax: '30', y1Min: '-10', y1Max: '40' } },
    { id: 'cheap-etf', label: '🪙 Low-cost ETFs', desc: 'ETFs with an expense ratio of 0.10% or less and at least $1B in assets.', rules: { type: 'etf', erMax: '0.1', capMin: '1e9' } },
  ];
  const MA_OPTS = [['', 'Any'], ['above50', 'Price above 50-day avg'], ['below50', 'Price below 50-day avg'], ['above200', 'Price above 200-day avg'], ['below200', 'Price below 200-day avg'], ['golden', '50-day above 200-day'], ['death', '50-day below 200-day']];
  const CAP_OPTS = [['', 'Any'], ['3e8', '$300M'], ['1e9', '$1B'], ['1e10', '$10B'], ['5e10', '$50B'], ['1e11', '$100B'], ['5e11', '$500B'], ['1e12', '$1T']];
  const rulesFromQuery = (query) => { const r = {}; SC_KEYS.forEach((k) => { const v = query.get(k); if (v != null && v !== '') r[k] = v.slice(0, 40); }); return r; };
  const sameRules = (a, b) => { const ka = Object.keys(a).filter((k) => a[k] !== '' && a[k] != null), kb = Object.keys(b).filter((k) => b[k] !== '' && b[k] != null); return ka.length === kb.length && ka.every((k) => String(a[k]) === String(b[k])); };
  const savedScreens = () => { const v = store.get(K_SCREENS, []); return Array.isArray(v) ? v.filter((x) => x && x.name && x.rules) : []; };
  const hasMA = () => Object.values(DATA.stocks).some((s) => isNum(s.sma50));
  function screenPass(s, r) {
    const n = (k) => { const v = parseFloat(r[k]); return isNum(v) ? v : null; };
    const between = (val, lo, hi) => (lo == null && hi == null) || (isNum(val) && (lo == null || val >= lo) && (hi == null || val <= hi));
    const etf = isEtf(s);
    if (r.type === 'stock' && etf) return false;
    if (r.type === 'etf' && !etf) return false;
    if (r.type === 'israel' && !s.il) return false;
    if (r.grp) {
      const i = r.grp.indexOf(':'), kind = r.grp.slice(0, i), v = r.grp.slice(i + 1);
      if (kind === 'sec' && s.sector !== v) return false;
      if (kind === 'theme' && !(categories[v] || []).includes(s.ticker)) return false;
      if (kind === 'etf' && s.etf_group !== v) return false;
    }
    if (!between(s.pe, n('peMin'), n('peMax'))) return false;
    if (n('divMin') != null && !((s.dividend_yield || 0) >= n('divMin'))) return false;
    if (n('capMin') != null && !(capUsd(s) >= n('capMin'))) return false;
    if (!between(s.change_1d, n('d1Min'), n('d1Max'))) return false;
    if (!between(s.return_1m, n('m1Min'), n('m1Max'))) return false;
    if (!between(s.return_ytd, n('ytdMin'), n('ytdMax'))) return false;
    if (!between(s.return_1y, n('y1Min'), n('y1Max'))) return false;
    const offHi = isNum(s.high_52w) && s.high_52w > 0 && isNum(s.price) ? (1 - s.price / s.high_52w) * 100 : null;
    const offLo = isNum(s.low_52w) && s.low_52w > 0 && isNum(s.price) ? (s.price / s.low_52w - 1) * 100 : null;
    if (!between(offHi, n('hiMin'), n('hiMax'))) return false;
    if (!between(offLo, n('loMin'), n('loMax'))) return false;
    if (n('erMax') != null && !(isNum(s.expense_ratio) && s.expense_ratio <= n('erMax'))) return false;
    if (r.ma) {
      const p = s.price, a50 = s.sma50, a200 = s.sma200;
      const pair = { above50: [p, a50], below50: [p, a50], above200: [p, a200], below200: [p, a200], golden: [a50, a200], death: [a50, a200] }[r.ma];
      if (!pair || !pair.every(isNum)) return false;
      const up = r.ma === 'above50' || r.ma === 'above200' || r.ma === 'golden';
      if (up ? !(pair[0] > pair[1]) : !(pair[0] < pair[1])) return false;
    }
    return true;
  }
  function viewScreener(query) {
    setNav('screener');
    const r = rulesFromQuery(query);
    const all = Object.values(DATA.stocks);
    const ma = hasMA();
    const sectors = [...new Set(all.filter((s) => !isEtf(s) && s.sector).map((s) => s.sector))].sort();
    const etfG = Object.keys(etfGroups());
    const active = SC_PRESETS.find((p) => sameRules(p.rules, r));
    const saved = savedScreens();
    const activeSaved = !active && saved.find((x) => sameRules(x.rules, r));
    const etfMode = r.type === 'etf';
    const table = stockTable('scTable', etfMode ? ETF_COLS : cols('ticker', 'group', 'price', 'change_1d', 'return_1m', 'return_ytd', 'return_1y', 'market_cap', 'pe', 'dividend_yield', 'range', 'spark'), '__screener', { pageSize: 50 });
    const num = (k, ph, step) => `<input type="number" inputmode="decimal" step="${step || 'any'}" data-k="${k}" placeholder="${ph}" value="${esc(r[k] || '')}" aria-label="${k}">`;
    const rng = (label, a, b, unit) => `<div class="sc-rule"><span class="sc-lbl">${label}</span><div class="sc-rng">${num(a, 'min')}<span class="muted">to</span>${num(b, 'max')}${unit ? `<span class="muted sc-unit">${unit}</span>` : ''}</div></div>`;
    const opt = (v, l, cur) => `<option value="${esc(v)}"${cur === v ? ' selected' : ''}>${esc(l)}</option>`;
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>Screener</h1><p>Filter all ${all.length} stocks and ETFs with your own rules. Everything runs in your browser; the rules live in the page address, so you can bookmark a screen.</p></div>
      </div>
      <div class="sc-presets" aria-label="Presets">
        ${SC_PRESETS.map((p) => `<button type="button" class="pick-chip${active === p ? ' on' : ''}" data-preset="${p.id}" title="${esc(p.desc)}">${esc(p.label)}</button>`).join('')}
        ${saved.map((x, i) => `<span class="pick-chip saved${activeSaved === x ? ' on' : ''}"><button type="button" data-saved="${i}" title="Your saved screen">💾 ${esc(x.name)}</button><button type="button" class="sc-del" data-del-saved="${i}" aria-label="Delete saved screen ${esc(x.name)}">×</button></span>`).join('')}
      </div>
      ${active ? `<p class="sc-desc muted">${esc(active.desc)}</p>` : ''}
      <section class="panel sc-panel" id="scPanel" aria-label="Screener rules">
        <div class="sc-grid">
          <div class="sc-rule"><span class="sc-lbl">Type</span><div class="seg sc-type" role="radiogroup" aria-label="Type">${[['', 'All'], ['stock', 'Stocks'], ['etf', 'ETFs'], ['israel', 'Israel 🇮🇱']].map(([v, l]) => `<button type="button" role="radio" data-type="${v}" class="${(r.type || '') === v ? 'on' : ''}" aria-checked="${(r.type || '') === v}">${l}</button>`).join('')}</div></div>
          <div class="sc-rule"><span class="sc-lbl">Sector, theme or ETF group</span><div class="field"><select data-k="grp" aria-label="Sector, theme or ETF group">${opt('', 'Any', r.grp || '')}
            <optgroup label="Sectors">${sectors.map((x) => opt('sec:' + x, x, r.grp)).join('')}</optgroup>
            <optgroup label="Themes">${Object.keys(categories).map((x) => opt('theme:' + x, iconFor(x) + ' ' + x, r.grp)).join('')}</optgroup>
            <optgroup label="ETF groups">${etfG.map((x) => opt('etf:' + x, x, r.grp)).join('')}</optgroup></select></div></div>
          ${rng('P/E ratio', 'peMin', 'peMax')}
          <div class="sc-rule"><span class="sc-lbl">Dividend yield at least</span><div class="sc-rng">${num('divMin', 'any', '0.5')}<span class="muted sc-unit">%</span></div></div>
          <div class="sc-rule"><span class="sc-lbl">Market cap at least <span class="muted">(USD · ETFs: assets)</span></span><div class="field"><select data-k="capMin" aria-label="Minimum market cap">${CAP_OPTS.map(([v, l]) => opt(v, l, r.capMin || '')).join('')}</select></div></div>
          ${rng('Today (1D)', 'd1Min', 'd1Max', '%')}
          ${rng('1 month', 'm1Min', 'm1Max', '%')}
          ${rng('Year to date', 'ytdMin', 'ytdMax', '%')}
          ${rng('1 year', 'y1Min', 'y1Max', '%')}
          ${rng('Below 52-week high by', 'hiMin', 'hiMax', '%')}
          ${rng('Above 52-week low by', 'loMin', 'loMax', '%')}
          <div class="sc-rule"><span class="sc-lbl">Expense ratio at most <span class="muted">(ETFs)</span></span><div class="sc-rng">${num('erMax', 'any', '0.05')}<span class="muted sc-unit">%</span></div></div>
          ${ma ? `<div class="sc-rule"><span class="sc-lbl">Moving averages</span><div class="field"><select data-k="ma" aria-label="Moving average rule">${MA_OPTS.map(([v, l]) => opt(v, l, r.ma || '')).join('')}</select></div></div>` : ''}
        </div>
        <div class="sc-actions">
          <button class="btn ghost sm" type="button" id="scReset">Reset</button>
          <button class="btn sm" type="button" id="scSave">💾 Save screen</button>
          <button class="btn ghost sm" type="button" id="scCopy">🔗 Copy link</button>
          <span class="result-count" id="scCount" aria-live="polite"></span>
        </div>
      </section>
      ${table.html}
      <p class="muted" style="font-size:12.5px;margin-top:10px">Returns are in each stock’s own currency; market cap converts Tel Aviv stocks to dollars at the current rate. A rule skips tickers that don’t have that number (for example, P/E rules leave out ETFs and loss-making companies). ${ma ? 'Moving averages are simple averages of the daily closes.' : ''}</p>`;

    const render = table.mount(() => all.filter((s) => screenPass(s, r)).map((s) => ({ tk: s.ticker, s })), '<div class="empty" style="padding:28px 0">Nothing passes all these rules. Loosen one or two.</div>');
    const count = () => { const n = render(); document.getElementById('scCount').textContent = `${n.toLocaleString('en-US')} of ${all.length.toLocaleString('en-US')} match`; };
    count();
    const commit = (rerender) => {
      const hash = setQuery('screener', r);
      if (rerender) { viewScreener(parse(hash).query); return; }
      count();
      // a preset chip stays highlighted only while the rules still match it
      const p = SC_PRESETS.find((x) => sameRules(x.rules, r));
      document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', !!p && b.dataset.preset === p.id));
    };
    let t = null;
    const panel = document.getElementById('scPanel');
    panel.addEventListener('input', (e) => {
      const k = e.target.dataset.k;
      if (!k) return;
      r[k] = e.target.value.trim();
      if (!r[k]) delete r[k];
      clearTimeout(t); t = setTimeout(() => commit(false), 160);
    });
    panel.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.type) r.type = b.dataset.type; else delete r.type;
      commit(true); // ETF mode swaps the table columns
    }));
    document.getElementById('scReset').addEventListener('click', () => { SC_KEYS.forEach((k) => delete r[k]); commit(true); });
    document.getElementById('scSave').addEventListener('click', () => {
      const name = (prompt('Name this screen:', active ? active.label.replace(/^\S+\s/, '') + ' (mine)' : 'My screen') || '').trim().slice(0, 40);
      if (!name) return;
      const list = savedScreens().filter((x) => x.name.toLowerCase() !== name.toLowerCase());
      list.push({ name, rules: Object.assign({}, r) });
      store.set(K_SCREENS, list.slice(-20));
      toast(`Saved “${name}” in this browser`);
      commit(true);
    });
    document.getElementById('scCopy').addEventListener('click', () => {
      const url = location.href;
      const done = () => toast('Link copied: bookmark or share it');
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => prompt('Copy this link:', url));
      else prompt('Copy this link:', url);
    });
    document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      const p = SC_PRESETS.find((x) => x.id === b.dataset.preset);
      SC_KEYS.forEach((k) => delete r[k]);
      if (!(active && active.id === p.id)) Object.assign(r, p.rules);
      commit(true);
    }));
    document.querySelectorAll('[data-saved]').forEach((b) => b.addEventListener('click', () => {
      const x = savedScreens()[+b.dataset.saved];
      if (!x) return;
      SC_KEYS.forEach((k) => delete r[k]);
      Object.assign(r, rulesFromQuery(new URLSearchParams(x.rules)));
      commit(true);
    }));
    document.querySelectorAll('[data-del-saved]').forEach((b) => b.addEventListener('click', () => {
      const list = savedScreens();
      const x = list[+b.dataset.delSaved];
      if (!x || !confirm(`Delete the saved screen “${x.name}”?`)) return;
      list.splice(+b.dataset.delSaved, 1);
      store.set(K_SCREENS, list);
      commit(true);
    }));
  }

  // ---------- Technical summary (for the AI chart analyzer and the chart overlay) ----------
  function smaSeries(vals, n) {
    const out = new Array(vals.length).fill(null);
    let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }
  function rsi14(vals) {
    const n = 14;
    if (vals.length <= n) return null;
    let gain = 0, loss = 0;
    for (let i = 1; i <= n; i++) { const d = vals[i] - vals[i - 1]; if (d > 0) gain += d; else loss -= d; }
    gain /= n; loss /= n;
    for (let i = n + 1; i < vals.length; i++) {
      const d = vals[i] - vals[i - 1];
      gain = (gain * (n - 1) + Math.max(d, 0)) / n;
      loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    }
    return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  function stdev(a) { if (a.length < 2) return null; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) * (y - m), 0) / (a.length - 1)); }
  /** Swing highs/lows near the current price: rough support (below) and resistance (above), up to 2 each. */
  function swingLevels(v) {
    const n = v.length, last = v[n - 1];
    const k = Math.max(2, Math.round(n / 25));
    const highs = [], lows = [];
    for (let i = 1; i < n - 1; i++) {
      const lo = Math.max(0, i - k), hi = Math.min(n - 1, i + k);
      if (hi - i < Math.min(k, 2)) continue; // a pivot needs a few bars after it
      const win = v.slice(lo, hi + 1);
      if (v[i] === Math.max(...win)) highs.push(v[i]);
      if (v[i] === Math.min(...win)) lows.push(v[i]);
    }
    const pickLevels = (arr, above) => {
      const c = arr.filter((x) => (above ? x > last * 1.003 : x < last * 0.997)).sort((a, b) => (above ? a - b : b - a));
      const out = [];
      c.forEach((x) => { if (!out.some((y) => Math.abs(y / x - 1) < 0.015)) out.push(x); });
      return out.slice(0, 2);
    };
    let support = pickLevels(lows, false), resistance = pickLevels(highs, true);
    const mn = Math.min(...v), mx = Math.max(...v);
    if (!support.length && mn < last * 0.997) support = [mn];
    if (!resistance.length && mx > last * 1.003) resistance = [mx];
    return { support, resistance };
  }
  const pctDiff = (a, b) => (isNum(a) && isNum(b) && b ? (a / b - 1) * 100 : null);
  const rnd2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : undefined);
  /** Everything the AI gets: computed here from the detail file, never the whole series. */
  function techSummary(s, d, range, pts) {
    const daily = (d.history_1y || []).filter((p) => isNum(p[1]));
    const dv = daily.map((p) => p[1]);
    const ser = pts.filter((p) => isNum(p[1]));
    const v = ser.map((p) => p[1]);
    if (v.length < 5) return null;
    const last = v[v.length - 1], first = v[0];
    const meanLast = (arr, n) => (arr.length >= n ? arr.slice(-n).reduce((a, b) => a + b, 0) / n : null);
    const sma20 = meanLast(dv, 20), sma50 = meanLast(dv, 50) || s.sma50, sma200 = meanLast(dv, 200) || s.sma200;
    const s50 = smaSeries(dv, 50);
    const s50ago = s50.length > 21 ? s50[s50.length - 21] : null;
    const weekly = range === '5Y';
    const rets = [];
    for (let i = 1; i < v.length; i++) if (v[i - 1] > 0) rets.push(Math.log(v[i] / v[i - 1]));
    const sd = stdev(rets);
    let peak = v[0], mdd = 0;
    v.forEach((x) => { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); });
    const lv = swingLevels(v);
    const step = (v.length - 1) / 29;
    const closes = v.length > 30 ? Array.from({ length: 30 }, (_, i) => v[Math.round(i * step)]) : v.slice();
    const stats = {
      last, first, change_pct: pctDiff(last, first), days: v.length,
      sma20, sma50, sma200,
      pct_vs_sma20: pctDiff(last, sma20), pct_vs_sma50: pctDiff(last, sma50), pct_vs_sma200: pctDiff(last, sma200),
      sma50_slope_pct: pctDiff(s50[s50.length - 1], s50ago),
      sma_cross: isNum(sma50) && isNum(sma200) ? (sma50 > sma200 ? '50-day average is above the 200-day average' : '50-day average is below the 200-day average') : undefined,
      rsi14: rsi14(dv.length > 15 ? dv : v),
      high_52w: s.high_52w, low_52w: s.low_52w,
      pct_from_52w_high: pctDiff(s.price, s.high_52w), pct_from_52w_low: pctDiff(s.price, s.low_52w),
      range_high: Math.max(...v), range_low: Math.min(...v),
      volatility_annual_pct: isNum(sd) ? sd * Math.sqrt(weekly ? 52 : 252) * 100 : null,
      avg_daily_move_pct: !weekly && rets.length ? (rets.reduce((a, b) => a + Math.abs(b), 0) / rets.length) * 100 : null,
      max_drawdown_pct: mdd * 100,
      up_days_pct: rets.length ? (rets.filter((x) => x > 0).length / rets.length) * 100 : null,
      support: lv.support, resistance: lv.resistance,
    };
    Object.keys(stats).forEach((k) => {
      if (Array.isArray(stats[k])) stats[k] = stats[k].map(rnd2);
      else if (typeof stats[k] === 'number') stats[k] = rnd2(stats[k]);
      else if (stats[k] == null) delete stats[k];
    });
    // Overlay lines: daily SMAs for 1M/6M/1Y; for 5Y (weekly bars) 10- and 40-week averages (about 50 and 200 days).
    let ov50 = [], ov200 = [];
    if (weekly) {
      const a = smaSeries(v, 10), b = smaSeries(v, 40);
      ov50 = ser.map((p, i) => [p[0], a[i]]); ov200 = ser.map((p, i) => [p[0], b[i]]);
    } else {
      const s200 = smaSeries(dv, 200);
      const from = ser[0][0];
      daily.forEach((p, i) => { if (p[0] >= from) { ov50.push([p[0], s50[i]]); ov200.push([p[0], s200[i]]); } });
    }
    return {
      payload: { ticker: s.ticker, name: s.name, type: s.type, range, currency: s.currency || 'USD', from: ser[0][0], to: ser[ser.length - 1][0], stats, closes: closes.map(rnd2) },
      overlay: { sma50: ov50.filter((p) => isNum(p[1])), sma200: ov200.filter((p) => isNum(p[1])), support: stats.support || [], resistance: stats.resistance || [], weekly },
    };
  }
  const AI_SECTION_ICONS = { Trend: '📈', Momentum: '⚡', 'Key levels': '🎯', 'Volatility & risk': '🌊', 'What to watch': '👀' };
  const STAT_LABELS = { last: 'Last close', change_pct: 'Change over range %', sma20: '20-day avg', sma50: '50-day avg', sma200: '200-day avg', rsi14: 'RSI (14)', pct_from_52w_high: 'From 52W high %', pct_from_52w_low: 'From 52W low %', volatility_annual_pct: 'Volatility (yearly) %', max_drawdown_pct: 'Max drawdown %', support: 'Support', resistance: 'Resistance' };
  function aiChartHtml(res, payload) {
    const st = (payload && payload.stats) || {};
    const facts = Object.keys(STAT_LABELS).filter((k) => st[k] != null && !(Array.isArray(st[k]) && !st[k].length))
      .map((k) => `<div><span>${STAT_LABELS[k]}</span><b class="num">${Array.isArray(st[k]) ? st[k].join(' · ') : st[k]}</b></div>`).join('');
    return `<div class="ai-panel">
      <div class="ai-head"><span class="ai-title">🤖 AI chart read <span class="muted">· ${esc(res.range)}</span></span><span class="ai-label">${AI_LABEL}</span></div>
      ${res.summary ? `<p class="ai-summary">${mdInline(esc(res.summary))}</p>` : ''}
      <div class="ai-grid">${(res.sections || []).map((sec) => `<div class="ai-card"><h5><span aria-hidden="true">${AI_SECTION_ICONS[sec.title] || '•'}</span> ${esc(sec.title)}</h5>${mdToHtml(sec.body)}</div>`).join('')}</div>
      <details class="ai-facts"><summary>Numbers the AI was given</summary><div class="ai-facts-grid">${facts}</div></details>
      <div class="ai-foot muted">${esc(res.model || '')}${res.generated_at ? ' · ' + esc(fmtWhen(res.generated_at)) : ''} · uses only the numbers above, computed from the price history</div>
    </div>`;
  }

  // ---------- 📷 Chart AI: upload a picture of any chart (#/upload) ----------
  // The image is shrunk in the browser (canvas, ≤1280px, JPEG 0.85), sent once to /analyze-image and never stored.
  // History keeps only the text of the last 5 reads plus a tiny thumbnail, in localStorage.
  const K_UPLOAD_HIST = 'st.chartAi.history.v1';
  const UPLOAD_MAX_SIDE = 1280;
  const UPLOAD_MAX_CHARS = 1400000; // the Worker rejects data URLs over 1.5M characters
  const up = { img: null, thumb: null, info: '', note: '', busy: false, result: null, error: null, ctrl: null };
  const VERDICT = {
    Bullish: { cls: 'bull', icon: '🟢', label: 'Bullish' },
    Bearish: { cls: 'bear', icon: '🔴', label: 'Bearish' },
    'Neutral / unclear': { cls: 'neutral', icon: '⚪', label: 'Neutral / unclear' },
  };
  const uploadHistory = () => { const v = store.get(K_UPLOAD_HIST, []); return Array.isArray(v) ? v.filter((h) => h && typeof h === 'object' && h.id) : []; };
  function saveUploadHistory(list) {
    list = list.slice(0, 5);
    if (store.set(K_UPLOAD_HIST, list)) return;
    store.set(K_UPLOAD_HIST, list.map((h) => Object.assign({}, h, { thumb: null }))); // storage full: drop the thumbnails
  }

  function loadImageEl(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  function drawScaled(img, maxSide, quality) {
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    const k = Math.min(1, maxSide / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); // transparent PNGs → white, not black
    g.drawImage(img, 0, 0, w, h);
    return { url: c.toDataURL('image/jpeg', quality), w, h };
  }
  /** Shrink and compress a picked/pasted/dropped image; returns {img, thumb, info}. */
  async function prepImage(blob) {
    if (!blob || !/^image\//.test(blob.type || '')) throw new Error('That file isn’t an image. Please pick a screenshot or photo of a chart (JPEG, PNG, WebP…).');
    if (blob.size > 30 * 1024 * 1024) throw new Error('That image is huge (over 30 MB). Please use a smaller screenshot.');
    let img;
    try { img = await loadImageEl(blob); } catch (e) { throw new Error('Couldn’t open that image. Try a JPEG or PNG screenshot.'); }
    let out = drawScaled(img, UPLOAD_MAX_SIDE, 0.85);
    for (const [side, q] of [[1280, 0.7], [1024, 0.7], [900, 0.6]]) { if (out.url.length <= UPLOAD_MAX_CHARS) break; out = drawScaled(img, side, q); }
    if (out.url.length > UPLOAD_MAX_CHARS) throw new Error('That image is still too big after shrinking it. Try a smaller screenshot.');
    const thumb = drawScaled(img, 160, 0.6).url;
    const kb = Math.round((out.url.length * 3) / 4 / 1024);
    return { img: out.url, thumb, info: `${out.w}×${out.h} · ${kb} KB (shrunk in your browser)` };
  }
  async function takeImage(blob) {
    if (up.busy) return;
    up.error = null; up.result = null;
    try { Object.assign(up, await prepImage(blob)); } catch (e) { up.img = null; up.thumb = null; up.error = { message: e.message }; }
    if (parse(baseRoute).view === 'upload') renderUpload();
  }

  const confTag = (c) => `<span class="conf-tag c-${esc(c)}">${esc(c)}</span>`;
  const levelChips = (arr, cls) => arr.map((v) => `<span class="lvl ${cls} num">${esc(v)}</span>`).join('');
  function uploadResultHtml(r) {
    if (!r.is_chart) {
      return `<div class="ai-panel up-notchart" role="status"><span class="up-nc-icon" aria-hidden="true">🤔</span><div><b>This doesn’t look like a price chart.</b><p>${esc(r.message)}</p><p class="muted">Try a screenshot of a stock, ETF, crypto or index chart, with the price axis visible if you can.</p></div></div>`;
    }
    const a = r.analysis, v = VERDICT[a.signal] || VERDICT['Neutral / unclear'];
    const p = a.price || {};
    const facts = [
      a.asset ? ['Asset', a.asset] : ['Asset', 'can’t read'],
      ['Timeframe', a.timeframe || 'can’t read'],
      a.chart_type ? ['Chart', a.chart_type] : null,
      isNum(p.first) && isNum(p.last) ? ['Move', `${p.first} → ${p.last}${p.first ? ` (${signed(((p.last / p.first) - 1) * 100, 0)})` : ''}`] : null,
      isNum(p.low) && isNum(p.high) ? ['Range', `${p.low} – ${p.high}`] : null,
    ].filter(Boolean);
    const card = (icon, title, body) => (body ? `<div class="ai-card"><h5><span aria-hidden="true">${icon}</span> ${esc(title)}</h5>${body}</div>` : '');
    const patterns = a.patterns && a.patterns.length
      ? `<ul class="pat-list">${a.patterns.map((x) => `<li><b>${esc(x.name)}</b> ${confTag(x.confidence)}${x.detail ? `<div>${esc(x.detail)}</div>` : ''}</li>`).join('')}</ul>`
      : '<p class="muted">No clear pattern the AI was confident about.</p>';
    const levels = (a.support.length || a.resistance.length ? `<div class="lvl-row">${a.resistance.length ? `<span class="lvl-k">Resistance</span>${levelChips(a.resistance, 'res')}` : ''}</div><div class="lvl-row">${a.support.length ? `<span class="lvl-k">Support</span>${levelChips(a.support, 'sup')}` : ''}</div>` : '') + (a.key_levels ? `<p>${esc(a.key_levels)}</p>` : '');
    return `<div class="ai-panel up-result">
      <div class="verdict ${v.cls}">
        <div class="verdict-main"><span class="verdict-icon" aria-hidden="true">${v.icon}</span><div><div class="verdict-k">Technical signal</div><div class="verdict-v">${esc(v.label)}</div></div></div>
        <span class="verdict-conf">${esc(a.confidence)} confidence</span>
      </div>
      ${a.one_line ? `<p class="ai-summary">${esc(a.one_line)}</p>` : ''}
      <div class="buysell"><h5>💬 Should I buy or sell?</h5><p>${esc(r.buy_or_sell.answer)}</p><p class="muted">${esc(r.buy_or_sell.caveat)}</p></div>
      <div class="ai-grid">
        ${card('🖼️', 'What it shows', `<div class="up-facts">${facts.map(([k, val]) => `<span><i>${esc(k)}</i>${esc(val)}</span>`).join('')}</div>${a.what_it_shows ? `<p>${esc(a.what_it_shows)}</p>` : ''}`)}
        ${card('📈', 'Trend', `<p><span class="dir-tag d-${esc(a.trend_direction)}">${esc(a.trend_direction)}</span> ${esc(a.trend)}</p>`)}
        ${card('🧩', 'Patterns', patterns)}
        ${card('🎯', 'Key levels', levels || '<p class="muted">Can’t read clear levels from the axis.</p>')}
        ${a.momentum_volume ? card('⚡', 'Momentum & volume', `<p>${esc(a.momentum_volume)}</p>`) : ''}
      </div>
      ${a.what_would_change_it ? `<div class="up-change"><h5>🔄 What would change the picture</h5><p>${esc(a.what_would_change_it)}</p></div>` : ''}
      <div class="up-actions"><button class="btn sm ai-btn" type="button" id="upCoach">🎩 Ask the Value Coach about this</button></div>
      <p class="up-disclaimer">⚠️ AI-generated from a picture. It can misread charts, axes and numbers, so double-check anything important. Educational only, not personal financial advice.</p>
      <div class="ai-foot muted">${esc(r.model || '')}${r.generated_at ? ' · ' + esc(fmtWhen(r.generated_at)) : ''}</div>
    </div>`;
  }
  function uploadHistoryHtml() {
    const list = uploadHistory();
    if (!list.length) return '';
    return `<section class="panel up-hist"><div class="up-hist-head"><h3>🕘 Your recent chart reads <span class="muted">· last ${list.length}, saved in this browser only</span></h3><button class="btn sm ghost" type="button" id="upHistClear">Clear</button></div>
      <div class="up-hist-list">${list.map((h) => {
        const v = h.is_chart ? VERDICT[h.analysis.signal] || VERDICT['Neutral / unclear'] : null;
        const line = h.is_chart ? h.analysis.one_line || h.analysis.what_it_shows : h.message;
        return `<button type="button" class="up-hist-item${up.result && up.result.id === h.id ? ' on' : ''}" data-hist="${esc(h.id)}">
          ${h.thumb ? `<img src="${esc(h.thumb)}" alt="" width="64" height="40">` : '<span class="up-hist-ph" aria-hidden="true">📷</span>'}
          <span class="up-hist-txt"><span class="up-hist-top">${v ? `<span class="mini-verdict ${v.cls}">${v.icon} ${esc(v.label)}</span>` : '<span class="mini-verdict neutral">Not a chart</span>'}${h.is_chart && h.analysis.asset ? ` <b>${esc(h.analysis.asset)}</b>` : ''}<span class="muted"> · ${esc(timeAgo(h.generated_at))}</span></span><span class="up-hist-line">${esc(line || '')}</span></span>
        </button>`;
      }).join('')}</div></section>`;
  }
  function viewUpload(query) {
    setNav('upload');
    const n = query && query.get('note');
    if (n && !up.img && !up.busy) up.note = n.slice(0, 120); // from a stock's "Upload it" link
    renderUpload();
  }
  function renderUpload() {
    $app.innerHTML = `
      <div class="page-head"><div><h1>📷 Chart AI</h1><p>Upload a screenshot or photo of any price chart, from any site or app, and the AI explains what it shows and gives a technical verdict.</p></div></div>
      <div class="up-grid">
        <section class="panel up-in">
          <div class="drop${up.img ? ' has-img' : ''}" id="upDrop" tabindex="0" role="button" aria-label="Choose a chart image: drop, paste or click to pick a file">
            ${up.img ? `<img class="up-preview" src="${up.img}" alt="Your chart">` : `<div class="drop-empty"><span class="drop-icon" aria-hidden="true">🖼️</span><b>Drop a chart image here</b><span class="muted">or <u>choose a file</u> · on a phone, take a photo or pick from your gallery · or paste with <kbd>Ctrl</kbd>+<kbd>V</kbd></span></div>`}
          </div>
          <input type="file" id="upFile" accept="image/*" hidden>
          ${up.img ? `<div class="up-meta"><span class="muted">${esc(up.info)}</span><button class="btn sm ghost" type="button" id="upChange">Change image</button><button class="btn sm ghost" type="button" id="upRemove">Remove</button></div>` : ''}
          <div class="up-note"><label for="upNote">What is this chart? <span class="muted">(optional)</span></label><input id="upNote" maxlength="120" placeholder="e.g. TSLA, daily" value="${esc(up.note)}" autocomplete="off"></div>
          <button class="btn primary up-go" type="button" id="upGo"${!up.img || up.busy ? ' disabled' : ''}>${up.busy ? '<span class="ai-spin sm" aria-hidden="true"></span> Analyzing…' : '🤖 Analyze chart'}</button>
          <p class="up-privacy muted">🔒 The picture is shrunk in your browser and sent to the AI only for this one analysis. It is never stored. Max 10 images an hour.</p>
        </section>
        <section class="up-out" id="upOut" aria-live="polite">${uploadOutHtml()}</section>
      </div>
      ${uploadHistoryHtml()}`;
    bindUpload();
  }
  function uploadOutHtml() {
    if (up.busy) return '<div class="ai-panel ai-loading"><span class="ai-spin" aria-hidden="true"></span><div><b>Reading your chart…</b><div class="muted">The AI checks the axes, the trend, patterns and key levels. This takes about 5–15 seconds.</div></div></div>';
    if (up.error) return `<div class="ai-panel ai-error${up.error.code === 'rate_limited' || up.error.code === 'daily_cap' ? ' ai-wait' : ''}" role="alert"><span aria-hidden="true">${up.error.code === 'rate_limited' || up.error.code === 'daily_cap' ? '⏳' : up.error.code === 'offline' || up.error.code === 'network' ? '📡' : '⚠️'}</span><div><b>${up.error.code === 'rate_limited' ? 'Slow down a little' : up.error.code === 'daily_cap' ? 'The AI is resting for today' : 'Couldn’t analyze the chart'}</b><div>${esc(up.error.message)}</div></div></div>`;
    if (up.result) return uploadResultHtml(up.result);
    return `<div class="up-placeholder"><div class="up-ph-icon" aria-hidden="true">📊</div><b>Your analysis shows up here</b><ul><li>🟢 / 🔴 / ⚪ a clear technical verdict with its confidence</li><li>What the chart shows, trend, patterns and key levels</li><li>What would change the picture</li></ul><p class="muted">Works with line and candlestick charts from any broker, app or website.</p></div>`;
  }
  function bindUpload() {
    const drop = document.getElementById('upDrop'), file = document.getElementById('upFile');
    const pick = () => { if (!up.busy) file.click(); };
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault(); drop.classList.remove('over');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) takeImage(f);
    });
    file.addEventListener('change', () => { if (file.files && file.files[0]) takeImage(file.files[0]); file.value = ''; });
    const ch = document.getElementById('upChange'); if (ch) ch.addEventListener('click', pick);
    const rm = document.getElementById('upRemove');
    if (rm) rm.addEventListener('click', () => { if (up.busy) return; up.img = null; up.thumb = null; up.result = null; up.error = null; renderUpload(); });
    const note = document.getElementById('upNote');
    note.addEventListener('input', () => { up.note = note.value; });
    note.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runUpload(); } });
    document.getElementById('upGo').addEventListener('click', runUpload);
    bindUploadOut();
    const hist = $app.querySelector('.up-hist');
    if (hist) {
      hist.addEventListener('click', (e) => {
        if (e.target.closest('#upHistClear')) { store.del(K_UPLOAD_HIST); renderUpload(); return; }
        const b = e.target.closest('[data-hist]');
        if (!b || up.busy) return;
        const h = uploadHistory().find((x) => x.id === b.dataset.hist);
        if (!h) return;
        up.result = h; up.error = null; up.img = null; up.thumb = null;
        renderUpload();
        document.getElementById('upOut').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }
  function bindUploadOut() {
    const c = document.getElementById('upCoach');
    if (c) c.addEventListener('click', () => askCoachAboutChart(up.result));
  }
  async function runUpload() {
    if (!up.img || up.busy) return;
    up.busy = true; up.error = null; up.result = null;
    renderUpload();
    const ctrl = new AbortController(); up.ctrl = ctrl;
    try {
      const res = await aiPost('/analyze-image', { image: up.img, note: (up.note || '').trim().slice(0, 120) }, ctrl.signal);
      const j = await res.json();
      if (!j.ok) throw aiErr(j.error || 'empty', j.message || 'The AI didn’t return an analysis. Please try again.');
      if (j.is_chart && !(j.analysis && j.buy_or_sell)) throw aiErr('empty', 'The AI didn’t return an analysis. Please try again.');
      const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), generated_at: j.generated_at || new Date().toISOString(), note: up.note || '', thumb: up.thumb, is_chart: !!j.is_chart, message: j.message || '', analysis: j.analysis || null, buy_or_sell: j.buy_or_sell || null, model: j.model || '' };
      up.result = entry;
      saveUploadHistory([entry, ...uploadHistory()]);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      up.error = { code: e.code, message: e.message || 'Something went wrong. Please try again.' };
    } finally {
      up.busy = false; if (up.ctrl === ctrl) up.ctrl = null;
    }
    if (parse(baseRoute).view === 'upload' && !$modal.firstChild) renderUpload();
  }
  function askCoachAboutChart(r) {
    if (!r || !r.is_chart) return;
    const a = r.analysis;
    const ctx = {
      kind: 'chart_image', asset: a.asset || undefined, timeframe: a.timeframe || undefined, signal: a.signal, confidence: a.confidence,
      one_line: a.one_line, what_it_shows: a.what_it_shows, trend: a.trend, key_levels: a.key_levels, what_would_change_it: a.what_would_change_it,
      support: a.support, resistance: a.resistance, patterns: (a.patterns || []).map((p) => `${p.name} (${p.confidence})`),
    };
    // coachExtra (see window.ST below) makes the coach use this analysis as its context while this page is open.
    coachExtra = { kind: 'chart', hint: 'uses the AI read of your uploaded chart', label: 'Chart AI read' + (a.asset ? ' · ' + a.asset : ''), title: a.one_line || 'Your uploaded chart', route: baseRoute, get: () => ctx,
      starters: ['Should I buy based on this chart?', 'What would a value investor check next?', 'What do support and resistance mean?', 'Why can’t a chart alone tell me what to do?'] };
    openCoach();
    sendCoach(`I uploaded a chart${a.asset ? ' of ' + a.asset : ''} and the AI read it as ${a.signal} (${a.confidence} confidence). How should I think about this before buying or selling?`);
  }
  // Ctrl+V anywhere on the upload page pastes a screenshot.
  document.addEventListener('paste', (e) => {
    if (parse(baseRoute).view !== 'upload' || $modal.firstChild || searchOpen) return;
    if (e.target && e.target.closest && e.target.closest('#coach')) return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (it.kind === 'file' && /^image\//.test(it.type)) { e.preventDefault(); takeImage(it.getAsFile()); return; }
    }
  });

  // ---------- The Value Coach (chat) ----------
  const K_CHAT = 'st.coach.v1';
  const COACH_STARTERS = ['Would a value investor like this company?', 'What’s this company’s moat?', 'Explain P/E like I’m 12', 'What should I check before buying?'];
  const COACH_STARTERS_GENERAL = ['What is value investing?', 'What’s a moat?', 'Explain P/E like I’m 12', 'What is a margin of safety?'];
  const COACH_STARTERS_THEME = ['Which of these looks most like a value stock?', 'Which companies here might have a moat?', 'Explain P/E like I’m 12', 'What should I check before buying?'];
  const coach = { open: false, busy: false, ctrl: null, msgs: (() => { const v = sess.get(K_CHAT, []); return Array.isArray(v) ? v.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').map((m) => (m.pending ? Object.assign(m, { pending: false, error: m.content ? null : 'Interrupted. Please ask again.' }) : m)) : []; })() };
  const saveChat = () => sess.set(K_CHAT, coach.msgs.slice(-40));

  function stockCtx(tk) {
    const s = stock(tk), d = detailData.get(tk) || {};
    const x = insightFor(tk, s, d);
    const etf = isEtf(s);
    const does = [x.does, d.summary && d.summary !== x.does ? d.summary : null].filter(Boolean).join(' ');
    return {
      kind: 'stock', ticker: tk, name: s.name, type: s.type, exchange: d.exchange, currency: s.currency, sector: s.sector, industry: s.industry,
      price: s.price, change_1d_pct: s.change_1d, return_1m_pct: s.return_1m, return_ytd_pct: s.return_ytd, return_1y_pct: s.return_1y, return_5y_pct: d.return_5y,
      pe_ttm: s.pe, forward_pe: d.forward_pe, dividend_yield_pct: s.dividend_yield, market_cap_usd: etf ? undefined : capUsd(s), beta: d.beta,
      high_52w: s.high_52w, low_52w: s.low_52w, expense_ratio_pct: s.expense_ratio, aum_usd: s.aum, etf_category: s.category,
      sector_median_pe: !etf && s.sp500 && s.sector ? sectorMedianPe(s.sector) : undefined, employees: d.employees, in_sp500: !!s.sp500,
      themes: themesOf(tk).join(', ') || undefined, what_it_does: does ? does.slice(0, 700) : undefined, strength: x.good || undefined, risk: x.bad || undefined, as_of: s.last_close_date,
    };
  }
  function themeCtx(name) {
    const members = (categories[name] || []).map(stock).filter(Boolean);
    return {
      kind: 'theme', name, count: (categories[name] || []).length,
      avg_change_1d_pct: avg(members.map((s) => s.change_1d)), avg_return_1y_pct: avg(members.map((s) => s.return_1y)), avg_return_ytd_pct: avg(members.map((s) => s.return_ytd)),
      members: members.slice().sort((a, b) => (capUsd(b) || 0) - (capUsd(a) || 0)).slice(0, 20)
        .map((s) => ({ ticker: s.ticker, name: s.name, return_1y_pct: s.return_1y, pe_ttm: s.pe, dividend_yield_pct: s.dividend_yield })),
      as_of: DATA.updated_at,
    };
  }
  /** What the coach is "looking at": the open stock, else the theme page (or explore theme) under it. */
  function coachContext() {
    if (!DATA) return null;
    if (!modalTk && coachExtra && coachExtra.route === baseRoute) return coachExtra;
    if (modalTk && stock(modalTk)) return { kind: 'stock', label: modalTk, title: stock(modalTk).name, get: () => stockCtx(modalTk) };
    const { view, arg, query } = parse(baseRoute);
    let theme = null;
    if (view === 'theme' && categories[arg]) theme = arg;
    else if (view === 'explore') { const n = query.get('theme') || store.get(K_EXPLORE, null); if (n && categories[n]) theme = n; }
    if (theme) return { kind: 'theme', label: theme, title: theme + ' theme', get: () => themeCtx(theme) };
    return null;
  }

  function mountCoach() {
    const fab = document.createElement('button');
    fab.className = 'coach-fab'; fab.id = 'coachFab'; fab.type = 'button';
    fab.setAttribute('aria-label', 'Open The Value Coach, an AI chat inspired by Warren Buffett’s investing ideas');
    fab.setAttribute('aria-expanded', 'false'); fab.setAttribute('aria-controls', 'coach');
    fab.innerHTML = '<span class="fab-hat" aria-hidden="true">🎩</span><span class="fab-label">Value Coach</span>';
    const panel = document.createElement('section');
    panel.className = 'coach'; panel.id = 'coach'; panel.hidden = true;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-labelledby', 'coachTitle');
    panel.innerHTML = `
      <header class="coach-head">
        <span class="coach-avatar" aria-hidden="true">🎩</span>
        <div class="coach-id"><h2 id="coachTitle">The Value Coach</h2><p>An AI inspired by Warren Buffett’s investing ideas. It is not Warren Buffett. Educational only, not financial advice.</p></div>
        <button class="icon-btn coach-ib" type="button" id="coachClear" title="Clear chat" aria-label="Clear chat"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
        <button class="icon-btn coach-ib" type="button" id="coachClose" aria-label="Close chat"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </header>
      <div class="coach-ctx" id="coachCtx"></div>
      <div class="coach-log" id="coachLog"></div>
      <form class="coach-form" id="coachForm" autocomplete="off">
        <textarea id="coachInput" rows="1" maxlength="1500" placeholder="Ask the coach about value investing…" aria-label="Your question"></textarea>
        <button class="btn primary coach-send" type="submit" id="coachSend" aria-label="Send"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
      </form>`;
    document.body.append(fab, panel);
    fab.addEventListener('click', () => (coach.open ? closeCoach() : openCoach()));
    document.getElementById('coachClose').addEventListener('click', closeCoach);
    document.getElementById('coachClear').addEventListener('click', () => {
      if (coach.ctrl) coach.ctrl.abort();
      coach.msgs = []; coach.busy = false; sess.del(K_CHAT); renderCoach();
      document.getElementById('coachInput').focus();
    });
    const input = document.getElementById('coachInput');
    const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; };
    input.addEventListener('input', grow);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); document.getElementById('coachForm').requestSubmit(); } });
    document.getElementById('coachForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q || coach.busy) return;
      input.value = ''; grow();
      sendCoach(q);
    });
    document.getElementById('coachLog').addEventListener('click', (e) => {
      const st = e.target.closest('[data-starter]');
      if (st) { sendCoach(st.dataset.starter); return; }
      if (e.target.closest('[data-retry]')) retryCoach();
    });
  }
  function openCoach() {
    coach.open = true;
    const p = document.getElementById('coach');
    p.hidden = false;
    document.getElementById('coachFab').setAttribute('aria-expanded', 'true');
    document.body.classList.add('coach-open');
    renderCoach();
    if (!matchMedia('(pointer: coarse)').matches) document.getElementById('coachInput').focus();
  }
  function closeCoach() {
    coach.open = false;
    document.getElementById('coach').hidden = true;
    document.getElementById('coachFab').setAttribute('aria-expanded', 'false');
    document.body.classList.remove('coach-open');
  }
  function updateCoachCtx() {
    const el = document.getElementById('coachCtx');
    if (!el || !coach.open) return;
    const c = coachContext();
    el.innerHTML = c ? `<span class="ctx-chip" title="${esc(c.title)}"><span class="ctx-dot" aria-hidden="true"></span>Talking about: <b>${esc(c.label)}</b></span><span class="muted ctx-hint">${c.hint ? esc(c.hint) : `uses the ${c.kind === 'stock' ? 'stock' : c.kind === 'lesson' ? 'lesson' : 'theme'} you have open`}</span>`
      : '<span class="ctx-chip off">General chat</span><span class="muted ctx-hint">open a stock or theme to talk about it</span>';
    const starters = document.getElementById('coachStarters');
    if (starters) starters.innerHTML = startersHtml(c);
  }
  const startersHtml = (c) => (c ? (c.starters || (c.kind === 'theme' ? COACH_STARTERS_THEME : COACH_STARTERS)) : COACH_STARTERS_GENERAL).map((q) => `<button type="button" class="starter" data-starter="${esc(q)}">${esc(q)}</button>`).join('');
  function bubbleHtml(m, i) {
    if (m.role === 'user') return `<div class="msg user" data-mi="${i}"><div class="bubble">${esc(m.content)}</div>${m.about ? `<div class="msg-meta">about ${esc(m.about)}</div>` : ''}</div>`;
    const body = m.content ? mdToHtml(m.content) : m.pending ? '<span class="typing" aria-label="The coach is typing"><i></i><i></i><i></i></span>' : '';
    const err = m.error ? `<div class="msg-err" role="alert"><span>${esc(m.error)}</span><button type="button" class="btn sm ghost" data-retry>Try again</button></div>` : '';
    return `<div class="msg bot${m.pending ? ' pending' : ''}" data-mi="${i}"><span class="msg-av" aria-hidden="true">🎩</span><div class="msg-col">${body ? `<div class="bubble md">${body}</div>` : ''}${err}</div></div>`;
  }
  function renderCoach() {
    if (!coach.open) return;
    const log = document.getElementById('coachLog');
    const intro = `<div class="msg bot intro"><span class="msg-av" aria-hidden="true">🎩</span><div class="msg-col"><div class="bubble md"><p>Howdy! I’m <b>The Value Coach</b>, an AI that explains investing the way value investors like Warren Buffett think about it: moats, margin of safety, staying inside your circle of competence, and owning good businesses for the long haul.</p><p class="muted" style="font-size:12.5px">I’m an AI, not the real Mr. Buffett, and nothing here is personal financial advice.</p></div></div></div>`;
    log.innerHTML = intro + coach.msgs.map(bubbleHtml).join('') + (coach.msgs.length ? '' : '<div class="starters" id="coachStarters"></div>');
    updateCoachCtx();
    document.getElementById('coachSend').disabled = coach.busy;
    log.scrollTop = log.scrollHeight;
  }
  let coachRaf = 0;
  function paintLast() {
    if (coachRaf) return;
    coachRaf = requestAnimationFrame(() => {
      coachRaf = 0;
      if (!coach.open) return;
      const log = document.getElementById('coachLog');
      const i = coach.msgs.length - 1;
      const el = log.querySelector(`[data-mi="${i}"]`);
      const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      if (el) el.outerHTML = bubbleHtml(coach.msgs[i], i); else renderCoach();
      if (near) log.scrollTop = log.scrollHeight;
    });
  }
  async function readSse(res, onText) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let j;
          try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
          if (j.error) throw aiErr(j.error, j.message || 'The answer was cut off. Please try again.');
          if (j.t) onText(j.t);
        }
      }
    }
  }
  async function sendCoach(text) {
    if (coach.busy) return;
    text = String(text).trim().slice(0, 1500);
    if (!text) return;
    const c = coachContext();
    coach.msgs.push({ role: 'user', content: text, about: c ? c.label : null });
    const bot = { role: 'assistant', content: '', pending: true };
    coach.msgs.push(bot);
    coach.busy = true;
    saveChat(); renderCoach();
    const ctrl = new AbortController();
    coach.ctrl = ctrl;
    try {
      const history = coach.msgs.filter((m) => m !== bot && !m.error && m.content).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
      const res = await aiPost('/chat', { messages: history, context: c ? c.get() : null, stream: true }, ctrl.signal);
      if ((res.headers.get('Content-Type') || '').includes('text/event-stream')) await readSse(res, (t) => { bot.content += t; paintLast(); });
      else { const j = await res.json(); bot.content = j.reply || ''; }
      if (!bot.content.trim()) throw aiErr('empty', 'The coach went quiet. Please try again.');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      bot.error = (e && e.message) || 'Something went wrong. Please try again.';
    } finally {
      if (coach.ctrl === ctrl) { coach.ctrl = null; coach.busy = false; }
    }
    bot.pending = false;
    if (!coach.msgs.includes(bot)) return; // cleared meanwhile
    saveChat(); renderCoach();
  }
  function retryCoach() {
    if (coach.busy) return;
    // drop the failed answer and re-ask the last question
    let i = coach.msgs.length - 1;
    if (i >= 0 && coach.msgs[i].role === 'assistant' && coach.msgs[i].error) coach.msgs.splice(i, 1);
    i = coach.msgs.length - 1;
    if (i < 0 || coach.msgs[i].role !== 'user') { renderCoach(); return; }
    const q = coach.msgs.splice(i, 1)[0].content;
    sendCoach(q);
  }
  window.addEventListener('online', () => { if (coach.open) renderCoach(); });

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
    else if (view === 'screener') viewScreener(query);
    else if (view === 'added') viewAdded();
    else if (view === 'upload') viewUpload(query);
    else if (EXT_VIEWS[view]) { setNav(view); try { EXT_VIEWS[view].render($app, arg, query); } catch (e) { console.error(e); $app.innerHTML = `<div class="empty"><h2>Something went wrong</h2><p>${esc(e.message)}</p></div>`; } }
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
      updateCoachCtx();
      return;
    }
    closeModal();
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    baseRoute = hash;
    if (renderedBase !== hash) { renderBase(hash); renderedBase = hash; window.scrollTo(0, 0); }
    const titles = { edit: 'My themes', watchlist: 'Watchlist', leaderboard: 'Leaderboard', all: query.get('sector') || 'All stocks', etfs: query.get('cat') || 'ETFs', explore: 'Explore', israel: 'Israel', screener: 'Screener', added: 'Added by you', upload: 'Chart AI' };
    if (!titles[view] && EXT_VIEWS[view]) titles[view] = EXT_VIEWS[view].title;
    document.title = view === 'theme' ? `${arg} · Stock Themes` : titles[view] ? `${titles[view]} · Stock Themes` : 'Stock Themes';
    updateCoachCtx();
  }
  window.addEventListener('hashchange', () => { navigatedInApp = true; route(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (searchOpen) { closeSearch(); return; }
    if (coach.open && (document.getElementById('coach').contains(e.target) || !$modal.firstChild)) { closeCoach(); document.getElementById('coachFab').focus(); return; }
    if ($modal.firstChild) leaveModal();
  });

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

  // ---------- Hooks for the extra pages in js/ (portfolio, practice, lessons, calendar) ----------
  // EXT_VIEWS[name] = {render($app, arg, query), title}; stockHooks run after the stock detail renders.
  var EXT_VIEWS = {}, stockHooks = [], coachExtra = null;
  window.ST = Object.assign(window.ST || {}, {
    data: () => DATA, stock, isEtf, esc, isNum, fmtPrice, fmtPct, fmtCap, pill, toUsd, toast, store, setNav,
    sparkline, themesOf, iconFor, loadDetail, timeAgo, fmtWhen,
    aiPost, requestTicker, loadImageEl, drawScaled, // (js/portfolio-import.js)
    watchlist: () => watch.slice(), categories: () => categories,
    views: EXT_VIEWS,
    onStock: (fn) => stockHooks.push(fn),
    /** Re-render the current page (after an extra page changed its data). */
    rerender: () => { if (!DATA) return; const y = window.scrollY; renderedBase = null; renderBase(baseRoute); renderedBase = baseRoute; window.scrollTo(0, y); },
    /** Open the Value Coach about a non-stock topic (a lesson): sets the context chip and pre-fills a question. */
    askCoach: ({ label, title, question, starters, stock: stk }) => {
      // `stock`: optional ticker whose data the coach should get as its context (e.g. from the AI Debate page)
      const withStock = stk && stock(stk);
      coachExtra = { kind: withStock ? 'stock' : 'lesson', label, title: title || label, route: baseRoute, starters, get: () => (withStock ? stockCtx(stk) : null) };
      openCoach();
      const input = document.getElementById('coachInput');
      if (input && question) { input.value = question; input.dispatchEvent(new Event('input')); input.focus(); }
    },
  });

  // ---------- Boot ----------
  mountCoach();
  fetch('data/summary.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((json) => {
      DATA = json;
      loadCategories();
      updateWatchCount();
      document.getElementById('updated').textContent = 'Last updated ' + fmtWhen(DATA.updated_at);
      route();
      if (coach.open) renderCoach();
      window.dispatchEvent(new Event('st:data'));
    })
    .catch((err) => {
      $app.innerHTML = `<div class="empty"><h2>Couldn’t load data</h2><p>${esc(err.message)}. Run <code>python3 scripts/fetch_data.py</code>, then serve the <code>site/</code> folder with <code>python3 -m http.server</code>.</p></div>`;
    });
})();
