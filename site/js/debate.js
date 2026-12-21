/* ⚖️ AI Debate (#/debate): three AI agents argue about one stock. 🛡️ The Defender (bull) and ⚔️ The Attacker (bear)
   each give an opening and a rebuttal, then ⚖️ The Judge rules: Buy / Hold-wait / Sell-avoid, a scorecard, and a
   stop-loss and take-profits picked BY ID from candidate levels computed here with fixed rules (never invented).
   The facts pack (price, returns, valuation, moving averages, RSI, ATR, support/resistance, earnings, news) is computed
   here from summary.json + the stock's detail file, so all three agents argue from the same real numbers.
   The Worker (worker/index.js, POST /debate) streams the rounds as SSE. Relies on window.ST (app.js + extras.js). */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) { console.error('debate.js: window.ST missing'); return; }
  const { esc, isNum } = ST;
  const AI_BASE = 'https://stock-themes-ai.barberpro-nj.workers.dev';
  const K_HIST = 'st.debate.history.v1';
  const K_PREFS = 'st.debate.prefs.v1';
  const HIST_MAX = 10;
  const ROLES = {
    defender: { name: 'The Defender', icon: '🛡️', tag: 'Bull case' },
    attacker: { name: 'The Attacker', icon: '⚔️', tag: 'Bear case' },
    judge: { name: 'The Judge', icon: '⚖️', tag: 'Verdict' },
  };
  const HORIZON = {
    swing: { label: 'Swing trade', sub: 'days–weeks', atrK: 2, days: 30 },
    long: { label: 'Long-term investment', sub: 'months–years', atrK: 3, days: 365 },
  };

  // ---------- small helpers ----------
  const ld = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
  const sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const symOf = (cur) => (cur === 'ILS' ? '₪' : cur === 'EUR' ? '€' : cur === 'GBP' ? '£' : '$');
  const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
  const px = (v, sym) => (isNum(v) ? sym + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
  const pct = (a, b) => (isNum(a) && isNum(b) && b ? (a / b - 1) * 100 : null);
  const sgn = (v, d = 1) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%' : '—');
  const big = (v, sym) => {
    if (!isNum(v)) return null;
    for (const [n, u] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']]) if (Math.abs(v) >= n) return sym + (v / n).toFixed(v / n >= 100 ? 0 : 1) + u;
    return sym + Math.round(v).toLocaleString('en-US');
  };
  const daysUntil = (iso) => { const d = new Date(iso + 'T12:00:00'); return isNaN(d) ? null : Math.round((d - new Date()) / 86400e3); };
  /** Tiny safe Markdown for the agents' turns: escape, then **bold** and "- " bullets. */
  function md(text) {
    const lines = esc(String(text || '')).split('\n');
    let html = '', inList = false;
    for (let line of lines) {
      line = line.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(?!\s)(.+?)\*(?=\s|$|[.,;:!?])/g, '$1<i>$2</i>');
      const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (m) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${m[1]}</li>`; continue; }
      if (inList) { html += '</ul>'; inList = false; }
      if (line.trim()) html += `<p>${line}</p>`;
    }
    return html + (inList ? '</ul>' : '');
  }

  // ---------- indicators (daily closes only) ----------
  const meanLast = (a, n) => (a.length >= n ? a.slice(-n).reduce((x, y) => x + y, 0) / n : null);
  function rsi14(v) {
    const n = 14;
    if (v.length <= n) return null;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n;
    for (let i = n + 1; i < v.length; i++) { const d = v[i] - v[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; }
    return l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  /** ATR-like volatility from closes: the average absolute day-to-day move over the last n days. */
  function atrLike(v, n = 14) {
    if (v.length < n + 1) return null;
    let s = 0;
    for (let i = v.length - n; i < v.length; i++) s += Math.abs(v[i] - v[i - 1]);
    return s / n;
  }
  /** Swing pivots (a close that is the highest/lowest of the bars around it), split into support below and
      resistance above the last price, nearest first, merged when within 1.5%. Same rule as the chart overlay. */
  function swingLevels(v, last, max = 3) {
    const n = v.length, k = Math.max(2, Math.round(n / 25));
    const highs = [], lows = [];
    for (let i = 1; i < n - 1; i++) {
      const lo = Math.max(0, i - k), hi = Math.min(n - 1, i + k);
      if (hi - i < Math.min(k, 2)) continue;
      const win = v.slice(lo, hi + 1);
      if (v[i] === Math.max(...win)) highs.push(v[i]);
      if (v[i] === Math.min(...win)) lows.push(v[i]);
    }
    const pick = (arr, above) => {
      const c = arr.filter((x) => (above ? x > last * 1.003 : x < last * 0.997)).sort((a, b) => (above ? a - b : b - a));
      const out = [];
      c.forEach((x) => { if (!out.some((y) => Math.abs(y / x - 1) < 0.015)) out.push(x); });
      return out.slice(0, max);
    };
    return { support: pick(lows, false), resistance: pick(highs, true) };
  }
  function maxDrawdown(v) { let peak = v[0], m = 0; v.forEach((x) => { peak = Math.max(peak, x); m = Math.min(m, x / peak - 1); }); return m * 100; }

  let insightsP = null;
  const loadInsights = () => (insightsP = insightsP || fetch('data/insights.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));

  /** Everything the agents get, plus the candidate levels. Pure numbers in, {facts, levels, tech} out. */
  async function buildPack(tk, horizon, ownedAt) {
    const s = ST.stock(tk);
    if (!s || !isNum(s.price)) throw new Error(`No price data for ${tk}.`);
    const [d, ins] = await Promise.all([ST.loadDetail(tk), loadInsights()]);
    const det = d || {};
    const x = (ins && ins.stocks && ins.stocks[tk]) || {};
    const cur = s.currency || (/\.TA$/.test(tk) ? 'ILS' : 'USD');
    const sym = symOf(cur);
    const P = s.price;
    const H = HORIZON[horizon];
    const closes = (det.history_1y || []).map((p) => p[1]).filter(isNum);
    if (closes.length < 30) throw new Error(`Not enough price history for ${tk} to run a debate.`);
    const etf = s.type === 'etf';
    const sma20 = meanLast(closes, 20), sma50 = meanLast(closes, 50) || s.sma50, sma200 = meanLast(closes, 200) || s.sma200;
    const rsi = rsi14(closes);
    const atr = atrLike(closes, 14);
    const atrPct = isNum(atr) ? (atr / P) * 100 : null;
    const lv = swingLevels(closes, P, 3);
    const mdd = maxDrawdown(closes);
    const hi52 = s.high_52w, lo52 = s.low_52w;
    const earnDays = s.earnings_date ? daysUntil(s.earnings_date) : null;
    const earnSoon = isNum(earnDays) && earnDays >= 0 && earnDays <= H.days;
    const news = (det.news || []).filter((n) => n && n.title).slice(0, 5);

    // ----- facts pack: [label, value] pairs, sent as text lines -----
    const F = [];
    const add = (k, v) => { if (v != null && v !== '' && !(typeof v === 'number' && !isNum(v))) F.push([k, v]); };
    add('Name', `${s.name || tk} (${tk})${etf ? ', an ETF' : ''}`);
    add('Currency', cur === 'ILS' ? 'Israeli shekels (₪), listed in Tel Aviv' : cur);
    add('Price', `${px(P, sym)} (last close ${s.last_close_date || ''})`);
    add('Returns', `1 day ${sgn(s.change_1d, 2)}, 1 month ${sgn(s.return_1m)}, 6 months ${sgn(det.return_6m)}, YTD ${sgn(s.return_ytd)}, 1 year ${sgn(s.return_1y)}${isNum(det.return_5y) ? ', 5 years ' + sgn(det.return_5y, 0) : ''}`);
    if (etf) {
      add('ETF category', [s.etf_group, s.category].filter(Boolean).join(' · '));
      add('Expense ratio', isNum(s.expense_ratio) ? s.expense_ratio.toFixed(2) + '% a year' : null);
      add('Assets under management', big(s.aum, '$'));
    } else {
      add('Sector', [s.sector, s.industry].filter(Boolean).join(' · '));
      add('Market cap', big(s.market_cap, sym));
      add('P/E (trailing)', isNum(s.pe) ? s.pe.toFixed(1) : 'n/a (no profits or not reported)');
      add('Forward P/E', isNum(det.forward_pe) ? det.forward_pe.toFixed(1) : null);
    }
    add('Dividend yield', isNum(s.dividend_yield) && s.dividend_yield > 0 ? s.dividend_yield.toFixed(2) + '%' : 'none');
    add('Beta', isNum(det.beta) ? det.beta.toFixed(2) : null);
    add('Site themes', (s.themes || []).join(', ') || null);
    add('What it does', x.does || (det.summary ? String(det.summary).slice(0, 260) : null));
    add('Good point', x.good || null);
    add('Risk point', x.bad || null);
    add('Moving averages', `20-day ${px(sma20, sym)} (price ${sgn(pct(P, sma20))} vs it), 50-day ${px(sma50, sym)} (${sgn(pct(P, sma50))}), 200-day ${px(sma200, sym)} (${sgn(pct(P, sma200))})`);
    if (isNum(sma50) && isNum(sma200)) add('Trend', sma50 > sma200 ? '50-day average is ABOVE the 200-day (uptrend signal)' : '50-day average is BELOW the 200-day (downtrend signal)');
    add('RSI(14)', isNum(rsi) ? `${rsi.toFixed(1)}${rsi >= 70 ? ' (overbought zone)' : rsi <= 30 ? ' (oversold zone)' : ''}` : null);
    add('52-week range', `low ${px(lo52, sym)} / high ${px(hi52, sym)}; price is ${sgn(pct(P, hi52))} from the high and ${sgn(pct(P, lo52))} above the low`);
    add('ATR(14) (avg daily move)', isNum(atr) ? `${px(atr, sym)} = ${atrPct.toFixed(2)}% of the price per day` : null);
    add('Support (recent swing lows)', lv.support.length ? lv.support.map((v) => px(v, sym)).join(', ') : 'none below the price in the last year');
    add('Resistance (recent swing highs)', lv.resistance.length ? lv.resistance.map((v) => px(v, sym)).join(', ') : 'none above: trading near its 1-year highs');
    add('Max drawdown (1 year)', sgn(mdd));
    if (s.earnings_date && isNum(earnDays) && earnDays >= 0) add('Next earnings', `${s.earnings_date}${s.earnings_est ? ' (estimated)' : ''}, in ${earnDays} days${earnSoon && horizon === 'swing' ? ', INSIDE this swing-trade window (big-move risk)' : ''}`);
    if (s.div_pay_date) add('Next dividend payment', s.div_pay_date);
    news.forEach((n, i) => add(`Headline ${i + 1}`, `${String(n.title).slice(0, 150)}${n.publisher ? ' (' + n.publisher + ')' : ''}${n.date ? ', ' + String(n.date).slice(0, 10) : ''}`));
    if (isNum(ownedAt)) add('User already owns it', `bought at ${px(ownedAt, sym)}: ${sgn(pct(P, ownedAt))} vs. the current price`);

    // ----- candidate levels (fixed rules) -----
    const a = isNum(atr) && atr > 0 ? atr : P * 0.02;
    const stops = [], targets = [], entries = [];
    const okStop = (v) => isNum(v) && v > P * 0.4 && v < P * 0.995;
    const pushU = (arr, o, tol) => { if (!arr.some((y) => Math.abs(y.price / o.price - 1) < tol)) arr.push(o); };
    if (lv.support[0] && okStop(lv.support[0] - 0.5 * a)) pushU(stops, { price: lv.support[0] - 0.5 * a, rule: `nearest support ${px(lv.support[0], sym)} − 0.5×ATR`, key: 'support' }, 0.004);
    if (okStop(P - H.atrK * a)) pushU(stops, { price: P - H.atrK * a, rule: `price − ${H.atrK}×ATR (${H.atrK} × ${px(a, sym)})`, key: 'atr' }, 0.004);
    if (horizon === 'swing' && isNum(sma50) && okStop(sma50 - 0.5 * a)) pushU(stops, { price: sma50 - 0.5 * a, rule: `just below the 50-day average ${px(sma50, sym)} (− 0.5×ATR)`, key: 'sma' }, 0.004);
    if (horizon === 'long' && isNum(sma200) && okStop(sma200 - 0.5 * a)) pushU(stops, { price: sma200 - 0.5 * a, rule: `just below the 200-day average ${px(sma200, sym)} (− 0.5×ATR)`, key: 'sma' }, 0.004);
    if (lv.support[1] && okStop(lv.support[1] - 0.5 * a)) pushU(stops, { price: lv.support[1] - 0.5 * a, rule: `second support ${px(lv.support[1], sym)} − 0.5×ATR`, key: 'support2' }, 0.004);
    if (horizon === 'long') pushU(stops, { price: P * 0.85, rule: 'max loss −15% from the price', key: 'maxloss' }, 0.004);
    if (!stops.length) stops.push({ price: P - H.atrK * a, rule: `price − ${H.atrK}×ATR`, key: 'atr' });
    stops.sort((p, q) => q.price - p.price).forEach((o, i) => { o.id = 'S' + (i + 1); });

    lv.resistance.forEach((v, i) => pushU(targets, { price: v, rule: i === 0 ? 'nearest resistance (swing high)' : 'next resistance (swing high)', key: 'res' + i }, 0.01));
    if (isNum(hi52) && hi52 > P * 1.005) pushU(targets, { price: hi52, rule: '52-week high', key: 'hi52' }, 0.01);
    if (!targets.length) targets.push({ price: P + 4 * a, rule: 'price + 4×ATR (no resistance overhead: at its highs)', key: 'atr' });
    targets.sort((p, q) => p.price - q.price).forEach((o, i) => { o.id = 'T' + (i + 1); });

    entries.push({ id: 'E0', price: P, rule: 'buy now at the current price', key: 'now' });
    const ent = [];
    lv.support.forEach((v, i) => { if (v > P * 0.75) pushU(ent, { price: v, rule: i === 0 ? 'pullback to nearest support' : 'pullback to deeper support', key: 'sup' + i }, 0.008); });
    const maE = horizon === 'swing' ? sma50 : sma200;
    if (isNum(maE) && maE < P * 0.995 && maE > P * 0.75) pushU(ent, { price: maE, rule: `pullback to the ${horizon === 'swing' ? '50' : '200'}-day average`, key: 'ma' }, 0.008);
    ent.sort((p, q) => q.price - p.price).forEach((o, i) => { o.id = 'E' + (i + 1); entries.push(o); });

    const rr = stops.map((o) => ({ stop_id: o.id, r2: r2(P + 2 * (P - o.price)), r3: r2(P + 3 * (P - o.price)) }));
    const round = (arr) => arr.map((o) => ({ id: o.id, price: r2(o.price), rule: o.rule, key: o.key }));
    return {
      tk, name: s.name || tk, cur, sym, price: P, horizon, ownedAt: isNum(ownedAt) ? ownedAt : null, etf,
      asOf: s.last_close_date || '', atr: a, atrPct, rsi, sma20, sma50, sma200, hi52, lo52, earnDays, earnSoon,
      earnDate: s.earnings_date || null,
      facts: F,
      levels: { stops: round(stops), targets: round(targets), entries: round(entries), rr },
    };
  }

  // ---------- turning the Judge's picks into a checked plan ----------
  function resolvePlan(pack, j) {
    const P = pack.price, L = pack.levels, H = HORIZON[pack.horizon];
    const byId = (id) => [...L.stops, ...L.targets, ...L.entries].find((o) => o.id === id) || null;
    const notes = [];
    const owned = isNum(pack.ownedAt);
    const plan = { verdict: j.verdict, kind: '', entry: null, stop: null, tp1: null, tp2: null, trigger: null, exit: null, notes, rr: null, size: null };
    const rTarget = (id, entry, stop) => (id === 'R2' || id === 'R3') && isNum(stop)
      ? { id, price: r2(entry + (id === 'R2' ? 2 : 3) * (entry - stop)), rule: `${id === 'R2' ? '2' : '3'}:1 reward/risk: entry + ${id === 'R2' ? '2' : '3'} × (entry − stop)` }
      : byId(id);
    // A stop must sit below the entry by at least a normal day's noise: 1×ATR for a swing trade, 2×ATR long-term.
    const minRisk = (pack.horizon === 'swing' ? 1 : 2) * pack.atr;
    const pickStop = (entry) => {
      const st = j.stop_loss_id ? byId(j.stop_loss_id) : null;
      const ok = (o) => o.price <= entry - minRisk && o.price > entry - 6 * pack.atr && o.price > entry * 0.6;
      if (st && ok(st)) return st;
      const def = (entry === P && L.stops.find((o) => o.key === 'atr' && ok(o))) || L.stops.find(ok);
      const fb = def || { id: 'rule', price: r2(entry - H.atrK * pack.atr), rule: `entry − ${H.atrK}×ATR` };
      const why = !st ? 'The Judge didn’t pick a stop' : st.price >= entry ? `The Judge’s stop (${st.id} at ${px(st.price, pack.sym)}) wasn’t below the entry` : st.price > entry - minRisk ? `The Judge’s stop (${st.id} at ${px(st.price, pack.sym)}) was closer to the entry than ${pack.horizon === 'swing' ? '1' : '2'}×ATR (normal daily noise)` : `The Judge’s stop (${st.id} at ${px(st.price, pack.sym)}) was too far below the entry`;
      notes.push(`${why}, so the rule default ${fb.id !== 'rule' ? fb.id + ' ' : ''}(${fb.rule}) is used.`);
      return fb;
    };
    const pickTargets = (entry, stop) => {
      const floor = Math.max(entry, P) * 1.003;
      let t1 = j.take_profit_1_id ? rTarget(j.take_profit_1_id, entry, stop.price) : null;
      if (!t1 || !(t1.price > floor)) {
        const bad = t1;
        t1 = rTarget('R2', entry, stop.price);
        if (!(t1.price > floor)) t1 = L.targets.find((o) => o.price > floor) || null;
        notes.push(bad ? `Take-profit 1 (${bad.id} at ${px(bad.price, pack.sym)}) wasn’t above the price, so the 2:1 reward/risk target is used.` : 'The Judge didn’t pick a valid take-profit, so the 2:1 reward/risk target is used.');
      }
      let t2 = j.take_profit_2_id ? rTarget(j.take_profit_2_id, entry, stop.price) : null;
      if (t1 && (!t2 || !(t2.price > t1.price * 1.003))) {
        const cands = [...L.targets, rTarget('R2', entry, stop.price), rTarget('R3', entry, stop.price)].filter((o) => o && o.price > t1.price * 1.003).sort((a, b) => a.price - b.price);
        const was = t2;
        t2 = cands[0] || null;
        if (was) notes.push(`Take-profit 2 (${was.id}) wasn’t beyond take-profit 1, so ${t2 ? `the next level up (${t2.id}) is used` : 'there is only one take-profit'}.`);
      }
      return [t1, t2];
    };

    if (j.verdict === 'Sell / avoid' && !owned) {
      plan.kind = 'avoid';
      let tr = j.buy_trigger_id ? byId(j.buy_trigger_id) : null;
      if (tr && tr.id === 'E0') tr = null;
      if (!tr) { tr = L.entries.find((o) => o.id !== 'E0') || L.targets[0] || null; if (tr) notes.push('The Judge didn’t name a buy level, so the nearest support/resistance rule is shown.'); }
      if (tr) plan.trigger = { ...tr, dir: tr.price < P ? 'below' : 'above' };
      return plan;
    }
    if (j.verdict === 'Sell / avoid' && owned) {
      plan.kind = 'exit';
      const xp = j.exit_plan || { action: 'sell_now' };
      let lvl = xp.action === 'sell_on_bounce' && xp.level_id ? byId(xp.level_id) : null;
      if (lvl && !(lvl.price > P * 1.003)) { notes.push(`The bounce level ${lvl.id} wasn’t above the price, so the plan is to sell now.`); lvl = null; }
      plan.exit = lvl ? { action: 'sell_on_bounce', level: lvl } : { action: 'sell_now', level: null };
      plan.entry = P;
      if (lvl) plan.stop = pickStop(P); // safety stop while waiting for the bounce
      return plan;
    }
    // Buy, or Hold / wait (with or without a position)
    let entry = P, entryObj = L.entries[0];
    if (!owned) {
      const want = j.entry_plan && j.entry_plan.entry_id ? byId(j.entry_plan.entry_id) : null;
      const waiting = j.entry_plan && j.entry_plan.action === 'wait_for_pullback';
      if (want && want.id !== 'E0' && (waiting || j.verdict === 'Hold / wait')) { entry = want.price; entryObj = want; }
      else if (j.verdict === 'Hold / wait') {
        const e1 = L.entries.find((o) => o.id !== 'E0');
        if (e1) { entry = e1.price; entryObj = e1; notes.push(`“Wait” with no pullback level named: using the nearest buy zone ${e1.id} (${e1.rule}).`); }
      }
    }
    plan.kind = owned ? (j.verdict === 'Buy' ? 'add' : 'hold') : entry < P ? 'wait' : 'buy';
    plan.entry = entry; plan.entryObj = entryObj;
    plan.stop = pickStop(entry);
    [plan.tp1, plan.tp2] = pickTargets(entry, plan.stop);
    const risk = entry - plan.stop.price;
    if (plan.tp1 && risk > 0) plan.rr = (plan.tp1.price - entry) / risk;
    if (isNum(plan.rr) && plan.rr < 1) notes.push(`Heads-up: take-profit 1 pays only ${plan.rr.toFixed(1)}× what the stop risks${plan.tp2 ? `; take-profit 2 pays ${((plan.tp2.price - entry) / risk).toFixed(1)}×` : ''}.`);
    if (risk > 0) {
      const acct = 10000;
      plan.size = { acct, risk, lo: Math.floor((acct * 0.01) / risk), hi: Math.floor((acct * 0.02) / risk), cap: Math.floor(acct / entry) };
    }
    return plan;
  }

  // ---------- state ----------
  const prefs = ld(K_PREFS, { horizon: 'swing' });
  const S = {
    tk: '', horizon: prefs.horizon === 'long' ? 'long' : 'swing', owned: false, ownedAt: '',
    running: false, rounds: [], judge: null, plan: null, pack: null, error: null, ctrl: null, meta: null, done: null, viewing: null,
  };

  function render($app, arg, query) {
    const qtk = query && query.get('tk');
    if (qtk && ST.stock(qtk.toUpperCase()) && !S.running && qtk.toUpperCase() !== S.tk) { S.tk = qtk.toUpperCase(); resetResult(); }
    const qh = query && query.get('h');
    if (qh === 'swing' || qh === 'long') S.horizon = qh;
    const s = S.tk ? ST.stock(S.tk) : null;
    $app.innerHTML = `
      <div class="page-head"><div><h1>⚖️ AI Debate</h1><p>Name a stock and watch three AI agents fight it out: <b class="db-c-def">🛡️ the Defender</b> argues to buy, <b class="db-c-att">⚔️ the Attacker</b> argues against, and <b class="db-c-jud">⚖️ the Judge</b> rules with a stop-loss and take-profit.</p></div></div>
      <section class="panel db-setup">
        <form id="dbForm" autocomplete="off" novalidate>
          <div class="db-form">
            <div class="fld"><label for="dbTk">Stock or ETF</label><div class="tp-wrap"><input id="dbTk" placeholder="e.g. NVDA, VOO, LUMI.TA" value="${esc(S.tk)}" spellcheck="false" autocapitalize="characters"></div><small class="muted" id="dbTkInfo">${s ? esc(s.name) + ' · ' + esc(px(s.price, symOf(s.currency))) : ''}</small></div>
            <div class="fld"><label id="dbHzL">Time horizon</label><div class="seg db-hz" role="radiogroup" aria-labelledby="dbHzL">
              ${Object.entries(HORIZON).map(([k, h]) => `<button type="button" role="radio" aria-checked="${S.horizon === k}" data-hz="${k}" class="${S.horizon === k ? 'on' : ''}">${h.label}<small>${h.sub}</small></button>`).join('')}
            </div></div>
            <div class="fld db-own"><label class="db-own-l"><input type="checkbox" id="dbOwn"${S.owned ? ' checked' : ''}> I already own it at</label>
              <div class="db-own-row"><span class="ccy-tag" id="dbOwnSym">${s ? symOf(s.currency) : '$'}</span><input id="dbOwnAt" type="number" inputmode="decimal" min="0" step="any" placeholder="buy price" value="${esc(S.ownedAt)}"${S.owned ? '' : ' disabled'}></div></div>
          </div>
          <p class="form-err" id="dbErr" role="alert"></p>
          <div class="toolbar db-go-row"><button class="btn primary" type="submit" id="dbGo"${S.running ? ' disabled' : ''}>⚔️ Start the debate</button><span class="muted fine">5 AI turns · about 30–60 seconds</span></div>
        </form>
      </section>
      <div id="dbOut">${outHtml()}</div>
      <section class="panel db-hist" id="dbHist">${histHtml()}</section>`;
    bind($app);
    if (S.running) scrollArena(false);
  }

  function resetResult() { S.judging = false; S.rounds = []; S.judge = null; S.plan = null; S.pack = null; S.error = null; S.meta = null; S.done = null; S.viewing = null; }

  function bind($app) {
    const tk = document.getElementById('dbTk');
    const info = () => {
      const s = ST.stock(tk.value.trim().toUpperCase());
      document.getElementById('dbTkInfo').textContent = s ? `${s.name} · ${px(s.price, symOf(s.currency))}` : tk.value.trim() ? 'Not on the site' : '';
      document.getElementById('dbOwnSym').textContent = s ? symOf(s.currency) : '$';
    };
    ST.tickerPicker(tk, () => { info(); });
    tk.addEventListener('input', info);
    $app.querySelectorAll('[data-hz]').forEach((b) => b.addEventListener('click', () => {
      S.horizon = b.dataset.hz; sv(K_PREFS, { horizon: S.horizon });
      $app.querySelectorAll('[data-hz]').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    }));
    const own = document.getElementById('dbOwn'), ownAt = document.getElementById('dbOwnAt');
    own.addEventListener('change', () => { S.owned = own.checked; ownAt.disabled = !own.checked; if (own.checked) ownAt.focus(); });
    ownAt.addEventListener('input', () => { S.ownedAt = ownAt.value; });
    document.getElementById('dbForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = document.getElementById('dbErr'); err.textContent = '';
      const t = tk.value.trim().toUpperCase();
      if (!ST.stock(t)) { err.textContent = t ? `${t} isn’t on the site. Pick a ticker from the list.` : 'Pick a stock or ETF first.'; tk.focus(); return; }
      let at = null;
      if (own.checked) { at = parseFloat(ownAt.value); if (!(at > 0)) { err.textContent = 'Enter the price you bought at.'; ownAt.focus(); return; } }
      S.tk = t; S.owned = own.checked; S.ownedAt = ownAt.value;
      start(t, S.horizon, at);
    });
    bindOut();
    bindHist();
  }

  // ---------- running a debate ----------
  async function start(tk, horizon, ownedAt) {
    if (S.running) return;
    resetResult();
    S.running = true;
    paintOut(); setGo();
    let pack;
    try { pack = await buildPack(tk, horizon, ownedAt); } catch (e) { S.running = false; S.error = e.message; paintOut(); setGo(); return; }
    S.pack = pack;
    paintOut();
    scrollArena(true);
    const ctrl = new AbortController(); S.ctrl = ctrl;
    try {
      if (navigator.onLine === false) throw new Error('You seem to be offline. Check your connection and try again.');
      let res;
      try {
        res = await fetch(AI_BASE + '/debate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
          body: JSON.stringify({ ticker: tk, horizon, owned_at: pack.ownedAt, currency_symbol: pack.sym, facts: pack.facts, levels: { stops: pack.levels.stops, targets: pack.levels.targets, entries: pack.levels.entries, rr: pack.levels.rr } }),
        });
      } catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Couldn’t reach the AI service. Check your connection, or try again in a minute.'); }
      if (!res.ok) { let j = null; try { j = await res.json(); } catch (e) { /* not JSON */ } throw new Error((j && j.message) || `The AI service had a problem (error ${res.status}).`); }
      await readSse(res, onEvent);
      if (!S.judge && !S.error) throw new Error('The debate ended early. Please try again.');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      S.error = (e && e.message) || 'Something went wrong. Please try again.';
    } finally {
      if (S.ctrl === ctrl) S.ctrl = null;
      S.running = false;
      S.rounds.forEach((r) => { r.live = false; });
      paintOut(); setGo();
    }
    if (S.judge && S.plan) { saveHistory(); paintHist(); const v = document.getElementById('dbVerdict'); if (v) v.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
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
    if (j.ev === 'meta') { S.meta = j; return; }
    if (j.ev === 'start') {
      S.rounds.forEach((r) => { r.live = false; });
      if (j.role !== 'judge') S.rounds.push({ round: j.round, role: j.role, kind: j.kind, text: '', live: true });
      else S.judging = true;
      paintArena(); scrollArena(true); return;
    }
    if (j.ev === 't') {
      const r = S.rounds.find((x) => x.round === j.round);
      if (r) { r.text += j.t; paintRound(r); }
      return;
    }
    if (j.ev === 'end') { const r = S.rounds.find((x) => x.round === j.round); if (r) { r.text = j.text; r.live = false; paintRound(r); } return; }
    if (j.ev === 'judge') { S.judging = false; S.judge = j.judge; S.plan = resolvePlan(S.pack, j.judge); paintOut(); return; }
    if (j.ev === 'done') { S.done = j; paintOut(); return; }
    if (j.ev === 'error') { S.judging = false; S.error = j.message || 'The debate was cut off. Please try again.'; }
  }
  function setGo() { const b = document.getElementById('dbGo'); if (b) { b.disabled = S.running; b.textContent = S.running ? '⏳ Debating…' : '⚔️ Start the debate'; } }

  // ---------- output ----------
  function cur() { return S.viewing || S; }
  function outHtml() {
    const c = cur();
    if (!c.pack && !S.running && !S.error) return '';
    if (!c.pack && S.error) return `<div class="notice"><span aria-hidden="true">⚠️</span><span>${esc(S.error)}</span></div>`;
    if (!c.pack) return '<div class="loading" style="padding:28px 0">Building the facts pack…</div>';
    const p = c.pack;
    const hz = HORIZON[p.horizon];
    return `
      ${S.viewing ? `<div class="notice info db-viewing"><span aria-hidden="true">🕘</span><span>Saved debate from <b>${esc(ST.fmtWhen(S.viewing.at))}</b>. Prices may have moved since. <button class="btn sm" type="button" data-db-close-view>Close</button></span></div>` : ''}
      <section class="panel db-arena-wrap">
        <div class="db-arena-head">
          <div class="db-vs"><a class="db-tk" href="#/stock/${encodeURIComponent(p.tk)}">${esc(p.tk)}</a><span class="db-name">${esc(p.name)}</span></div>
          <div class="db-chips"><span class="chip sm">${esc(px(p.price, p.sym))}</span><span class="chip sm">${hz.label}</span>${isNum(p.ownedAt) ? `<span class="chip sm">Own @ ${esc(px(p.ownedAt, p.sym))}</span>` : ''}${p.earnSoon && p.earnDays != null ? `<span class="chip sm db-chip-warn">📅 Earnings in ${p.earnDays}d</span>` : ''}</div>
        </div>
        <div class="db-arena" id="dbArena" aria-live="polite">${arenaHtml(c)}</div>
        ${S.error && !S.viewing ? `<div class="notice db-err"><span aria-hidden="true">⚠️</span><span>${esc(S.error)} <button class="btn sm" type="button" data-db-again>Try again</button></span></div>` : ''}
      </section>
      ${c.judge && c.plan ? verdictHtml(c) : ''}
      ${factsHtml(p)}`;
  }
  function arenaHtml(c) {
    const rounds = c.rounds || [];
    let h = rounds.map(roundHtml).join('');
    if (S.running && !S.viewing && !S.error) {
      if (S.judging) h += `<div class="db-msg judge pending"><div class="db-av" aria-hidden="true">⚖️</div><div class="db-bubble"><div class="db-who">The Judge <span>weighing both sides</span></div><span class="typing" aria-label="The Judge is deciding"><i></i><i></i><i></i></span></div></div>`;
      else if (!rounds.length) h += '<div class="db-wait"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span> The agents are reading the facts…</div>';
    }
    return h;
  }
  function roundHtml(r) {
    const R = ROLES[r.role];
    const n = r.round <= 2 ? 'Opening' : 'Rebuttal';
    return `<div class="db-msg ${r.role}${r.live ? ' live' : ''}" data-round="${r.round}"><div class="db-av" aria-hidden="true">${R.icon}</div><div class="db-bubble"><div class="db-who">${R.name} <span>${n} · ${R.tag}</span></div><div class="db-text">${r.text ? md(r.text) : '<span class="typing" aria-label="typing"><i></i><i></i><i></i></span>'}</div></div></div>`;
  }
  function paintRound(r) {
    const el = document.querySelector(`.db-msg[data-round="${r.round}"]`);
    if (!el || S.viewing) { paintArena(); return; }
    el.classList.toggle('live', !!r.live);
    el.querySelector('.db-text').innerHTML = md(r.text);
    scrollArena(false);
  }
  function paintArena() { const a = document.getElementById('dbArena'); if (a && !S.viewing) a.innerHTML = arenaHtml(S); }
  function paintOut() { const o = document.getElementById('dbOut'); if (o) { o.innerHTML = outHtml(); bindOut(); } }
  let lastScroll = 0;
  function scrollArena(force) {
    const a = document.getElementById('dbArena'); if (!a) return;
    const last = a.lastElementChild; if (!last) return;
    const r = last.getBoundingClientRect();
    const now = Date.now();
    if (!force && now - lastScroll < 400) return;
    if (force || r.bottom > window.innerHeight - 40) { lastScroll = now; window.scrollBy({ top: r.bottom - window.innerHeight + 90, behavior: 'smooth' }); }
  }

  const SC_ROWS = [['business_quality', 'Business quality'], ['valuation', 'Valuation'], ['trend_momentum', 'Trend / momentum'], ['risk', 'Risk']];
  const winner = (w) => (w === 'defender' ? '<span class="db-win def">🛡️ Defender</span>' : w === 'attacker' ? '<span class="db-win att">⚔️ Attacker</span>' : '<span class="db-win tie">🤝 Tie</span>');
  function verdictHtml(c) {
    const j = c.judge, p = c.pack, plan = c.plan, sym = p.sym;
    const vcls = j.verdict === 'Buy' ? 'buy' : j.verdict === 'Sell / avoid' ? 'sell' : 'hold';
    const vtxt = isNum(p.ownedAt) ? (j.verdict === 'Buy' ? 'Buy more' : j.verdict === 'Hold / wait' ? 'Hold' : 'Sell') : j.verdict;
    let planHtml = '';
    if (plan.kind === 'avoid') {
      planHtml = plan.trigger ? `<div class="db-trigger"><span class="db-k">What would make it a buy</span><b class="num">${plan.trigger.dir === 'below' ? 'A pullback to' : 'A breakout above'} ${esc(px(plan.trigger.price, sym))}</b><span class="muted">${esc(plan.trigger.id)}: ${esc(plan.trigger.rule)} · ${sgn(pct(plan.trigger.price, p.price))} from now</span></div>` : '';
    } else if (plan.kind === 'exit') {
      planHtml = `<div class="db-trigger exit"><span class="db-k">Exit plan</span><b class="num">${plan.exit.action === 'sell_on_bounce' ? `Sell into a bounce to ${esc(px(plan.exit.level.price, sym))}` : `Sell now at about ${esc(px(p.price, sym))}`}</b><span class="muted">${plan.exit.action === 'sell_on_bounce' ? `${esc(plan.exit.level.id)}: ${esc(plan.exit.level.rule)}; but get out if it closes below the stop ${esc(px(plan.stop.price, sym))}` : `You’re ${sgn(pct(p.price, p.ownedAt))} on the position`}</span></div>` + ladderHtml(p, plan);
    } else {
      const ep = plan.kind === 'wait' ? `Wait for a pullback to <b class="num">${esc(px(plan.entry, sym))}</b> (${esc(plan.entryObj.rule)}, ${sgn(pct(plan.entry, p.price))})` : plan.kind === 'hold' ? 'Keep the position, with a stop under it' : plan.kind === 'add' ? 'Add at the current price' : `Buy now at about <b class="num">${esc(px(p.price, sym))}</b>`;
      planHtml = `<div class="db-entry"><span class="db-k">Entry plan</span><span>${ep}${j.entry_plan && j.entry_plan.note ? ` <span class="muted">· ${esc(j.entry_plan.note)}</span>` : ''}</span></div>` + ladderHtml(p, plan) +
        (plan.size ? `<p class="db-size">📏 Many traders risk only 1–2% of their account per trade. With this stop (${esc(px(plan.size.risk, sym))} a share below the entry), that means at most ${plan.size.lo >= plan.size.cap ? `<b>${plan.size.cap} shares per ${sym}10,000</b> account: the risk rule would allow more, but ${plan.size.cap} is all ${sym}10,000 buys` : `<b>${plan.size.lo}${plan.size.hi > plan.size.lo ? '–' + Math.min(plan.size.hi, plan.size.cap) : ''} shares per ${sym}10,000</b> account${plan.size.hi > plan.size.cap ? ` (the whole ${sym}10,000 only buys ${plan.size.cap})` : ''}`}.</p>` : '');
    }
    const canAlert = plan.stop || plan.tp1 || plan.trigger || (plan.exit && plan.exit.level);
    return `<section class="panel db-verdict ${vcls}" id="dbVerdict" aria-labelledby="dbVerdictH">
      <div class="db-v-top">
        <div class="db-badge ${vcls}"><span class="db-badge-k">⚖️ Verdict</span><b id="dbVerdictH">${esc(vtxt)}</b><span class="db-conf">${esc(j.confidence)} confidence</span></div>
        <div class="db-v-head">${j.headline ? `<p class="db-headline">${esc(j.headline)}</p>` : ''}
          <table class="db-score"><caption class="sr-only">Scorecard</caption><tbody>${SC_ROWS.map(([k, l]) => `<tr><th scope="row">${l}</th><td>${winner(j.scorecard[k])}</td></tr>`).join('')}<tr class="db-overall"><th scope="row">Overall winner</th><td>${winner(j.overall_winner)}</td></tr></tbody></table>
        </div>
      </div>
      ${planHtml}
      ${plan.notes.length ? `<p class="db-note">ℹ️ ${plan.notes.map(esc).join(' ')}</p>` : ''}
      <div class="db-why"><h3>Why</h3><p>${esc(j.reasoning)}</p>${j.what_would_change_my_mind ? `<p class="db-flip"><b>What would change my mind:</b> ${esc(j.what_would_change_my_mind)}</p>` : ''}</div>
      <div class="db-actions">
        ${canAlert ? '<button class="btn" type="button" data-db-alerts>🔔 Set alerts at stop &amp; targets</button>' : ''}
        <a class="btn" href="#/practice?buy=${encodeURIComponent(p.tk)}" data-db-practice>🎮 Try it in Practice</a>
        <button class="btn" type="button" data-db-coach>🎩 Ask the Value Coach</button>
        <button class="btn primary" type="button" data-db-again>↻ Debate again</button>
      </div>
      <p class="db-alert-msg fine" id="dbAlertMsg" role="status"></p>
      <p class="db-disc">AI debate for learning, not financial advice.${c.done && isNum(c.done.neurons) ? ` <span class="muted">· ${c.done.calls} AI calls · ≈${Math.round(c.done.neurons)} neurons</span>` : ''}</p>
    </section>`;
  }

  /** Vertical price ladder: TP2, TP1, current price, entry, stop (and the user's buy price), with % from now. */
  function ladderHtml(p, plan) {
    const sym = p.sym, P = p.price;
    const rows = [];
    if (plan.tp2) rows.push({ cls: 'tp', k: 'Take-profit 2', v: plan.tp2.price, sub: `${plan.tp2.id} · ${plan.tp2.rule}` });
    if (plan.tp1) rows.push({ cls: 'tp', k: 'Take-profit 1', v: plan.tp1.price, sub: `${plan.tp1.id} · ${plan.tp1.rule}` });
    if (plan.exit && plan.exit.level) rows.push({ cls: 'tp', k: 'Sell zone', v: plan.exit.level.price, sub: `${plan.exit.level.id} · ${plan.exit.level.rule}` });
    rows.push({ cls: 'now', k: 'Price now', v: P, sub: `last close ${p.asOf}` });
    if (isNum(plan.entry) && Math.abs(plan.entry / P - 1) > 0.001) rows.push({ cls: 'entry', k: 'Entry', v: plan.entry, sub: plan.entryObj ? `${plan.entryObj.id} · ${plan.entryObj.rule}` : '' });
    if (isNum(p.ownedAt)) rows.push({ cls: 'own', k: 'You bought', v: p.ownedAt, sub: `${sgn(pct(P, p.ownedAt))} since` });
    if (plan.stop) rows.push({ cls: 'stop', k: 'Stop-loss', v: plan.stop.price, sub: `${plan.stop.id === 'rule' ? 'rule' : plan.stop.id} · ${plan.stop.rule}` });
    rows.sort((a, b) => b.v - a.v);
    const hi = Math.max(...rows.map((r) => r.v)), lo = Math.min(...rows.map((r) => r.v));
    const span = hi - lo || 1;
    const H = Math.max(240, rows.length * 52), gap = 48;
    // place by price, then push apart so labels never overlap
    let ys = rows.map((r) => 14 + ((hi - r.v) / span) * (H - 28));
    for (let i = 1; i < ys.length; i++) if (ys[i] - ys[i - 1] < gap) ys[i] = ys[i - 1] + gap;
    const over = ys[ys.length - 1] - (H - 14);
    const total = over > 0 ? H + over : H;
    const entry = isNum(plan.entry) ? plan.entry : P;
    const band = (a, b, cls) => { const y1 = 14 + ((hi - Math.max(a, b)) / span) * (H - 28), y2 = 14 + ((hi - Math.min(a, b)) / span) * (H - 28); return `<div class="db-band ${cls}" style="top:${y1.toFixed(1)}px;height:${Math.max(2, y2 - y1).toFixed(1)}px"></div>`; };
    return `<div class="db-ladder-wrap">
      <div class="db-ladder" style="height:${total.toFixed(0)}px" role="img" aria-label="Price ladder: ${rows.map((r) => `${r.k} ${px(r.v, sym)}`).join(', ')}">
        <div class="db-rail">${plan.tp1 ? band(entry, plan.tp1.price, 'gain') : ''}${plan.stop ? band(entry, plan.stop.price, 'loss') : ''}</div>
        ${rows.map((r, i) => `<div class="db-rung ${r.cls}" style="top:${ys[i].toFixed(1)}px"><span class="db-tick" style="--dy:${(14 + ((hi - r.v) / span) * (H - 28) - ys[i]).toFixed(1)}px"></span><span class="db-rk">${esc(r.k)}</span><b class="num">${esc(px(r.v, sym))}</b><span class="db-rp num">${r.cls === 'now' ? 'now' : sgn(pct(r.v, P))}</span><span class="db-rs">${esc(r.sub)}</span></div>`).join('')}
      </div>
      ${isNum(plan.rr) ? `<div class="db-rr"><span class="db-k">Reward / risk</span><b class="num">${plan.rr.toFixed(1)} : 1</b><span class="muted">gain to take-profit 1 ÷ loss to the stop, from the entry</span></div>` : ''}
    </div>`;
  }

  function factsHtml(p) {
    const L = p.levels;
    const lvRow = (o, kind) => `<tr><td><b>${esc(o.id)}</b></td><td class="num">${esc(px(o.price, p.sym))}</td><td class="num">${o.id === 'E0' ? 'now' : sgn(pct(o.price, p.price))}</td><td>${esc(o.rule)}</td></tr>`;
    return `<details class="panel db-facts"><summary>📋 Facts &amp; candidate levels the agents got</summary>
      <div class="db-facts-grid">
        <div><h3>Facts pack</h3><dl>${p.facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl></div>
        <div><h3>Candidate levels <span class="muted fine">(the Judge must pick by ID)</span></h3>
          <p class="fine">ATR = average absolute daily move over the last 14 closes = <b>${esc(px(p.atr, p.sym))}</b>${isNum(p.atrPct) ? ` (${p.atrPct.toFixed(2)}%)` : ''}. Support/resistance = 1-year swing lows/highs.</p>
          <div class="table-wrap flat"><table class="xt db-lv"><thead><tr><th class="l">ID</th><th>Price</th><th>vs now</th><th class="l">Rule</th></tr></thead><tbody>
          <tr class="db-lv-h"><td colspan="4">Stop-loss</td></tr>${L.stops.map((o) => lvRow(o)).join('')}
          <tr class="db-lv-h"><td colspan="4">Take-profit</td></tr>${L.targets.map((o) => lvRow(o)).join('')}
          <tr><td><b>R2</b></td><td colspan="3">2:1 reward/risk target: entry + 2 × (entry − stop)</td></tr>
          <tr><td><b>R3</b></td><td colspan="3">3:1 reward/risk target: entry + 3 × (entry − stop)</td></tr>
          <tr class="db-lv-h"><td colspan="4">Entry</td></tr>${L.entries.map((o) => lvRow(o)).join('')}
          </tbody></table></div>
        </div>
      </div></details>`;
  }

  function bindOut() {
    const out = document.getElementById('dbOut'); if (!out) return;
    out.querySelectorAll('[data-db-again]').forEach((b) => b.addEventListener('click', () => {
      const c = cur(); const p = c.pack;
      if (!p) return;
      S.viewing = null;
      start(p.tk, p.horizon, p.ownedAt);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }));
    const cv = out.querySelector('[data-db-close-view]');
    if (cv) cv.addEventListener('click', () => { S.viewing = null; paintOut(); });
    const al = out.querySelector('[data-db-alerts]');
    if (al) al.addEventListener('click', () => setAlerts(al));
    const co = out.querySelector('[data-db-coach]');
    if (co) co.addEventListener('click', askCoach);
  }

  async function setAlerts(btn) {
    const c = cur(), p = c.pack, plan = c.plan;
    const msg = document.getElementById('dbAlertMsg');
    if (!ST.alertsCall) { msg.textContent = 'The alerts module isn’t loaded.'; return; }
    const list = [];
    const verdict = c.judge.verdict;
    if (plan.stop && plan.kind !== 'avoid') list.push({ condition: 'below', value: plan.stop.price, note: `Debate stop-loss (${verdict})` });
    if (plan.tp1) list.push({ condition: 'above', value: plan.tp1.price, note: `Debate take-profit 1 (${verdict})` });
    if (plan.exit && plan.exit.level) list.push({ condition: 'above', value: plan.exit.level.price, note: 'Debate: sell-into-bounce level' });
    if (plan.kind === 'wait' && isNum(plan.entry)) list.push({ condition: 'below', value: plan.entry, note: 'Debate: pullback entry zone' });
    if (plan.trigger) list.push({ condition: plan.trigger.dir, value: plan.trigger.price, note: 'Debate: level that would make it a buy' });
    btn.disabled = true; msg.className = 'db-alert-msg fine'; msg.textContent = 'Setting alerts…';
    const done = [];
    try {
      for (const a of list) {
        await ST.alertsCall('/alerts', { method: 'POST', body: { ticker: p.tk, condition: a.condition, value: r2(a.value), note: a.note.slice(0, 120), repeat: false, currency: p.cur } });
        done.push(`${a.condition} ${px(a.value, p.sym)}`);
      }
      msg.className = 'db-alert-msg fine up';
      msg.innerHTML = `✓ ${done.length} alert${done.length === 1 ? '' : 's'} set: ${esc(done.join(', '))}. <a class="link" href="#/alerts">See alerts</a>`;
      ST.toast(`🔔 ${done.length} alert${done.length === 1 ? '' : 's'} set for ${p.tk}`);
    } catch (e) {
      msg.className = 'db-alert-msg fine down';
      msg.textContent = (done.length ? `Set ${done.length}, then: ` : '') + e.message;
      btn.disabled = false;
    }
  }

  function askCoach() {
    const c = cur(), p = c.pack, j = c.judge, plan = c.plan;
    const lv = plan.stop && plan.tp1 ? ` with a stop at ${px(plan.stop.price, p.sym)} and a first target at ${px(plan.tp1.price, p.sym)}` : '';
    ST.askCoach({
      label: `${p.tk} debate`, title: `AI debate on ${p.tk}`, stock: p.tk,
      question: `An AI debate on ${p.tk} (${HORIZON[p.horizon].label.toLowerCase()}) ended with the Judge saying "${j.verdict}" (${j.confidence} confidence)${lv}. The Judge said: "${j.reasoning.slice(0, 400)}" How would a long-term value investor look at ${p.tk}?`,
      starters: [`Is ${p.tk} a business I’d want to own for 10 years?`, 'Why do value investors care less about stop-losses?', `What would a margin of safety look like for ${p.tk}?`],
    });
  }

  // ---------- history (last 10, text only) ----------
  function saveHistory() {
    const p = S.pack;
    const item = {
      id: Math.random().toString(36).slice(2, 10), at: new Date().toISOString(),
      pack: { tk: p.tk, name: p.name, cur: p.cur, sym: p.sym, price: p.price, horizon: p.horizon, ownedAt: p.ownedAt, asOf: p.asOf, atr: p.atr, atrPct: p.atrPct, earnSoon: p.earnSoon, earnDays: p.earnDays, facts: p.facts, levels: p.levels },
      rounds: S.rounds.map((r) => ({ round: r.round, role: r.role, kind: r.kind, text: r.text })),
      judge: S.judge, plan: S.plan, done: S.done,
    };
    const h = ld(K_HIST, []);
    const list = Array.isArray(h) ? h : [];
    list.unshift(item);
    if (!sv(K_HIST, list.slice(0, HIST_MAX))) { while (list.length > 1) { list.pop(); if (sv(K_HIST, list.slice(0, HIST_MAX))) break; } }
  }
  function histHtml() {
    const h = ld(K_HIST, []);
    const list = Array.isArray(h) ? h.filter((x) => x && x.pack && x.judge) : [];
    return `<div class="panel-row"><h3>🕘 Past debates</h3>${list.length ? '<button class="btn sm ghost" type="button" data-db-clear>Clear</button>' : ''}</div>
      ${list.length ? `<ul class="db-hist-list">${list.map((x) => {
        const v = x.judge.verdict, cls = v === 'Buy' ? 'buy' : v === 'Sell / avoid' ? 'sell' : 'hold';
        const pl = x.plan || {};
        const lv = pl.stop && pl.tp1 ? `stop ${px(pl.stop.price, x.pack.sym)} · TP ${px(pl.tp1.price, x.pack.sym)}` : pl.trigger ? `buy ${pl.trigger.dir === 'below' ? '≤' : '≥'} ${px(pl.trigger.price, x.pack.sym)}` : '';
        return `<li><button type="button" class="db-hist-item" data-db-view="${esc(x.id)}"><b class="db-hist-tk">${esc(x.pack.tk)}</b><span class="db-pill ${cls}">${esc(v)}</span><span class="db-hist-sub">${esc(HORIZON[x.pack.horizon] ? HORIZON[x.pack.horizon].label : '')}${isNum(x.pack.ownedAt) ? ' · owned' : ''}${lv ? ' · ' + esc(lv) : ''}</span><span class="db-hist-at muted">${esc(ST.timeAgo ? ST.timeAgo(x.at) : x.at.slice(0, 10))}</span></button></li>`;
      }).join('')}</ul>` : '<p class="muted" style="margin:4px 0">Your last 10 debates will be saved here (on this device only).</p>'}`;
  }
  function paintHist() { const el = document.getElementById('dbHist'); if (el) { el.innerHTML = histHtml(); bindHist(); } }
  function bindHist() {
    const el = document.getElementById('dbHist'); if (!el) return;
    el.querySelectorAll('[data-db-view]').forEach((b) => b.addEventListener('click', () => {
      const x = (ld(K_HIST, []) || []).find((y) => y && y.id === b.dataset.dbView);
      if (!x) return;
      if (S.running) { ST.toast('Wait for the current debate to finish'); return; }
      S.viewing = { at: x.at, pack: x.pack, rounds: x.rounds, judge: x.judge, plan: x.plan, done: x.done };
      paintOut();
      const o = document.getElementById('dbOut'); if (o) o.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    const c = el.querySelector('[data-db-clear]');
    if (c) c.addEventListener('click', () => { if (!confirm('Clear your saved debates?')) return; sv(K_HIST, []); S.viewing = null; paintHist(); paintOut(); });
  }

  ST.debate = { buildPack, resolvePlan };
  ST.registerView('debate', { title: 'AI Debate', render });

  // ---------- Stock detail: "⚖️ Debate this stock" ----------
  ST.onStock((tk, root) => {
    const bar = root.querySelector('.detail-actions');
    if (!bar || !ST.stock(tk) || bar.querySelector('[data-db-detail]')) return;
    bar.insertAdjacentHTML('beforeend', `<a class="btn sm" data-db-detail href="#/debate?tk=${encodeURIComponent(tk)}">⚖️ Debate this stock</a>`);
  });
})();
