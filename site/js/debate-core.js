/* Shared AI Debate core: the facts pack, the candidate stop / take-profit / entry levels (fixed rules) and the check
   of the Judge's picks. Used by the browser (js/debate.js, as window.DebateCore) and bundled into the stock-themes-ai
   Worker (worker/index.js imports it for the weekly portfolio debate), so both produce the same facts and levels.
   Pure functions only: no DOM, no fetch, no storage. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.DebateCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const HORIZON = {
    swing: { label: 'Swing trade', sub: 'days–weeks', atrK: 2, days: 30 },
    long: { label: 'Long-term investment', sub: 'months–years', atrK: 3, days: 365 },
  };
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

  /** Everything the agents get, plus the candidate levels. Pure numbers in, {facts, levels, ...} out.
      s = the ticker's summary.json row, d = its data/stocks/<T>.json detail file, ins = insights.json (or null). */
  function buildPack(tk, s, d, ins, horizon, ownedAt) {
    if (!s || !isNum(s.price)) throw new Error(`No price data for ${tk}.`);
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

  return { HORIZON, isNum, symOf, r2, px, pct, sgn, big, daysUntil, rsi14, atrLike, swingLevels, maxDrawdown, buildPack, resolvePlan };
});
