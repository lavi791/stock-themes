/* 📷 Import from screenshot (on #/portfolio): the person uploads 1-4 screenshots of their brokerage app (Hebrew,
   right to left, or English), the Worker's /extract-portfolio reads them with the vision model, and a review table
   lets them fix every field before anything is saved.
   - Images are shrunk in the browser (≤1600px, JPEG), sent once and never stored (not even here).
   - Ticker matching: the symbol if one is printed, a small built-in alias list, then a fuzzy match on the English and
     Hebrew names in summary.json, with a confidence chip; a price check against the site's price adjusts it.
   - Missing numbers can be derived (avg cost from price + gain %, quantity from the ₪ value), always marked.
   - Cash goes into the portfolio's cash balance; "Replace my portfolio" or "Merge (update matching holdings)".
   - A ticker the site has no data for is requested through /request-ticker, and priced from the screenshot
     until the hourly update adds it.
   Relies on window.ST (app.js, extras.js, portfolio.js). */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.portfolio || !ST.aiPost) return;
  const { esc, isNum } = ST;

  const MAX_IMAGES = 4;
  const MAX_SIDE = 1600;          // text in a phone screenshot needs a bit more than charts (the Worker's tokens don't grow)
  const MAX_CHARS = 1400000;      // the Worker rejects images over 1.5M base64 characters
  const TICKER_RE = /^(?:[A-Z]{1,5}(?:-[A-Z]{1,2})?|[A-Z0-9]{1,8}\.TA)$/;

  /** Names brokers use that may not match the site's data (or a ticker that isn't on the site yet). Keys are nameKey()s. */
  const ALIASES = {
    'ANTHROPIC': 'ANT', 'NVIDIA': 'NVDA', 'אנבידיה': 'NVDA', 'ALPHABET': 'GOOGL', 'GOOGLE': 'GOOGL', 'META PLATFORMS': 'META',
    'FACEBOOK': 'META', 'AMAZON COM': 'AMZN', 'AMAZON': 'AMZN', 'MICROSOFT': 'MSFT', 'APPLE': 'AAPL', 'TESLA': 'TSLA',
    'BERKSHIRE HATHAWAY': 'BRK-B', 'TAIWAN SEMICONDUCTOR MANUFACTURING': 'TSM', 'TSMC': 'TSM', 'BROADCOM': 'AVGO',
    'PALANTIR TECHNOLOGIES': 'PLTR', 'ADVANCED MICRO DEVICES': 'AMD', 'NETFLIX': 'NFLX', 'SPDR S&P 500 ETF TRUST': 'SPY',
    'SPDR S&P 500 ETF': 'SPY', 'VANGUARD S&P 500 ETF': 'VOO', 'ISHARES CORE S&P 500 ETF': 'IVV', 'INVESCO QQQ TRUST': 'QQQ',
    'INVESCO QQQ': 'QQQ', 'VANGUARD TOTAL STOCK MARKET ETF': 'VTI', 'TEVA PHARMACEUTICAL INDUSTRIES': 'TEVA',
  };
  const SUFFIX = /\b(INCORPORATED|INC|CORPORATION|CORP|CO|COMPANY|PBC|LTD|LIMITED|PLC|HOLDINGS?|GROUP|THE|NV|SA|AG|SE|ORD|ADR|CLASS [A-C]|CL [A-C]|COMMON STOCK|SHS)\b/g;
  const nameKey = (s) => String(s || '').toUpperCase().replace(/בע"?מ/g, ' ').replace(/[״"׳'`’]/g, '').replace(/[^\p{L}\p{N}&\s]/gu, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();

  // ---------- state (kept in memory only; cleared after saving or closing) ----------
  const IM = { open: false, images: [], busy: false, error: null, res: null, rows: [], cash: { ILS: '', USD: '' }, mode: null, lang: 'he', msg: '' };
  const reset = () => Object.assign(IM, { images: [], busy: false, error: null, res: null, rows: [], cash: { ILS: '', USD: '' }, mode: null, msg: '' });

  // ---------- ticker matching ----------
  let index = null, indexOf = null;
  function buildIndex() {
    const d = ST.data();
    if (indexOf === d && index) return index;
    indexOf = d;
    index = Object.values((d && d.stocks) || {}).map((s) => ({ s, en: nameKey(s.name), he: s.name_he ? nameKey(s.name_he) : '', size: Math.log10((ST.toUsd(s.market_cap, s.currency) || s.aum || 10)) }));
    return index;
  }
  function score(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ta = a.split(' '), tb = b.split(' ');
    const short = ta.length <= tb.length ? ta : tb, long = short === ta ? tb : ta;
    if (long.slice(0, short.length).join(' ') === short.join(' ')) return short.join('').length >= 4 ? 0.8 - 0.05 * (long.length - short.length) : 0.5;
    const sb = new Set(tb);
    const inter = ta.filter((t) => sb.has(t) && t.length > 1).length;
    return inter ? (0.75 * inter) / Math.max(ta.length, tb.length) : 0;
  }
  const level = (x) => (x >= 0.95 ? 'high' : x >= 0.7 ? 'medium' : x >= 0.45 ? 'low' : 'none');
  const LEVELS = ['none', 'low', 'medium', 'high'];
  /** -> {ticker, conf, why} for one extracted holding. */
  function matchHolding(h) {
    const sym = (h.symbol || '').toUpperCase();
    if (sym && ST.stock(sym)) return { ticker: sym, conf: 'high', why: 'symbol in the screenshot' };
    if (sym && ST.stock(sym + '.TA')) return { ticker: sym + '.TA', conf: 'high', why: 'symbol in the screenshot (Tel Aviv)' };
    const key = nameKey(h.name);
    if (ALIASES[key]) return priceCheck({ ticker: ALIASES[key], conf: 'high', why: 'built-in name list' }, h);
    let best = null;
    for (const e of buildIndex()) {
      const x = Math.max(score(key, e.en), score(key, e.he));
      if (x <= 0) continue;
      const v = x + e.size / 1000; // ties: the bigger company
      if (!best || v > best.v) best = { v, x, s: e.s };
    }
    if (best && level(best.x) !== 'none') return priceCheck({ ticker: best.s.ticker, conf: level(best.x), why: best.x >= 0.95 ? 'same name' : 'similar name' }, h);
    if (sym && TICKER_RE.test(sym)) return { ticker: sym, conf: 'low', why: 'symbol not on the site yet' };
    return { ticker: '', conf: 'none', why: 'no match: search for the ticker' };
  }
  /** Compare the screenshot price with the site's: far apart -> lower confidence, close -> raise a low match. */
  function priceCheck(m, h) {
    const s = ST.stock(m.ticker);
    if (!s || !isNum(s.price) || !(h.price > 0)) return m;
    const p = ST.convert(h.price, h.currency === 'ILS' ? 'ILS' : 'USD', s.currency || 'USD');
    if (!isNum(p) || p <= 0) return m;
    const r = p / s.price;
    const i = LEVELS.indexOf(m.conf);
    if (r < 0.6 || r > 1.6) return Object.assign(m, { conf: LEVELS[Math.max(1, i - 1)], why: m.why + ', but the price is quite different' });
    if (r > 0.9 && r < 1.1 && m.conf === 'low') return Object.assign(m, { conf: 'medium', why: m.why + ' and a matching price' });
    return Object.assign(m, { why: m.why + (r > 0.9 && r < 1.1 ? ' and a matching price' : '') });
  }

  // ---------- turning the Worker's answer into editable rows ----------
  const r2 = (v) => Math.round(v * 100) / 100;
  function toRow(h) {
    let price = h.price, ccy = h.currency, cost = h.avg_cost, note = '';
    if (ccy === 'ILA') { // Tel Aviv prices in agorot -> shekels
      price = price != null ? price / 100 : null; cost = cost != null ? cost / 100 : null; ccy = 'ILS'; note = 'converted from agorot';
    }
    const row = {
      id: ST.uid(), include: true, name: h.name || '', symbol: h.symbol || null, asset_type: h.asset_type || 'other',
      price, value_ils: h.value_ils, pct: h.pct_of_portfolio, gain: h.gain_pct, qty: h.quantity, cost, ccy: ccy || null, derived: {}, note,
    };
    const m = matchHolding(Object.assign({}, h, { price, currency: ccy }));
    Object.assign(row, { ticker: m.ticker, conf: m.conf, why: m.why });
    if (!row.ccy) row.ccy = m.ticker ? ST.currencyOf(m.ticker) : 'USD';
    deriveRow(row);
    return row;
  }
  /** Fill a missing avg cost or quantity from numbers the screenshot did show (marked as derived). */
  function deriveRow(row) {
    if (row.cost == null && row.price > 0 && isNum(row.gain) && row.gain > -100) {
      row.cost = r2(row.price / (1 + row.gain / 100)); row.derived.cost = `from the ${row.gain > 0 ? '+' : ''}${row.gain}% gain`;
    }
    if (row.qty == null && row.value_ils > 0 && row.price > 0) {
      const pIls = ST.convert(row.price, row.ccy, 'ILS');
      if (isNum(pIls) && pIls > 0) {
        const q = row.value_ils / pIls, qi = Math.round(q);
        if (qi >= 1 && Math.abs(q - qi) / qi < 0.03) { row.qty = qi; row.derived.qty = 'from the ₪ value'; }
      }
    }
  }
  /** Rows that matched the same ticker (e.g. the list and the detail screen) become one. */
  function mergeRows(rows) {
    const out = [], by = new Map();
    rows.forEach((r) => {
      const cur = r.ticker ? by.get(r.ticker) : null;
      if (!cur) { out.push(r); if (r.ticker) by.set(r.ticker, r); return; }
      ['qty', 'cost', 'price', 'value_ils', 'pct', 'gain', 'symbol'].forEach((f) => { if (cur[f] == null && r[f] != null) { cur[f] = r[f]; if (r.derived[f]) cur.derived[f] = r.derived[f]; } });
      if (LEVELS.indexOf(r.conf) > LEVELS.indexOf(cur.conf)) Object.assign(cur, { conf: r.conf, why: r.why });
      if ((r.name || '').length > (cur.name || '').length) cur.name = r.name;
    });
    return out;
  }
  function takeResult(res) {
    // a second read adds to the rows (and keeps the person's edits)
    IM.rows = mergeRows(IM.rows.concat((res.holdings || []).map(toRow)));
    (res.cash || []).forEach((x) => { if (isNum(x.amount) && x.amount >= 0) IM.cash[x.currency === 'USD' ? 'USD' : 'ILS'] = String(r2(x.amount)); });
    const old = IM.res;
    if (old) {
      res.totals = Object.assign({}, old.totals, Object.fromEntries(Object.entries(res.totals || {}).filter(([, v]) => v != null)));
      if (!(res.groups || []).length) res.groups = old.groups;
      res.notes = (old.notes || []).concat(res.notes || []);
      res.neurons = (old.neurons || 0) + (res.neurons || 0);
    }
    IM.res = res;
    IM.date = ST.today();
    if (!IM.mode) IM.mode = ST.portfolio.holdings().length ? 'merge' : 'replace';
  }

  // ---------- numbers for the review ----------
  const numOf = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  /** Value of a row in ₪ at the screenshot's price (else the site's). */
  function rowValueIls(r) {
    if (!r.include) return 0;
    const q = numOf(r.qty);
    if (!(q > 0)) return r.value_ils > 0 && r.qty == null ? r.value_ils : null;
    const s = r.ticker ? ST.stock(r.ticker) : null;
    if (r.price > 0) return ST.convert(q * r.price, r.ccy, 'ILS');
    if (s && isNum(s.price)) return ST.convert(q * s.price, s.currency || r.ccy, 'ILS');
    return r.value_ils > 0 ? r.value_ils : null;
  }
  function sums() {
    const hold = IM.rows.reduce((a, r) => a + (rowValueIls(r) || 0), 0);
    const cash = (numOf(IM.cash.ILS) || 0) + (ST.convert(numOf(IM.cash.USD) || 0, 'USD', 'ILS') || 0);
    return { hold, cash, total: hold + cash };
  }
  const fmtIls = (v) => (isNum(v) ? '₪' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');

  // ---------- view ----------
  let host = null;
  function mount(el) {
    host = el;
    if (!el) return;
    if (!IM.open) { el.innerHTML = ''; return; }
    paint();
  }
  function open() {
    IM.open = true;
    if (host && document.body.contains(host)) paint(); else ST.rerender();
    const el = document.getElementById('piPanel');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function close() { reset(); IM.open = false; if (host) host.innerHTML = ''; }

  const CONF_LABEL = { high: 'sure', medium: 'likely', low: 'check', none: 'no match', manual: 'you picked', new: 'new ticker' };
  function chip(r) {
    const c = r.conf || 'none';
    return `<span class="pi-conf c-${esc(c)}" title="${esc(r.why || '')}">${esc(CONF_LABEL[c] || c)}</span>`;
  }
  function tickerInfo(r) {
    if (!r.ticker) return '<span class="muted">Search a ticker or name</span>';
    const s = ST.stock(r.ticker);
    if (s) return `${esc(s.name && s.name !== s.ticker ? s.name : r.name || s.ticker)} · ${ST.fmtPrice(s.price, s.currency)}`;
    return TICKER_RE.test(r.ticker) ? 'Not on the site yet: requested when you save, priced from the screenshot until then' : '<span class="down">Not a valid ticker</span>';
  }
  function rowHtml(r, i) {
    const dq = r.derived.qty, dc = r.derived.cost;
    const facts = [r.asset_type && r.asset_type !== 'other' ? r.asset_type.toUpperCase() : '', isNum(r.gain) ? `${r.gain > 0 ? '+' : ''}${r.gain}%` : '', r.value_ils > 0 ? fmtIls(r.value_ils) : '', isNum(r.pct) ? r.pct + '% of portfolio' : '', r.note].filter(Boolean);
    return `<div class="pi-row${r.include ? '' : ' off'}" data-row="${esc(r.id)}">
      <label class="pi-inc" title="Include this row"><input type="checkbox" data-f="include" ${r.include ? 'checked' : ''} aria-label="Include ${esc(r.name || 'row ' + (i + 1))}"></label>
      <div class="pi-name"><b dir="auto">${esc(r.name || (r.manual ? 'Added by you' : '—'))}</b><span class="fine-cell">${facts.map(esc).join(' · ') || (r.manual ? 'not in the screenshots' : '')}</span></div>
      <div class="pi-tk fld tp-host"><label class="pi-lbl" for="piTk${i}">Ticker ${chip(r)}</label><input id="piTk${i}" data-f="ticker" value="${esc(r.ticker || '')}" placeholder="e.g. NVDA, VOO" autocapitalize="characters" spellcheck="false"><small class="pi-tkinfo">${tickerInfo(r)}</small></div>
      <div class="fld pi-q"><label class="pi-lbl" for="piQ${i}">Shares</label><input id="piQ${i}" data-f="qty" type="number" inputmode="decimal" min="0" step="any" value="${r.qty == null ? '' : esc(r.qty)}" class="${dq ? 'derived' : ''}" placeholder="?">${dq ? `<small class="pi-der">${esc(dq)}</small>` : ''}</div>
      <div class="fld pi-c"><label class="pi-lbl" for="piC${i}">Avg cost</label><div class="pi-cost"><input id="piC${i}" data-f="cost" type="number" inputmode="decimal" min="0" step="any" value="${r.cost == null ? '' : esc(r.cost)}" class="${dc ? 'derived' : ''}" placeholder="?"><select data-f="ccy" aria-label="Currency of the cost"><option value="USD" ${r.ccy === 'USD' ? 'selected' : ''}>$</option><option value="ILS" ${r.ccy === 'ILS' ? 'selected' : ''}>₪</option></select></div>${dc ? `<small class="pi-der">${esc(dc)}</small>` : ''}</div>
      <div class="pi-px"><span class="pi-lbl">Price (screenshot)</span><span class="num">${r.price > 0 ? ST.money(r.price, r.ccy) : '—'}</span></div>
      <div class="pi-val"><span class="pi-lbl">Value</span><span class="num" data-val>${fmtIls(rowValueIls(r))}</span></div>
      <button class="icon-btn sm pi-del" type="button" data-del aria-label="Remove this row" title="Remove">✕</button>
    </div>`;
  }
  function compareHtml() {
    const t = IM.res && IM.res.totals ? IM.res.totals : {};
    const s = sums();
    const shot = t.total_value_ils;
    const diff = isNum(shot) ? shot - s.total : null;
    const groups = (IM.res && IM.res.groups) || [];
    const nShot = groups.filter((g) => g.kind !== 'cash' && isNum(g.count)).reduce((a, g) => a + g.count, 0);
    const nRows = IM.rows.filter((r) => r.include).length;
    const close = isNum(diff) && Math.abs(diff) <= Math.max(5, shot * 0.01);
    return `<div class="pi-compare ${isNum(diff) ? (close ? 'ok' : 'gap') : ''}" id="piCompare">
      <div><span class="muted">Total from screenshot</span> <b class="num">${isNum(shot) ? fmtIls(shot) : 'not shown'}</b></div>
      <div><span class="muted">vs total of rows</span> <b class="num">${fmtIls(s.total)}</b> <span class="fine">(holdings ${fmtIls(s.hold)} + cash ${fmtIls(s.cash)})</span></div>
      ${isNum(diff) ? `<div>${close ? '✅ They match (small gaps come from rounding and the exchange rate).' : `${diff > 0 ? '⚠️ Missing' : '⚠️ Rows add up to more by'} <b class="num">${fmtIls(Math.abs(diff))}</b>${diff > 0 ? ': add the holdings the screenshots don’t show (or fill in their shares).' : '.'}`}</div>` : ''}
      ${nShot ? `<div class="fine">The screenshot’s allocation lists <b>${nShot}</b> holding${nShot === 1 ? '' : 's'}; you have <b>${nRows}</b> row${nRows === 1 ? '' : 's'}${nShot > nRows ? ` (${nShot - nRows} missing)` : ''}.</div>` : ''}
    </div>`;
  }
  function groupsHtml() {
    const g = (IM.res && IM.res.groups) || [];
    if (!g.length) return '';
    return `<div class="pi-groups" aria-label="Allocation in the screenshot">${g.map((x) => `<span class="chip sm"><b dir="auto">${esc(x.label)}</b>${isNum(x.count) ? ` · ${x.count}` : ''}${isNum(x.value_ils) ? ` · ${fmtIls(x.value_ils)}` : ''}${isNum(x.pct) ? ` · ${x.pct}%` : ''}</span>`).join('')}</div>`;
  }
  function paint() {
    if (!host) return;
    const has = !!IM.res;
    const n = ST.portfolio.holdings().length;
    host.innerHTML = `<section class="panel pi-panel" id="piPanel" aria-labelledby="piTitle">
      <div class="panel-row"><h3 id="piTitle">📷 Import from your broker’s screenshots</h3><button class="icon-btn sm" type="button" id="piClose" aria-label="Close the import" title="Close">✕</button></div>
      <p class="muted fine">Take screenshots of your broker’s app (the holdings list, each holding’s page, the portfolio summary with cash). They’re shrunk in your browser and sent once to the AI to read; they’re never stored, and the AI is told to skip account numbers. <b>Nothing is saved until you press Save.</b></p>
      <div class="pi-drop drop" id="piDrop" tabindex="0" role="button" aria-label="Add screenshots: drop, paste or click to pick files">
        <div class="drop-empty"><span class="drop-icon" aria-hidden="true">🖼️</span><b>${IM.images.length ? 'Add more screenshots' : 'Drop screenshots here'}</b><span class="muted">or <u>choose files</u> · up to ${MAX_IMAGES} · paste with <kbd>Ctrl</kbd>+<kbd>V</kbd></span></div>
      </div>
      <input type="file" id="piFile" accept="image/*" multiple class="sr-only">
      ${IM.images.length ? `<div class="pi-thumbs">${IM.images.map((im, i) => `<figure class="pi-thumb"><img src="${im.thumb}" alt="Screenshot ${i + 1}"><figcaption class="fine">${esc(im.info)}</figcaption><button class="icon-btn sm" type="button" data-rm-img="${i}" aria-label="Remove screenshot ${i + 1}">✕</button></figure>`).join('')}</div>` : ''}
      <div class="toolbar pi-go">
        <label class="pi-lang">App language <select id="piLang"><option value="he" ${IM.lang === 'he' ? 'selected' : ''}>עברית (Hebrew)</option><option value="en" ${IM.lang === 'en' ? 'selected' : ''}>English</option><option value="auto" ${IM.lang === 'auto' ? 'selected' : ''}>Not sure</option></select></label>
        <button class="btn primary" type="button" id="piRead" ${IM.images.length && !IM.busy ? '' : 'disabled'}>${IM.busy ? '<span class="pi-busy" aria-hidden="true"></span> Reading…' : `🔎 Read ${IM.images.length || ''} screenshot${IM.images.length === 1 ? '' : 's'}`}</button>
        ${has ? '<span class="muted fine">Reading again adds to the rows below.</span>' : ''}
      </div>
      ${IM.error ? `<p class="form-err" role="alert">${esc(IM.error)}</p>` : ''}
      ${has ? reviewHtml(n) : ''}
    </section>`;
    bind();
  }
  function reviewHtml(n) {
    const res = IM.res;
    return `<div class="pi-review" id="piReview">
      <h4>Check and fix before saving</h4>
      ${(res.notes || []).length ? `<p class="fine muted">AI notes: ${res.notes.map(esc).join(' ')}</p>` : ''}
      ${groupsHtml()}
      <div class="pi-rows">${IM.rows.length ? IM.rows.map(rowHtml).join('') : '<p class="muted">No holdings found in the screenshots. Add them below.</p>'}</div>
      <div class="toolbar"><button class="btn sm" type="button" id="piAddRow">＋ Add a holding the screenshots don’t show</button></div>
      <div class="pi-cash"><h4>💵 Cash</h4>
        <div class="form-grid pi-cash-grid">
          <div class="fld"><label for="piCashIls">Shekels <span class="ccy-tag">₪ ILS</span></label><input id="piCashIls" data-cash="ILS" type="number" inputmode="decimal" min="0" step="any" value="${esc(IM.cash.ILS)}" placeholder="0"></div>
          <div class="fld"><label for="piCashUsd">Dollars <span class="ccy-tag">$ USD</span></label><input id="piCashUsd" data-cash="USD" type="number" inputmode="decimal" min="0" step="any" value="${esc(IM.cash.USD)}" placeholder="0"></div>
        </div>
      </div>
      ${compareHtml()}
      <fieldset class="pi-mode"><legend>How to save</legend>
        <label><input type="radio" name="piMode" value="replace" ${IM.mode === 'replace' ? 'checked' : ''}> <b>Replace my portfolio</b> <span class="muted fine">(your ${n} current holding${n === 1 ? '' : 's'} and cash are swapped for these)</span></label>
        <label><input type="radio" name="piMode" value="merge" ${IM.mode === 'merge' ? 'checked' : ''}> <b>Merge</b> <span class="muted fine">(update matching holdings, add new ones, keep the rest)</span></label>
      </fieldset>
      <p class="form-err" id="piErr" role="alert">${esc(IM.msg || '')}</p>
      <div class="toolbar"><button class="btn primary" type="button" id="piSave">💾 Save to my portfolio</button><button class="btn ghost" type="button" id="piCancel">Cancel</button>
        <span class="muted fine">${esc(res.model || '')}${isNum(res.neurons) ? ` · ${res.neurons} neurons` : ''} · AI reading, check every number</span></div>
    </div>`;
  }
  /** Update the computed numbers without re-rendering (keeps focus while typing). */
  function refreshNumbers() {
    IM.rows.forEach((r) => { const el = host && host.querySelector(`[data-row="${CSS.escape(r.id)}"] [data-val]`); if (el) el.textContent = fmtIls(rowValueIls(r)); });
    const c = document.getElementById('piCompare');
    if (c) c.outerHTML = compareHtml();
  }

  // ---------- images ----------
  async function addFiles(files) {
    const list = [...files].filter((f) => f && /^image\//.test(f.type || ''));
    if (!list.length) { IM.error = 'Those files aren’t images. Pick screenshots (JPEG, PNG, WebP…).'; paint(); return; }
    IM.error = null;
    for (const f of list) {
      if (IM.images.length >= MAX_IMAGES) { IM.error = `Up to ${MAX_IMAGES} screenshots at a time: read these first, then add more.`; break; }
      try { IM.images.push(await prep(f)); } catch (e) { IM.error = e.message; }
    }
    paint();
  }
  async function prep(blob) {
    if (blob.size > 30 * 1024 * 1024) throw new Error('That image is huge (over 30 MB). Please use a smaller screenshot.');
    let img;
    try { img = await ST.loadImageEl(blob); } catch (e) { throw new Error('Couldn’t open that image. Try a JPEG or PNG screenshot.'); }
    let out = ST.drawScaled(img, MAX_SIDE, 0.85);
    for (const [side, q] of [[1600, 0.7], [1280, 0.7], [1024, 0.6]]) { if (out.url.length <= MAX_CHARS) break; out = ST.drawScaled(img, side, q); }
    if (out.url.length > MAX_CHARS) throw new Error('A screenshot is still too big after shrinking it.');
    return { id: ST.uid(), url: out.url, thumb: ST.drawScaled(img, 200, 0.6).url, info: `${out.w}×${out.h} · ${Math.round((out.url.length * 3) / 4 / 1024)} KB` };
  }
  async function read() {
    if (IM.busy || !IM.images.length) return;
    IM.busy = true; IM.error = null; paint();
    try {
      const res = await ST.aiPost('/extract-portfolio', { images: IM.images.map((x) => x.url), lang: IM.lang });
      const j = await res.json();
      takeResult(j.ok ? j : { holdings: [] });
      IM.images = []; // read: drop them from memory
      const failed = (j.images || []).filter((x) => x.error).length;
      if (failed) IM.error = `${failed} screenshot${failed === 1 ? '' : 's'} couldn’t be read. Try again, or fill in the rows yourself.`;
    } catch (e) {
      IM.error = e.message || 'Couldn’t read the screenshots.';
    }
    IM.busy = false;
    paint();
    const rv = document.getElementById('piReview');
    if (rv) rv.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- save ----------
  function save() {
    const err = document.getElementById('piErr');
    const rows = IM.rows.filter((r) => r.include);
    host.querySelectorAll('.pi-row .bad').forEach((x) => x.classList.remove('bad'));
    const problems = [];
    const holdings = [];
    const today = IM.date || ST.today();
    for (const r of rows) {
      const el = host.querySelector(`[data-row="${CSS.escape(r.id)}"]`);
      const tk = String(r.ticker || '').trim().toUpperCase(), q = numOf(r.qty), c = numOf(r.cost);
      const bad = (f) => { const i = el && el.querySelector(`[data-f="${f}"]`); if (i) i.classList.add('bad'); };
      if (!TICKER_RE.test(tk)) { bad('ticker'); problems.push(`${r.name || 'a row'}: pick a ticker`); continue; }
      if (!(q > 0)) { bad('qty'); problems.push(`${tk}: enter the number of shares`); continue; }
      if (!(c >= 0) || r.cost === '' || r.cost == null) { bad('cost'); problems.push(`${tk}: enter the average cost`); continue; }
      const s = ST.stock(tk);
      const ccy = s ? ST.currencyOf(tk) : r.ccy === 'ILS' ? 'ILS' : 'USD';
      const cost = r.ccy === ccy ? c : ST.convert(c, r.ccy, ccy);
      if (!isNum(cost)) { problems.push(`${tk}: couldn’t convert the cost to ${ccy}`); continue; }
      const h = { ticker: tk, shares: q, price: r2(cost), date: null, currency: ccy, name: r.name || undefined };
      if (!(s && isNum(s.price)) && r.price > 0) h.fallback = { price: r.price, currency: r.ccy === 'ILS' ? 'ILS' : 'USD', date: today };
      holdings.push(h);
    }
    if (problems.length) { IM.msg = 'Fix these first: ' + problems.slice(0, 4).join(' · ') + (problems.length > 4 ? ` · and ${problems.length - 4} more` : '') + '. Or untick rows you don’t want.'; if (err) err.textContent = IM.msg; return; }
    // same ticker twice -> one holding (shares added, average cost weighted)
    const by = new Map();
    holdings.forEach((h) => {
      const cur = by.get(h.ticker);
      if (!cur) { by.set(h.ticker, h); return; }
      const sh = cur.shares + h.shares;
      cur.price = r2((cur.price * cur.shares + h.price * h.shares) / sh); cur.shares = sh;
      if (!cur.fallback && h.fallback) cur.fallback = h.fallback;
    });
    const list = [...by.values()];
    const cash = { ILS: numOf(IM.cash.ILS), USD: numOf(IM.cash.USD) };
    const cashOut = IM.mode === 'replace' ? { ILS: cash.ILS || 0, USD: cash.USD || 0 } : { ILS: cash.ILS, USD: cash.USD };
    const n = ST.portfolio.holdings().length;
    if (IM.mode === 'replace' && n && !confirm(`Replace your ${n} current holding${n === 1 ? '' : 's'} and cash with these ${list.length} holding${list.length === 1 ? '' : 's'}?`)) return;
    const saved = ST.portfolio.apply(list, cashOut, IM.mode); // saves + fires st:portfolio (the weekly debate re-syncs)
    const missing = list.filter((h) => !ST.stock(h.ticker)).map((h) => h.ticker);
    missing.forEach((tk) => { ST.requestTicker(tk).catch(() => null); });
    close();
    ST.toast(`Saved ${saved} holding${saved === 1 ? '' : 's'}${cash.ILS || cash.USD ? ' + cash' : ''}${missing.length ? ` · requested ${missing.join(', ')} for the next data update` : ''}`);
    ST.rerender();
  }

  // ---------- events ----------
  function bind() {
    const $ = (id) => document.getElementById(id);
    $('piClose').addEventListener('click', close);
    const drop = $('piDrop'), file = $('piFile');
    drop.addEventListener('click', () => file.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
    file.addEventListener('change', () => { const f = [...file.files]; file.value = ''; addFiles(f); });
    host.querySelectorAll('[data-rm-img]').forEach((b) => b.addEventListener('click', () => { IM.images.splice(+b.dataset.rmImg, 1); paint(); }));
    $('piLang').addEventListener('change', (e) => { IM.lang = e.target.value; });
    $('piRead').addEventListener('click', read);
    if (!IM.res) return;
    host.querySelectorAll('.pi-row').forEach((el) => {
      const r = IM.rows.find((x) => x.id === el.dataset.row);
      if (!r) return;
      el.querySelector('[data-del]').addEventListener('click', () => { IM.rows = IM.rows.filter((x) => x !== r); paint(); });
      el.querySelector('[data-f="include"]').addEventListener('change', (e) => { r.include = e.target.checked; el.classList.toggle('off', !r.include); refreshNumbers(); });
      ['qty', 'cost'].forEach((f) => el.querySelector(`[data-f="${f}"]`).addEventListener('input', (e) => { r[f] = e.target.value; r.touched = true; delete r.derived[f]; e.target.classList.remove('derived', 'bad'); refreshNumbers(); }));
      el.querySelector('[data-f="ccy"]').addEventListener('change', (e) => { r.ccy = e.target.value; r.touched = true; refreshNumbers(); });
      const tk = el.querySelector('[data-f="ticker"]');
      const setTicker = (v) => {
        const t = String(v || '').trim().toUpperCase();
        if (t === r.ticker) return;
        r.ticker = t; r.touched = true;
        r.conf = !t ? 'none' : ST.stock(t) ? 'manual' : TICKER_RE.test(t) ? 'new' : 'none';
        r.why = !t ? 'no ticker' : ST.stock(t) ? 'you picked it' : 'not on the site yet: it will be requested';
        if (ST.stock(t) && !r.price) r.ccy = ST.currencyOf(t);
        paint();
      };
      ST.tickerPicker(tk, (s) => setTicker(s.ticker));
      tk.addEventListener('change', () => setTicker(tk.value));
    });
    $('piAddRow').addEventListener('click', () => {
      IM.rows.push({ id: ST.uid(), include: true, manual: true, name: '', symbol: null, asset_type: 'other', price: null, value_ils: null, pct: null, gain: null, qty: null, cost: null, ccy: 'USD', derived: {}, ticker: '', conf: 'none', why: 'added by you', note: '' });
      paint();
      const ins = host.querySelectorAll('[data-f="ticker"]');
      if (ins.length) ins[ins.length - 1].focus();
    });
    host.querySelectorAll('[data-cash]').forEach((i) => i.addEventListener('input', () => { IM.cash[i.dataset.cash] = i.value; refreshNumbers(); }));
    host.querySelectorAll('[name="piMode"]').forEach((i) => i.addEventListener('change', () => { IM.mode = i.value; }));
    $('piSave').addEventListener('click', save);
    $('piCancel').addEventListener('click', close);
  }
  // Ctrl+V on the Portfolio page (while the import is open) adds a screenshot.
  document.addEventListener('paste', (e) => {
    if (!IM.open || !/^#\/portfolio/.test(location.hash) || !host || !document.body.contains(host)) return;
    const files = [...((e.clipboardData && e.clipboardData.items) || [])].filter((it) => it.kind === 'file' && /^image\//.test(it.type)).map((it) => it.getAsFile());
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  window.addEventListener('hashchange', () => { if (!/^#\/portfolio/.test(location.hash) && IM.open && !IM.res && !IM.images.length) IM.open = false; });

  ST.portfolioImport = { mount, open, matchHolding, nameKey };
})();
