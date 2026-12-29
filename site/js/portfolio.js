/* 💼 My portfolio (#/portfolio): real holdings the person types in, priced with the site's hourly data.
   Saved in this browser's localStorage only (st.portfolio.v1); export/import a JSON backup.
   Also cash balances (₪ and $, part of the value and allocation), a ₪ main-currency view by default (a $ toggle), and
   for a ticker the site has no data for yet, the price from the person's broker screenshot as a labelled fallback
   (js/portfolio-import.js fills holdings and cash from screenshots). */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) return;
  const { esc, isNum } = ST;
  const K = 'st.portfolio.v1';

  const blank = () => ({ holdings: [], cash: { ILS: 0, USD: 0 }, show: 'ILS', alloc: 'holding' });
  const cleanCash = (c) => ({ ILS: c && +c.ILS > 0 ? Math.round(+c.ILS * 100) / 100 : 0, USD: c && +c.USD > 0 ? Math.round(+c.USD * 100) / 100 : 0 });
  function load() {
    const v = ST.load(K, null);
    const p = Object.assign(blank(), v && typeof v === 'object' ? v : {});
    p.holdings = Array.isArray(p.holdings) ? p.holdings.map(clean).filter(Boolean) : [];
    p.cash = cleanCash(p.cash);
    if (!p.showPicked) p.show = 'ILS'; // ₪ is the main currency until the person picks $ themselves
    return p;
  }
  function clean(h) {
    if (!h || typeof h !== 'object') return null;
    const ticker = String(h.ticker || '').trim().toUpperCase().slice(0, 14);
    const shares = +h.shares, price = +h.price;
    if (!ticker || !(shares > 0) || !(price >= 0)) return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(h.date || '') ? h.date : null;
    const out = { id: String(h.id || ST.uid()), ticker, shares, price, date, currency: h.currency === 'ILS' ? 'ILS' : h.currency === 'USD' ? 'USD' : ST.currencyOf(ticker) };
    if (h.name) out.name = String(h.name).slice(0, 80);
    // price read from a broker screenshot, used only while the site has no data for the ticker
    const f = h.fallback;
    if (f && +f.price > 0 && /^\d{4}-\d{2}-\d{2}$/.test(f.date || '')) out.fallback = { price: +f.price, currency: f.currency === 'ILS' ? 'ILS' : 'USD', date: f.date };
    return out;
  }
  let P = load();
  const save = () => { if (!ST.save(K, P)) ST.toast('Couldn’t save: browser storage is full or blocked'); window.dispatchEvent(new Event('st:portfolio')); }; // js/weekly.js re-syncs
  ST.myTickers.portfolio = () => [...new Set(P.holdings.map((h) => h.ticker))];
  ST.portfolio = {
    holdings: () => P.holdings.slice(),
    cash: () => Object.assign({}, P.cash),
    clean,
    /** Save imported holdings + cash (js/portfolio-import.js). mode 'replace' or 'merge' (same ticker -> updated). */
    apply(holdings, cash, mode) {
      const hs = holdings.map(clean).filter(Boolean);
      if (mode === 'replace') P.holdings = hs;
      else {
        const byTk = new Map(hs.map((h) => [h.ticker, h]));
        const kept = P.holdings.filter((h) => !byTk.has(h.ticker));
        const dates = new Map(P.holdings.filter((h) => h.date).map((h) => [h.ticker, h.date]));
        P.holdings = kept.concat(hs.map((h) => (h.date || !dates.has(h.ticker) ? h : Object.assign(h, { date: dates.get(h.ticker) }))));
      }
      if (cash) P.cash = mode === 'replace' ? cleanCash(cash) : cleanCash({ ILS: cash.ILS != null ? cash.ILS : P.cash.ILS, USD: cash.USD != null ? cash.USD : P.cash.USD });
      save();
      return hs.length;
    },
  };

  // ---------- numbers ----------
  function rows() {
    const show = P.show;
    const list = P.holdings.map((h) => {
      const s = ST.stock(h.ticker);
      const fb = !(s && isNum(s.price)) && h.fallback ? h.fallback : null; // price from the screenshot
      const px = s && isNum(s.price) ? s.price : fb ? ST.convert(fb.price, fb.currency, h.currency) : null;
      const value = px != null ? ST.convert(h.shares * px, h.currency, show) : null;
      const cost = ST.convert(h.shares * h.price, h.currency, show);
      const pl = isNum(value) && isNum(cost) ? value - cost : null;
      const plPct = isNum(pl) && cost > 0 ? (pl / cost) * 100 : null;
      const chg = s && isNum(s.change_1d) ? s.change_1d : null;
      const today = isNum(value) && isNum(chg) ? value - value / (1 + chg / 100) : null;
      return { h, s, fb, px, value, cost, pl, plPct, chg, today };
    });
    const total = list.reduce((a, r) => a + (isNum(r.value) ? r.value : 0), 0) + (cashValue() || 0);
    list.forEach((r) => { r.weight = isNum(r.value) && total > 0 ? (r.value / total) * 100 : null; });
    return list;
  }
  /** Cash in the shown currency (₪ + $ converted), or null if a conversion is missing. */
  function cashValue() {
    const a = P.cash.ILS ? ST.convert(P.cash.ILS, 'ILS', P.show) : 0, b = P.cash.USD ? ST.convert(P.cash.USD, 'USD', P.show) : 0;
    return isNum(a) && isNum(b) ? a + b : null;
  }
  const hasCash = () => P.cash.ILS > 0 || P.cash.USD > 0;
  function totals(list) {
    const priced = list.filter((r) => isNum(r.value) && isNum(r.cost));
    const invested = priced.reduce((a, r) => a + r.value, 0);
    const cost = priced.reduce((a, r) => a + r.cost, 0);
    const today = priced.reduce((a, r) => a + (isNum(r.today) ? r.today : 0), 0);
    const cash = cashValue() || 0;
    const value = invested + cash;
    const prev = value - today; // like the broker: today's change against yesterday's whole portfolio, cash included
    return { value, invested, cash, cost, pl: invested - cost, plPct: cost > 0 ? ((invested - cost) / cost) * 100 : null, today, todayPct: prev > 0 ? (today / prev) * 100 : null };
  }

  // ---------- view ----------
  let editing = null; // holding id being edited, 'new', or null
  let prefill = null;
  let lastAdd = null;
  function render($app, arg, query) {
    const add = query && query.get('add');
    if (add && add !== lastAdd) { editing = 'new'; prefill = add.toUpperCase(); }
    lastAdd = add;
    const list = rows(), t = totals(list), show = P.show;
    const rate = ST.ilsRate();
    const d = ST.data();
    const form = editing === 'cash' ? cashFormHtml() : editing ? formHtml(editing === 'new' ? { ticker: prefill || '', shares: '', price: '', date: ST.today() } : P.holdings.find((h) => h.id === editing)) : '';
    const any = P.holdings.length > 0 || hasCash();
    const shot = ST.portfolioImport ? '<button class="btn" type="button" id="pfShot">📷 Import from screenshot</button>' : '';
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>💼 My portfolio</h1><p>What you really own, priced with the site’s data (last update ${esc(ST.fmtWhen(d.updated_at))}).</p></div>
        <div class="toolbar">
          <div class="seg" role="group" aria-label="Show totals in">
            <button type="button" data-ccy="ILS" class="${show === 'ILS' ? 'on' : ''}" aria-pressed="${show === 'ILS'}" ${rate ? '' : 'disabled'}>₪ ILS</button>
            <button type="button" data-ccy="USD" class="${show === 'USD' ? 'on' : ''}" aria-pressed="${show === 'USD'}">$ USD</button>
          </div>
          ${shot}
          <button class="btn primary" type="button" id="pfAdd">＋ Add holding</button>
        </div>
      </div>
      <div class="notice info"><span aria-hidden="true">🔒</span><span>${ST.weeklyOn && ST.weeklyOn() ? 'Saved on this device. The weekly debate (below) keeps a private copy of your holdings on your own Cloudflare account.' : 'Saved only on this device, in this browser. Nothing is sent anywhere.'} Use <b>Export</b> to keep a backup file, and <b>Import</b> to restore it or move it to another device.</span></div>
      <div id="pfImportHost"></div>
      ${form}
      ${any ? `
      <div class="strip">
        <div class="stat"><div class="label">Portfolio value</div><div class="value num">${ST.money(t.value, show)}</div><div class="sub">${P.holdings.length} holding${P.holdings.length === 1 ? '' : 's'}${hasCash() ? ' + cash' : ''}</div></div>
        <div class="stat"><div class="label">Daily change</div><div class="value num">${ST.signedMoney(t.today, show)}</div><div class="sub">${ST.fmtPct(t.todayPct)}</div></div>
        <div class="stat"><div class="label">Total change</div><div class="value num">${ST.signedMoney(t.pl, show)}</div><div class="sub">${ST.fmtPct(t.plPct)} on ${ST.money(t.cost, show, 0)} invested</div></div>
        <div class="stat"><div class="label">Cash</div><div class="value num">${ST.money(t.cash, show)}</div><div class="sub">${isNum(t.value) && t.value > 0 ? ((t.cash / t.value) * 100).toFixed(1) + '% of the portfolio' : '—'}</div></div>
      </div>
      <div class="table-wrap pf-table-wrap"><table class="xt pf-table">
        <thead><tr><th class="l">Holding</th><th>Shares</th><th>Avg buy</th><th>Price</th><th>Value</th><th>Cost</th><th>Profit / loss</th><th>Today</th><th>Weight</th><th class="act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${list.map(rowHtml).join('')}${cashRowHtml(t)}</tbody>
      </table></div>
      <p class="fine">Value, cost and profit are in ${show === 'ILS' ? 'shekels (₪), your main currency' : 'dollars ($)'}${rate ? `, converting at today’s rate of ₪${rate.toFixed(3)} per $1` : ''}, so profit ignores past moves in the exchange rate. The total change is on the money invested (cash not included); the daily change is against yesterday’s whole portfolio. Prices are from the last hourly update and may be delayed.</p>
      <div class="pf-grid">
        <section class="panel"><div class="panel-row"><h3>Allocation</h3>
          <div class="seg sm" role="group" aria-label="Group allocation by">
            <button type="button" data-alloc="holding" class="${P.alloc !== 'sector' ? 'on' : ''}">By holding</button>
            <button type="button" data-alloc="sector" class="${P.alloc === 'sector' ? 'on' : ''}">By sector / type</button>
          </div></div>
          ${allocHtml(list)}
        </section>
        <section class="panel"><div class="panel-row"><h3>Your holdings vs the S&amp;P 500</h3></div><div id="pfPerf"><p class="muted">Loading price history…</p></div></section>
      </div>` : editing ? '' : emptyHtml()}
      ${ST.weeklyCard ? '<div id="pfWeekly"></div>' : ''}
      <div class="toolbar pf-io">
        <button class="btn sm" type="button" id="pfExport" ${any ? '' : 'disabled'}>⬇️ Export backup (JSON)</button>
        <label class="btn sm" for="pfImport">⬆️ Import backup…</label><input type="file" id="pfImport" accept="application/json,.json" class="sr-only">
      </div>`;
    bind($app);
    if (ST.weeklyCard) ST.weeklyCard(document.getElementById('pfWeekly'));
    if (ST.portfolioImport) ST.portfolioImport.mount(document.getElementById('pfImportHost'));
    if (any) drawPerf();
  }

  const emptyHtml = () => `<div class="panel empty-state"><div class="es-icon" aria-hidden="true" style="font-size:34px">💼</div><h2>No holdings yet</h2><p>Add the stocks and ETFs you own: ticker, number of shares, the average price you paid and when you bought. We’ll show their value, your profit or loss, and how they did against the S&amp;P 500.</p><div class="toolbar" style="justify-content:center"><button class="btn primary" type="button" data-pf-add>＋ Add your first holding</button>${ST.portfolioImport ? '<button class="btn" type="button" data-pf-shot>📷 Import from a screenshot</button>' : ''}<a class="btn ghost" href="#/practice">🎮 Or practice with fake money</a></div></div>`;

  function rowHtml(r) {
    const { h, s } = r, show = P.show;
    return `<tr data-id="${esc(h.id)}">
      <td class="l"><a class="cell-tk" href="#/stock/${encodeURIComponent(h.ticker)}"><b>${esc(h.ticker)}</b><span>${esc(s && s.name && s.name !== h.ticker ? s.name : h.name || (s ? s.name : 'No data on the site yet'))}</span></a>${h.date ? `<div class="fine-cell">bought ${esc(ST.fmtDate(h.date))}</div>` : ''}</td>
      <td class="num">${ST.fmtShares(h.shares)}</td>
      <td class="num">${ST.money(h.price, h.currency)}</td>
      <td class="num">${r.px != null ? ST.money(r.px, h.currency) : '<span class="muted">—</span>'}${r.fb ? `<div class="fine-cell pf-fb" title="The site has no data for ${esc(h.ticker)} yet (requested; it’s added at the next hourly update)">price from your screenshot (${esc(ST.fmtDate(r.fb.date, { month: 'short', day: 'numeric' }))})</div>` : ''}</td>
      <td class="num">${ST.money(r.value, show)}</td>
      <td class="num">${ST.money(r.cost, show)}</td>
      <td class="num">${ST.signedMoney(r.pl, show)}<div class="fine-cell">${ST.fmtPct(r.plPct)}</div></td>
      <td class="num">${ST.signedMoney(r.today, show)}<div class="fine-cell">${ST.fmtPct(r.chg)}</div></td>
      <td class="num">${isNum(r.weight) ? r.weight.toFixed(1) + '%' : '—'}<span class="wbar"><span style="width:${isNum(r.weight) ? r.weight.toFixed(1) : 0}%"></span></span></td>
      <td class="act"><button class="icon-btn sm" type="button" data-edit="${esc(h.id)}" aria-label="Edit ${esc(h.ticker)}" title="Edit">✏️</button><button class="icon-btn sm" type="button" data-del="${esc(h.id)}" aria-label="Delete ${esc(h.ticker)}" title="Delete">🗑️</button></td>
    </tr>`;
  }

  function cashRowHtml(t) {
    if (!hasCash()) return '';
    const show = P.show, w = t.value > 0 ? (t.cash / t.value) * 100 : null;
    const parts = [P.cash.ILS ? ST.money(P.cash.ILS, 'ILS') : '', P.cash.USD ? ST.money(P.cash.USD, 'USD') : ''].filter(Boolean).join(' + ');
    return `<tr class="pf-cash-row"><td class="l"><b>💵 Cash</b><div class="fine-cell">${parts}</div></td><td></td><td></td><td></td>
      <td class="num">${ST.money(t.cash, show)}</td><td></td><td></td><td></td>
      <td class="num">${isNum(w) ? w.toFixed(1) + '%' : '—'}<span class="wbar"><span style="width:${isNum(w) ? w.toFixed(1) : 0}%"></span></span></td>
      <td class="act"><button class="icon-btn sm" type="button" data-cash-edit aria-label="Edit cash" title="Edit cash">✏️</button></td></tr>`;
  }
  function cashFormHtml() {
    return `<form class="panel pf-form" id="pfCashForm" novalidate>
      <h3>💵 Cash balance</h3>
      <div class="form-grid">
        <div class="fld"><label for="pfCashIls">Shekels <span class="ccy-tag">₪ ILS</span></label><input id="pfCashIls" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${P.cash.ILS || ''}"></div>
        <div class="fld"><label for="pfCashUsd">Dollars <span class="ccy-tag">$ USD</span></label><input id="pfCashUsd" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${P.cash.USD || ''}"></div>
      </div>
      <div class="toolbar"><button class="btn primary" type="submit">Save cash</button><button class="btn ghost" type="button" id="pfCashCancel">Cancel</button><span class="muted fine">Cash counts in the portfolio value and allocation, not in profit / loss.</span></div>
    </form>`;
  }

  function formHtml(h) {
    if (!h) return '';
    const isNew = editing === 'new';
    const ccy = h.ticker ? ST.currencyOf(h.ticker) : 'USD';
    const s = h.ticker ? ST.stock(h.ticker) : null;
    return `<form class="panel pf-form" id="pfForm" novalidate>
      <h3>${isNew ? 'Add a holding' : 'Edit ' + esc(h.ticker)}</h3>
      <div class="form-grid">
        <div class="fld tp-host"><label for="pfTk">Ticker</label><input id="pfTk" name="ticker" placeholder="e.g. AAPL, VOO, TEVA.TA" value="${esc(h.ticker)}" required ${isNew ? '' : 'readonly'} autocapitalize="characters" spellcheck="false"><small id="pfTkInfo" class="muted">${s ? esc(s.name) + ' · now ' + ST.fmtPrice(s.price, s.currency) : 'Start typing a ticker or company name'}</small></div>
        <div class="fld"><label for="pfSh">Shares</label><input id="pfSh" name="shares" type="number" inputmode="decimal" min="0" step="any" placeholder="10" value="${esc(h.shares)}" required></div>
        <div class="fld"><label for="pfPx">Average buy price <span id="pfCcy" class="ccy-tag">${ccy === 'ILS' ? '₪ ILS' : '$ USD'}</span></label><input id="pfPx" name="price" type="number" inputmode="decimal" min="0" step="any" placeholder="${s ? esc(s.price) : '150.00'}" value="${esc(h.price)}" required></div>
        <div class="fld"><label for="pfDt">Buy date</label><input id="pfDt" name="date" type="date" max="${ST.today()}" value="${esc(h.date || '')}"></div>
      </div>
      <p class="form-err" id="pfErr" role="alert"></p>
      <div class="toolbar"><button class="btn primary" type="submit">${isNew ? 'Add holding' : 'Save changes'}</button><button class="btn ghost" type="button" id="pfCancel">Cancel</button><span class="muted fine">Tel Aviv (.TA) prices are in shekels (₪), the rest in dollars.</span></div>
    </form>`;
  }

  function allocHtml(list) {
    const groups = new Map();
    list.forEach((r) => {
      if (!isNum(r.value) || r.value <= 0) return;
      let key = r.h.ticker;
      if (P.alloc === 'sector') key = !r.s || !r.s.type ? (r.h.fallback ? 'Waiting for data' : 'Unknown') : r.s.type === 'etf' ? 'ETF · ' + (r.s.etf_group || 'Other') : (r.s.sector || 'Other');
      groups.set(key, (groups.get(key) || 0) + r.value);
    });
    const cv = cashValue();
    if (isNum(cv) && cv > 0) groups.set('Cash', cv);
    const segs = [...groups].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
    return segs.length ? ST.donut(segs, { center: ST.money(segs.reduce((a, s) => a + s.value, 0), P.show, 0).replace(/<[^>]+>/g, '') }) : '<p class="muted">No priced holdings.</p>';
  }

  // ---------- performance vs SPY since the buy dates ----------
  function priceAt(points, date) {
    // last close on or before `date`, else the first one
    let lo = 0, hi = points.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (points[m][0] <= date) { ans = m; lo = m + 1; } else hi = m - 1; }
    return points[ans >= 0 ? ans : 0][1];
  }
  async function drawPerf() {
    const el = document.getElementById('pfPerf');
    const hs = P.holdings.filter((h) => h.date && ST.stock(h.ticker));
    if (!hs.length) { el.innerHTML = '<p class="muted">Add buy dates to your holdings to compare them with the S&amp;P 500.</p>'; return; }
    const tks = [...new Set(hs.map((h) => h.ticker).concat('SPY'))];
    const dets = await Promise.all(tks.map((t) => ST.loadDetail(t)));
    if (!document.body.contains(el)) return;
    const det = Object.fromEntries(tks.map((t, i) => [t, dets[i]]));
    if (!det.SPY || !det.SPY.history_1y) { el.innerHTML = '<p class="muted">S&amp;P 500 history is not available right now.</p>'; return; }
    const start = hs.map((h) => h.date).sort()[0];
    const daily = det.SPY.history_1y[0][0] <= start;
    const hist = (t) => { const d = det[t]; if (!d) return null; const p = daily ? d.history_1y : (d.history_5y_weekly || d.history_1y); return p && p.length ? p : null; };
    const spy = hist('SPY');
    let grid = spy.filter((p) => p[0] >= start).map((p) => p[0]);
    if (!grid.length) { el.innerHTML = '<p class="muted">Your buy dates are after the latest data. Check back after the next update.</p>'; return; }
    if (grid[0] > start) grid.unshift(start);
    const show = P.show;
    const lots = hs.map((h) => {
      const p = hist(h.ticker);
      const costShow = ST.convert(h.shares * h.price, h.currency, show);
      const spyShares = costShow / priceAt(spy, h.date);
      return { h, p, costShow, spyShares };
    }).filter((l) => l.p && isNum(l.costShow));
    const mine = [], bench = [], paid = [];
    grid.forEach((dt) => {
      let v = 0, b = 0, c = 0;
      lots.forEach((l) => {
        if (l.h.date > dt) return;
        v += ST.convert(l.h.shares * priceAt(l.p, dt), l.h.currency, show) || 0;
        b += l.spyShares * priceAt(spy, dt);
        c += l.costShow;
      });
      mine.push([dt, v]); bench.push([dt, b]); paid.push([dt, c]);
    });
    const last = mine.length - 1;
    const c = paid[last][1];
    const myRet = c > 0 ? (mine[last][1] / c - 1) * 100 : null, spyRet = c > 0 ? (bench[last][1] / c - 1) * 100 : null;
    const fmt = (v) => (show === 'ILS' ? '₪' : '$') + (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1e4 ? (v / 1e3).toFixed(0) + 'k' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toFixed(0));
    const win = isNum(myRet) && isNum(spyRet) ? (myRet >= spyRet ? `<span class="up">You’re ahead of the S&amp;P 500 by ${(myRet - spyRet).toFixed(1)} points.</span>` : `<span class="down">The S&amp;P 500 is ahead by ${(spyRet - myRet).toFixed(1)} points.</span>`) : '';
    el.innerHTML = `
      <div class="perf-head"><div><span class="lg"><i style="background:var(--accent)"></i>Your holdings</span> <b class="num">${ST.fmtPct(myRet, 1)}</b></div><div><span class="lg"><i style="background:#3b82f6"></i>Same money in SPY</span> <b class="num">${ST.fmtPct(spyRet, 1)}</b></div><div><span class="lg"><i class="dash"></i>Money put in</span></div></div>
      <div class="lc-wrap">${ST.lineChart([
        { label: 'Your holdings', color: 'var(--accent)', points: mine, width: 2.4 },
        { label: 'Same money in SPY', color: '#3b82f6', points: bench },
        { label: 'Money put in', color: 'var(--muted)', points: paid, dash: '4 4', width: 1.4 },
      ], { fmt })}</div>
      <p class="fine">${win} Since ${esc(ST.fmtDate(start))}: each purchase is compared with putting the same money into SPY (an S&amp;P 500 fund) on the same day. ${daily ? 'Daily' : 'Weekly'} closes, currency converted at today’s rate, dividends not included.</p>`;
  }

  // ---------- events ----------
  function bind($app) {
    const rerender = () => ST.rerender();
    $app.querySelectorAll('[data-ccy]').forEach((b) => b.addEventListener('click', () => { P.show = b.dataset.ccy; P.showPicked = true; save(); rerender(); }));
    const openShot = () => { if (ST.portfolioImport) ST.portfolioImport.open(); };
    $app.querySelectorAll('#pfShot, [data-pf-shot]').forEach((b) => b.addEventListener('click', openShot));
    $app.querySelectorAll('[data-cash-edit]').forEach((b) => b.addEventListener('click', () => { editing = 'cash'; rerender(); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
    const cf = document.getElementById('pfCashForm');
    if (cf) {
      document.getElementById('pfCashCancel').addEventListener('click', () => { editing = null; rerender(); });
      cf.addEventListener('submit', (e) => {
        e.preventDefault();
        P.cash = cleanCash({ ILS: parseFloat(document.getElementById('pfCashIls').value) || 0, USD: parseFloat(document.getElementById('pfCashUsd').value) || 0 });
        save(); ST.toast('Cash updated'); editing = null; rerender();
      });
    }
    $app.querySelectorAll('[data-alloc]').forEach((b) => b.addEventListener('click', () => { P.alloc = b.dataset.alloc; save(); rerender(); }));
    const openNew = () => { editing = 'new'; prefill = null; rerender(); const i = document.getElementById('pfTk'); if (i) i.focus(); };
    const addBtn = document.getElementById('pfAdd'); if (addBtn) addBtn.addEventListener('click', openNew);
    $app.querySelectorAll('[data-pf-add]').forEach((b) => b.addEventListener('click', openNew));
    $app.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => { editing = b.dataset.edit; rerender(); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
    $app.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
      const h = P.holdings.find((x) => x.id === b.dataset.del);
      if (!h || !confirm(`Delete ${h.ticker} (${ST.fmtShares(h.shares)} shares) from your portfolio?`)) return;
      P.holdings = P.holdings.filter((x) => x !== h); save(); ST.toast(`Removed ${h.ticker}`); rerender();
    }));
    const form = document.getElementById('pfForm');
    if (form) {
      const tk = document.getElementById('pfTk'), info = document.getElementById('pfTkInfo'), ccyTag = document.getElementById('pfCcy'), px = document.getElementById('pfPx');
      const onTicker = () => {
        const t = tk.value.trim().toUpperCase(), s = ST.stock(t), ccy = ST.currencyOf(t);
        ccyTag.textContent = ccy === 'ILS' ? '₪ ILS' : '$ USD';
        info.innerHTML = s ? `${esc(s.name)} · now ${ST.fmtPrice(s.price, s.currency)}` : t ? 'Not on the site: pick a ticker from the list' : 'Start typing a ticker or company name';
        if (s) px.placeholder = s.price;
      };
      if (editing === 'new') ST.tickerPicker(tk, () => { onTicker(); document.getElementById('pfSh').focus(); });
      tk.addEventListener('change', onTicker);
      document.getElementById('pfCancel').addEventListener('click', () => { editing = null; prefill = null; if (/\?/.test(location.hash)) location.hash = '#/portfolio'; else rerender(); });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const err = document.getElementById('pfErr');
        const t = tk.value.trim().toUpperCase();
        const sh = parseFloat(document.getElementById('pfSh').value), p = parseFloat(px.value), dt = document.getElementById('pfDt').value;
        if (!ST.stock(t)) { err.textContent = `Pick a ticker that’s on the site (${t ? t + ' isn’t' : 'none chosen'}).`; tk.focus(); return; }
        if (!(sh > 0)) { err.textContent = 'Enter how many shares you own (more than 0).'; document.getElementById('pfSh').focus(); return; }
        if (!(p >= 0) || px.value === '') { err.textContent = 'Enter the average price you paid per share.'; px.focus(); return; }
        if (dt && dt > ST.today()) { err.textContent = 'The buy date can’t be in the future.'; return; }
        const h = clean({ id: editing === 'new' ? null : editing, ticker: t, shares: sh, price: p, date: dt || null, currency: ST.currencyOf(t) });
        if (editing === 'new') P.holdings.push(h); else P.holdings = P.holdings.map((x) => (x.id === editing ? h : x));
        save();
        ST.toast(editing === 'new' ? `Added ${t} to your portfolio` : `Updated ${t}`);
        editing = null; prefill = null;
        if (/\?/.test(location.hash)) location.hash = '#/portfolio'; else rerender();
      });
    }
    document.getElementById('pfExport').addEventListener('click', () => {
      ST.downloadJson({ app: 'stock-themes', kind: 'portfolio', version: 1, exported_at: new Date().toISOString(), holdings: P.holdings, cash: P.cash }, `stock-themes-portfolio-${ST.today()}.json`);
      ST.toast('Backup downloaded');
    });
    document.getElementById('pfImport').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        if (f.size > 2e6) throw new Error('file too big');
        const j = JSON.parse(await f.text());
        const raw = Array.isArray(j) ? j : j && Array.isArray(j.holdings) ? j.holdings : null;
        if (!raw) throw new Error('no holdings in this file');
        const hs = raw.map(clean).filter(Boolean);
        if (!hs.length) throw new Error('no valid holdings in this file');
        if (j && j.cash && typeof j.cash === 'object') P.cash = cleanCash(j.cash);
        if (P.holdings.length && !confirm(`Replace your ${P.holdings.length} current holding(s) with the ${hs.length} in this file?\n\nOK = replace · Cancel = add them to your current ones`)) {
          const ids = new Set(P.holdings.map((h) => h.id));
          P.holdings = P.holdings.concat(hs.filter((h) => !ids.has(h.id)));
        } else P.holdings = hs;
        save(); ST.toast(`Imported ${hs.length} holding(s)`); rerender();
      } catch (err) { ST.toast('Couldn’t import: ' + err.message); }
    });
  }

  ST.registerView('portfolio', { title: 'My portfolio', render });

  // ---------- Stock detail: "Add to my portfolio" ----------
  ST.onStock((tk, root) => {
    const bar = root.querySelector('.detail-actions');
    if (!bar || !ST.stock(tk) || bar.querySelector('[data-pf-detail]')) return;
    const own = P.holdings.filter((h) => h.ticker === tk).reduce((a, h) => a + h.shares, 0);
    bar.insertAdjacentHTML('beforeend', `<a class="btn sm" data-pf-detail href="#/portfolio?add=${encodeURIComponent(tk)}">💼 Add to my portfolio${own ? ` <span class="muted">(you own ${ST.fmtShares(own)})</span>` : ''}</a>`);
  });
})();
