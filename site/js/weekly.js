/* ⚖️ Weekly portfolio debate (#/weekly) + the "Weekly debate" settings card on the Portfolio page.
   Every week the stock-themes-ai Worker runs the AI Debate (Defender vs Attacker, then the Judge) on each holding
   ("own it at <your average price>") and optionally the watchlist ("not owned"), stores a report and sends one ntfy
   notification. The portfolio normally lives only in this browser, so while the feature is on the holdings
   (ticker, shares, average price, currency) are synced to the Worker under a private random sync key made here and
   kept in localStorage (st.weekly.v1). Every read needs that key; switching off deletes the holdings on the server.
   Relies on window.ST (app.js, extras.js, portfolio.js, debate.js for the price ladder, alerts.js for alerts). */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) { console.error('weekly.js: window.ST missing'); return; }
  const { esc, isNum } = ST;
  const API = 'https://stock-themes-ai.barberpro-nj.workers.dev';
  const K = 'st.weekly.v1';   // {key, on, day, time, horizon, watch, hash, at, error}
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const TIMES = []; for (let h = 0; h < 24; h++) for (const m of ['00', '30']) TIMES.push(String(h).padStart(2, '0') + ':' + m);
  const ROLES = { defender: ['🛡️', 'The Defender'], attacker: ['⚔️', 'The Attacker'] };
  const SYM = { USD: '$', ILS: '₪', EUR: '€', GBP: '£' };
  const px = (v, cur) => (isNum(v) ? (SYM[cur] || '') + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
  const sgn = (v, d = 1) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%' : '—');
  const cls = (label) => (label === 'Buy' ? 'buy' : label === 'Sell' ? 'sell' : 'hold');

  const st = () => Object.assign({ key: null, on: false, day: 6, time: '09:00', horizon: 'long', watch: false }, ST.load(K, {}) || {});
  const put = (patch) => { const s = Object.assign(st(), patch); ST.save(K, s); return s; };
  function newKey() {
    const b = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function api(op, body) {
    if (navigator.onLine === false) throw new Error('You seem to be offline.');
    const s = st();
    if (!s.key) throw Object.assign(new Error('Turn the weekly debate on first.'), { code: 'no_key' });
    let res;
    try {
      res = await fetch(API + '/weekly/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ key: s.key }, body || {})) });
    } catch (e) { throw new Error('Couldn’t reach the AI service. Check your connection and try again.'); }
    let j = null;
    try { j = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !j || j.ok === false) throw Object.assign(new Error((j && j.message) || `The AI service had a problem (error ${res.status}).`), { code: j && j.error, status: res.status });
    return j;
  }

  // ---------- sync (portfolio + settings -> Worker) ----------
  function payload(s) {
    const hs = ST.portfolio ? ST.portfolio.holdings() : [];
    return {
      enabled: !!s.on, day: s.day, time: s.time, horizon: s.horizon, watch: !!s.watch,
      holdings: s.on ? hs.map((h) => ({ ticker: h.ticker, shares: h.shares, price: h.price, currency: h.currency })) : [],
      watchlist: s.on && s.watch && ST.watchlist ? ST.watchlist() : [],
    };
  }
  let lastStatus = null;
  async function syncNow(force) {
    const s = st();
    if (!s.key) return null;
    const p = payload(s);
    const h = JSON.stringify(p);
    if (!force && s.hash === h) return null;
    try {
      const r = await api('sync', p);
      put({ hash: h, at: new Date().toISOString(), error: null });
      lastStatus = r.status && r.status.known ? r.status : null;
      paintInfo();
      return r;
    } catch (e) {
      put({ error: e.message });
      paintInfo();
      throw e;
    }
  }
  let timer = null;
  function scheduleSync() {
    if (!st().on) return;
    clearTimeout(timer);
    timer = setTimeout(() => syncNow(false).catch(() => { /* shown in the card; retried on the next change */ }), 2000);
  }
  window.addEventListener('st:portfolio', scheduleSync);
  window.addEventListener('st:watchlist', () => { if (st().watch) scheduleSync(); });
  window.addEventListener('storage', (e) => { if (e.key && /^st\.(portfolio|watchlist)/.test(e.key)) scheduleSync(); });
  ST.whenData(() => scheduleSync());
  ST.weeklyOn = () => !!st().on;

  // ---------- a device link (#/weekly?key=...) moves the key to another browser ----------
  function importKeyFromUrl(query) {
    const k = query && query.get('key');
    if (!k) return;
    history.replaceState(null, '', location.pathname + location.search + '#/weekly');
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(k)) { ST.toast('That device link is broken.'); return; }
    const s = st();
    if (s.key === k) return;
    if (s.key && !confirm('Replace this browser’s weekly-debate key with the one from the link? This browser will then show that key’s reports.')) return;
    // reading only: this browser doesn't sync its own portfolio until you switch it on here
    put({ key: k, on: false, hash: null });
    ST.toast('Device linked: showing the weekly reports.');
  }

  // ---------- the settings card on the Portfolio page ----------
  function cardHtml() {
    const s = st();
    return `<section class="panel wk-card" aria-labelledby="wkCardH">
      <div class="panel-row"><h3 id="wkCardH">⚖️ Weekly debate</h3>
        <label class="toggle sm"><input type="checkbox" id="wkOn"${s.on ? ' checked' : ''}><span class="knob"></span><span>${s.on ? 'On' : 'Off'}</span></label></div>
      <p class="fine wk-lead">Once a week the AI Debate runs on each of your holdings: <b class="db-c-def">🛡️ the Defender</b> vs <b class="db-c-att">⚔️ the Attacker</b>, then <b class="db-c-jud">⚖️ the Judge</b> rules hold / sell / buy more, with a stop-loss and take-profits. You get one phone notification (ntfy) and a <a class="link" href="#/weekly">report page</a>.</p>
      <div class="wk-set"${s.on ? '' : ' data-off'}>
        <div class="fld"><label for="wkDay">Day</label><select id="wkDay" class="al-select">${DAYS.map((d, i) => `<option value="${i}"${i === s.day ? ' selected' : ''}>${d}</option>`).join('')}</select></div>
        <div class="fld"><label for="wkTime">Time (Israel)</label><select id="wkTime" class="al-select">${TIMES.map((t) => `<option${t === s.time ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="fld"><label id="wkHzL">Horizon</label><div class="seg" role="radiogroup" aria-labelledby="wkHzL">${[['long', 'Long-term'], ['swing', 'Swing']].map(([k, l]) => `<button type="button" role="radio" data-wk-hz="${k}" aria-checked="${s.horizon === k}" class="${s.horizon === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      </div>
      <label class="toggle sm wk-watch"><input type="checkbox" id="wkWatch"${s.watch ? ' checked' : ''}><span class="knob"></span>Include my watchlist (debated as “not owned”)</label>
      <div class="toolbar wk-tools"><button class="btn" type="button" id="wkSync"${s.on ? '' : ' disabled'}>↻ Sync now</button><a class="btn" href="#/weekly">📄 Weekly report</a><span class="al-msg" id="wkMsg" role="status"></span></div>
      <p class="fine" id="wkInfo">${infoText()}</p>
      <p class="fine wk-priv">🔒 While this is on, your holdings (ticker, shares, average buy price, currency) are stored privately on your own Cloudflare account (the site’s Worker), under a random key that only this browser has. Reports are only readable with that key. Turning it off deletes the holdings there. At most 12 debates a week, biggest positions first; Saturday keeps it off the weekday AI budget.</p>
      ${s.key ? `<details class="wk-more"><summary>Other devices &amp; your data</summary>
        <p class="fine">Open your reports on your phone too: copy this device link and open it there. Keep it private, it works like a password.</p>
        <div class="toolbar"><button class="btn sm" type="button" id="wkCopy">🔗 Copy device link</button><button class="btn sm ghost" type="button" id="wkDel">🗑️ Delete my data on the server</button></div>
      </details>` : ''}
    </section>`;
  }
  function infoText() {
    const s = st();
    if (s.error) return `<span class="down">⚠️ ${esc(s.error)}</span>`;
    if (!s.on) return s.key ? 'Off. Your old reports stay readable on the report page until you delete them.' : 'Off. Nothing about your portfolio leaves this browser.';
    const n = ST.portfolio ? ST.portfolio.holdings().length : 0;
    const st2 = lastStatus;
    const next = st2 && st2.next_run ? ` · next run ${esc(fmtLocal(st2.next_run))} (Israel time)` : '';
    return s.at ? `✓ Synced ${n} holding${n === 1 ? '' : 's'}${s.watch ? ' + watchlist' : ''} ${esc(ST.timeAgo(s.at))}${next}` : 'Not synced yet.';
  }
  const fmtLocal = (stamp) => { const d = new Date(stamp.slice(0, 10) + 'T12:00:00'); return `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${stamp.slice(11)}`; };
  function paintInfo() { const el = document.getElementById('wkInfo'); if (el) el.innerHTML = infoText(); }

  /** portfolio.js calls this with an empty element; we fill and wire it. */
  ST.weeklyCard = (el) => {
    if (!el) return;
    el.innerHTML = cardHtml();
    const msg = (t, ok) => { const m = document.getElementById('wkMsg'); if (m) { m.textContent = t; m.className = 'al-msg ' + (ok === false ? 'down' : ok ? 'up' : ''); } };
    const resync = async (force) => { msg('Syncing…'); try { await syncNow(force); msg('✓ Synced', true); } catch (e) { msg(e.message, false); } };
    el.querySelector('#wkOn').addEventListener('change', async (e) => {
      const on = e.target.checked;
      if (on && !st().key) put({ key: newKey() });
      put({ on, hash: null, error: null });
      msg('Syncing…');
      try {
        await syncNow(true);
        ST.toast(on ? '⚖️ Weekly debate on: your holdings are synced' : 'Weekly debate off: your holdings were removed from the server');
      } catch (err) {
        if (on && err.code === 'full') put({ on: false });
        ST.toast('Couldn’t sync: ' + err.message);
      }
      ST.rerender();
    });
    el.querySelector('#wkDay').addEventListener('change', (e) => { put({ day: +e.target.value }); if (st().on) resync(false); });
    el.querySelector('#wkTime').addEventListener('change', (e) => { put({ time: e.target.value }); if (st().on) resync(false); });
    el.querySelectorAll('[data-wk-hz]').forEach((b) => b.addEventListener('click', () => {
      put({ horizon: b.dataset.wkHz });
      el.querySelectorAll('[data-wk-hz]').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
      if (st().on) resync(false);
    }));
    el.querySelector('#wkWatch').addEventListener('change', (e) => { put({ watch: e.target.checked }); if (st().on) resync(false); });
    el.querySelector('#wkSync').addEventListener('click', () => resync(true));
    const cp = el.querySelector('#wkCopy');
    if (cp) cp.addEventListener('click', async () => {
      const link = location.href.split('#')[0] + '#/weekly?key=' + encodeURIComponent(st().key);
      try { await navigator.clipboard.writeText(link); msg('✓ Device link copied. Keep it private.', true); } catch (e) { prompt('Copy this device link (keep it private):', link); }
    });
    const del = el.querySelector('#wkDel');
    if (del) del.addEventListener('click', async () => {
      if (!confirm('Delete your synced holdings, settings and all weekly reports from the server, and turn the weekly debate off?')) return;
      try { await api('delete'); } catch (e) { msg(e.message, false); return; }
      ST.save(K, { day: st().day, time: st().time, horizon: st().horizon, watch: st().watch });
      lastStatus = null;
      ST.toast('Deleted. Nothing about your portfolio is on the server now.');
      ST.rerender();
    });
    if (st().on && !lastStatus) api('status').then((r) => { lastStatus = r; paintInfo(); }).catch(() => null);
  };

  // ---------- the report page ----------
  const V = { status: null, report: null, id: null, error: null, loading: false, poll: null };

  function render($app, arg, query) {
    importKeyFromUrl(query);
    const s = st();
    $app.innerHTML = `
      <div class="page-head"><div><h1>⚖️ Weekly portfolio debate</h1><p>Every week three AI agents argue about each stock you own: <b class="db-c-def">🛡️ the Defender</b> makes the case to keep it, <b class="db-c-att">⚔️ the Attacker</b> the case to sell, and <b class="db-c-jud">⚖️ the Judge</b> rules with a stop-loss and take-profits.</p></div>
        <div class="toolbar"><a class="btn ghost" href="#/portfolio">💼 Portfolio &amp; settings</a></div></div>
      <div id="wkOut">${s.key ? '<div class="loading" style="padding:28px 0">Loading your reports…</div>' : emptyHtml()}</div>`;
    if (s.key) load();
  }

  function emptyHtml(msg) {
    return `<div class="panel empty-state wk-empty"><div class="es-icon" aria-hidden="true" style="font-size:34px">⚖️</div><h2>${msg ? esc(msg) : 'No weekly debate yet'}</h2>
      <p>Turn it on in the <b>Weekly debate</b> card on your Portfolio page. Every week (Saturday 09:00 Israel time unless you pick another day) each holding gets a full AI debate, and you get one notification on your phone with the verdicts and the new stop-losses.</p>
      <ol class="wk-steps"><li>Add your holdings on the <a class="link" href="#/portfolio">Portfolio</a> page.</li><li>Switch <b>⚖️ Weekly debate</b> on there (the holdings are then kept privately on your own Cloudflare account).</li><li>Install the free <b>ntfy</b> app and subscribe to your topic (see <a class="link" href="#/alerts">Alerts</a>) to get the notification.</li></ol>
      <div class="toolbar" style="justify-content:center"><a class="btn primary" href="#/portfolio">💼 Go to my portfolio</a><a class="btn ghost" href="#/debate">⚖️ Try a single debate</a></div></div>`;
  }

  async function load(id) {
    const out = () => document.getElementById('wkOut');
    try {
      V.status = await api('status');
      lastStatus = V.status;
      V.id = id || (V.id && V.status.reports.some((r) => r.id === V.id) ? V.id : V.status.reports[0] && V.status.reports[0].id) || null;
      V.report = V.id ? (await api('report', { id: V.id })).report : null;
      V.error = null;
    } catch (e) {
      if (e.code === 'unknown_key') { if (out()) out().innerHTML = emptyHtml(); return; }
      V.error = e.message;
    }
    if (!out()) return;
    out().innerHTML = pageHtml();
    bindPage();
    clearTimeout(V.poll);
    if (V.status && V.status.run && V.status.run.status === 'running') V.poll = setTimeout(() => { if (out() && location.hash.startsWith('#/weekly')) load(V.id); }, 20000);
  }

  function pageHtml() {
    if (V.error) return `<div class="notice"><span aria-hidden="true">⚠️</span><span>${esc(V.error)} <button class="btn sm" type="button" data-wk-reload>Try again</button></span></div>`;
    const S = V.status, R = V.report, run = S.run;
    const reps = S.reports || [];
    const runHtml = run ? `<div class="notice info wk-run" role="status"><span aria-hidden="true">⏳</span><span>${run.kind === 'manual' ? 'Your “Run now”' : 'This week’s run'} is in progress: <b>${run.done} of ${run.total}</b> debated${run.current ? `, now on <b>${esc(run.current)}</b>` : ''}.${run.paused_until ? ` Paused until ${esc(ST.fmtWhen(new Date(run.paused_until).toISOString()))} (today’s free AI budget is used up).` : ' Each debate takes about a minute; this page refreshes itself.'}</span></div>` : '';
    const sched = S.settings && S.settings.enabled ? `Next run: <b>${esc(fmtLocal(S.next_run))}</b> Israel time · ${esc(S.settings.horizon === 'swing' ? 'swing trade' : 'long-term')} horizon` : 'The weekly schedule is <b>off</b> (turn it on on the Portfolio page).';
    const tools = `<div class="wk-tools-row">
      ${reps.length > 1 ? `<div class="fld wk-pick"><label for="wkWeek">Report</label><select id="wkWeek" class="al-select">${reps.map((r) => `<option value="${esc(r.id)}"${r.id === V.id ? ' selected' : ''}>${esc(repLabel(r))}</option>`).join('')}</select></div>` : ''}
      <div class="toolbar"><button class="btn" type="button" id="wkRun"${run || S.manual_today || !(S.holdings || S.watchlist) ? ' disabled' : ''} title="${S.manual_today ? '“Run now” works once a day' : 'Start a run now'}">▶ Run now</button>${R && R.items.some((it) => it.kind === 'own' && it.plan && it.plan.stop) ? '<button class="btn" type="button" id="wkAlerts">🔔 Update my alerts to the new stops</button>' : ''}</div>
      <p class="fine wk-sched">${sched}${S.manual_today ? ' · “Run now” used today' : ''}</p>
      <p class="al-msg fine" id="wkPageMsg" role="status"></p></div>`;
    if (!R) return runHtml + tools + `<div class="panel empty-state"><div class="es-icon" aria-hidden="true" style="font-size:30px">🗓️</div><h2>No report yet</h2><p>${run ? 'The first report appears here as soon as the run finishes.' : `Your first report arrives after the next run${S.next_run ? ` (${esc(fmtLocal(S.next_run))})` : ''}, or press <b>Run now</b>.`}</p></div>`;
    return runHtml + tools + summaryHtml(R) + R.items.map(itemHtml).join('') +
      ((R.summary.failed || []).length || (R.summary.skipped || []).length ? `<p class="fine wk-skip">${(R.summary.failed || []).map((f) => `⚠️ ${esc(f.tk)}: ${esc(f.why)}`).concat((R.summary.skipped || []).map((f) => `⏭️ ${esc(f.tk)}: ${esc(f.why)}`)).join(' · ')}</p>` : '') +
      `<p class="db-disc">AI debate for learning, not financial advice. Prices from the site’s data of ${esc(R.summary.data_at ? ST.fmtWhen(R.summary.data_at) : '—')}.${isNum(R.summary.neurons) ? ` ${R.summary.debated} debates · ≈${Math.round(R.summary.neurons)} AI neurons.` : ''}</p>`;
  }
  const repLabel = (r) => `${ST.fmtDate(r.at, { weekday: 'short', month: 'short', day: 'numeric' })}${r.kind === 'manual' ? ' (run now)' : ''} · ${r.summary.counts.sell} Sell, ${r.summary.counts.hold} Hold, ${r.summary.counts.buy} Buy`;

  function summaryHtml(R) {
    const s = R.summary, c = s.counts;
    const rate = s.fx_ils;
    const ils = isNum(s.total_value_usd) && isNum(rate) ? s.total_value_usd * rate : null;
    const ch = s.changes || [];
    return `<div class="strip wk-strip">
        <div class="stat"><div class="label">Portfolio value</div><div class="value num">${ST.money(s.total_value_usd, 'USD', 0)}</div><div class="sub">${isNum(ils) ? '≈ ' + ST.money(ils, 'ILS', 0).replace(/<[^>]+>/g, '') + ' · ' : ''}${s.holdings} holding${s.holdings === 1 ? '' : 's'}</div></div>
        <div class="stat"><div class="label">Profit / loss</div><div class="value num">${ST.signedMoney(s.pl_usd, 'USD')}</div><div class="sub">${ST.fmtPct(s.pl_pct)}</div></div>
        <div class="stat"><div class="label">Verdicts</div><div class="value wk-counts"><span class="db-pill sell">${c.sell} Sell</span><span class="db-pill hold">${c.hold} Hold</span><span class="db-pill buy">${c.buy} Buy</span></div><div class="sub">${s.debated} debated</div></div>
        <div class="stat"><div class="label">Changed vs last time</div><div class="value num">${ch.length}</div><div class="sub">${ch.length ? esc(ch.map((x) => x.tk).join(', ')) : 'nothing changed'}</div></div>
      </div>
      ${ch.length ? `<div class="panel wk-changes"><h3>🔁 What changed</h3><ul>${ch.map((x) => `<li><a href="#wk-${esc(x.tk)}" data-wk-jump="${esc(x.tk)}"><b>${esc(x.tk)}</b></a> ${x.verdict ? `<span class="db-pill ${cls(x.verdict[0])}">${esc(x.verdict[0])}</span> → <span class="db-pill ${cls(x.verdict[1])}">${esc(x.verdict[1])}</span>` : ''}${x.stop ? ` <span class="muted">${stopMove(x.stop, x.cur)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}`;
  }

  const stopMove = (st2, cur) => (isNum(st2[0]) && isNum(st2[1]) ? `stop ${esc(px(st2[0], cur))} → ${esc(px(st2[1], cur))}` : isNum(st2[1]) ? `new stop ${esc(px(st2[1], cur))}` : `stop ${esc(px(st2[0], cur))} → none (sell now)`);
  function changedTag(it) {
    const c = it.changed || {};
    if (c.first) return '<span class="wk-tag new">new</span>';
    const bits = [];
    if (c.verdict) bits.push(`${esc(c.verdict[0])} → ${esc(c.verdict[1])}`);
    if (c.stop) bits.push(stopMove(c.stop, it.cur));
    return bits.length ? `<span class="wk-tag changed">🔁 ${bits.join(' · ')}</span>` : '<span class="wk-tag same">no change</span>';
  }

  function itemHtml(it) {
    const plan = it.plan || {}, p = it.pack, own = it.kind === 'own';
    const vtxt = own ? (it.verdict === 'Buy' ? 'Buy more' : it.verdict === 'Hold / wait' ? 'Hold' : 'Sell') : it.verdict;
    let planHtml = '';
    if (plan.kind === 'avoid') {
      planHtml = plan.trigger ? `<div class="db-trigger"><span class="db-k">What would make it a buy</span><b class="num">${plan.trigger.dir === 'below' ? 'A pullback to' : 'A breakout above'} ${esc(px(plan.trigger.price, it.cur))}</b><span class="muted">${esc(plan.trigger.id)}: ${esc(plan.trigger.rule)}</span></div>` : '';
    } else {
      if (plan.kind === 'exit') planHtml += `<div class="db-trigger exit"><span class="db-k">Exit plan</span><b class="num">${plan.exit && plan.exit.action === 'sell_on_bounce' ? `Sell into a bounce to ${esc(px(plan.exit.level.price, it.cur))}` : `Sell now at about ${esc(px(it.price, it.cur))}`}</b>${plan.exit && plan.exit.action === 'sell_on_bounce' && plan.stop ? `<span class="muted">but get out if it closes below ${esc(px(plan.stop.price, it.cur))}</span>` : ''}</div>`;
      else if (plan.kind === 'wait' && isNum(plan.entry)) planHtml += `<div class="db-entry"><span class="db-k">Entry plan</span> <span>Wait for a pullback to <b class="num">${esc(px(plan.entry, it.cur))}</b></span></div>`;
      planHtml += ST.debate && ST.debate.ladderHtml ? ST.debate.ladderHtml(p, plan) : '';
    }
    const sc = it.scorecard || {};
    const win = (w) => (w === 'defender' ? '<span class="db-win def">🛡️ Defender</span>' : w === 'attacker' ? '<span class="db-win att">⚔️ Attacker</span>' : '<span class="db-win tie">🤝 Tie</span>');
    const md = ST.debate && ST.debate.md ? ST.debate.md : (t) => `<p>${esc(t)}</p>`;
    return `<article class="panel wk-item ${cls(it.label)}" id="wk-${esc(it.tk)}">
      <header class="wk-item-head">
        <div class="wk-id"><a class="db-tk" href="#/stock/${encodeURIComponent(it.tk)}">${esc(it.tk)}</a><span class="db-name">${esc(it.name)}</span></div>
        <div class="db-chips"><span class="chip sm">${esc(px(it.price, it.cur))}</span>${own ? `<span class="chip sm">${ST.fmtShares(it.shares)} @ ${esc(px(it.avg, it.cur))}</span><span class="chip sm ${it.pl_pct >= 0 ? 'up' : 'down'}">${sgn(it.pl_pct)}</span>` : '<span class="chip sm">👀 Watchlist · not owned</span>'}</div>
      </header>
      <div class="wk-verdict-row">
        <div class="db-badge ${cls(it.label)} wk-badge"><span class="db-badge-k">⚖️ Verdict</span><b>${esc(vtxt)}</b><span class="db-conf">${esc(it.confidence)} confidence</span></div>
        <div class="wk-v-side">${changedTag(it)}${it.headline ? `<p class="db-headline">${esc(it.headline)}</p>` : ''}
          <table class="db-score"><caption class="sr-only">Scorecard</caption><tbody>${[['business_quality', 'Business quality'], ['valuation', 'Valuation'], ['trend_momentum', 'Trend / momentum'], ['risk', 'Risk']].map(([k, l]) => `<tr><th scope="row">${l}</th><td>${win(sc[k])}</td></tr>`).join('')}<tr class="db-overall"><th scope="row">Overall winner</th><td>${win(it.overall_winner)}</td></tr></tbody></table></div>
      </div>
      ${planHtml}
      ${(plan.notes || []).length ? `<p class="db-note">ℹ️ ${plan.notes.map(esc).join(' ')}</p>` : ''}
      <div class="db-why"><h3>Why</h3><p>${esc(it.reasoning)}</p>${it.what_would_change_my_mind ? `<p class="db-flip"><b>What would change my mind:</b> ${esc(it.what_would_change_my_mind)}</p>` : ''}</div>
      <details class="wk-tx"><summary>💬 Full debate (${(it.transcript || []).length} turns)</summary>
        ${(it.transcript || []).map((t) => `<div class="wk-turn ${t.role}"><div class="wk-turn-who">${ROLES[t.role] ? ROLES[t.role].join(' ') : esc(t.role)} <span>${t.kind === 'opening' ? 'Opening' : 'Rebuttal'}</span></div><div class="db-text">${md(t.text)}</div></div>`).join('')}
      </details>
      <div class="wk-item-foot"><a class="btn sm" href="#/debate?tk=${encodeURIComponent(it.tk)}&h=${esc(it.horizon)}">⚖️ Debate again</a><span class="fine muted">${esc(ST.fmtWhen(it.at))}</span></div>
    </article>`;
  }

  function bindPage() {
    const root = document.getElementById('wkOut'); if (!root) return;
    const r = root.querySelector('[data-wk-reload]'); if (r) r.addEventListener('click', () => load(V.id));
    const wk = root.querySelector('#wkWeek'); if (wk) wk.addEventListener('change', () => { V.id = wk.value; load(wk.value); });
    const msg = (t, ok) => { const m = document.getElementById('wkPageMsg'); if (m) { m.textContent = t; m.className = 'al-msg fine ' + (ok === false ? 'down' : ok ? 'up' : ''); } };
    const run = root.querySelector('#wkRun');
    if (run) run.addEventListener('click', async () => {
      run.disabled = true; msg('Starting…');
      try {
        if (st().on) await syncNow(true).catch(() => null);
        const j = await api('run');
        msg(`✓ Started: ${j.run.total} debate${j.run.total === 1 ? '' : 's'}. About a minute each.`, true);
        setTimeout(() => load(V.id), 1500);
      } catch (e) { msg(e.message, false); run.disabled = false; }
    });
    const al = root.querySelector('#wkAlerts'); if (al) al.addEventListener('click', () => updateAlerts(al, msg));
    root.querySelectorAll('[data-wk-jump]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const t = document.getElementById('wk-' + a.dataset.wkJump); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  }

  /** Replace the alerts this button made before ("Weekly debate stop …") with one at each holding's new stop. */
  async function updateAlerts(btn, msg) {
    if (!ST.alertsCall) { msg('The alerts module isn’t loaded.', false); return; }
    const list = V.report.items.filter((it) => it.kind === 'own' && it.plan && it.plan.stop && isNum(it.plan.stop.price));
    if (!confirm(`Set a “price goes below” alert at the new stop for ${list.map((it) => `${it.tk} ${px(it.plan.stop.price, it.cur)}`).join(', ')}?\n\nOlder alerts made by this button are replaced.`)) return;
    btn.disabled = true; msg('Updating alerts…');
    let added = 0, removed = 0;
    try {
      const cur = await ST.alertsCall('/alerts');
      const mine = (cur.alerts || []).filter((a) => a.status === 'active' && /^Weekly debate stop/.test(a.note || '') && list.some((it) => it.tk === a.ticker));
      for (const a of mine) { await ST.alertsCall('/alerts/' + a.id, { method: 'DELETE' }); removed++; }
      for (const it of list) {
        await ST.alertsCall('/alerts', { method: 'POST', body: { ticker: it.tk, condition: 'below', value: Math.round(it.plan.stop.price * 100) / 100, note: `Weekly debate stop (${it.label}, ${it.at.slice(0, 10)})`, repeat: false, currency: it.cur } });
        added++;
      }
      msg(`✓ ${added} stop alert${added === 1 ? '' : 's'} set${removed ? `, ${removed} old one${removed === 1 ? '' : 's'} replaced` : ''}.`, true);
      ST.toast(`🔔 ${added} stop alert${added === 1 ? '' : 's'} updated`);
    } catch (e) { msg((added ? `Set ${added}, then: ` : '') + e.message, false); btn.disabled = false; }
  }

  ST.registerView('weekly', { title: 'Weekly debate', render });
})();
