/* 📅 Calendar (#/calendar): upcoming earnings and ex-dividend dates from summary.json
   (earnings_date, earnings_est, ex_div_date, div_pay_date; written by fetch_data.py from the daily
   fundamentals refresh). Filter by My stocks (watchlist + portfolio + practice), My themes, or All. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) return;
  const { esc, isNum } = ST;
  const K = 'st.calendar.v1';
  const DAY = 864e5;

  const parseDay = (s) => new Date(s + 'T12:00:00');
  const dayStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const addDays = (s, n) => dayStr(new Date(parseDay(s).getTime() + n * DAY));
  const monday = (s) => { const d = parseDay(s); return addDays(s, -((d.getDay() + 6) % 7)); };
  const daysUntil = (s) => Math.round((parseDay(s) - parseDay(ST.today())) / DAY);
  const whenLabel = (s) => { const n = daysUntil(s); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 1 ? `in ${n} days` : ''; };

  function myStocks() {
    return new Set([...ST.watchlist(), ...ST.myTickers.portfolio(), ...ST.myTickers.practice()]);
  }
  function themeStocks() {
    const cats = ST.categories();
    return new Set(Object.values(cats).flat());
  }

  function events(days) {
    const from = ST.today(), to = addDays(from, days);
    const out = [];
    for (const s of Object.values(ST.data().stocks)) {
      if (s.earnings_date && s.earnings_date >= from && s.earnings_date <= to) out.push({ date: s.earnings_date, kind: 'earn', s, est: !!s.earnings_est });
      if (s.ex_div_date && s.ex_div_date >= from && s.ex_div_date <= to) out.push({ date: s.ex_div_date, kind: 'exdiv', s, pay: s.div_pay_date });
    }
    return out;
  }

  function prefs(query) {
    const p = Object.assign({ scope: '', days: 30, earn: true, exdiv: true }, ST.load(K, {}));
    if (query.get('scope')) p.scope = query.get('scope');
    if (query.get('days')) p.days = +query.get('days');
    if (![30, 60].includes(p.days)) p.days = 30;
    return p;
  }

  const LIMIT = 300;
  let showAll = false;
  function render($app, arg, query) {
    const p = prefs(query);
    const mine = myStocks();
    if (!['mine', 'themes', 'all'].includes(p.scope)) p.scope = mine.size ? 'mine' : 'themes';
    const inThemes = themeStocks();
    const pool = p.scope === 'mine' ? mine : p.scope === 'themes' ? inThemes : null;
    const all = events(p.days);
    let ev = all.filter((e) => (!pool || pool.has(e.s.ticker)) && p[e.kind]);
    const capUsd = (s) => (isNum(s.market_cap) ? ST.toUsd(s.market_cap, s.currency) : s.aum) || 0;
    ev.sort((a, b) => a.date.localeCompare(b.date) || (mine.has(b.s.ticker) - mine.has(a.s.ticker)) || (a.kind === b.kind ? 0 : a.kind === 'earn' ? -1 : 1) || capUsd(b.s) - capUsd(a.s));
    const total = ev.length;
    if (!showAll && ev.length > LIMIT) ev = ev.slice(0, LIMIT);
    const nEarn = ev.filter((e) => e.kind === 'earn').length, nDiv = ev.length - nEarn;
    const covered = Object.values(ST.data().stocks).filter((s) => s.earnings_date || s.ex_div_date).length;

    // group: week -> day -> events
    const weeks = new Map();
    ev.forEach((e) => {
      const w = monday(e.date);
      if (!weeks.has(w)) weeks.set(w, new Map());
      const days = weeks.get(w);
      if (!days.has(e.date)) days.set(e.date, []);
      days.get(e.date).push(e);
    });
    const thisWeek = monday(ST.today());
    const weekTitle = (w) => {
      const end = addDays(w, 6);
      const range = `${ST.fmtDate(w, { month: 'short', day: 'numeric' })} – ${ST.fmtDate(end, { month: 'short', day: 'numeric' })}`;
      return w === thisWeek ? `This week <span class="muted">· ${range}</span>` : w === addDays(thisWeek, 7) ? `Next week <span class="muted">· ${range}</span>` : `Week of ${range}`;
    };
    const seg = (name, val, label) => `<button type="button" data-${name}="${val}" class="${String(p[name]) === String(val) ? 'on' : ''}" aria-pressed="${String(p[name]) === String(val)}">${label}</button>`;

    $app.innerHTML = `
      <div class="page-head"><div><h1>📅 Calendar</h1><p>Upcoming earnings reports and ex-dividend dates for the next ${p.days} days.</p></div></div>
      <div class="filters cal-filters">
        <div class="seg" role="group" aria-label="Which stocks">${seg('scope', 'mine', `⭐ My stocks <span class="cnt">${mine.size}</span>`)}${seg('scope', 'themes', 'My themes')}${seg('scope', 'all', 'All')}</div>
        <div class="seg" role="group" aria-label="How far ahead">${seg('days', 30, '30 days')}${seg('days', 60, '60 days')}</div>
        <label class="toggle"><input type="checkbox" id="calEarn"${p.earn ? ' checked' : ''}><span class="knob"></span><span class="cal-badge earn">Earnings</span></label>
        <label class="toggle"><input type="checkbox" id="calDiv"${p.exdiv ? ' checked' : ''}><span class="knob"></span><span class="cal-badge exdiv">Ex-dividend</span></label>
        <span class="result-count">${total} event${total === 1 ? '' : 's'} · ${nEarn} earnings · ${nDiv} ex-div${showAll || total <= LIMIT ? '' : ' shown'}</span>
      </div>
      ${p.scope === 'mine' && !mine.size ? `<div class="panel empty-state"><div class="es-icon" aria-hidden="true" style="font-size:34px">⭐</div><h2>No stocks of your own yet</h2><p>“My stocks” are the ones you starred, hold in <a class="link" href="#/portfolio">My portfolio</a>, or own in the <a class="link" href="#/practice">Practice account</a>. Star a few, or look at all of them.</p><div class="toolbar" style="justify-content:center"><button class="btn primary" type="button" data-scope="all">Show all stocks</button></div></div>`
        : !ev.length ? `<div class="panel empty-state"><h2>Nothing scheduled</h2><p>No ${p.earn && p.exdiv ? 'earnings or ex-dividend dates' : p.earn ? 'earnings dates' : p.exdiv ? 'ex-dividend dates' : 'events (both types are switched off)'} for these stocks in the next ${p.days} days. Try a longer range or “All”.</p></div>`
        : [...weeks].map(([w, days]) => `<section class="cal-week"><h2>${weekTitle(w)}</h2>
          ${[...days].map(([d, list]) => `<div class="cal-day"><div class="cal-date${d === ST.today() ? ' today' : ''}"><b>${esc(ST.fmtDate(d, { weekday: 'short' }))}</b><span>${esc(ST.fmtDate(d, { month: 'short', day: 'numeric' }))}</span></div>
            <ul class="cal-list">${list.map((e) => `<li><a href="#/stock/${encodeURIComponent(e.s.ticker)}" class="cal-item">
              <span class="cal-badge ${e.kind}">${e.kind === 'earn' ? 'Earnings' : 'Ex-div'}</span>
              <b class="cal-tk">${esc(e.s.ticker)}</b><span class="cal-name">${esc(e.s.name || '')}</span>
              ${mine.has(e.s.ticker) ? '<span class="cal-mine" title="In your watchlist, portfolio or practice account">⭐</span>' : ''}
              <span class="cal-meta">${e.kind === 'earn' ? (e.est ? '<span class="est" title="Estimated by Yahoo, not confirmed by the company">est.</span>' : '') : `${isNum(e.s.dividend_yield) ? e.s.dividend_yield.toFixed(2) + '% yield' : ''}${e.pay ? ` · pays ${esc(ST.fmtDate(e.pay, { month: 'short', day: 'numeric' }))}` : ''}`}</span>
            </a></li>`).join('')}</ul></div>`).join('')}
        </section>`).join('')}
      ${!showAll && total > LIMIT ? `<div class="table-more"><button class="btn" type="button" id="calMore">Show all ${total} events</button></div>` : ''}
      <p class="fine"><b>Earnings</b>: the day a company reports its quarterly results (prices often move a lot around it). Dates marked <i>est.</i> are Yahoo’s estimate. <b>Ex-dividend</b>: you must own the stock <i>before</i> this day to get the next dividend (see the <a class="link" href="#/learn/dividends">dividends lesson</a>). Dates come from Yahoo Finance, refreshed about once a day; ${covered} of ${Object.keys(ST.data().stocks).length} tickers have an upcoming date. Always confirm on the company’s investor-relations page.</p>`;

    const set = (k, v) => { const cur = Object.assign({}, prefs(new URLSearchParams()), { scope: p.scope, days: p.days }); cur[k] = v; ST.save(K, cur); showAll = false; if (location.hash.includes('?')) location.hash = '#/calendar'; else ST.rerender(); };
    $app.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => set('scope', b.dataset.scope)));
    $app.querySelectorAll('[data-days]').forEach((b) => b.addEventListener('click', () => set('days', +b.dataset.days)));
    document.getElementById('calEarn').addEventListener('change', (e) => set('earn', e.target.checked));
    document.getElementById('calDiv').addEventListener('change', (e) => set('exdiv', e.target.checked));
    const more = document.getElementById('calMore'); if (more) more.addEventListener('click', () => { showAll = true; ST.rerender(); });
  }

  ST.registerView('calendar', { title: 'Calendar', render });

  // ---------- Stock detail: "Next earnings: …" ----------
  ST.onStock((tk, root) => {
    const s = ST.stock(tk), bar = root.querySelector('.detail-actions');
    if (!s || !bar || root.querySelector('.cal-line')) return;
    const today = ST.today();
    const bits = [];
    if (s.earnings_date && s.earnings_date >= today) bits.push(`<span>📅 Next earnings: <b>${esc(ST.fmtDate(s.earnings_date))}</b>${s.earnings_est ? ' <span class="est" title="Estimated by Yahoo">est.</span>' : ''} <span class="muted">(${whenLabel(s.earnings_date)})</span></span>`);
    else if (s.type !== 'etf') bits.push('<span class="muted">📅 Next earnings: not announced yet</span>');
    if (s.ex_div_date && s.ex_div_date >= today) bits.push(`<span>💵 Ex-dividend: <b>${esc(ST.fmtDate(s.ex_div_date))}</b> <span class="muted">(${whenLabel(s.ex_div_date)})</span>${s.div_pay_date && s.div_pay_date >= s.ex_div_date ? ` · pays ${esc(ST.fmtDate(s.div_pay_date, { month: 'short', day: 'numeric' }))}` : ''}</span>`);
    if (!bits.length) return;
    bar.insertAdjacentHTML('afterend', `<div class="cal-line">${bits.join('')}<a class="link" href="#/calendar">Calendar →</a></div>`);
  });
})();
