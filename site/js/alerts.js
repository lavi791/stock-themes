/* 🔔 Alerts (#/alerts): price alerts and a daily market summary sent to your phone through the free ntfy app,
   run by the Cloudflare Worker in worker-alerts/ (stock-themes-alerts). Also adds a "🔔 Set alert" button to the
   stock detail view and keeps the Worker's copy of your watchlist/portfolio in sync for the daily summary.
   The ntfy topic is a Worker secret and never appears in this file. Relies on window.ST from app.js + extras.js. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) { console.error('alerts.js: window.ST missing'); return; }
  const { esc, isNum } = ST;
  const API = 'https://stock-themes-alerts.barberpro-nj.workers.dev';
  ST.alertsApi = API;
  const K_SYNC = 'st.alerts.sync.v1';      // {on, hash, at}: this browser feeds the daily summary
  const K_PORT = 'st.portfolio.v1';        // portfolio.js storage (read-only here)
  const ld = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
  const sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } };

  const K_CODE = 'st.alerts.code';         // the owner code, if the alerts are locked (kept on this device only)
  const ownerCode = () => String(ld(K_CODE, '') || '');
  function headersFor(path, opts) {
    const h = opts.body ? { 'Content-Type': 'application/json' } : {};
    if (ownerCode() && path !== '/news-tag') h['X-Owner-Code'] = encodeURIComponent(ownerCode());
    return h;
  }

  /** fetch JSON from the Worker; throws Error(message) with a friendly text. */
  async function api(path, opts = {}) {
    if (navigator.onLine === false) throw new Error('You seem to be offline.');
    let res;
    try {
      res = await fetch(API + path, Object.assign({ headers: headersFor(path, opts) }, opts, { body: opts.body ? JSON.stringify(opts.body) : undefined }));
    } catch (e) { throw new Error('Couldn’t reach the alerts service. Check your connection and try again.'); }
    let j = null;
    try { j = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !j || j.ok === false) throw Object.assign(new Error((j && j.message) || `The alerts service had a problem (error ${res.status}).`), { code: j && j.error });
    return j;
  }
  // Other pages (Debate, Research, Weekly) have no code box, so they point here.
  ST.alertsCall = (path, opts) => api(path, opts).catch((e) => { if (e.code === 'owner_code') e.message = 'Your alerts are locked. Open the Alerts page and enter your owner code first.'; throw e; });

  // ---------- formatting ----------
  const sym = (cur) => ({ USD: '$', ILS: '₪', EUR: '€', GBP: '£' }[cur || 'USD'] || '');
  const plainPrice = (v, cur) => isNum(v) ? sym(cur) + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const COND = {
    above: { label: 'Price goes above', short: (a, c) => `Above ${plainPrice(a.value, c)}` },
    below: { label: 'Price goes below', short: (a, c) => `Below ${plainPrice(a.value, c)}` },
    change_pct_up: { label: 'Up % today', short: (a) => `Up ${a.value}%+ in a day` },
    change_pct_down: { label: 'Down % today', short: (a) => `Down ${a.value}%+ in a day` },
  };
  const isPct = (c) => c === 'change_pct_up' || c === 'change_pct_down';
  const localTime = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(); d.setUTCHours(h, m, 0, 0);
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  };
  const TIMES = []; for (let h = 6; h <= 21; h++) for (const m of ['00', '15', '30', '45']) TIMES.push(String(h).padStart(2, '0') + ':' + m);

  // ---------- following sync (watchlist + portfolio + themes -> Worker, for the daily summary) ----------
  function portfolioTickers() {
    try { const t = ST.myTickers && ST.myTickers.portfolio && ST.myTickers.portfolio(); if (t && t.length) return t; } catch (e) { /* ignore */ }
    const p = ld(K_PORT, null);
    return p && Array.isArray(p.holdings) ? [...new Set(p.holdings.map((h) => String((h && h.ticker) || '').toUpperCase()).filter(Boolean))] : [];
  }
  function following() {
    return { watchlist: ST.watchlist ? ST.watchlist() : [], portfolio: portfolioTickers(), themes: ST.categories ? Object.keys(ST.categories() || {}) : [] };
  }
  const hashOf = (o) => JSON.stringify(o);
  let syncTimer = null;
  /** Only browsers that opened the Alerts page (opt-in, so visitors never overwrite your list) sync automatically. */
  function scheduleSync(force) {
    const st = ld(K_SYNC, {});
    if (!st.on && !force) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncNow(force).catch(() => { /* retried on the next change */ }), force ? 0 : 1500);
  }
  async function syncNow(force) {
    if (!ST.data()) return null;
    const f = following();
    const h = hashOf(f);
    const st = ld(K_SYNC, {});
    if (!force && st.hash === h) return null;
    const r = await api('/following', { method: 'POST', body: f });
    sv(K_SYNC, Object.assign(st, { on: true, hash: h, at: new Date().toISOString() }));
    const el = document.getElementById('alSyncInfo');
    if (el) el.innerHTML = syncInfo(r.following);
    return r;
  }
  ST.syncFollowing = () => syncNow(true);
  window.addEventListener('st:data', () => scheduleSync());
  window.addEventListener('st:watchlist', () => scheduleSync());
  window.addEventListener('hashchange', () => scheduleSync());   // catches portfolio edits
  window.addEventListener('storage', (e) => { if (e.key && /^st\.(watchlist|portfolio|categories)/.test(e.key)) scheduleSync(); });

  function syncInfo(f) {
    if (!f) return 'Not synced yet.';
    return `Following <b>${f.watchlist.length}</b> watchlist and <b>${f.portfolio.length}</b> portfolio tickers · synced ${esc(ST.timeAgo(f.updated_at))}`;
  }

  // ---------- page ----------
  let state = { alerts: null, settings: null, last: null, lastSummary: null, error: null, max: 100 };

  function render($app, arg, query) {
    ST.setNav('alerts');
    const st = ld(K_SYNC, {});
    if (!st.on) { sv(K_SYNC, Object.assign(st, { on: true })); scheduleSync(); }
    const pre = (query && query.get('tk')) || '';
    $app.innerHTML = `
      <div class="page-head"><div><h1>🔔 Alerts</h1><p>Price alerts and a daily market summary on your phone, through the free <b>ntfy</b> app.</p></div></div>
      <div class="al-grid">
        <section class="panel al-setup" aria-labelledby="alSetupH">
          <h3 id="alSetupH">📱 Set up your phone (once)</h3>
          <ol class="al-steps">
            <li>Install <b>ntfy</b>: <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener noreferrer">Android</a> · <a href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener noreferrer">iPhone</a> · <a href="https://f-droid.org/packages/io.heckel.ntfy/" target="_blank" rel="noopener noreferrer">F-Droid</a> (free, no account).</li>
            <li>Tap <b>＋</b> (Subscribe to topic), type your <b>private topic name</b> and keep the server <code>ntfy.sh</code>. The topic is kept secret on the server, so it isn’t shown here: use the one from your setup notes.</li>
            <li>Send a test. It should pop up on your phone in a few seconds.</li>
          </ol>
          <div class="toolbar"><button class="btn primary" type="button" id="alTest">🔔 Test notification</button><span class="al-msg" id="alTestMsg" role="status"></span></div>
        </section>
        <section class="panel" aria-labelledby="alSumH">
          <div class="panel-row"><h3 id="alSumH" style="margin:0">📊 Daily summary</h3><label class="toggle sm"><input type="checkbox" id="alSumOn"><span class="knob"></span><span id="alSumOnLbl">On</span></label></div>
          <p class="fine" style="margin-top:0">After the US close (Mon–Fri): the S&amp;P 500, every theme’s average move, your watchlist’s best and worst, the 3 biggest S&amp;P movers and the TA-35, plus one AI line.</p>
          <div class="al-row">
            <div class="fld"><label for="alSumTime">Send at (UTC)</label><select id="alSumTime" class="al-select">${TIMES.map((t) => `<option value="${t}">${t} UTC · ${esc(localTime(t))} your time</option>`).join('')}</select></div>
            <button class="btn" type="button" id="alSumTest">Send summary now</button>
          </div>
          <p class="fine" id="alSyncInfo">Checking…</p>
          <p class="fine" id="alSumLast"></p>
          <span class="al-msg" id="alSumMsg" role="status"></span>
        </section>
      </div>

      <section class="panel pf-form al-form" aria-labelledby="alNewH">
        <h3 id="alNewH">New alert</h3>
        <form id="alForm" autocomplete="off" novalidate>
          <div class="form-grid al-form-grid">
            <div class="fld"><label for="alTk">Stock or ETF</label><div class="tp-wrap"><input id="alTk" placeholder="e.g. NVDA, TEVA.TA" value="${esc(pre)}" spellcheck="false"></div><small class="muted" id="alTkInfo"></small></div>
            <div class="fld"><label for="alCond">When</label><select id="alCond" class="al-select">${Object.entries(COND).map(([k, c]) => `<option value="${k}">${esc(c.label)}</option>`).join('')}</select></div>
            <div class="fld"><label for="alVal">Level <span class="ccy-tag" id="alUnit">$</span></label><input id="alVal" type="number" step="any" min="0" inputmode="decimal" value="${esc((query && query.get('v')) || '')}"></div>
            <div class="fld"><label for="alNote">Note (optional)</label><input id="alNote" maxlength="120" placeholder="e.g. buy zone?"></div>
          </div>
          <div class="toolbar" style="margin-top:12px">
            <label class="toggle sm" title="After it fires, re-arm once the price goes back across the level"><input type="checkbox" id="alRepeat"><span class="knob"></span>Repeat</label>
            <button class="btn primary" type="submit" id="alAdd">🔔 Create alert</button>
          </div>
          <p class="form-err" id="alErr" role="alert"></p>
        </form>
        <p class="fine">Checked every 15 minutes on weekdays (06:00–22:00 UTC) when the site’s hourly data refreshes, so prices can be up to about an hour old. Tel Aviv levels are in ₪, US ones in $.</p>
      </section>

      <section class="panel" aria-labelledby="alListH">
        <div class="panel-row"><h3 id="alListH" style="margin:0">Your alerts <span class="muted" id="alCount"></span></h3><span class="fine" id="alLastCheck" style="margin:0"></span></div>
        <div id="alList"><div class="loading" style="padding:18px 0">Loading…</div></div>
      </section>`;

    bindForm(pre);
    bindSetup();
    load();
  }

  function bindForm(pre) {
    const tk = document.getElementById('alTk'), cond = document.getElementById('alCond'), val = document.getElementById('alVal');
    const info = () => {
      const s = ST.stock(tk.value.trim().toUpperCase());
      const unit = document.getElementById('alUnit');
      unit.textContent = isPct(cond.value) ? '%' : (s ? sym(s.currency) || s.currency : '$');
      document.getElementById('alTkInfo').innerHTML = s ? `${esc(s.name || '')} · now <b>${esc(plainPrice(s.price, s.currency))}</b> ${isNum(s.change_1d) ? ST.fmtPct(s.change_1d) + ' today' : ''}` : tk.value.trim() ? 'Not on the site' : '';
    };
    if (ST.tickerPicker) ST.tickerPicker(tk, (s) => { info(); if (!isPct(cond.value) && !val.value && isNum(s.price)) val.value = String(Math.round(s.price * 100) / 100); val.focus(); });
    tk.addEventListener('input', info);
    cond.addEventListener('change', () => {
      const s = ST.stock(tk.value.trim().toUpperCase());
      if (isPct(cond.value)) { if (!val.value || +val.value > 50) val.value = '5'; }
      else if (s && isNum(s.price) && (!val.value || +val.value <= 50 && s.price > 60)) val.value = String(Math.round(s.price * 100) / 100);
      info();
    });
    info();
    if (pre) { const s = ST.stock(pre.toUpperCase()); if (s && !val.value && isNum(s.price)) val.value = String(Math.round(s.price * 100) / 100); val.focus(); }
    document.getElementById('alForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = document.getElementById('alErr'); err.textContent = '';
      const t = tk.value.trim().toUpperCase();
      const s = ST.stock(t);
      if (!s) { err.textContent = t ? `${t} isn’t on the site. Pick a ticker from the list.` : 'Pick a stock or ETF first.'; tk.focus(); return; }
      const v = parseFloat(val.value);
      if (!isNum(v) || v <= 0) { err.textContent = isPct(cond.value) ? 'Enter a percent, e.g. 5.' : 'Enter a price level.'; val.focus(); return; }
      const btn = document.getElementById('alAdd'); btn.disabled = true;
      try {
        await api('/alerts', { method: 'POST', body: { ticker: t, condition: cond.value, value: v, note: document.getElementById('alNote').value, repeat: document.getElementById('alRepeat').checked, currency: s.currency || 'USD' } });
        ST.toast(`🔔 Alert set: ${t} ${COND[cond.value].short({ value: v }, s.currency).toLowerCase()}`);
        tk.value = ''; val.value = ''; document.getElementById('alNote').value = ''; info();
        if (/[?&]tk=/.test(location.hash)) history.replaceState(null, '', '#/alerts');
        await load();
      } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
    });
  }

  function bindSetup() {
    const msg = (id, text, ok) => { const el = document.getElementById(id); if (el) { el.textContent = text; el.className = 'al-msg ' + (ok ? 'up' : 'down'); } };
    document.getElementById('alTest').addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true; msg('alTestMsg', 'Sending…', true);
      try { await api('/test', { method: 'POST' }); msg('alTestMsg', '✓ Sent. Check your phone.', true); } catch (ex) { msg('alTestMsg', ex.message, false); } finally { b.disabled = false; }
    });
    document.getElementById('alSumTest').addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true; msg('alSumMsg', 'Building today’s summary…', true);
      try { await syncNow(false).catch(() => null); await api('/test-summary', { method: 'POST' }); msg('alSumMsg', '✓ Summary sent. Check your phone.', true); } catch (ex) { msg('alSumMsg', ex.message, false); } finally { b.disabled = false; }
    });
    const save = async (patch) => {
      try { const r = await api('/settings', { method: 'POST', body: patch }); state.settings = r.settings; paintSettings(); msg('alSumMsg', '✓ Saved', true); } catch (ex) { msg('alSumMsg', ex.message, false); paintSettings(); }
    };
    document.getElementById('alSumOn').addEventListener('change', (e) => save({ summary_enabled: e.target.checked }));
    document.getElementById('alSumTime').addEventListener('change', (e) => save({ summary_time: e.target.value }));
  }

  function paintSettings() {
    const s = state.settings; if (!s) return;
    const on = document.getElementById('alSumOn'), time = document.getElementById('alSumTime');
    if (!on) return;
    on.checked = !!s.summary_enabled;
    document.getElementById('alSumOnLbl').textContent = s.summary_enabled ? 'On' : 'Off';
    time.value = s.summary_time; time.disabled = !s.summary_enabled;
    const last = state.lastSummary;
    document.getElementById('alSumLast').textContent = last && last.at ? `Last summary: ${ST.fmtWhen(last.at)}${last.sent ? '' : ' (failed, retried on the next run)'}` : '';
  }

  async function load() {
    const list = document.getElementById('alList');
    try {
      const [a, s, f] = await Promise.all([api('/alerts'), api('/settings'), api('/following').catch(() => ({ following: null }))]);
      state = Object.assign(state, { alerts: a.alerts, max: a.max, last: a.last_check, settings: s.settings, lastSummary: s.last_summary, error: null, locked: false });
      const si = document.getElementById('alSyncInfo'); if (si) si.innerHTML = syncInfo(f.following);
    } catch (e) { state.error = e.message; state.locked = e.code === 'owner_code'; }
    if (!document.getElementById('alList')) return; // navigated away
    paintSettings();
    paintList(list);
  }

  function paintLock(el) {
    el.innerHTML = `<form class="notice" id="alLock"><span aria-hidden="true">🔒</span><span><label for="alCode">${esc(state.error)}</label>
      <input id="alCode" type="password" autocomplete="off" required> <button class="btn sm" type="submit">Unlock</button></span></form>`;
    document.getElementById('alLock').onsubmit = (e) => { e.preventDefault(); sv(K_CODE, document.getElementById('alCode').value.trim()); load(); };
  }

  function paintList(el) {
    if (state.error && state.locked) return paintLock(el);
    if (state.error) { el.innerHTML = `<div class="notice"><span>⚠️</span><span>${esc(state.error)} <button class="btn sm" type="button" id="alRetry">Retry</button></span></div>`; document.getElementById('alRetry').onclick = load; return; }
    const alerts = (state.alerts || []).slice().sort((a, b) => (a.status === b.status ? (b.created_at || '').localeCompare(a.created_at || '') : a.status === 'active' ? -1 : 1));
    document.getElementById('alCount').textContent = alerts.length ? `${alerts.length} / ${state.max}` : '';
    const lc = state.last;
    document.getElementById('alLastCheck').textContent = lc && lc.at ? `Last check ${ST.timeAgo(lc.at)}` : '';
    if (!alerts.length) { el.innerHTML = '<p class="muted" style="margin:6px 0">No alerts yet. Create one above, or tap <b>🔔 Set alert</b> on any stock.</p>'; return; }
    el.innerHTML = `<ul class="al-list">${alerts.map((a) => {
      const s = ST.stock(a.ticker);
      const cur = (s && s.currency) || a.currency || 'USD';
      const px = s ? s.price : a.last_price;
      const dist = !isPct(a.condition) && isNum(px) && px > 0 ? ((a.value / px) - 1) * 100 : null;
      const status = a.status === 'triggered'
        ? `<span class="al-badge fired">Triggered ${esc(ST.timeAgo(a.triggered_at))}${isNum(a.triggered_price) ? ' at ' + esc(plainPrice(a.triggered_price, cur)) : ''}</span>`
        : `<span class="al-badge on">Active</span>`;
      return `<li class="al-item ${a.status}">
        <div class="al-main">
          <a class="al-tk" href="#/stock/${encodeURIComponent(a.ticker)}">${esc(a.ticker)}</a>
          <span class="al-cond">${esc(COND[a.condition] ? COND[a.condition].short(a, cur) : a.condition)}</span>
          ${a.repeat ? '<span class="chip sm" title="Re-arms after the price goes back across the level">🔁 repeat</span>' : ''}
          ${status}
          ${a.send_error ? `<span class="al-badge warn" title="${esc(a.send_error)}">Send failed, retrying</span>` : ''}
          ${a.missing ? '<span class="al-badge warn">No data for this ticker</span>' : ''}
        </div>
        <div class="al-sub">${s ? esc(s.name || '') + ' · ' : ''}now ${esc(plainPrice(px, cur))}${s && isNum(s.change_1d) ? ' ' + ST.fmtPct(s.change_1d) : ''}${isNum(dist) && a.status === 'active' ? ` · ${Math.abs(dist).toFixed(1)}% ${dist > 0 ? 'above' : 'below'} now` : ''}${a.note ? ' · “' + esc(a.note) + '”' : ''}</div>
        <div class="al-actions">${a.status === 'triggered' ? `<button class="btn sm" type="button" data-rearm="${esc(a.id)}">Re-arm</button>` : ''}<button class="btn sm danger" type="button" data-del="${esc(a.id)}" aria-label="Delete alert for ${esc(a.ticker)}">Delete</button></div>
      </li>`;
    }).join('')}</ul>`;
    el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await api('/alerts/' + b.dataset.del, { method: 'DELETE' }); state.alerts = state.alerts.filter((a) => a.id !== b.dataset.del); paintList(el); ST.toast('Alert deleted'); } catch (e) { b.disabled = false; ST.toast(e.message); }
    }));
    el.querySelectorAll('[data-rearm]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { const r = await api('/alerts/' + b.dataset.rearm + '/rearm', { method: 'POST' }); state.alerts = state.alerts.map((a) => (a.id === r.alert.id ? r.alert : a)); paintList(el); ST.toast('Alert re-armed'); } catch (e) { b.disabled = false; ST.toast(e.message); }
    }));
  }

  const view = { title: 'Alerts', render };
  if (ST.registerView) ST.registerView('alerts', view); else ST.views.alerts = view;

  // ---------- Stock detail: "🔔 Set alert" (prefilled with the current price) ----------
  if (ST.onStock) ST.onStock((tk, root) => {
    const bar = root.querySelector('.detail-actions');
    const s = ST.stock(tk);
    if (!bar || !s || bar.querySelector('[data-set-alert]')) return;
    const v = isNum(s.price) ? Math.round(s.price * 100) / 100 : '';
    bar.insertAdjacentHTML('beforeend', `<a class="btn sm" data-set-alert href="#/alerts?tk=${encodeURIComponent(tk)}&v=${v}">🔔 Set alert</a>`);
  });
})();
