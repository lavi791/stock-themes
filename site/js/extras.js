/* Shared pieces for the extra pages (portfolio, practice, lessons, calendar): the "My stuff" nav menu,
   a ticker picker, small SVG charts, money helpers, and the PWA bits (install button, offline banner,
   "new version" toast). Relies on window.ST, exposed by app.js. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST) { console.error('extras.js: window.ST missing (app.js not loaded?)'); return; }
  const { esc, isNum } = ST;

  // ---------- Storage that never throws ----------
  ST.load = (key, fallback) => { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } };
  ST.save = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; } };

  // ---------- Money ----------
  /** Shekels per dollar from summary.json (fx.ILS), or null. */
  ST.ilsRate = () => { const d = ST.data(); const r = d && d.fx && d.fx.ILS; return isNum(r) && r > 0 ? r : null; };
  ST.currencyOf = (tk) => { const s = ST.stock(tk); return (s && s.currency) || (/\.TA$/i.test(tk) ? 'ILS' : 'USD'); };
  /** Amount in currency `from` -> currency `to` (USD/ILS) at the latest rate. */
  ST.convert = (v, from, to) => {
    if (!isNum(v) || from === to) return v;
    const r = ST.ilsRate();
    if (!r) return null;
    if (from === 'ILS' && to === 'USD') return v / r;
    if (from === 'USD' && to === 'ILS') return v * r;
    return null;
  };
  ST.money = (v, cur = 'USD', digits = 2) => {
    if (!isNum(v)) return '<span class="muted">—</span>';
    const sym = cur === 'ILS' ? '₪' : '$';
    if (Math.abs(v) < 0.5 * Math.pow(10, -digits)) v = 0;
    return (v < 0 ? '−' : '') + sym + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  ST.signedMoney = (v, cur = 'USD') => isNum(v) ? `<span class="${v > 0.004 ? 'up' : v < -0.004 ? 'down' : 'flat'}">${v > 0.004 ? '+' : ''}${ST.money(v, cur)}</span>` : '<span class="muted">—</span>';
  ST.fmtShares = (n) => isNum(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '—';
  ST.today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  ST.fmtDate = (iso, opts) => { const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso); return isNaN(d) ? '' : d.toLocaleDateString('en-US', opts || { month: 'short', day: 'numeric', year: 'numeric' }); };
  ST.uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  /** Tickers the person cares about, filled in by portfolio.js and practice.js (used by the calendar). */
  ST.myTickers = { portfolio: () => [], practice: () => [] };

  // ---------- Ticker picker (autocomplete over summary.json) ----------
  function searchTickers(q, limit = 8) {
    const d = ST.data(); if (!d) return [];
    q = q.trim().toUpperCase();
    if (!q) return [];
    const out = [];
    for (const s of Object.values(d.stocks)) {
      const tk = s.ticker, name = (s.name || '').toUpperCase();
      let score = -1;
      if (tk === q) score = 100;
      else if (tk.startsWith(q)) score = 80 - tk.length;
      else if (tk.replace(/\.TA$/, '') === q) score = 70;
      else if (name.startsWith(q)) score = 50;
      else if (q.length >= 2 && name.includes(q)) score = 30;
      else if (q.length >= 2 && s.name_he && s.name_he.includes(q.toLowerCase())) score = 25;
      if (score >= 0) out.push([score + Math.log10((ST.toUsd(s.market_cap, s.currency) || s.aum || 1)) / 10, s]);
    }
    return out.sort((a, b) => b[0] - a[0]).slice(0, limit).map((x) => x[1]);
  }
  ST.searchTickers = searchTickers;
  /** Attach a dropdown of matching tickers under `input`; onPick(stock) when one is chosen. */
  ST.tickerPicker = (input, onPick) => {
    const wrap = input.closest('.tp-wrap') || input.parentElement;
    wrap.classList.add('tp-wrap');
    const list = document.createElement('ul');
    list.className = 'tp-list'; list.hidden = true; list.setAttribute('role', 'listbox');
    list.id = 'tp' + ST.uid();
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id); input.setAttribute('aria-expanded', 'false'); input.autocomplete = 'off';
    wrap.appendChild(list);
    let items = [], active = -1;
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
    const paint = () => {
      list.innerHTML = items.map((s, i) => `<li role="option" data-i="${i}" class="${i === active ? 'on' : ''}" aria-selected="${i === active}"><b>${esc(s.ticker)}</b><span>${esc(s.name || '')}</span><em class="num">${ST.fmtPrice(s.price, s.currency)}</em></li>`).join('')
        || '<li class="tp-none">No match on the site</li>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
    };
    const pick = (s) => { input.value = s.ticker; close(); onPick(s); };
    input.addEventListener('input', () => { items = searchTickers(input.value); active = items.length ? 0 : -1; if (input.value.trim()) paint(); else close(); });
    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); paint(); }
      else if (e.key === 'Enter' && active >= 0 && items[active]) { e.preventDefault(); pick(items[active]); }
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    list.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); pick(items[+li.dataset.i]); } });
    input.addEventListener('blur', () => setTimeout(close, 120));
  };

  // ---------- Small SVG charts ----------
  ST.PALETTE = ['#10b981', '#3b82f6', '#f59e0b', '#a78bfa', '#f43f5e', '#06b6d4', '#84cc16', '#ec4899', '#8b95a9'];
  /** Donut: segs = [{label, value}] (already sorted). Groups the tail into "Other". */
  ST.donut = (segs, { size = 180, max = 8, center = '' } = {}) => {
    segs = segs.filter((s) => s.value > 0);
    if (segs.length > max) {
      const rest = segs.slice(max - 1).reduce((a, s) => a + s.value, 0);
      segs = segs.slice(0, max - 1).concat([{ label: 'Other', value: rest }]);
    }
    const total = segs.reduce((a, s) => a + s.value, 0) || 1;
    const r = 70, c = 2 * Math.PI * r;
    let off = 0;
    const arcs = segs.map((s, i) => {
      const len = (s.value / total) * c;
      const gap = segs.length > 1 ? Math.min(2, len / 3) : 0;
      const el = `<circle r="${r}" cx="90" cy="90" fill="none" stroke="${ST.PALETTE[i % ST.PALETTE.length]}" stroke-width="26" stroke-dasharray="${Math.max(0, len - gap).toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 90 90)"><title>${esc(s.label)}: ${((s.value / total) * 100).toFixed(1)}%</title></circle>`;
      off += len;
      return el;
    }).join('');
    const legend = segs.map((s, i) => `<li><i style="background:${ST.PALETTE[i % ST.PALETTE.length]}"></i><span class="lg-l">${esc(s.label)}</span><span class="lg-v num">${((s.value / total) * 100).toFixed(1)}%</span></li>`).join('');
    return `<div class="donut"><svg viewBox="0 0 180 180" width="${size}" height="${size}" role="img" aria-label="Allocation chart">${arcs}<text x="90" y="95" text-anchor="middle" class="donut-c">${esc(center)}</text></svg><ul class="donut-legend">${legend}</ul></div>`;
  };
  /** Line chart: series = [{label, color, points: [[dateStr, value], ...]}], all on one y axis. */
  ST.lineChart = (series, { w = 720, h = 240, fmt = (v) => v.toFixed(0) } = {}) => {
    const all = series.flatMap((s) => s.points.map((p) => p[1])).filter(isNum);
    if (!all.length) return '';
    const dates = series[0].points.map((p) => p[0]);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const L = 8, R = 62, T = 10, B = 24;
    const X = (i, n) => L + (n > 1 ? (i / (n - 1)) * (w - L - R) : 0);
    const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
    const ticks = [0, 1, 2, 3].map((k) => lo + ((hi - lo) * (k + 0.5)) / 4);
    const grid = ticks.map((v) => `<line x1="${L}" x2="${w - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="lc-grid"/><text x="${w - R + 6}" y="${(Y(v) + 4).toFixed(1)}" class="lc-ax">${esc(fmt(v))}</text>`).join('');
    const xl = [0, Math.floor((dates.length - 1) / 2), dates.length - 1].filter((v, i, a) => a.indexOf(v) === i)
      .map((i, k, arr) => `<text x="${X(i, dates.length).toFixed(1)}" y="${h - 6}" class="lc-ax" text-anchor="${k === 0 ? 'start' : k === arr.length - 1 ? 'end' : 'middle'}">${esc(ST.fmtDate(dates[i], { month: 'short', day: 'numeric', year: '2-digit' }))}</text>`).join('');
    const lines = series.map((s) => {
      const n = s.points.length;
      const d = s.points.map((p, i) => isNum(p[1]) ? `${X(i, n).toFixed(1)},${Y(p[1]).toFixed(1)}` : null).filter(Boolean).join(' L');
      return d ? `<path d="M${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>` : '';
    }).join('');
    return `<svg class="linechart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(series.map((s) => s.label).join(' vs '))}">${grid}${lines}${xl}</svg>`;
  };

  /** Download a JSON file. */
  ST.downloadJson = (obj, name) => {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  /** Run fn now if summary.json is loaded, else when it is. */
  ST.whenData = (fn) => { if (ST.data()) fn(); else window.addEventListener('st:data', fn, { once: true }); };
  /** A page registered after the first render (scripts load after app.js) re-renders itself. */
  ST.registerView = (name, view) => {
    ST.views[name] = view;
    const v = (location.hash || '').replace(/^#\/?/, '').split(/[/?]/)[0];
    if (v === name && ST.data()) ST.rerender();
  };

  // ---------- "My stuff" menu (dropdown on desktop, bottom sheet on phones) ----------
  const btn = document.getElementById('myStuffBtn');
  const menu = document.getElementById('myStuffMenu');
  if (btn && menu) {
    // Live outside the header: the phone tab row scrolls (would clip it) and the header's blur
    // would turn position:fixed into position-relative-to-header.
    const scrim = document.createElement('div');
    scrim.className = 'menu-scrim'; scrim.hidden = true;
    document.body.append(scrim, menu);
    menu.insertAdjacentHTML('beforeend', '<div class="menu-sep" role="separator"></div><button type="button" class="menu-install" id="installItem" role="menuitem" hidden><span aria-hidden="true">📱</span> Install app</button>');
    const phone = () => matchMedia('(max-width: 720px)').matches;
    const open = () => {
      menu.hidden = false; btn.setAttribute('aria-expanded', 'true');
      menu.classList.toggle('sheet', phone()); scrim.hidden = !phone();
      if (!phone()) {
        const r = btn.getBoundingClientRect();
        menu.style.top = Math.round(r.bottom + 6) + 'px';
        menu.style.left = Math.round(Math.min(r.left, window.innerWidth - menu.offsetWidth - 12)) + 'px';
      } else { menu.style.top = ''; menu.style.left = ''; }
      const first = menu.querySelector('a.active') || menu.querySelector('a');
      if (first && !matchMedia('(pointer: coarse)').matches) first.focus();
    };
    const close = () => { menu.hidden = true; scrim.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden ? open() : close(); });
    scrim.addEventListener('click', close);
    menu.addEventListener('click', (e) => { if (e.target.closest('a,button')) close(); });
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { close(); btn.focus(); } });
    window.addEventListener('resize', () => { if (!menu.hidden) close(); });
    window.addEventListener('hashchange', close);
    // Highlight "My stuff" when one of its pages is open (app.js sets .active on the links).
    const sync = () => btn.classList.toggle('active', !!menu.querySelector('a.active'));
    new MutationObserver(sync).observe(menu, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  // ---------- PWA: install button, iPhone hint ----------
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installEvt = null;
  const installItem = document.getElementById('installItem');
  const footer = document.querySelector('.footer-inner');
  let footBtn = null;
  if (footer && !standalone) {
    footBtn = document.createElement('button');
    footBtn.type = 'button'; footBtn.className = 'btn sm ghost install-btn'; footBtn.hidden = true;
    footBtn.innerHTML = '<span aria-hidden="true">📱</span> Install app';
    footer.appendChild(footBtn);
  }
  const showInstall = (on) => { if (installItem) installItem.hidden = !on; if (footBtn) footBtn.hidden = !on; };
  async function doInstall() {
    if (installEvt) {
      installEvt.prompt();
      try { const r = await installEvt.userChoice; if (r.outcome === 'accepted') showInstall(false); } catch (e) { /* ignore */ }
      installEvt = null;
    } else if (ios) {
      showSheet(`<h2>Install on iPhone / iPad</h2><ol class="ios-steps"><li>Open this site in <b>Safari</b>.</li><li>Tap the <b>Share</b> button <span class="ios-share" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg></span>.</li><li>Choose <b>Add to Home Screen</b>.</li></ol><p class="muted">It opens full screen like an app, and works offline with the last data.</p>`);
    }
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; showInstall(true); });
  window.addEventListener('appinstalled', () => { installEvt = null; showInstall(false); ST.toast('Installed. Find Stock Themes on your home screen.'); });
  if (ios && !standalone) showInstall(true);
  if (installItem) installItem.addEventListener('click', doInstall);
  if (footBtn) footBtn.addEventListener('click', doInstall);

  /** A simple dialog sheet for short messages. */
  function showSheet(html) {
    const bd = document.createElement('div');
    bd.className = 'x-sheet-bd';
    bd.innerHTML = `<div class="x-sheet" role="dialog" aria-modal="true">${html}<div class="toolbar" style="justify-content:flex-end;margin-top:12px"><button class="btn primary" type="button" data-x-close>Got it</button></div></div>`;
    document.body.appendChild(bd);
    const close = () => bd.remove();
    bd.addEventListener('click', (e) => { if (e.target === bd || e.target.closest('[data-x-close]')) close(); });
    bd.querySelector('[data-x-close]').focus();
  }
  ST.showSheet = showSheet;

  // ---------- Offline banner ----------
  let servedFromCache = false;
  function paintOffline() {
    const offline = !navigator.onLine || servedFromCache;
    let el = document.getElementById('offlineBanner');
    if (!offline) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'offlineBanner'; el.className = 'offline-banner'; el.setAttribute('role', 'status');
      const header = document.querySelector('.topbar');
      header.parentNode.insertBefore(el, header.nextSibling);
    }
    const d = ST.data();
    el.innerHTML = `<span aria-hidden="true">📡</span><span>You’re offline, showing data from <b>${d ? esc(ST.fmtWhen(d.updated_at)) : 'your last visit'}</b>.</span>`;
  }
  window.addEventListener('offline', paintOffline);
  window.addEventListener('online', () => { servedFromCache = false; paintOffline(); });
  window.addEventListener('st:data', paintOffline);
  if (!navigator.onLine) paintOffline();

  // ---------- Service worker: offline data notice + "new version" toast ----------
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'st-offline-data' && /summary\.json/.test(e.data.url || '')) { servedFromCache = true; paintOffline(); }
    });
    const hadController = !!navigator.serviceWorker.controller;
    let shown = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || shown) return; // first install: nothing new to show
      shown = true;
      const t = document.createElement('div');
      t.className = 'update-toast'; t.setAttribute('role', 'status');
      t.innerHTML = '<span>✨ New version available</span><button type="button" class="btn sm primary">Refresh</button><button type="button" class="icon-btn" aria-label="Dismiss">✕</button>';
      document.body.appendChild(t);
      t.querySelector('.btn').addEventListener('click', () => location.reload());
      t.querySelector('.icon-btn').addEventListener('click', () => t.remove());
    });
    // Check for a new sw.js when the app comes back to the foreground (installed apps stay open for days).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => null);
    });
  }
})();
