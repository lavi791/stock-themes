/* Weekly portfolio debate (stock-themes-ai). Once a week the AI Debate (Defender vs Attacker vs Judge) runs on every
   holding of the person's portfolio (+ optionally the watchlist) and the result is stored as a report and announced
   with one ntfy notification (sent by the stock-themes-alerts Worker through a service binding, so the ntfy topic
   secret stays in that Worker only).

   Privacy: the portfolio lives only in the browser, so the site sends it here under a private random SYNC KEY that
   the browser made (st.weekly.v1). Everything is stored under SHA-256(key); every read and write needs the key.
   POST only (Origin-checked like the rest of this Worker):
     /weekly/sync    {key, enabled, day, time, horizon, watch, holdings: [{ticker, shares, price, currency}], watchlist}
     /weekly/status  {key}            settings, run progress, report list
     /weekly/report  {key, id?}       one report with all its stocks (latest when id is missing)
     /weekly/run     {key}            start a run now ("Run now"; once a day per key)
     /weekly/delete  {key}            forget this key: portfolio, settings, run and reports

   Running: a cron tick every 10 minutes asks the WeeklyHub Durable Object whether a run is due (day + time in Israel
   time, default Saturday 09:00). A run is a queue of at most 12 tickers (biggest positions first); the DO works
   through it in small batches in its alarm handler (2 debates per batch, the next batch a minute later, and the cron
   tick re-kicks it if the chain breaks), each debate charged against the global daily neuron counter (UsageCounter).
   When today's budget is near, the run pauses and resumes after midnight UTC. Facts and candidate levels come from
   ../site/js/debate-core.js, the same code the browser uses; prices from the published summary.json and
   data/stocks/<T>.json (never Yahoo, which blocks Cloudflare). */
import { DurableObject } from 'cloudflare:workers';
import Core from '../site/js/debate-core.js';
import { prepareDebate, runDebate, chargeWeekly } from './index.js';

export const WEEKLY_CRON = '*/10 * * * *';
const W = {
  maxDebates: 12,        // per run (biggest positions first; the watchlist comes after the holdings)
  maxKeys: 3,            // sync keys (portfolios) this Worker accepts at all (WEEKLY_MAX_KEYS)
  reports: 8,            // reports kept per key (8 weeks)
  perBatch: 2,           // debates per alarm run
  batchMs: 5 * 60e3,     // ...or this much wall time, whichever comes first
  chainMs: 60e3,         // gap between batches
  holdingsMax: 60, watchMax: 60, bodyBytes: 16000,
  tries: 2,              // attempts per ticker before it is marked failed
  syncsPerHour: 60,
  runMaxDays: 6,         // a run that hasn't finished after this long is closed with what it has
  notifyTries: 3,
  tz: 'Asia/Jerusalem',
};
const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const TK_RE = /^[A-Z0-9][A-Z0-9.\-=^]{0,13}$/;
const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/;
const DEFAULTS = { enabled: false, day: 6, time: '09:00', horizon: 'long', watch: false };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---------------------------------------------------------------- helpers
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const utcDay = (d) => (d || new Date()).toISOString().slice(0, 10);
async function keyHash(key) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('weekly|' + key));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const json = (data, status, cors) => new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, cors) });
const fail = (status, code, message, cors) => json({ ok: false, error: code, message }, status, cors);
const dataBase = (env) => env.DATA_BASE || 'https://lavi791.github.io/stock-themes/data/';
const siteUrl = (env, hash) => (env.SITE_URL || 'https://lavi791.github.io/stock-themes/') + (hash || '');
const limitNum = (env, name, def) => { const v = parseInt(env[name], 10); return Number.isFinite(v) && v >= 0 ? v : def; };

