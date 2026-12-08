/* 🎮 Practice account (#/practice): paper trading with $10,000 of fake money at the site's latest prices.
   Kept apart from the real portfolio, in localStorage st.practice.v1. ₪ stocks are converted to dollars. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) return;
  const { esc, isNum } = ST;
  const K = 'st.practice.v1';
  const START_CASH = 10000;

  const ACHIEVEMENTS = [
    { id: 'first', icon: '🐣', name: 'First trade', desc: 'Buy your first stock or ETF' },
    { id: 'etf', icon: '🧺', name: 'Basket buyer', desc: 'Buy an ETF' },
    { id: 'israel', icon: '🇮🇱', name: 'Tel Aviv trader', desc: 'Buy a stock listed in Tel Aviv' },
    { id: 'diverse', icon: '🌈', name: 'Diversified', desc: 'Hold 5 different stocks or ETFs at once' },
    { id: 'profit', icon: '💰', name: 'Locked in a gain', desc: 'Sell something for more than you paid' },
    { id: 'ten', icon: '🔟', name: 'Busy trader', desc: 'Make 10 trades' },
    { id: 'beat', icon: '🏆', name: 'Beat the S&P', desc: 'Have a higher return than the S&P 500 since you started' },
    { id: 'up5', icon: '🚀', name: 'Up 5%', desc: 'Grow the account to $10,500' },
  ];

  function fresh() {
    const spy = ST.stock('SPY');
    return { start: new Date().toISOString(), startData: (ST.data() || {}).updated_at || null, startSpy: spy ? spy.price : null, cash: START_CASH, pos: {}, tx: [], ach: {} };
  }
  let A = null;
  function load() {
    const v = ST.load(K, null);
    if (v && typeof v === 'object' && isNum(v.cash) && v.pos && Array.isArray(v.tx)) { v.ach = v.ach || {}; return v; }
    return null;
  }
  const save = () => { if (!ST.save(K, A)) ST.toast('Couldn’t save: browser storage is full or blocked'); };
  const acct = () => { if (!A) { A = load(); if (!A) { A = fresh(); save(); } } return A; };
  ST.myTickers.practice = () => { const a = load(); return a ? Object.keys(a.pos) : []; };

  /** Latest site price in dollars. */
  const pxUsd = (tk) => { const s = ST.stock(tk); return s && isNum(s.price) ? ST.convert(s.price, s.currency || 'USD', 'USD') : null; };
  function summary() {
    const a = acct();
    const pos = Object.entries(a.pos).map(([tk, p]) => {
      const px = pxUsd(tk), value = isNum(px) ? p.shares * px : null;
      return { tk, s: ST.stock(tk), shares: p.shares, cost: p.cost, px, value, pl: isNum(value) ? value - p.cost : null, plPct: isNum(value) && p.cost > 0 ? (value / p.cost - 1) * 100 : null };
    }).sort((x, y) => (y.value || 0) - (x.value || 0));
    const invested = pos.reduce((s, p) => s + (p.value || 0), 0);
    const total = a.cash + invested;
    const ret = (total / START_CASH - 1) * 100;
    const spyNow = ST.stock('SPY') && ST.stock('SPY').price;
    const spyRet = isNum(a.startSpy) && isNum(spyNow) ? (spyNow / a.startSpy - 1) * 100 : null;
    return { a, pos, invested, total, ret, spyRet };
  }

  function unlock(id) {
    const a = acct();
    if (a.ach[id]) return;
    a.ach[id] = new Date().toISOString();
    const x = ACHIEVEMENTS.find((q) => q.id === id);
    if (x) setTimeout(() => ST.toast(`${x.icon} Achievement unlocked: ${x.name}`), 900);
  }
  function checkAchievements() {
    const { a, pos, total, ret, spyRet } = summary();
    if (a.tx.length) unlock('first');
    if (a.tx.length >= 10) unlock('ten');
    if (pos.length >= 5) unlock('diverse');
    if (a.tx.some((t) => t.side === 'buy' && t.type === 'etf')) unlock('etf');
    if (a.tx.some((t) => t.side === 'buy' && /\.TA$/.test(t.tk))) unlock('israel');
    if (a.tx.some((t) => t.side === 'sell' && t.gain > 0.005)) unlock('profit');
    if (a.tx.length && isNum(spyRet) && ret > spyRet + 0.005) unlock('beat');
    if (total >= START_CASH * 1.05) unlock('up5');
  }

  function trade(side, tk, shares) {
    const a = acct(), s = ST.stock(tk), px = pxUsd(tk);
    if (!s || !isNum(px) || px <= 0) throw new Error(`No price for ${tk}`);
    shares = Math.round(shares * 1e6) / 1e6;
    if (!(shares > 0)) throw new Error('Enter an amount above zero');
    const usd = Math.round(shares * px * 100) / 100;
    const t = { id: ST.uid(), at: new Date().toISOString(), side, tk, shares, px: s.price, ccy: s.currency || 'USD', pxUsd: px, usd, type: s.type, asOf: s.last_close_date };
    if (side === 'buy') {
      if (usd > a.cash + 0.005) throw new Error(`Not enough cash: you have ${ST.money(a.cash).replace(/<[^>]+>/g, '')}`);
      const p = a.pos[tk] || { shares: 0, cost: 0 };
      p.shares += shares; p.cost += usd; a.pos[tk] = p;
      a.cash = Math.max(0, Math.round((a.cash - usd) * 100) / 100);
    } else {
      const p = a.pos[tk];
      if (!p || p.shares < shares - 1e-6) throw new Error(`You only have ${ST.fmtShares(p ? p.shares : 0)} shares of ${tk}`);
      const costPart = p.cost * (shares / p.shares);
      t.gain = Math.round((usd - costPart) * 100) / 100;
      p.shares -= shares; p.cost -= costPart;
      if (p.shares < 1e-6) delete a.pos[tk];
      a.cash = Math.round((a.cash + usd) * 100) / 100;
    }
    a.tx.unshift(t);
    if (a.tx.length > 500) a.tx.length = 500;
    checkAchievements();
    save();
    return t;
  }

  // ---------- view ----------
  let ticket = { tk: '', side: 'buy', mode: 'usd', amt: '' };
  let lastQ = null;
  function render($app, arg, query) {
    const q = query && query.get('buy');
    if (q !== lastQ && q && ST.stock(q.toUpperCase())) ticket = { tk: q.toUpperCase(), side: 'buy', mode: 'usd', amt: '' };
    lastQ = q;
    const { a, pos, invested, total, ret, spyRet } = summary();
    const d = ST.data();
    const beat = isNum(spyRet) ? ret - spyRet : null;
    $app.innerHTML = `
      <div class="page-head">
        <div><h1>🎮 Practice account</h1><p>Paper trading with <b>fake money</b>. Nothing here is real, and it’s kept separate from <a href="#/portfolio" class="link">My portfolio</a>.</p></div>
        <div class="toolbar"><button class="btn ghost sm" type="button" id="prReset">↺ Reset account</button></div>
      </div>
      <div class="notice"><span aria-hidden="true">🕐</span><span>Trades fill at the <b>last hourly update</b> (${esc(ST.fmtWhen(d.updated_at))}), not live prices. Tel Aviv stocks are converted from ₪ to $ at ${ST.ilsRate() ? '₪' + ST.ilsRate().toFixed(3) : 'the latest rate'} per $1. Fractional shares are allowed.</span></div>
      <div class="strip">
        <div class="stat"><div class="label">Account value</div><div class="value num">${ST.money(total)}</div><div class="sub">started with ${ST.money(START_CASH, 'USD', 0)}</div></div>
        <div class="stat"><div class="label">Cash</div><div class="value num">${ST.money(a.cash)}</div><div class="sub">invested ${ST.money(invested)}</div></div>
        <div class="stat"><div class="label">Your return</div><div class="value num">${ST.fmtPct(ret)}</div><div class="sub">since ${esc(ST.fmtDate(a.start))}</div></div>
        <div class="stat"><div class="label">S&amp;P 500 (SPY)</div><div class="value num">${ST.fmtPct(spyRet)}</div><div class="sub">${isNum(beat) && a.tx.length ? (beat >= 0 ? `<span class="up">you’re ahead by ${beat.toFixed(2)} pts</span>` : `<span class="down">behind by ${(-beat).toFixed(2)} pts</span>`) : 'same period'}</div></div>
      </div>
      <div class="pr-grid">
        <section class="panel pr-ticket">${ticketHtml(a)}</section>
        <section class="panel"><div class="panel-row"><h3>Holdings</h3><span class="muted fine">${pos.length} position${pos.length === 1 ? '' : 's'}</span></div>
          ${pos.length ? `<div class="table-wrap flat"><table class="xt pr-table"><thead><tr><th class="l">Stock</th><th>Shares</th><th>Value</th><th>Profit / loss</th><th class="act"></th></tr></thead><tbody>
          ${pos.map((p) => `<tr><td class="l"><a class="cell-tk" href="#/stock/${encodeURIComponent(p.tk)}"><b>${esc(p.tk)}</b><span>${esc(p.s ? p.s.name : '')}</span></a></td><td class="num">${ST.fmtShares(p.shares)}</td><td class="num">${ST.money(p.value)}<div class="fine-cell">@ ${p.s ? ST.fmtPrice(p.s.price, p.s.currency) : '—'}</div></td><td class="num">${ST.signedMoney(p.pl)}<div class="fine-cell">${ST.fmtPct(p.plPct)}</div></td><td class="act"><button class="btn sm ghost" type="button" data-sell="${esc(p.tk)}">Sell</button></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="muted">No holdings yet. Pick a stock or ETF on the left and buy some with your fake cash.</p>'}
        </section>
      </div>
      <section class="panel"><div class="panel-row"><h3>Achievements</h3><span class="muted fine">${Object.keys(a.ach).length} of ${ACHIEVEMENTS.length}</span></div>
        <ul class="ach">${ACHIEVEMENTS.map((x) => { const on = a.ach[x.id]; return `<li class="${on ? 'on' : ''}" title="${esc(x.desc)}"><span class="ach-i" aria-hidden="true">${x.icon}</span><span><b>${esc(x.name)}</b><small>${esc(x.desc)}</small></span>${on ? '<span class="ach-ok" aria-label="unlocked">✓</span>' : ''}</li>`; }).join('')}</ul>
      </section>
      <section class="panel"><div class="panel-row"><h3>Transaction history</h3><span class="muted fine">${a.tx.length} trade${a.tx.length === 1 ? '' : 's'}</span></div>
        ${a.tx.length ? `<div class="table-wrap flat"><table class="xt pr-tx"><thead><tr><th class="l">When</th><th class="l">Trade</th><th>Shares</th><th>Price</th><th>Total</th></tr></thead><tbody>
        ${a.tx.slice(0, 100).map((t) => `<tr><td class="l muted">${esc(ST.fmtWhen(t.at))}</td><td class="l"><span class="tx-badge ${t.side}">${t.side === 'buy' ? 'Buy' : 'Sell'}</span> <a href="#/stock/${encodeURIComponent(t.tk)}"><b>${esc(t.tk)}</b></a>${t.side === 'sell' && isNum(t.gain) ? ` <span class="fine-cell inl">${ST.signedMoney(t.gain)}</span>` : ''}</td><td class="num">${ST.fmtShares(t.shares)}</td><td class="num">${ST.money(t.px, t.ccy)}${t.ccy !== 'USD' ? `<div class="fine-cell">${ST.money(t.pxUsd)}</div>` : ''}</td><td class="num">${t.side === 'buy' ? '−' : '+'}${ST.money(t.usd)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Your trades will show up here.</p>'}
      </section>
      <p class="fine">Practice only: no real money, no fees, no taxes, and prices from the last hourly update, so real trading will feel different. Not financial advice.</p>`;
    bind($app);
  }

  function ticketHtml(a) {
    const s = ticket.tk ? ST.stock(ticket.tk) : null;
    const held = s && a.pos[ticket.tk] ? a.pos[ticket.tk].shares : 0;
    const px = s ? pxUsd(ticket.tk) : null;
    return `<h3>Trade</h3>
      <form id="prForm" novalidate>
        <div class="seg wide" role="group" aria-label="Buy or sell">
          <button type="button" data-side="buy" class="${ticket.side === 'buy' ? 'on' : ''}">Buy</button>
          <button type="button" data-side="sell" class="${ticket.side === 'sell' ? 'on' : ''}">Sell</button>
        </div>
        <div class="fld tp-host"><label for="prTk">Stock or ETF</label><input id="prTk" placeholder="Search ticker or name" value="${esc(ticket.tk)}" autocapitalize="characters" spellcheck="false"></div>
        <div class="pr-quote" id="prQuote">${s ? `<b>${esc(s.name)}</b><span class="num">${ST.fmtPrice(s.price, s.currency)}${s.currency !== 'USD' && isNum(px) ? ` ≈ ${ST.money(px)}` : ''} ${ST.pill(s.change_1d)}</span><span class="muted fine">as of ${esc(s.last_close_date || '')}${held ? ` · you hold ${ST.fmtShares(held)}` : ''}</span>` : '<span class="muted">Pick something to trade.</span>'}</div>
        <div class="fld"><label for="prAmt">Amount</label>
          <div class="amt-row"><div class="seg sm" role="group" aria-label="Amount in"><button type="button" data-mode="usd" class="${ticket.mode === 'usd' ? 'on' : ''}">$</button><button type="button" data-mode="shares" class="${ticket.mode === 'shares' ? 'on' : ''}">Shares</button></div>
          <input id="prAmt" type="number" inputmode="decimal" min="0" step="any" placeholder="${ticket.mode === 'usd' ? '500' : '2.5'}" value="${esc(ticket.amt)}"></div>
          <div class="quick">${ticket.side === 'buy' ? [100, 500, 1000].map((v) => `<button type="button" class="chip" data-quick="${v}">$${v}</button>`).join('') + '<button type="button" class="chip" data-quick="max">All cash</button>' : held ? '<button type="button" class="chip" data-quick="half">Half</button><button type="button" class="chip" data-quick="all">Sell all</button>' : ''}</div>
        </div>
        <p class="pr-est muted" id="prEst"></p>
        <p class="form-err" id="prErr" role="alert"></p>
        <button class="btn primary block" type="submit" id="prGo">${ticket.side === 'buy' ? 'Buy' : 'Sell'} (practice)</button>
        <p class="muted fine">Cash available: <b>${ST.money(a.cash)}</b></p>
      </form>`;
  }

  function bind($app) {
    const rerender = () => ST.rerender();
    const tk = document.getElementById('prTk'), amt = document.getElementById('prAmt'), est = document.getElementById('prEst'), err = document.getElementById('prErr');
    const sharesFor = () => {
      const v = parseFloat(amt.value), px = pxUsd(ticket.tk);
      if (!(v > 0) || !isNum(px)) return null;
      return ticket.mode === 'usd' ? v / px : v;
    };
    const paintEst = () => {
      ticket.amt = amt.value;
      const sh = sharesFor(), px = pxUsd(ticket.tk);
      est.innerHTML = sh ? `≈ ${ST.fmtShares(sh)} shares for ${ST.money(sh * px)}` : '';
    };
    ST.tickerPicker(tk, (s) => { ticket.tk = s.ticker; ticket.amt = amt.value; rerender(); setTimeout(() => { const i = document.getElementById('prAmt'); if (i) i.focus(); }, 0); });
    amt.addEventListener('input', paintEst); paintEst();
    $app.querySelectorAll('[data-side]').forEach((b) => b.addEventListener('click', () => { ticket.side = b.dataset.side; ticket.amt = ''; rerender(); }));
    $app.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { ticket.mode = b.dataset.mode; ticket.amt = ''; rerender(); }));
    $app.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => {
      const a = acct(), q = b.dataset.quick, held = a.pos[ticket.tk] ? a.pos[ticket.tk].shares : 0;
      if (q === 'max') { ticket.mode = 'usd'; ticket.amt = String(Math.floor(a.cash * 100) / 100); }
      else if (q === 'all' || q === 'half') { ticket.mode = 'shares'; ticket.amt = String(q === 'all' ? held : Math.round((held / 2) * 1e6) / 1e6); }
      else { ticket.mode = 'usd'; ticket.amt = q; }
      rerender();
    }));
    $app.querySelectorAll('[data-sell]').forEach((b) => b.addEventListener('click', () => {
      ticket = { tk: b.dataset.sell, side: 'sell', mode: 'shares', amt: '' }; rerender();
      window.scrollTo({ top: document.getElementById('prForm').getBoundingClientRect().top + window.scrollY - 90, behavior: 'smooth' });
    }));
    document.getElementById('prForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const t = tk.value.trim().toUpperCase();
      if (!ST.stock(t)) { err.textContent = 'Pick a stock or ETF from the list.'; tk.focus(); return; }
      ticket.tk = t;
      let sh = sharesFor();
      if (!sh) { err.textContent = 'Enter an amount above zero.'; amt.focus(); return; }
      const a = acct();
      // "All cash" / "Sell all" shouldn't fail on a rounding cent
      if (ticket.side === 'buy' && ticket.mode === 'usd' && parseFloat(amt.value) >= a.cash - 0.005) sh = Math.floor((a.cash / pxUsd(t)) * 1e6) / 1e6;
      if (ticket.side === 'sell' && a.pos[t] && Math.abs(sh - a.pos[t].shares) < 1e-4) sh = a.pos[t].shares;
      try {
        const tr = trade(ticket.side, t, sh);
        ST.toast(`${tr.side === 'buy' ? 'Bought' : 'Sold'} ${ST.fmtShares(tr.shares)} ${t} for $${tr.usd.toFixed(2)} (practice)`);
        ticket.amt = '';
        if (/\?/.test(location.hash)) location.hash = '#/practice'; else rerender();
      } catch (x) { err.textContent = x.message; }
    });
    document.getElementById('prReset').addEventListener('click', () => {
      if (!confirm('Reset the practice account? This clears all practice trades and achievements and starts again with $10,000 of fake cash.')) return;
      A = fresh(); save(); ticket = { tk: '', side: 'buy', mode: 'usd', amt: '' };
      ST.toast('Practice account reset: $10,000 fake cash'); rerender();
    });
  }

  ST.practice = { trade, summary, reset: () => { A = fresh(); save(); } };
  ST.registerView('practice', { title: 'Practice account', render });

  // ---------- Stock detail: "Buy in practice" ----------
  ST.onStock((tk, root) => {
    const bar = root.querySelector('.detail-actions');
    if (!bar || !ST.stock(tk) || bar.querySelector('[data-pr-detail]')) return;
    bar.insertAdjacentHTML('beforeend', `<a class="btn sm" data-pr-detail href="#/practice?buy=${encodeURIComponent(tk)}">🎮 Buy in practice</a>`);
  });
})();
