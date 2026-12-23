/* 🔬 Research (#/research): the Research Analyst writes a structured research note on one stock, section by section,
   then gives a clear verdict (Buy / Wait for a better price / Don't buy, or Hold / Sell for owners) with a fair-value
   range, bull/base/bear scenarios and a stop-loss / take-profit plan.
   The facts pack is built here with js/debate-core.js buildResearchPack (the AI Debate's facts and candidate levels +
   fundamentals, the 4-year trend, peers and valuation history), so every number the AI quotes comes from the site's
   data; the stop/targets are picked BY ID and checked with the same rules as the debate (resolvePlan).
   The Worker (worker/research.js, POST /research) streams the sections as SSE. Relies on window.ST (app.js +
   extras.js) and ST.debate (js/debate.js) for the price ladder. */
(function () {
  'use strict';
  const ST = window.ST, Core = window.DebateCore;
  if (!ST || !ST.views || !Core) { console.error('research.js: window.ST or DebateCore missing'); return; }
  const { esc, isNum } = ST;
  const { px, pct, sgn, big, symOf, r2 } = Core;
  const AI_BASE = 'https://stock-themes-ai.barberpro-nj.workers.dev';
  const K_HIST = 'st.research.history.v1', K_PREFS = 'st.research.prefs.v1', HIST_MAX = 10;
  const HORIZON = Core.HORIZON;
  const STEP_ICONS = { business: '🏢', financials: '💵', valuation: '🏷️', technical: '📈', news: '📰' };
  const ld = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
  const sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const md = (t) => (ST.debate && ST.debate.md ? ST.debate.md(t) : `<p>${esc(t)}</p>`);
  let insightsP = null;
  const loadInsights = () => (insightsP = insightsP || fetch('data/insights.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));

  async function buildPack(tk, horizon, ownedAt) {
    const s = ST.stock(tk);
    if (!s || !isNum(s.price)) throw new Error(`No price data for ${tk}.`);
    const peerRows = Core.pickPeers(tk, ST.data().stocks, 5);
    const [d, ins, ...pd] = await Promise.all([ST.loadDetail(tk), loadInsights(), ...peerRows.map((p) => ST.loadDetail(p.ticker))]);
    return Core.buildResearchPack(tk, s, d, ins, horizon, ownedAt, peerRows.map((p, i) => ({ s: p, d: pd[i] })));
  }

  // ---------- state ----------
  const prefs = ld(K_PREFS, { horizon: 'long' });
  const S = { tk: '', horizon: prefs.horizon === 'swing' ? 'swing' : 'long', owned: false, ownedAt: '', running: false, viewing: null };
  const blank = () => ({ pack: null, sections: [], scenarios: null, verdict: null, plan: null, done: null, error: null, pending: null });
  let R = blank();
  const cur = () => S.viewing || R;

  function render($app, arg, query) {
    const qtk = query && query.get('tk');
    if (qtk && ST.stock(qtk.toUpperCase()) && !S.running && qtk.toUpperCase() !== S.tk) { S.tk = qtk.toUpperCase(); R = blank(); S.viewing = null; }
    const qh = query && query.get('h');
    if (qh === 'swing' || qh === 'long') S.horizon = qh;
    const s = S.tk ? ST.stock(S.tk) : null;
    $app.innerHTML = `
      <div class="page-head rs-noprint"><div><h1>🔬 Research</h1><p>Name a stock and <b>the Research Analyst</b> writes a full research note: the business, financial health, valuation vs peers, the chart, news and risks, bull/base/bear scenarios, and a clear call with where to put the stop-loss and take-profit.</p></div></div>
      <section class="panel rs-setup rs-noprint">
        <form id="rsForm" autocomplete="off" novalidate>
          <div class="db-form">
            <div class="fld"><label for="rsTk">Stock</label><div class="tp-wrap"><input id="rsTk" placeholder="e.g. T, NVDA, TEVA.TA" value="${esc(S.tk)}" spellcheck="false" autocapitalize="characters"></div><small class="muted" id="rsTkInfo">${s ? esc(s.name) + ' · ' + esc(px(s.price, symOf(s.currency))) : ''}</small></div>
            <div class="fld"><label id="rsHzL">Horizon</label><div class="seg db-hz" role="radiogroup" aria-labelledby="rsHzL">
              ${[['long', 'Long-term', 'months–years'], ['swing', 'Swing', 'days–weeks']].map(([k, l, sub]) => `<button type="button" role="radio" aria-checked="${S.horizon === k}" data-hz="${k}" class="${S.horizon === k ? 'on' : ''}">${l}<small>${sub}</small></button>`).join('')}
            </div></div>
            <div class="fld db-own"><label class="db-own-l"><input type="checkbox" id="rsOwn"${S.owned ? ' checked' : ''}> I own it at</label>
              <div class="db-own-row"><span class="ccy-tag" id="rsOwnSym">${s ? symOf(s.currency) : '$'}</span><input id="rsOwnAt" type="number" inputmode="decimal" min="0" step="any" placeholder="buy price" value="${esc(S.ownedAt)}"${S.owned ? '' : ' disabled'}></div></div>
          </div>
          <p class="form-err" id="rsErr" role="alert"></p>
          <div class="toolbar db-go-row"><button class="btn primary" type="submit" id="rsGo"${S.running ? ' disabled' : ''}>${S.running ? '⏳ Researching…' : '🔬 Write the report'}</button><span class="muted fine">7 AI steps · about 40–90 seconds · 4 reports an hour</span></div>
        </form>
      </section>
      <div id="rsOut">${outHtml()}</div>
      <section class="panel rs-hist rs-noprint" id="rsHist">${histHtml()}</section>`;
    bind($app);
  }

  function bind($app) {
    const tk = document.getElementById('rsTk');
    const info = () => {
      const s = ST.stock(tk.value.trim().toUpperCase());
      document.getElementById('rsTkInfo').textContent = s ? `${s.name} · ${px(s.price, symOf(s.currency))}` : tk.value.trim() ? 'Not on the site' : '';
      document.getElementById('rsOwnSym').textContent = s ? symOf(s.currency) : '$';
    };
    ST.tickerPicker(tk, info);
    tk.addEventListener('input', info);
    $app.querySelectorAll('[data-hz]').forEach((b) => b.addEventListener('click', () => {
      S.horizon = b.dataset.hz; sv(K_PREFS, { horizon: S.horizon });
      $app.querySelectorAll('[data-hz]').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    }));
    const own = document.getElementById('rsOwn'), ownAt = document.getElementById('rsOwnAt');
    own.addEventListener('change', () => { S.owned = own.checked; ownAt.disabled = !own.checked; if (own.checked) ownAt.focus(); });
    ownAt.addEventListener('input', () => { S.ownedAt = ownAt.value; });
    document.getElementById('rsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = document.getElementById('rsErr'); err.textContent = '';
      const t = tk.value.trim().toUpperCase();
      if (!ST.stock(t)) { err.textContent = t ? `${t} isn’t on the site. Pick a ticker from the list.` : 'Pick a stock first.'; tk.focus(); return; }
      let at = null;
      if (own.checked) { at = parseFloat(ownAt.value); if (!(at > 0)) { err.textContent = 'Enter the price you bought at.'; ownAt.focus(); return; } }
      S.tk = t; S.owned = own.checked; S.ownedAt = ownAt.value;
      start(t, S.horizon, at);
    });
    bindOut(); bindHist();
  }

  // ---------- running a report ----------
  async function start(tk, horizon, ownedAt) {
    if (S.running) return;
    R = blank(); S.viewing = null; S.running = true;
    paintOut(); setGo();
    try { R.pack = await buildPack(tk, horizon, ownedAt); } catch (e) { S.running = false; R.error = e.message; paintOut(); setGo(); return; }
    paintOut();
    const o = document.getElementById('rsOut'); if (o) o.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const p = R.pack;
    try {
      if (navigator.onLine === false) throw new Error('You seem to be offline. Check your connection and try again.');
      let res;
      try {
        res = await fetch(AI_BASE + '/research', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticker: tk, horizon, owned_at: p.ownedAt, price: p.price, currency_symbol: p.sym, facts: p.facts, levels: { stops: p.levels.stops, targets: p.levels.targets, entries: p.levels.entries, rr: p.levels.rr } }),
        });
      } catch (e) { throw new Error('Couldn’t reach the AI service. Check your connection, or try again in a minute.'); }
      if (!res.ok) { let j = null; try { j = await res.json(); } catch (e) { /* not JSON */ } throw new Error((j && j.message) || `The AI service had a problem (error ${res.status}).`); }
      await readSse(res, onEvent);
      if (!R.verdict && !R.error) throw new Error('The report ended early. Please try again.');
    } catch (e) {
      R.error = (e && e.message) || 'Something went wrong. Please try again.';
    } finally {
      S.running = false; R.pending = null;
      R.sections.forEach((x) => { x.live = false; });
      paintOut(); setGo();
    }
    if (R.verdict && R.plan) { saveHistory(); paintHist(); }
  }
  async function readSse(res, onEv) {
    const reader = res.body.getReader(), dec = new TextDecoder();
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
          let j; try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
          onEv(j);
        }
      }
    }
  }
  function onEvent(j) {
    if (j.ev === 'start') {
      R.sections.forEach((x) => { x.live = false; });
      if (j.step <= 5) { R.sections.push({ step: j.step, id: j.id, title: j.title, text: '', live: true }); R.pending = null; paintSections(); }
      else { R.pending = j.id; paintSections(); }
      return;
    }
    if (j.ev === 't') { const x = R.sections.find((y) => y.step === j.step); if (x) { x.text += j.t; paintSection(x); } return; }
    if (j.ev === 'end') { const x = R.sections.find((y) => y.step === j.step); if (x) { x.text = j.text; x.live = false; paintSection(x); } return; }
    if (j.ev === 'scenarios') { R.scenarios = j.scenarios; paintOut(); return; }
    if (j.ev === 'verdict') { R.verdict = j.verdict; R.plan = Core.resolveResearchPlan(R.pack, j.verdict); R.pending = null; paintOut(); const v = document.getElementById('rsVerdict'); if (v) v.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (j.ev === 'done') { R.done = j; return; }
    if (j.ev === 'error') R.error = j.message || 'The report was cut off. Please try again.';
  }
  function setGo() { const b = document.getElementById('rsGo'); if (b) { b.disabled = S.running; b.textContent = S.running ? '⏳ Researching…' : '🔬 Write the report'; } }

  // ---------- output ----------
  const recCls = (r) => (r === 'Buy' ? 'buy' : r === 'Sell' || /avoid/.test(r) ? 'sell' : 'hold');
  const recTxt = (v, owned) => (owned && v.recommendation === 'Buy' ? 'Buy more' : v.recommendation === "Don't buy / avoid" ? 'Don’t buy / avoid' : v.recommendation);
  function outHtml() {
    const c = cur();
    if (!c.pack && !S.running && !c.error) return '';
    if (!c.pack && c.error) return `<div class="notice"><span aria-hidden="true">⚠️</span><span>${esc(c.error)}</span></div>`;
    if (!c.pack) return '<div class="loading" style="padding:28px 0">Gathering the numbers…</div>';
    const p = c.pack;
    return `
      ${S.viewing ? `<div class="notice info rs-noprint"><span aria-hidden="true">🕘</span><span>Saved report from <b>${esc(ST.fmtWhen(S.viewing.at))}</b>. Prices may have moved since. <button class="btn sm" type="button" data-rs-close>Close</button></span></div>` : ''}
      <article class="panel rs-note" aria-labelledby="rsTitle">
        ${headHtml(c)}
        ${statsHtml(p)}
        <div class="rs-charts">${barsHtml(p)}${peersHtml(p)}</div>
        <div class="rs-sections" id="rsSections" aria-live="polite">${sectionsHtml(c)}</div>
        ${c.scenarios ? scenariosHtml(c) : ''}
        ${c.error && !S.viewing ? `<div class="notice db-err rs-noprint"><span aria-hidden="true">⚠️</span><span>${esc(c.error)} <button class="btn sm" type="button" data-rs-again>Try again</button></span></div>` : ''}
      </article>
      ${c.verdict && c.plan ? verdictHtml(c) : ''}
      ${factsHtml(p)}`;
  }
  function headHtml(c) {
    const p = c.pack, v = c.verdict, s = ST.stock(p.tk) || {};
    const owned = isNum(p.ownedAt);
    const badge = v ? `<div class="rs-badge ${recCls(v.recommendation)}"><span>🔬 Verdict</span><b>${esc(recTxt(v, owned))}</b><small>${esc(v.confidence)} confidence</small></div>`
      : `<div class="rs-badge pending"><span>🔬 Verdict</span><b>${S.running && !S.viewing ? 'Researching…' : '—'}</b></div>`;
    return `<header class="rs-head">
      <div class="rs-id">
        <div class="rs-kicker">Research note · ${esc(HORIZON[p.horizon].label)} · data as of ${esc(p.asOf)}</div>
        <h2 id="rsTitle"><a href="#/stock/${encodeURIComponent(p.tk)}">${esc(p.name)}</a> <span class="rs-tk">${esc(p.tk)}</span></h2>
        <div class="rs-price"><b class="num">${esc(px(p.price, p.sym))}</b> <span class="${(s.change_1d || 0) >= 0 ? 'up' : 'down'} num">${sgn(s.change_1d, 2)} today</span>${owned ? ` <span class="chip sm">You own @ ${esc(px(p.ownedAt, p.sym))} (${sgn(pct(p.price, p.ownedAt))})</span>` : ''}${s.sector ? ` <span class="chip sm">${esc(s.sector)}</span>` : ''}</div>
        ${v && v.headline ? `<p class="rs-headline">${esc(v.headline)}</p>` : ''}
      </div>
      ${badge}
    </header>
    ${v && v.fair_value ? fairBarHtml(c) : ''}`;
  }
  /** Fair-value range bar vs the price (with the 52-week range and the scenario targets as ticks). */
  function fairBarHtml(c) {
    const p = c.pack, fv = c.verdict.fair_value, sc = c.scenarios, P = p.price;
    const pts = [P, fv.low, fv.high, p.lo52, p.hi52].concat(sc ? [sc.bear.target, sc.bull.target] : []).filter(isNum);
    let lo = Math.min(...pts), hi = Math.max(...pts);
    const pad = (hi - lo) * 0.06 || P * 0.05; lo -= pad; hi += pad;
    const x = (v) => (((v - lo) / (hi - lo)) * 100).toFixed(2) + '%';
    const mid = (fv.low + fv.high) / 2;
    const where = P < fv.low ? `${sgn(pct(fv.low, P))} to the bottom of the range` : P > fv.high ? `${sgn(pct(fv.high, P))} to the top of the range: priced above fair value` : 'inside the fair-value range';
    return `<div class="rs-fv" role="img" aria-label="Fair value ${px(fv.low, p.sym)} to ${px(fv.high, p.sym)}, price ${px(P, p.sym)}">
      <div class="rs-fv-top"><span class="rs-k">Fair value (12 months)</span><b class="num">${esc(px(fv.low, p.sym))} – ${esc(px(fv.high, p.sym))}</b><span class="muted">midpoint ${esc(px(mid, p.sym))} = ${sgn(pct(mid, P))} vs price · price is ${esc(where)}</span></div>
      <div class="rs-fv-bar">
        ${isNum(p.lo52) && isNum(p.hi52) ? `<div class="rs-fv-52" style="left:${x(p.lo52)};width:calc(${x(p.hi52)} - ${x(p.lo52)})" title="52-week range"></div>` : ''}
        <div class="rs-fv-band" style="left:${x(fv.low)};width:calc(${x(fv.high)} - ${x(fv.low)})"></div>
        ${sc ? ['bear', 'base', 'bull'].map((k) => `<span class="rs-fv-tick ${k}" style="left:${x(sc[k].target)}" title="${k} ${px(sc[k].target, p.sym)}"></span>`).join('') : ''}
        <span class="rs-fv-now" style="left:${x(P)}"><i>now ${esc(px(P, p.sym))}</i></span>
      </div>
      <div class="rs-fv-leg fine muted"><span><i class="lg band"></i>fair value</span><span><i class="lg r52"></i>52-week range</span>${sc ? '<span><i class="lg tick"></i>bear · base · bull targets</span>' : ''}${c.verdict.fair_value.basis ? `<span>· ${esc(c.verdict.fair_value.basis)}</span>` : ''}</div>
    </div>`;
  }
  function statsHtml(p) {
    const s = ST.stock(p.tk) || {}, f = p.fin || {}, sym = p.sym, fs = f.ccy ? symOf(f.ccy) : sym;
    const net = isNum(f.debt) && isNum(f.cash) ? f.debt - f.cash : null;
    const fy = (k) => (f.fy_basis && (f.fy_basis.fields || []).includes(k) ? ` <small>FY${String(f.fy_basis.year).slice(2)}</small>` : '');
    const rows = [
      ['Market cap', big(s.market_cap, sym)], ['P/E', isNum(s.pe) ? s.pe.toFixed(1) : null], ['Forward P/E', isNum(p.fpe) ? p.fpe.toFixed(1) : null],
      ['Dividend yield', isNum(s.dividend_yield) ? s.dividend_yield.toFixed(2) + '%' : null], ['Revenue', big(f.rev, fs), fy('rev')], ['Revenue growth', isNum(f.rev_g) ? sgn(f.rev_g) : null, fy('rev_g')],
      ['Net margin', isNum(f.nm) ? f.nm.toFixed(1) + '%' : null, fy('nm')], ['Free cash flow', big(f.fcf, fs), fy('fcf')], ['Net debt', big(net, fs), fy('debt')],
      ['Debt / equity', isNum(f.de) ? f.de.toFixed(2) + 'x' : null, fy('de')], ['ROE', isNum(f.roe) ? f.roe.toFixed(1) + '%' : null, fy('roe')],
      ['Payout (FCF)', isNum(f.fcf_payout) ? f.fcf_payout.toFixed(0) + '%' : isNum(f.payout) ? f.payout.toFixed(0) + '% of EPS' : null],
      ['EV / EBITDA', isNum(f.ev_ebitda) ? f.ev_ebitda.toFixed(1) : null], ['Analyst target', isNum(f.tgt_mean) ? `${px(f.tgt_mean, sym)} <small>${sgn(pct(f.tgt_mean, p.price))}</small>` : null],
      ['52-week range', isNum(p.lo52) ? `${px(p.lo52, sym)}–${px(p.hi52, sym)}` : null], ['RSI(14)', isNum(p.rsi) ? p.rsi.toFixed(0) : null],
    ].filter((r) => r[1]);
    return `<div class="rs-stats">${rows.map(([k, v, x]) => `<div><span>${esc(k)}</span><b class="num">${v}${x || ''}</b></div>`).join('')}</div>`;
  }

  /** Two mini bar charts from the fiscal years: revenue, and net income + free cash flow (negative bars go down). */
  function barsHtml(p) {
    const yrs = (p.years || []).filter((y) => isNum(y.y)).slice(-4);
    if (!yrs.length) return '';
    const fs = p.fin && p.fin.ccy ? symOf(p.fin.ccy) : p.sym;
    const chart = (title, series) => {
      const vals = yrs.flatMap((y) => series.map((s) => y[s.k])).filter(isNum);
      if (!vals.length) return '';
      const W = 300, H = 150, top = 16, bot = 22, hi = Math.max(0, ...vals), lo = Math.min(0, ...vals), span = hi - lo || 1;
      const y = (v) => top + ((hi - v) / span) * (H - top - bot);
      const gw = W / yrs.length, bw = Math.min(26, (gw - 14) / series.length);
      let g = `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="rs-zero"/>`;
      yrs.forEach((yr, i) => {
        series.forEach((s, j) => {
          const v = yr[s.k]; if (!isNum(v)) return;
          const x0 = i * gw + (gw - bw * series.length) / 2 + j * bw;
          const y1 = Math.min(y(v), y(0)), h = Math.max(1, Math.abs(y(v) - y(0)));
          g += `<rect x="${x0.toFixed(1)}" y="${y1.toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="${s.cls}${v < 0 ? ' neg' : ''}"><title>${yr.y} ${s.label}: ${big(v, fs)}</title></rect>`;
          // labels sit above the bar; a negative bar's label goes just above the zero line, clear of the year labels
          g += `<text x="${(x0 + (bw - 3) / 2).toFixed(1)}" y="${(v >= 0 ? y1 - 4 : y(0) - 4).toFixed(1)}" text-anchor="middle" class="rs-bl${v < 0 ? ' neg' : ''}">${big(v, '')}</text>`;
        });
        g += `<text x="${(i * gw + gw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="rs-yl">${yr.y}</text>`;
      });
      return `<figure class="rs-bars"><figcaption>${esc(title)} <span class="muted">(${fs}, fiscal years)</span></figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} by fiscal year">${g}</svg>
        ${series.length > 1 ? `<div class="rs-leg fine">${series.map((s) => `<span><i class="${s.cls}"></i>${s.label}</span>`).join('')}</div>` : ''}</figure>`;
    };
    return `<div class="rs-bar-pair">${chart('Revenue', [{ k: 'rev', label: 'Revenue', cls: 'b-rev' }])}${chart('Net income & free cash flow', [{ k: 'ni', label: 'Net income', cls: 'b-ni' }, { k: 'fcf', label: 'Free cash flow', cls: 'b-fcf' }])}</div>`;
  }
  function peersHtml(p) {
    const rows = p.peers || [];
    if (rows.length < 2) return '';
    const sym = p.sym, n = (v, d = 1) => (isNum(v) ? v.toFixed(d) : '—');
    return `<figure class="rs-peers"><figcaption>Peers <span class="muted">(same industry, closest market cap)</span></figcaption>
      <div class="table-wrap flat"><table class="xt rs-peer-t"><thead><tr><th class="l">Stock</th><th>Mkt cap</th><th>P/E</th><th>Fwd P/E</th><th>Yield</th><th>1Y</th><th>Net margin</th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.self ? 'me' : ''}"><td class="l"><a href="#/stock/${encodeURIComponent(r.tk)}"><b>${esc(r.tk)}</b></a></td><td class="num">${esc(big(r.cap, sym) || '—')}</td><td class="num">${n(r.pe)}</td><td class="num">${n(r.fpe)}</td><td class="num">${isNum(r.dy) ? r.dy.toFixed(2) + '%' : '0%'}</td><td class="num ${(r.r1y || 0) >= 0 ? 'up' : 'down'}">${sgn(r.r1y)}</td><td class="num">${isNum(r.nm) ? r.nm.toFixed(1) + '%' : '—'}</td></tr>`).join('')}
      </tbody></table></div></figure>`;
  }
  function sectionsHtml(c) {
    let h = (c.sections || []).map(sectionHtml).join('');
    if (S.running && !S.viewing && !c.error) {
      if (!c.sections.length) h += '<div class="db-wait"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span> The analyst is reading the numbers…</div>';
      else if (c.pending === 'scenarios') h += '<div class="db-wait"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span> Building bull / base / bear scenarios…</div>';
      else if (c.pending === 'verdict') h += '<div class="db-wait"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span> Writing the final verdict…</div>';
    }
    return h;
  }
  const sectionHtml = (x) => `<section class="rs-sec${x.live ? ' live' : ''}" data-step="${x.step}"><h3><span aria-hidden="true">${STEP_ICONS[x.id] || '•'}</span> ${x.step}. ${esc(x.title)}</h3><div class="db-text rs-text">${x.text ? md(x.text) : '<span class="typing" aria-label="writing"><i></i><i></i><i></i></span>'}</div></section>`;
  function paintSection(x) {
    const el = document.querySelector(`.rs-sec[data-step="${x.step}"]`);
    if (!el || S.viewing) { paintSections(); return; }
    el.classList.toggle('live', !!x.live);
    el.querySelector('.rs-text').innerHTML = md(x.text);
  }
  function paintSections() { const a = document.getElementById('rsSections'); if (a && !S.viewing) a.innerHTML = sectionsHtml(R); }
  function paintOut() { const o = document.getElementById('rsOut'); if (o) { o.innerHTML = outHtml(); bindOut(); } }

  function scenariosHtml(c) {
    const sc = c.scenarios, p = c.pack;
    const card = (k, icon, label) => { const x = sc[k]; return `<div class="rs-scn ${k}"><div class="rs-scn-h"><span>${icon} ${label}</span><b class="rs-prob">${x.probability}%</b></div><b class="num rs-scn-t">${esc(px(x.target, p.sym))}</b><span class="num ${x.target >= p.price ? 'up' : 'down'}">${sgn(pct(x.target, p.price))} in 12 months</span><p>${esc(x.story)}</p>${x.basis ? `<p class="fine muted">📐 ${esc(x.basis)}</p>` : ''}</div>`; };
    return `<section class="rs-scns"><h3><span aria-hidden="true">🎯</span> 6. Bull / base / bear scenarios</h3>
      <div class="rs-scn-grid">${card('bull', '🐂', 'Bull')}${card('base', '⚖️', 'Base')}${card('bear', '🐻', 'Bear')}</div>
      <p class="fine muted">Probability-weighted 12-month value: <b class="num">${esc(px(sc.expected, p.sym))}</b> (${sgn(pct(sc.expected, p.price))} vs the price).</p></section>`;
  }

  function verdictHtml(c) {
    const v = c.verdict, p = c.pack, plan = c.plan, sym = p.sym, owned = isNum(p.ownedAt);
    const ladder = ST.debate && ST.debate.ladderHtml ? ST.debate.ladderHtml : () => '';
    let planHtml = '';
    if (plan.kind === 'avoid') {
      planHtml = plan.trigger ? `<div class="db-trigger"><span class="db-k">What would make it a buy</span><b class="num">${plan.trigger.dir === 'below' ? 'A pullback to' : 'A breakout above'} ${esc(px(plan.trigger.price, sym))}</b><span class="muted">${esc(plan.trigger.id)}: ${esc(plan.trigger.rule)} · ${sgn(pct(plan.trigger.price, p.price))} from now</span></div>` : '';
    } else if (plan.kind === 'exit') {
      planHtml = `<div class="db-trigger exit"><span class="db-k">Exit plan</span><b class="num">${plan.exit.action === 'sell_on_bounce' ? `Sell into a bounce to ${esc(px(plan.exit.level.price, sym))}` : `Sell now at about ${esc(px(p.price, sym))}`}</b><span class="muted">${plan.exit.action === 'sell_on_bounce' ? `${esc(plan.exit.level.id)}: ${esc(plan.exit.level.rule)}; get out if it closes below the stop ${esc(px(plan.stop.price, sym))}` : `You’re ${sgn(pct(p.price, p.ownedAt))} on the position`}</span></div>` + ladder(p, plan);
    } else {
      const ep = plan.kind === 'wait' ? `Wait for a pullback to <b class="num">${esc(px(plan.entry, sym))}</b> (${esc(plan.entryObj.rule)}, ${sgn(pct(plan.entry, p.price))})` : plan.kind === 'hold' ? 'Keep the position, with a stop under it' : plan.kind === 'add' ? 'Add at the current price' : `Buy now at about <b class="num">${esc(px(p.price, sym))}</b>`;
      planHtml = `<div class="db-entry"><span class="db-k">Entry plan</span><span>${ep}${v.entry_plan && v.entry_plan.note ? ` <span class="muted">· ${esc(v.entry_plan.note)}</span>` : ''}</span></div>` + ladder(p, plan);
    }
    const canAlert = plan.stop || plan.tp1 || plan.trigger || (plan.exit && plan.exit.level);
    return `<section class="panel db-verdict rs-verdict ${recCls(v.recommendation)}" id="rsVerdict" aria-labelledby="rsVerdictH">
      <div class="db-v-top">
        <div class="db-badge ${recCls(v.recommendation)}"><span class="db-badge-k">🔬 Final verdict</span><b id="rsVerdictH">${esc(recTxt(v, owned))}</b><span class="db-conf">${esc(v.confidence)} confidence</span></div>
        <div class="db-v-head">${v.headline ? `<p class="db-headline">${esc(v.headline)}</p>` : ''}<p class="rs-thesis">${esc(v.thesis)}</p>
          ${v.fair_value ? `<p class="fine"><b>Fair value:</b> ${esc(px(v.fair_value.low, sym))} – ${esc(px(v.fair_value.high, sym))}${v.fair_value.basis ? ` <span class="muted">· ${esc(v.fair_value.basis)}</span>` : ''}</p>` : ''}</div>
      </div>
      ${planHtml}
      ${plan.notes.length ? `<p class="db-note">ℹ️ ${plan.notes.map(esc).join(' ')}</p>` : ''}
      <div class="rs-watch">
        ${v.watch && v.watch.length ? `<div><h3>👀 3 things to watch</h3><ol>${v.watch.map((w) => `<li>${esc(w)}</li>`).join('')}</ol></div>` : ''}
        ${v.what_would_change_it ? `<div><h3>🔄 What would change the verdict</h3><p>${esc(v.what_would_change_it)}</p></div>` : ''}
      </div>
      <div class="db-actions rs-noprint">
        <a class="btn" href="#/debate?tk=${encodeURIComponent(p.tk)}&h=${p.horizon}">⚖️ Debate this stock</a>
        ${canAlert ? '<button class="btn" type="button" data-rs-alerts>🔔 Set alerts at stop &amp; targets</button>' : ''}
        <a class="btn" href="#/practice?buy=${encodeURIComponent(p.tk)}">🎮 Try it in Practice</a>
        <button class="btn" type="button" data-rs-coach>🎩 Ask the Value Coach</button>
        <button class="btn" type="button" data-rs-print>📄 Save as PDF</button>
        ${S.viewing ? '' : '<button class="btn primary" type="button" data-rs-again>↻ New report</button>'}
      </div>
      <p class="db-alert-msg fine rs-noprint" id="rsAlertMsg" role="status"></p>
      <p class="db-disc">AI research from the site’s data, not financial advice.${c.done && isNum(c.done.neurons) ? ` <span class="muted rs-noprint">· ${c.done.calls} AI calls · ≈${Math.round(c.done.neurons)} neurons · ${Math.round(c.done.ms / 1000)} s</span>` : ''}</p>
    </section>`;
  }
  function factsHtml(p) {
    return `<details class="panel db-facts rs-noprint"><summary>📋 Facts &amp; candidate levels the analyst got</summary>
      <div class="db-facts-grid">
        <div><h3>Facts pack</h3><dl>${p.facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl></div>
        <div><h3>Candidate levels <span class="muted fine">(picked by ID, checked like the AI Debate)</span></h3>
          <p class="fine">ATR = average absolute daily move over the last 14 closes = <b>${esc(px(p.atr, p.sym))}</b>${isNum(p.atrPct) ? ` (${p.atrPct.toFixed(2)}%)` : ''}.</p>
          <div class="table-wrap flat"><table class="xt db-lv"><thead><tr><th class="l">ID</th><th>Price</th><th>vs now</th><th class="l">Rule</th></tr></thead><tbody>
          ${[['Stop-loss', p.levels.stops], ['Take-profit', p.levels.targets], ['Entry', p.levels.entries]].map(([h, arr]) => `<tr class="db-lv-h"><td colspan="4">${h}</td></tr>` + arr.map((o) => `<tr><td><b>${esc(o.id)}</b></td><td class="num">${esc(px(o.price, p.sym))}</td><td class="num">${o.id === 'E0' ? 'now' : sgn(pct(o.price, p.price))}</td><td>${esc(o.rule)}</td></tr>`).join('')).join('')}
          </tbody></table></div></div>
      </div></details>`;
  }

  function bindOut() {
    const out = document.getElementById('rsOut'); if (!out) return;
    out.querySelectorAll('[data-rs-again]').forEach((b) => b.addEventListener('click', () => { const p = cur().pack; if (p) { start(p.tk, p.horizon, p.ownedAt); window.scrollTo({ top: 0, behavior: 'smooth' }); } }));
    const cl = out.querySelector('[data-rs-close]'); if (cl) cl.addEventListener('click', () => { S.viewing = null; paintOut(); });
    const al = out.querySelector('[data-rs-alerts]'); if (al) al.addEventListener('click', () => setAlerts(al));
    const co = out.querySelector('[data-rs-coach]'); if (co) co.addEventListener('click', askCoach);
    const pr = out.querySelector('[data-rs-print]'); if (pr) pr.addEventListener('click', () => { const f = out.querySelector('.db-facts'); window.print(); if (f) f.open = false; });
  }
  async function setAlerts(btn) {
    const c = cur(), p = c.pack, plan = c.plan, v = c.verdict;
    const msg = document.getElementById('rsAlertMsg');
    if (!ST.alertsCall) { msg.textContent = 'The alerts module isn’t loaded.'; return; }
    const list = [];
    if (plan.stop && plan.kind !== 'avoid') list.push({ condition: 'below', value: plan.stop.price, note: `Research stop-loss (${v.recommendation})` });
    if (plan.tp1) list.push({ condition: 'above', value: plan.tp1.price, note: `Research take-profit 1 (${v.recommendation})` });
    if (plan.tp2) list.push({ condition: 'above', value: plan.tp2.price, note: `Research take-profit 2 (${v.recommendation})` });
    if (plan.exit && plan.exit.level) list.push({ condition: 'above', value: plan.exit.level.price, note: 'Research: sell-into-bounce level' });
    if (plan.kind === 'wait' && isNum(plan.entry)) list.push({ condition: 'below', value: plan.entry, note: 'Research: pullback entry zone' });
    if (plan.trigger) list.push({ condition: plan.trigger.dir, value: plan.trigger.price, note: 'Research: level that would make it a buy' });
    btn.disabled = true; msg.className = 'db-alert-msg fine rs-noprint'; msg.textContent = 'Setting alerts…';
    const done = [];
    try {
      for (const a of list) {
        await ST.alertsCall('/alerts', { method: 'POST', body: { ticker: p.tk, condition: a.condition, value: r2(a.value), note: a.note.slice(0, 120), repeat: false, currency: p.cur } });
        done.push(`${a.condition} ${px(a.value, p.sym)}`);
      }
      msg.className = 'db-alert-msg fine up rs-noprint';
      msg.innerHTML = `✓ ${done.length} alert${done.length === 1 ? '' : 's'} set: ${esc(done.join(', '))}. <a class="link" href="#/alerts">See alerts</a>`;
      ST.toast(`🔔 ${done.length} alert${done.length === 1 ? '' : 's'} set for ${p.tk}`);
    } catch (e) {
      msg.className = 'db-alert-msg fine down rs-noprint';
      msg.textContent = (done.length ? `Set ${done.length}, then: ` : '') + e.message;
      btn.disabled = false;
    }
  }
  function askCoach() {
    const c = cur(), p = c.pack, v = c.verdict;
    ST.askCoach({
      label: `${p.tk} research`, title: `Research report on ${p.tk}`, stock: p.tk,
      question: `An AI research report on ${p.tk} (${HORIZON[p.horizon].label.toLowerCase()}) concluded "${v.recommendation}" (${v.confidence} confidence)${v.fair_value ? `, fair value ${px(v.fair_value.low, p.sym)}–${px(v.fair_value.high, p.sym)}` : ''}. Its thesis: "${v.thesis.slice(0, 400)}" How would a long-term value investor look at ${p.tk}?`,
      starters: [`What is ${p.tk}’s moat, really?`, `Is ${p.tk}’s dividend safe?`, `What margin of safety would you want on ${p.tk}?`],
    });
  }

  /** The whole report as Markdown (used for "copy" style exports and the screenshots/T-research.md check). */
  function markdown(c) {
    c = c || cur();
    const p = c.pack, v = c.verdict, plan = c.plan, sc = c.scenarios, sym = p.sym;
    if (!p) return '';
    const L = [`# 🔬 Research note: ${p.name} (${p.tk})`, '', `${HORIZON[p.horizon].label} · price ${px(p.price, sym)} · data as of ${p.asOf}${isNum(p.ownedAt) ? ` · owned at ${px(p.ownedAt, sym)}` : ''}`, ''];
    if (v) {
      L.push(`## Verdict: ${recTxt(v, isNum(p.ownedAt))} (${v.confidence} confidence)`, '', v.headline ? `**${v.headline}**` : '', '', v.thesis, '');
      if (v.fair_value) L.push(`**Fair value (12 months):** ${px(v.fair_value.low, sym)} – ${px(v.fair_value.high, sym)}${v.fair_value.basis ? ` (${v.fair_value.basis})` : ''}`, '');
      if (plan) {
        L.push('**Plan**', '');
        if (plan.kind === 'avoid' && plan.trigger) L.push(`- Would become a buy ${plan.trigger.dir === 'below' ? 'on a pullback to' : 'above'} ${px(plan.trigger.price, sym)} (${plan.trigger.id}: ${plan.trigger.rule})`);
        if (plan.kind === 'exit') L.push(`- Exit: ${plan.exit.action === 'sell_on_bounce' ? `sell into a bounce to ${px(plan.exit.level.price, sym)}` : `sell now at about ${px(p.price, sym)}`}`);
        if (isNum(plan.entry) && plan.kind !== 'avoid' && plan.kind !== 'exit') L.push(`- Entry: ${px(plan.entry, sym)} (${plan.entryObj ? plan.entryObj.id + ': ' + plan.entryObj.rule : ''})${v.entry_plan && v.entry_plan.note ? ' · ' + v.entry_plan.note : ''}`);
        if (plan.stop) L.push(`- Stop-loss: ${px(plan.stop.price, sym)} (${plan.stop.id}: ${plan.stop.rule}, ${sgn(pct(plan.stop.price, p.price))})`);
        if (plan.tp1) L.push(`- Take-profit 1: ${px(plan.tp1.price, sym)} (${plan.tp1.id}: ${plan.tp1.rule}, ${sgn(pct(plan.tp1.price, p.price))})`);
        if (plan.tp2) L.push(`- Take-profit 2: ${px(plan.tp2.price, sym)} (${plan.tp2.id}: ${plan.tp2.rule}, ${sgn(pct(plan.tp2.price, p.price))})`);
        if (isNum(plan.rr)) L.push(`- Reward/risk to take-profit 1: ${plan.rr.toFixed(1)} : 1`);
        plan.notes.forEach((n) => L.push(`- Note: ${n}`));
        L.push('');
      }
    }
    (c.sections || []).forEach((x) => L.push(`## ${x.step}. ${x.title}`, '', x.text, ''));
    if (sc) {
      L.push('## 6. Bull / base / bear scenarios (12 months)', '');
      [['bull', 'Bull'], ['base', 'Base'], ['bear', 'Bear']].forEach(([k, l]) => L.push(`- **${l}: ${px(sc[k].target, sym)}** (${sgn(pct(sc[k].target, p.price))}, ${sc[k].probability}%): ${sc[k].story}${sc[k].basis ? ` _Basis: ${sc[k].basis}_` : ''}`));
      L.push(`- Probability-weighted: ${px(sc.expected, sym)} (${sgn(pct(sc.expected, p.price))})`, '');
    }
    if (v) {
      if (v.watch.length) { L.push('## 3 things to watch', ''); v.watch.forEach((w, i) => L.push(`${i + 1}. ${w}`)); L.push(''); }
      if (v.what_would_change_it) L.push(`**What would change the verdict:** ${v.what_would_change_it}`, '');
    }
    if ((p.peers || []).length) {
      L.push('## Peers', '', '| Stock | Mkt cap | P/E | Fwd P/E | Yield | 1Y | Net margin |', '|---|---|---|---|---|---|---|');
      p.peers.forEach((r) => L.push(`| ${r.self ? '**' + r.tk + '**' : r.tk} | ${big(r.cap, sym) || '—'} | ${isNum(r.pe) ? r.pe.toFixed(1) : '—'} | ${isNum(r.fpe) ? r.fpe.toFixed(1) : '—'} | ${isNum(r.dy) ? r.dy.toFixed(2) + '%' : '0%'} | ${sgn(r.r1y)} | ${isNum(r.nm) ? r.nm.toFixed(1) + '%' : '—'} |`));
      L.push('');
    }
    L.push('## Facts pack', '');
    p.facts.forEach(([k, val]) => L.push(`- ${k}: ${val}`));
    L.push('', '## Candidate levels', '');
    [...p.levels.stops, ...p.levels.targets, ...p.levels.entries].forEach((o) => L.push(`- ${o.id}: ${px(o.price, sym)} (${o.rule})`));
    if (c.done) L.push('', `_${c.done.calls} AI calls · ≈${Math.round(c.done.neurons)} neurons · ${Math.round(c.done.ms / 1000)} s · ${c.done.model || ''}_`);
    L.push('', '_AI research from the site’s data, not financial advice._');
    return L.join('\n');
  }

  // ---------- history (last 10, on this device) ----------
  function saveHistory() {
    const p = R.pack;
    const item = {
      id: Math.random().toString(36).slice(2, 10), at: new Date().toISOString(),
      pack: { tk: p.tk, name: p.name, cur: p.cur, sym: p.sym, price: p.price, horizon: p.horizon, ownedAt: p.ownedAt, asOf: p.asOf, atr: p.atr, atrPct: p.atrPct, rsi: p.rsi, lo52: p.lo52, hi52: p.hi52, fpe: p.fpe, facts: p.facts, levels: p.levels, fin: p.fin, years: p.years, peers: p.peers },
      sections: R.sections.map((x) => ({ step: x.step, id: x.id, title: x.title, text: x.text })),
      scenarios: R.scenarios, verdict: R.verdict, plan: R.plan, done: R.done,
    };
    try {
      const h = ld(K_HIST, []);
      const list = (Array.isArray(h) ? h : []).filter((x) => x && x.id);
      list.unshift(item);
      if (!sv(K_HIST, list.slice(0, HIST_MAX))) { while (list.length > 1) { list.pop(); if (sv(K_HIST, list.slice(0, HIST_MAX))) break; } }
    } catch (e) { /* storage full or blocked: the report just isn't saved */ }
  }
  function histHtml() {
    const h = ld(K_HIST, []);
    const list = Array.isArray(h) ? h.filter((x) => x && x.pack && x.verdict) : [];
    return `<div class="panel-row"><h3>🕘 Past reports</h3>${list.length ? '<button class="btn sm ghost" type="button" data-rs-clear>Clear</button>' : ''}</div>
      ${list.length ? `<ul class="db-hist-list">${list.map((x) => {
        const v = x.verdict, pl = x.plan || {};
        const lv = pl.stop && pl.tp1 ? `stop ${px(pl.stop.price, x.pack.sym)} · TP ${px(pl.tp1.price, x.pack.sym)}` : pl.trigger ? `buy ${pl.trigger.dir === 'below' ? '≤' : '≥'} ${px(pl.trigger.price, x.pack.sym)}` : '';
        return `<li><button type="button" class="db-hist-item" data-rs-view="${esc(x.id)}"><b class="db-hist-tk">${esc(x.pack.tk)}</b><span class="db-pill ${recCls(v.recommendation)}">${esc(recTxt(v, isNum(x.pack.ownedAt)))}</span><span class="db-hist-sub">${esc(HORIZON[x.pack.horizon] ? HORIZON[x.pack.horizon].label : '')}${v.fair_value ? ' · fair ' + esc(px(v.fair_value.low, x.pack.sym)) + '–' + esc(px(v.fair_value.high, x.pack.sym)) : ''}${lv ? ' · ' + esc(lv) : ''}</span><span class="db-hist-at muted">${esc(ST.timeAgo ? ST.timeAgo(x.at) : x.at.slice(0, 10))}</span></button></li>`;
      }).join('')}</ul>` : '<p class="muted" style="margin:4px 0">Your last 10 reports will be saved here (on this device only).</p>'}`;
  }
  function paintHist() { const el = document.getElementById('rsHist'); if (el) { el.innerHTML = histHtml(); bindHist(); } }
  function bindHist() {
    const el = document.getElementById('rsHist'); if (!el) return;
    el.querySelectorAll('[data-rs-view]').forEach((b) => b.addEventListener('click', () => {
      const x = (ld(K_HIST, []) || []).find((y) => y && y.id === b.dataset.rsView);
      if (!x) return;
      if (S.running) { ST.toast('Wait for the current report to finish'); return; }
      S.viewing = { at: x.at, pack: x.pack, sections: x.sections || [], scenarios: x.scenarios, verdict: x.verdict, plan: x.plan, done: x.done, error: null };
      paintOut();
      const o = document.getElementById('rsOut'); if (o) o.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    const c = el.querySelector('[data-rs-clear]');
    if (c) c.addEventListener('click', () => { if (!confirm('Clear your saved research reports?')) return; sv(K_HIST, []); S.viewing = null; paintHist(); paintOut(); });
  }

  ST.research = { buildPack, markdown, current: () => cur() };
  ST.registerView('research', { title: 'Research', render });

  // ---------- Stock detail: "🔬 Full research report" ----------
  ST.onStock((tk, root) => {
    const bar = root.querySelector('.detail-actions');
    const s = ST.stock(tk);
    if (!bar || !s || s.type === 'etf' || bar.querySelector('[data-rs-detail]')) return;
    bar.insertAdjacentHTML('beforeend', `<a class="btn sm" data-rs-detail href="#/research?tk=${encodeURIComponent(tk)}">🔬 Full research report</a>`);
  });
})();