/** Local date, HH:MM and weekday in the given time zone. */
function localNow(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}`, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
const addDays = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
/** The most recent scheduled time at or before `now` (local), and how many days ago its date was. */
function lastOccurrence(set, now) {
  const L = localNow(now, W.tz);
  let back = (L.dow - set.day + 7) % 7;
  if (back === 0 && L.hhmm < set.time) back = 7;
  const date = addDays(L.date, -back);
  return { date, back, stamp: date + ' ' + set.time };
}
function nextOccurrence(set, now) {
  const L = localNow(now, W.tz);
  let fwd = (set.day - L.dow + 7) % 7;
  if (fwd === 0 && L.hhmm >= set.time) fwd = 7;
  return addDays(L.date, fwd) + ' ' + set.time;
}
const nextUtcMidnight = (now) => Date.parse(utcDay(new Date(now + 86400e3)) + 'T00:10:00Z');

const toUsd = (v, cur, fx) => (!isNum(v) ? null : cur === 'ILS' ? (isNum(fx) && fx > 0 ? v / fx : null) : v);
const SYM = { USD: '$', ILS: '₪', EUR: '€', GBP: '£' };
const money = (v, cur) => (isNum(v) ? (SYM[cur] || '') + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
const LABEL = { Buy: 'Buy', 'Hold / wait': 'Hold', 'Sell / avoid': 'Sell' };

async function fetchJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'stock-themes-ai weekly' }, cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url.replace(/\?.*$/, ''));
  return r.json();
}
const loadSummary = (env) => fetchJson(dataBase(env) + 'summary.json?t=' + Math.floor(Date.now() / 60000));

/** Validate the sync body (portfolio + settings). Returns {v} or {error}. */
function validSync(b) {
  const set = {
    enabled: b.enabled === true,
    day: Number.isInteger(b.day) && b.day >= 0 && b.day <= 6 ? b.day : DEFAULTS.day,
    time: TIME_RE.test(String(b.time || '')) ? b.time : DEFAULTS.time,
    horizon: b.horizon === 'swing' ? 'swing' : 'long',
    watch: b.watch === true,
  };
  const holdings = [];
  for (const h of Array.isArray(b.holdings) ? b.holdings : []) {
    if (holdings.length >= W.holdingsMax) return { error: `At most ${W.holdingsMax} holdings.` };
    const ticker = clean(h && h.ticker, 14).toUpperCase();
    const shares = +(h && h.shares), price = +(h && h.price);
    if (!TK_RE.test(ticker) || !(shares > 0 && shares < 1e9) || !(price >= 0 && price < 1e7)) return { error: 'A holding needs a ticker, shares above 0 and a buy price.' };
    holdings.push({ ticker, shares, price, currency: h.currency === 'ILS' ? 'ILS' : 'USD' });
  }
  const watchlist = [];
  for (const x of Array.isArray(b.watchlist) ? b.watchlist : []) {
    const t = clean(x, 14).toUpperCase();
    if (TK_RE.test(t) && !watchlist.includes(t)) watchlist.push(t);
    if (watchlist.length >= W.watchMax) break;
  }
  return { v: { settings: set, holdings, watchlist } };
}

/** Holdings grouped by ticker (several lots -> total shares, weighted average price), priced from summary.json. */
function positions(holdings, stocks, fx) {
  const m = new Map();
  for (const h of holdings) {
    const g = m.get(h.ticker) || { tk: h.ticker, shares: 0, cost: 0, cur: h.currency };
    g.shares += h.shares; g.cost += h.shares * h.price;
    m.set(h.ticker, g);
  }
  return [...m.values()].map((g) => {
    const s = stocks[g.tk];
    const price = s && isNum(s.price) ? s.price : null;
    const cur = (s && s.currency) || g.cur;
    const value = price != null ? g.shares * price : null;
    return { tk: g.tk, shares: g.shares, avg: g.shares ? g.cost / g.shares : null, cur, price, value, cost: g.cost, value_usd: toUsd(value, cur, fx), cost_usd: toUsd(g.cost, g.cur, fx) };
  });
}

/** What changed vs the previous report: verdict (e.g. Hold -> Sell) and a stop that moved more than 0.5%. */
function diffItem(prev, cur) {
  if (!prev) return { first: true };
  const c = {};
  if (prev.label !== cur.label) c.verdict = [prev.label, cur.label];
  const ps = prev.plan && prev.plan.stop ? prev.plan.stop.price : null, cs = cur.plan && cur.plan.stop ? cur.plan.stop.price : null;
  if (isNum(ps) && isNum(cs) ? Math.abs(cs / ps - 1) > 0.005 : isNum(ps) !== isNum(cs)) c.stop = [isNum(ps) ? ps : null, isNum(cs) ? cs : null];
  c.prev_at = prev.at;
  return c;
}

function notifyText(env, rep, items) {
  const s = rep.summary, c = s.counts;
  const parts = [c.sell && `${c.sell} Sell`, c.hold && `${c.hold} Hold`, c.buy && `${c.buy} Buy`].filter(Boolean);
  const lines = [`⚖️ Weekly portfolio debate: ${parts.join(', ') || 'no verdicts'}.`];
  const ch = items.filter((it) => it.changed && (it.changed.verdict || it.changed.stop));
  const fmt = (it) => {
    const st = it.plan && it.plan.stop ? ` (stop ${money(it.plan.stop.price, it.cur)})` : '';
    if (it.changed && it.changed.verdict) return `${it.tk} ${it.changed.verdict[0]}→${it.changed.verdict[1]}${st}`;
    if (it.changed && it.changed.stop) return `${it.tk} stop ${money(it.changed.stop[0], it.cur)}→${money(it.changed.stop[1], it.cur)}`;
    return `${it.tk} ${it.label}${st}`;
  };
  if (ch.length) lines.push('Changed: ' + ch.map(fmt).join(' · '));
  const rest = items.filter((it) => !ch.includes(it));
  if (rest.length) lines.push(rest.map(fmt).join(' · '));
  if (isNum(s.total_value_usd)) lines.push(`Portfolio $${Math.round(s.total_value_usd).toLocaleString('en-US')}${isNum(s.pl_pct) ? ` (P/L ${s.pl_pct >= 0 ? '+' : '−'}${Math.abs(s.pl_pct).toFixed(1)}%)` : ''}.`);
  if (s.failed && s.failed.length) lines.push(`Couldn’t debate: ${s.failed.map((f) => f.tk).join(', ')}.`);
  lines.push('AI debate for learning, not financial advice.');
  let body = lines.join('\n');
  if (body.length > 1000) body = body.slice(0, 997) + '…';
  return { title: 'Weekly portfolio debate', body, tags: ['scales'], priority: 3, click: siteUrl(env, '#/weekly') };
}

// ---------------------------------------------------------------- Durable Object
export class WeeklyHub extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.busy = false; }

  async user(kh) { return (await this.ctx.storage.get('u:' + kh)) || null; }
  async keys() { return (await this.ctx.storage.get('keys')) || {}; }
  async reps(kh) { return (await this.ctx.storage.get('reps:' + kh)) || []; }

  /** Save the portfolio + settings for this key. A new key is accepted only while there are fewer than maxKeys. */
  async sync(kh, v, maxKeys) {
    const keys = await this.keys();
    let u = await this.user(kh);
    const now = new Date();
    if (!u) {
      if (!v.settings.enabled) return { ok: true, stored: false };
      if (Object.keys(keys).length >= maxKeys) return { error: 'full' };
      u = { created_at: now.toISOString(), settings: Object.assign({}, DEFAULTS) };
      keys[kh] = { created_at: u.created_at };
      await this.ctx.storage.put('keys', keys);
    }
    const hour = now.toISOString().slice(0, 13);
    if (u.sync_hour !== hour) { u.sync_hour = hour; u.sync_n = 0; }
    if (++u.sync_n > W.syncsPerHour) return { error: 'rate' };
    const was = u.settings || DEFAULTS;
    const set = v.settings;
    // enabled_at (local) stops a run for a time that passed before the feature was switched on / the schedule moved
    if (set.enabled && (!was.enabled || was.day !== set.day || was.time !== set.time)) { const L = localNow(now, W.tz); u.enabled_at = L.date + ' ' + L.hhmm; }
    u.settings = set;
    // switched off: forget the holdings (the reports stay until deleted)
    u.holdings = set.enabled ? v.holdings : [];
    u.watchlist = set.enabled && set.watch ? v.watchlist : [];
    u.last_sync = now.toISOString();
    await this.ctx.storage.put('u:' + kh, u);
    return { ok: true, stored: true, status: await this.status(kh) };
  }

  async status(kh) {
    const u = await this.user(kh);
    if (!u) return { known: false };
    const [run, reps] = await Promise.all([this.ctx.storage.get('run:' + kh), this.reps(kh)]);
    const set = u.settings;
    return {
      known: true, settings: set, tz: W.tz, holdings: (u.holdings || []).length, watchlist: (u.watchlist || []).length, last_sync: u.last_sync,
      next_run: set.enabled ? nextOccurrence(set, new Date()) : null, day_name: DAYS[set.day],
      manual_today: u.last_manual === utcDay(),
      run: run ? { id: run.id, kind: run.kind, status: run.status, started_at: run.started_at, done: run.idx, total: run.queue.length, current: run.queue[run.idx] ? run.queue[run.idx].tk : null, paused_until: run.paused_until || null, note: run.note || null } : null,
      reports: reps.map((r) => ({ id: r.id, at: r.at, done_at: r.done_at, kind: r.kind, horizon: r.horizon, summary: r.summary, notify: r.notify })),
      limits: { max_debates: W.maxDebates, reports_kept: W.reports },
    };
  }

  async report(kh, id) {
    const reps = await this.reps(kh);
    const r = id ? reps.find((x) => x.id === id) : reps[0];
    if (!r) return null;
    const items = await this.ctx.storage.list({ prefix: `item:${kh}:${r.id}:` });
    const order = r.tickers || [];
    const list = [...items.values()].sort((a, b) => order.indexOf(a.tk) - order.indexOf(b.tk));
    return Object.assign({}, r, { items: list });
  }

  /** Start a run (kind 'scheduled' or 'manual'). opts.force skips the once-a-day limit for "Run now". */
  async startRun(kh, kind, opts = {}) {
    const u = await this.user(kh);
    if (!u) return { error: 'unknown' };
    const cur = await this.ctx.storage.get('run:' + kh);
    if (cur && cur.status === 'running') return { error: 'running', run: cur.id };
    if (kind === 'manual' && !opts.force && u.last_manual === utcDay()) return { error: 'manual_limit' };
    if (!(u.holdings || []).length && !(u.watchlist || []).length) return { error: 'empty' };
    const summary = await loadSummary(this.env);
    const stocks = summary.stocks || {}, fx = summary.fx && summary.fx.ILS;
    const pos = positions(u.holdings || [], stocks, fx).sort((a, b) => (b.value_usd || -1) - (a.value_usd || -1));
    const queue = [], skipped = [];
    for (const p of pos) {
      if (p.price == null) { skipped.push({ tk: p.tk, why: 'no price on the site' }); continue; }
      queue.push({ tk: p.tk, kind: 'own', shares: p.shares, avg: p.avg, cur: p.cur, value_usd: p.value_usd });
    }
    for (const t of u.settings.watch ? u.watchlist || [] : []) {
      if (queue.some((q) => q.tk === t) || pos.some((p) => p.tk === t)) continue;
      if (!stocks[t] || !isNum(stocks[t].price)) { skipped.push({ tk: t, why: 'no price on the site' }); continue; }
      queue.push({ tk: t, kind: 'watch', cur: stocks[t].currency || 'USD' });
    }
    const max = limitNum(this.env, 'WEEKLY_MAX_DEBATES', W.maxDebates);
    queue.slice(max).forEach((q) => skipped.push({ tk: q.tk, why: `over the ${max}-debate weekly cap` }));
    const L = localNow(new Date(), W.tz);
    const id = kind === 'manual' ? `${L.date}-m${L.hhmm.replace(':', '')}` : (opts.occurrence || L.date);
    const run = { id, kind, horizon: u.settings.horizon, started_at: new Date().toISOString(), status: 'running', queue: queue.slice(0, max), idx: 0, done: [], failed: [], skipped, tries: {}, neurons: 0, paused_until: null };
    await this.ctx.storage.put('run:' + kh, run);
    if (kind === 'manual') u.last_manual = utcDay();
    if (kind === 'scheduled') u.last_scheduled = opts.occurrence || L.date;
    await this.ctx.storage.put('u:' + kh, u);
    await this.kick();
    return { ok: true, run: { id, total: run.queue.length, skipped: skipped.length } };
  }

  async remove(kh) {
    const keys = await this.keys();
    delete keys[kh];
    await this.ctx.storage.put('keys', keys);
    const items = await this.ctx.storage.list({ prefix: `item:${kh}:` });
    const del = [...items.keys(), 'u:' + kh, 'run:' + kh, 'reps:' + kh];
    for (let i = 0; i < del.length; i += 128) await this.ctx.storage.delete(del.slice(i, i + 128));
    return { ok: true, deleted: items.size };
  }

  /** Cron tick: start the runs that are due, retry failed notifications, and make sure pending work has an alarm. */
  async tick(nowMs) {
    const now = new Date(nowMs || Date.now());
    const keys = await this.keys();
    const out = { started: [], pending: 0 };
    for (const kh of Object.keys(keys)) {
      const u = await this.user(kh);
      if (!u) continue;
      const run = await this.ctx.storage.get('run:' + kh);
      if (run && run.status === 'running') {
        if (Date.now() - Date.parse(run.started_at) > W.runMaxDays * 86400e3) { run.note = 'closed after ' + W.runMaxDays + ' days'; run.queue = run.queue.slice(0, run.idx); await this.finalize(kh, run); continue; }
        out.pending++;
        continue;
      }
      const set = u.settings || DEFAULTS;
      if (set.enabled && ((u.holdings || []).length || (u.watchlist || []).length)) {
        const occ = lastOccurrence(set, now);
        if (occ.back <= 1 && u.last_scheduled !== occ.date && (!u.enabled_at || occ.stamp >= u.enabled_at)) {
          try { const r = await this.startRun(kh, 'scheduled', { occurrence: occ.date }); if (r.ok) out.started.push(r.run.id); } catch (e) { console.log('weekly start failed', e && e.message); }
        }
      }
      // a finished report whose notification didn't go through: try again (at most notifyTries times)
      const reps = await this.reps(kh);
      if (reps[0] && reps[0].notify && !reps[0].notify.ok && (reps[0].notify.tries || 0) < W.notifyTries) {
        const rep = await this.report(kh, reps[0].id);
        reps[0].notify = await this.notify(rep, rep.items, reps[0].notify.tries || 0);
        await this.ctx.storage.put('reps:' + kh, reps);
      }
    }
    if (out.pending || out.started.length) await this.kick();
    return out;
  }

  async kick(delayMs) {
    const at = Date.now() + (delayMs || 1000);
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    let r;
    try { r = await this.processBatch({}); } catch (e) { console.log('weekly batch failed', e && e.stack); r = { more: true }; }
    console.log('weekly batch', JSON.stringify(r));
    if (r && r.more) await this.kick(W.chainMs);
  }

  /** Work on the running queues: up to perBatch debates or batchMs of wall time. Returns {debated, more, ...}. */
  async processBatch({ max, budgetMs }) {
    if (this.busy) return { busy: true, more: false };
    this.busy = true;
    const t0 = Date.now();
    const out = { debated: 0, skipped: 0, failed: 0, paused: false, finished: [], more: false };
    try {
      const keys = Object.keys(await this.keys());
      const runs = [];
      for (const kh of keys) { const run = await this.ctx.storage.get('run:' + kh); if (run && run.status === 'running') runs.push([kh, run]); }
      runs.sort((a, b) => a[1].started_at.localeCompare(b[1].started_at));
      const cap = max || W.perBatch, budget = budgetMs || W.batchMs;
      let summary = null, ins;
      for (const [kh, run] of runs) {
        if (run.paused_until && run.paused_until > Date.now()) continue;
        if (run.paused_until) { run.paused_until = null; await this.ctx.storage.put('run:' + kh, run); }
        while (run.idx < run.queue.length && out.debated + out.failed < cap && Date.now() - t0 < budget) {
          if (!summary) { summary = await loadSummary(this.env); ins = await fetchJson(dataBase(this.env) + 'insights.json').catch(() => null); }
          const q = run.queue[run.idx];
          const r = await this.debateOne(kh, run, q, summary, ins);
          // the key may have been deleted (or a new run started) while the AI was talking
          const now = await this.ctx.storage.get('run:' + kh);
          if (!now || now.id !== run.id) { out.aborted = true; break; }
          if (r.paused) { run.paused_until = nextUtcMidnight(Date.now()); run.note = 'paused: today’s AI budget is used, continuing after midnight UTC'; out.paused = true; await this.ctx.storage.put('run:' + kh, run); break; }
          if (r.ok) { run.done.push(q.tk); run.neurons = Math.round((run.neurons + (r.neurons || 0)) * 10) / 10; run.idx++; out.debated++; run.note = null; }
          else if (r.skip) { run.skipped.push({ tk: q.tk, why: r.skip }); run.idx++; out.skipped++; }
          else {
            run.tries[q.tk] = (run.tries[q.tk] || 0) + 1;
            out.failed++;
            if (run.tries[q.tk] >= W.tries) { run.failed.push({ tk: q.tk, why: r.error || 'AI error' }); run.idx++; }
            await this.ctx.storage.put('run:' + kh, run);
            break; // try again in the next batch, not in a tight loop
          }
          await this.ctx.storage.put('run:' + kh, run);
        }
        if (out.paused) break;
        if (run.idx >= run.queue.length && run.status === 'running' && !out.aborted) { await this.finalize(kh, run, summary); out.finished.push(run.id); }
        if (out.debated + out.failed >= cap || Date.now() - t0 >= budget) break;
      }
      // more work waiting that isn't paused?
      for (const kh of keys) {
        const run = await this.ctx.storage.get('run:' + kh);
        if (run && run.status === 'running' && !(run.paused_until && run.paused_until > Date.now())) out.more = true;
      }
    } finally { this.busy = false; }
    out.ms = Date.now() - t0;
    return out;
  }

  /** One debate: facts + levels (shared core), budget check, the 5 AI calls, the checked plan, the diff. */
  async debateOne(kh, run, q, summary, ins) {
    const s = summary.stocks && summary.stocks[q.tk];
    if (!s || !isNum(s.price)) return { skip: 'no price on the site' };
    let det = null;
    try { det = await fetchJson(dataBase(this.env) + 'stocks/' + encodeURIComponent(q.tk) + '.json?t=' + Math.floor(Date.now() / 600000)); } catch (e) { return { skip: 'no detail file' }; }
    let ownedAt = null;
    if (q.kind === 'own' && isNum(q.avg) && q.avg > 0) ownedAt = Math.round(q.avg * 100) / 100;
    let pack;
    try { pack = Core.buildPack(q.tk, s, det, ins, run.horizon, ownedAt); } catch (e) { return { skip: clean(e.message, 120) }; }
    const prep = prepareDebate({ ticker: q.tk, horizon: run.horizon, owned_at: pack.ownedAt, currency_symbol: pack.sym, facts: pack.facts, levels: { stops: pack.levels.stops, targets: pack.levels.targets, entries: pack.levels.entries, rr: pack.levels.rr } });
    if (prep.error) return { skip: prep.error[2] };
    const capErr = await chargeWeekly(this.env, prep.d.est);
    if (capErr) return { paused: true };
    let out;
    try { out = await runDebate(this.env, prep.d, null); } catch (e) {
      console.log('weekly debate failed', q.tk, e && e.message);
      if (e && e.code === 'daily_cap') return { paused: true };
      return { error: e && e.code === 'judge_invalid' ? 'the Judge’s answer was garbled' : 'AI error' };
    }
    const plan = Core.resolvePlan(pack, out.judge);
    const j = out.judge;
    const item = {
      tk: q.tk, name: s.name || q.tk, kind: q.kind, shares: q.shares || null, avg: ownedAt, cur: pack.cur, sym: pack.sym, price: pack.price,
      value: q.kind === 'own' ? q.shares * pack.price : null, value_usd: q.value_usd || null,
      pl_pct: ownedAt ? (pack.price / ownedAt - 1) * 100 : null, horizon: run.horizon, at: new Date().toISOString(),
      verdict: j.verdict, label: LABEL[j.verdict], confidence: j.confidence, headline: j.headline, scorecard: j.scorecard, overall_winner: j.overall_winner,
      entry_plan: j.entry_plan, reasoning: j.reasoning, what_would_change_my_mind: j.what_would_change_my_mind,
      plan,
      pack: { tk: pack.tk, name: pack.name, cur: pack.cur, sym: pack.sym, price: pack.price, horizon: pack.horizon, ownedAt: pack.ownedAt, asOf: pack.asOf, atr: pack.atr, atrPct: pack.atrPct, earnSoon: pack.earnSoon, earnDays: pack.earnDays, facts: pack.facts, levels: pack.levels },
      transcript: out.transcript, neurons: out.neurons, calls: out.calls, ms: out.ms, model: out.model,
    };
    item.changed = diffItem(await this.previousItem(kh, run.id, q.tk), item);
    await this.ctx.storage.put(`item:${kh}:${run.id}:${q.tk}`, item);
    console.log(JSON.stringify({ weekly: q.tk, verdict: j.verdict, neurons: out.neurons, ms: out.ms }));
    return { ok: true, neurons: out.neurons };
  }

  /** The same ticker in the most recent earlier report (that's "last week"). */
  async previousItem(kh, runId, tk) {
    for (const r of await this.reps(kh)) {
      if (r.id === runId || !(r.tickers || []).includes(tk)) continue;
      const it = await this.ctx.storage.get(`item:${kh}:${r.id}:${tk}`);
      if (it) return it;
    }
    return null;
  }

  async finalize(kh, run, summary) {
    const u = (await this.user(kh)) || {};
    summary = summary || (await loadSummary(this.env).catch(() => null));
    const stocks = (summary && summary.stocks) || {}, fx = summary && summary.fx && summary.fx.ILS;
    const items = [];
    for (const tk of run.done) { const it = await this.ctx.storage.get(`item:${kh}:${run.id}:${tk}`); if (it) items.push(it); }
    const pos = positions(u.holdings || [], stocks, fx);
    const priced = pos.filter((p) => isNum(p.value_usd) && isNum(p.cost_usd));
    const tv = priced.reduce((a, p) => a + p.value_usd, 0), tc = priced.reduce((a, p) => a + p.cost_usd, 0);
    const counts = { buy: 0, hold: 0, sell: 0 };
    items.forEach((it) => { counts[it.label.toLowerCase()]++; });
    const rep = {
      id: run.id, kind: run.kind, horizon: run.horizon, at: run.started_at, done_at: new Date().toISOString(),
      tickers: items.map((it) => it.tk),
      summary: {
        holdings: pos.length, debated: items.length, counts,
        total_value_usd: priced.length ? Math.round(tv * 100) / 100 : null, total_cost_usd: priced.length ? Math.round(tc * 100) / 100 : null,
        pl_usd: priced.length ? Math.round((tv - tc) * 100) / 100 : null, pl_pct: tc > 0 ? Math.round(((tv - tc) / tc) * 1000) / 10 : null,
        fx_ils: isNum(fx) ? fx : null, data_at: summary && summary.updated_at,
        changes: items.filter((it) => it.changed && (it.changed.verdict || it.changed.stop)).map((it) => ({ tk: it.tk, verdict: it.changed.verdict || null, stop: it.changed.stop || null, cur: it.cur })),
        failed: run.failed, skipped: run.skipped, neurons: run.neurons,
      },
    };
    // keep the last W.reports reports; drop older ones with their items
    const reps = (await this.reps(kh)).filter((r) => r.id !== rep.id);
    reps.unshift(rep);
    const drop = reps.splice(W.reports);
    for (const d of drop) {
      const old = await this.ctx.storage.list({ prefix: `item:${kh}:${d.id}:` });
      if (old.size) await this.ctx.storage.delete([...old.keys()]);
    }
    rep.notify = items.length ? await this.notify(rep, items, 0) : { ok: false, skipped: 'nothing debated', tries: W.notifyTries };
    await this.ctx.storage.put('reps:' + kh, reps);
    run.status = 'done';
    await this.ctx.storage.delete('run:' + kh);
    console.log(JSON.stringify({ weekly_done: run.id, debated: items.length, counts, notify: rep.notify }));
    return rep;
  }

  async notify(rep, items, tries) {
    const msg = notifyText(this.env, rep, items);
    let r;
    try { r = this.env.ALERTS ? await this.env.ALERTS.send(msg) : { ok: false, error: 'no ALERTS binding' }; } catch (e) { r = { ok: false, error: clean(e && e.message, 160) }; }
    return { ok: !!(r && r.ok), status: r && r.status, attempts: r && r.attempts, error: r && r.error, tries: (tries || 0) + 1, chars: msg.body.length, at: new Date().toISOString() };
  }

  // ---------- test helpers (only reachable through the ADMIN_KEY route) ----------
  async adminFake(kh, tk, label, stop) {
    const reps = await this.reps(kh);
    if (!reps[0]) return { error: 'no report' };
    const k = `item:${kh}:${reps[0].id}:${tk}`;
    const it = await this.ctx.storage.get(k);
    if (!it) return { error: 'no item' };
    if (label) { it.label = label; it.verdict = { Buy: 'Buy', Hold: 'Hold / wait', Sell: 'Sell / avoid' }[label]; }
    if (isNum(stop) && it.plan) it.plan.stop = Object.assign({}, it.plan.stop || { id: 'S1', rule: 'faked' }, { price: stop });
    await this.ctx.storage.put(k, it);
    return { ok: true, report: reps[0].id, item: { tk, label: it.label, stop: it.plan && it.plan.stop } };
  }
  async adminState() {
    const keys = await this.keys();
    const all = await this.ctx.storage.list();
    return { keys: Object.keys(keys).length, storage_keys: [...all.keys()].map((k) => k.replace(/[0-9a-f]{64}/, '<kh>')), alarm: await this.ctx.storage.getAlarm() };
  }
}

const hub = (env) => env.WEEKLY.get(env.WEEKLY.idFromName('global'));

// ---------------------------------------------------------------- HTTP
async function readBody(req) {
  const len = +(req.headers.get('Content-Length') || 0);
  if (len > W.bodyBytes) return { error: 'too_large' };
  const text = await req.text();
  if (text.length > W.bodyBytes) return { error: 'too_large' };
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' ? { body: v } : { error: 'bad_json' }; } catch (e) { return { error: 'bad_json' }; }
}

export async function handleWeekly(path, req, env, ip, cors) {
  if (!env.WEEKLY) return fail(503, 'not_configured', 'The weekly debate isn’t set up on this server.', cors);
  if (env.BURST) {
    try { const { success } = await env.BURST.limit({ key: 'wk:' + ip }); if (!success) return fail(429, 'rate_limited', 'Too many requests in a minute. Please slow down.', cors); } catch (e) { /* binding unavailable */ }
  }
  const { body, error } = await readBody(req);
  if (error) return fail(error === 'too_large' ? 413 : 400, error, error === 'too_large' ? 'Too much data (at most 60 holdings).' : 'Bad request.', cors);
  const key = typeof body.key === 'string' ? body.key : '';
  if (!KEY_RE.test(key)) return fail(401, 'bad_key', 'Missing or invalid sync key.', cors);
  const kh = await keyHash(key);
  const h = hub(env);
  const op = path.slice('/weekly/'.length);
  if (op === 'sync') {
    const v = validSync(body);
    if (v.error) return fail(400, 'bad_portfolio', v.error, cors);
    const r = await h.sync(kh, v.v, limitNum(env, 'WEEKLY_MAX_KEYS', W.maxKeys));
    if (r.error === 'full') return fail(409, 'full', 'This server already keeps the maximum number of portfolios for the weekly debate.', cors);
    if (r.error === 'rate') return fail(429, 'rate_limited', 'Too many syncs this hour.', cors);
    return json({ ok: true, stored: r.stored, status: r.status || { known: false } }, 200, cors);
  }
  if (op === 'status') {
    const st = await h.status(kh);
    if (!st.known) return fail(404, 'unknown_key', 'Nothing is stored for this sync key. Turn the weekly debate on and sync first.', cors);
    return json(Object.assign({ ok: true }, st), 200, cors);
  }
  if (op === 'report') {
    const st = await h.status(kh);
    if (!st.known) return fail(404, 'unknown_key', 'Nothing is stored for this sync key.', cors);
    const rep = await h.report(kh, typeof body.id === 'string' ? clean(body.id, 40) : null);
    if (!rep) return fail(404, 'no_report', 'No report yet.', cors);
    return json({ ok: true, report: rep }, 200, cors);
  }
  if (op === 'run') {
    const r = await h.startRun(kh, 'manual');
    if (r.error === 'unknown') return fail(404, 'unknown_key', 'Turn the weekly debate on and sync your portfolio first.', cors);
    if (r.error === 'running') return fail(409, 'running', 'A run is already in progress.', cors);
    if (r.error === 'manual_limit') return fail(429, 'rate_limited', '“Run now” works once a day. The scheduled run still happens as usual.', cors);
    if (r.error === 'empty') return fail(400, 'empty', 'Your synced portfolio is empty.', cors);
    return json({ ok: true, run: r.run }, 200, cors);
  }
  if (op === 'delete') return json(Object.assign({ ok: true }, await h.remove(kh)), 200, cors);
  return fail(404, 'not_found', 'Not found.', cors);
}

/** Test route, only while the ADMIN_KEY secret is set (header X-Admin-Key). */
export async function handleWeeklyAdmin(req, env) {
  if (!env.ADMIN_KEY || req.headers.get('X-Admin-Key') !== env.ADMIN_KEY || !env.WEEKLY) return fail(404, 'not_found', 'Not found.', {});
  const { body } = await readBody(req);
  const b = body || {};
  const h = hub(env);
  const kh = typeof b.key === 'string' && KEY_RE.test(b.key) ? await keyHash(b.key) : null;
  if (b.action === 'tick') return json({ ok: true, out: await h.tick(b.now ? Date.parse(b.now) : undefined) });
  if (b.action === 'process') return json({ ok: true, out: await h.processBatch({ max: b.max || 3, budgetMs: 12 * 60e3 }) });
  if (b.action === 'start' && kh) return json({ ok: true, out: await h.startRun(kh, 'manual', { force: true }) });
  if (b.action === 'fake' && kh) return json({ ok: true, out: await h.adminFake(kh, b.ticker, b.label, b.stop) });
  if (b.action === 'state') return json({ ok: true, out: await h.adminState() });
  if (b.action === 'due') { const set = Object.assign({}, DEFAULTS, b.settings || {}); const now = new Date(b.now || Date.now()); return json({ ok: true, local: localNow(now, W.tz), last: lastOccurrence(set, now), next: nextOccurrence(set, now) }); }
  return fail(400, 'bad_action', 'action: tick | process | start | fake | state | due', {});
}

export async function weeklyCron(env, when) {
  if (!env.WEEKLY) return null;
  try { return await hub(env).tick(when); } catch (e) { console.log('weekly tick failed', e && e.stack); return { error: String(e && e.message) }; }
}
