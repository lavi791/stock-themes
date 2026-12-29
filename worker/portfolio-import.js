/* POST /extract-portfolio: "📷 Import from screenshot" on the Portfolio page.

   Input  {images: ["data:image/jpeg;base64,...", ...] (1-4), lang?: "he"|"en"|"auto"}
   Output {ok, holdings: [{name, symbol, quantity, avg_cost, price, currency, value_ils, pct_of_portfolio, gain_pct,
           asset_type}], cash: [{currency, amount}], totals: {total_value_ils, daily_change, daily_change_pct,
           total_change, total_change_pct}, groups: [{label, kind, count, value_ils, pct}], notes: [..],
           images: [{screen, holdings, neurons}], model, neurons, ms}

   One vision call per image (Gemma 4 reads a single phone screenshot more reliably than several at once), run in
   parallel, then merged here: holdings de-duplicated by symbol or normalized name, the first readable value wins.
   The browser shows everything in a review table before anything is saved.
   Privacy: the model is told to skip account numbers and personal details, and every string it returns is scrubbed
   again here (runs of 5+ digits, e-mails, phone numbers). Images are used for the AI call only: never stored or logged. */
import { runModel, textOf, parseJsonReply, chargeAi, fail, json, clean, isNum, neuronsOf, IMAGE_RE, sniffImage, LIMITS, NEURONS_IN, NEURONS_OUT } from './index.js';

export const EXTRACT = {
  maxImages: 4,
  perIpHour: 6,           // extractions per IP per hour (EXTRACT_PER_IP_HOUR); each image also counts as IMAGE_WEIGHT AI calls
  maxTokens: 900,         // per image
  bodyBytes: 6400000,     // 4 images x ~1.5M base64 characters
  promptTokens: 1700,     // measured: system prompt + one image ≈ 1,700 input tokens (for the up-front estimate)
};

const PROMPT = `You read ONE screenshot of a person's brokerage / trading app and copy what is VISIBLE into JSON, so they can import their portfolio. The app is often Israeli, in Hebrew, laid out right to left: on each row the label is on the RIGHT and its value is on the LEFT. Read every row across, label to value.

Common Hebrew labels:
- כמות נוכחית = current quantity of shares -> "quantity" (כמות בוקר = this morning's quantity: use it only if כמות נוכחית is not shown)
- שער עלות / מחיר עלות / עלות ממוצעת = average cost (buy price) per share -> "avg_cost"
- שער בסיס / שער / מחיר / שער אחרון = current price per share -> "price"
- מטבע תצוגה / מטבע = the currency the security trades in -> "currency": USD, ILS, or ILA if prices are in agorot (אג')
- שווי נוכחי = current value in the security's own currency (do NOT put it in value_ils unless that currency is ₪)
- שווי נוכחי במטבע ראשי = current value in the main currency (₪) -> "value_ils"
- מהתיק % / % מהתיק / אחוז מהתיק = percent of the portfolio -> "pct_of_portfolio"
- שינוי מעלות % / תשואה % = gain since buying, in % -> "gain_pct"
- שווי תיק = total portfolio value -> totals.total_value_ils
- שינוי יומי = daily change -> totals.daily_change (₪) and totals.daily_change_pct (%)
- שינוי כולל = total change -> totals.total_change (₪) and totals.total_change_pct (%)
- פילוח תיק = allocation by asset class. Its rows are GROUPS, never holdings: ני"ע זרים = foreign securities (kind "foreign"), קרנות סל = ETFs ("etf"), מניות = stocks ("stock"), אג"ח = bonds ("bond"), קרנות נאמנות = mutual funds ("fund"), מזומן = cash ("cash"). סה"כ N under a group = N holdings in that group. Put them in "groups".
- מזומן / יתרה כספית / יתרת מזומן = cash -> "cash" (also as a group if it is an allocation row)
- ₪ = ILS, $ = USD. A big number at the top of the screen with ₪ is usually the total portfolio value.

A holding-detail screen lists one security with many labelled rows. Read ALL of them, down to the last row: for example rows "כמות נוכחית 12", "שער בסיס 48.5", "שער עלות 40.1", "מטבע תצוגה USD", "מהתיק % 3.2", "שינוי מעלות % +20.9", "שווי נוכחי 582", "שווי נוכחי במטבע ראשי 1,935.4" give {"quantity": 12, "price": 48.5, "avg_cost": 40.1, "currency": "USD", "pct_of_portfolio": 3.2, "gain_pct": 20.9, "value_ils": 1935.4}. (These numbers are only an example of the format, not real data.)

Rules:
- Copy only what you can actually see. If a value is cut off, blurred or not shown, use null. Never guess, never calculate a value from other values, never invent a holding.
- A holding is one security (a company, an ETF or a fund) with its own name. Copy the name exactly as shown (English or Hebrew). Put a ticker in "symbol" only if a ticker symbol is printed next to it; otherwise null. Never turn a name into a ticker yourself.
- Numbers are plain JSON numbers: no currency signs, no thousands separators, keep the minus sign of a loss. Percentages as numbers: +18.25% -> 18.25, (-5.35%) -> -5.35.
- Include EVERY security whose name you can read, also on summary or home screens and also when its row is cut off at the top or bottom edge of the screen: a list row showing only "XYZ Corporation" and "-3.10%" becomes {"name": "XYZ Corporation", "gain_pct": -3.1} with null for everything else. Mention such cut-off rows in notes too.
- IGNORE account numbers (such as a number like 1-23456 under the page title), client or ID numbers, people's names, phone numbers, e-mails, addresses, the clock and the phone's status bar. Never copy them into any field, including notes.
- asset_type: "etf" for ETFs and index-tracking funds (קרן סל, ETF, names like S&P 500, Nasdaq 100, ת"א 125), "stock" for single companies, "other" for bonds, mutual funds, options or anything unclear.

Reply with ONE JSON object only, no Markdown fences, no text before or after, with exactly these keys:
{"screen": "holding_detail" | "holdings_list" | "summary" | "other", "holdings": [{"name": "as shown", "symbol": null, "quantity": null, "avg_cost": null, "price": null, "currency": null, "value_ils": null, "pct_of_portfolio": null, "gain_pct": null, "asset_type": "stock"}], "cash": [{"currency": "ILS", "amount": 0}], "totals": {"total_value_ils": null, "daily_change": null, "daily_change_pct": null, "total_change": null, "total_change_pct": null}, "groups": [{"label": "as shown", "kind": "foreign", "count": null, "value_ils": null, "pct": null}], "notes": "one short sentence: what kind of screen this is and anything you could not read"}
Use empty arrays when there is nothing of that kind. If the image is not a brokerage or portfolio screen, use screen "other", empty arrays and say what it shows in notes.`;

// ---------------------------------------------------------------- cleaning the model's answer
/** Remove anything that looks like an account number, ID, phone number or e-mail from a string. */
export function scrub(s, max) {
  return clean(String(s == null ? '' : s)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, ' ')
    .replace(/\+?\d[\d\s\-\/.]{3,}\d/g, (m) => ((m.match(/\d/g) || []).length >= 5 ? ' ' : m)), max || 120);
}
const NUM_RE = /^[+\-−–]?\s*[₪$]?\s*[+\-−–]?\s*\d[\d,]*(\.\d+)?\s*%?$/;
/** A number from the model: a JSON number or a string like "₪1,246.26", "+18.25%", "−5.35". Else null. */
export function num(v) {
  if (isNum(v)) return v;
  if (typeof v !== 'string') return null;
  let t = v.trim().replace(/[()\u200e\u200f\u202a-\u202e]/g, '').replace(/\s*(ILS|USD|NIS|ש"ח)\s*/gi, '');
  if (!NUM_RE.test(t)) return null;
  const neg = /[-−–]/.test(t);
  const n = +t.replace(/[^\d.]/g, '');
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };
const pct = (v) => { const n = num(v); return n != null && Math.abs(n) <= 100000 ? n : null; };
function ccy(v) {
  const s = String(v || '').trim().toUpperCase();
  if (/^(USD|\$|US\$|דולר)$/.test(s)) return 'USD';
  if (/^(ILA|AGOROT|AGORA|אג'?|אגורות)$/.test(s)) return 'ILA';
  if (/^(ILS|NIS|₪|ש"ח|שקל|שקלים)$/.test(s)) return 'ILS';
  return null;
}
const KINDS = ['foreign', 'etf', 'stock', 'bond', 'fund', 'cash', 'other'];
const SCREENS = ['holding_detail', 'holdings_list', 'summary', 'other'];
const SUFFIX = /\b(INCORPORATED|INC|CORPORATION|CORP|CO|COMPANY|PBC|LTD|LIMITED|PLC|HOLDINGS?|GROUP|THE|NV|SA|AG|SE|ORD|ADR|CLASS [A-C]|CL [A-C])\b/g;
/** Name key for de-duplication: "NVIDIA Corporation" and "NVIDIA CORP." both -> "NVIDIA". */
export const nameKey = (s) => String(s || '').toUpperCase().replace(/בע"?מ/g, ' ').replace(/[^\p{L}\p{N}&\s]/gu, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();

function normalizeOne(j) {
  const holdings = (Array.isArray(j.holdings) ? j.holdings : []).filter((h) => h && typeof h === 'object').map((h) => {
    const name = scrub(h.name, 80);
    const symRaw = scrub(h.symbol, 16).toUpperCase();
    const symbol = /^[A-Z][A-Z0-9.\-]{0,11}$/.test(symRaw) && !/^(NULL|NONE|N\/A)$/.test(symRaw) ? symRaw : null;
    const at = String(h.asset_type || '').toLowerCase();
    return {
      name, symbol,
      quantity: pos(h.quantity), avg_cost: pos(h.avg_cost), price: pos(h.price), currency: ccy(h.currency),
      value_ils: pos(h.value_ils), pct_of_portfolio: pct(h.pct_of_portfolio), gain_pct: pct(h.gain_pct),
      asset_type: ['stock', 'etf', 'other'].includes(at) ? at : 'other',
    };
  }).filter((h) => (h.name && nameKey(h.name)) || h.symbol).slice(0, 40);
  const cash = (Array.isArray(j.cash) ? j.cash : []).filter((c) => c && typeof c === 'object')
    .map((c) => ({ currency: ccy(c.currency) === 'USD' ? 'USD' : 'ILS', amount: num(c.amount) }))
    .filter((c) => c.amount != null && Math.abs(c.amount) < 1e10).slice(0, 4);
  const t = j.totals && typeof j.totals === 'object' ? j.totals : {};
  const totals = { total_value_ils: pos(t.total_value_ils), daily_change: num(t.daily_change), daily_change_pct: pct(t.daily_change_pct), total_change: num(t.total_change), total_change_pct: pct(t.total_change_pct) };
  const groups = (Array.isArray(j.groups) ? j.groups : []).filter((g) => g && typeof g === 'object').map((g) => ({
    label: scrub(g.label, 40), kind: KINDS.includes(String(g.kind)) ? String(g.kind) : 'other',
    count: (() => { const n = pos(g.count); return n != null && Number.isInteger(n) && n < 1000 ? n : null; })(),
    value_ils: pos(g.value_ils), pct: pct(g.pct),
  })).filter((g) => g.label || g.value_ils != null).slice(0, 10);
  // A cash allocation row is cash, even if the model only listed it as a group.
  if (!cash.length) groups.filter((g) => g.kind === 'cash' && g.value_ils != null).slice(0, 1).forEach((g) => cash.push({ currency: 'ILS', amount: g.value_ils }));
  return { screen: SCREENS.includes(j.screen) ? j.screen : 'other', holdings, cash, totals, groups, notes: scrub(j.notes, 240) };
}

/** Merge the per-image results: same symbol or name -> one holding, the first readable value of each field wins. */
export function mergeResults(list) {
  const holdings = [], byKey = new Map();
  for (const r of list) {
    for (const h of r.holdings) {
      const k = h.symbol ? 'S:' + h.symbol : 'N:' + nameKey(h.name);
      const kn = 'N:' + nameKey(h.name);
      const cur = byKey.get(k) || (h.name ? byKey.get(kn) : null);
      if (!cur) { const c = Object.assign({}, h); holdings.push(c); byKey.set(k, c); if (h.name) byKey.set(kn, c); continue; }
      for (const f of Object.keys(h)) if ((cur[f] == null || cur[f] === '' || (f === 'asset_type' && cur[f] === 'other')) && h[f] != null && h[f] !== '') cur[f] = h[f];
      if (h.name && h.name.length > (cur.name || '').length) cur.name = h.name; // the longer, fuller name
      if (h.symbol) byKey.set('S:' + h.symbol, cur);
    }
  }
  const cash = [], seenCcy = new Set();
  list.forEach((r) => r.cash.forEach((c) => { if (!seenCcy.has(c.currency)) { seenCcy.add(c.currency); cash.push(c); } }));
  const totals = {};
  ['total_value_ils', 'daily_change', 'daily_change_pct', 'total_change', 'total_change_pct'].forEach((f) => { const r = list.find((x) => x.totals[f] != null); totals[f] = r ? r.totals[f] : null; });
  const groups = [], seenG = new Set();
  list.forEach((r) => r.groups.forEach((g) => { const k = g.kind + '|' + g.label; if (!seenG.has(k)) { seenG.add(k); groups.push(g); } }));
  return { holdings, cash, totals, groups };
}

// ---------------------------------------------------------------- handler
async function readOne(env, img, hint) {
  const t0 = Date.now();
  const messages = [
    { role: 'system', content: PROMPT },
    { role: 'user', content: [{ type: 'text', text: `Read this brokerage screenshot.${hint}` }, { type: 'image_url', image_url: { url: img } }] },
  ];
  let res = await runModel(env, messages, { maxTokens: EXTRACT.maxTokens, temperature: 0.1 });
  let text = textOf(res.out), j = parseJsonReply(text), usage = res.out && res.out.usage;
  let neurons = neuronsOf(usage, PROMPT.length + 2000, text.length);
  if (!j) { // one retry, colder
    res = await runModel(env, messages, { maxTokens: EXTRACT.maxTokens, temperature: 0 });
    text = textOf(res.out); j = parseJsonReply(text); usage = res.out && res.out.usage;
    neurons += neuronsOf(usage, PROMPT.length + 2000, text.length);
  }
  return { j, model: res.model, neurons, ms: Date.now() - t0, tokens: usage ? { in: usage.prompt_tokens, out: usage.completion_tokens } : null };
}

export async function handleExtractPortfolio(req, env, ip, cors) {
  const len = +(req.headers.get('Content-Length') || 0);
  if (len > EXTRACT.bodyBytes) return fail(413, 'image_too_large', 'Those screenshots are too big together. Send up to 4, each under about 1 MB (the site shrinks them automatically).', cors);
  let body;
  try { const text = await req.text(); if (text.length > EXTRACT.bodyBytes) return fail(413, 'image_too_large', 'Those screenshots are too big together. Send up to 4, each under about 1 MB.', cors); body = JSON.parse(text); } catch (e) { return fail(400, 'bad_json', 'Bad request.', cors); }
  const images = body && Array.isArray(body.images) ? body.images : null;
  if (!images || !images.length) return fail(400, 'no_image', 'Please add a screenshot of your brokerage app first.', cors);
  if (images.length > EXTRACT.maxImages) return fail(400, 'too_many_images', `Please send at most ${EXTRACT.maxImages} screenshots at a time.`, cors);
  for (const raw of images) {
    const u = typeof raw === 'string' ? raw.trim() : '';
    if (u.length > LIMITS.imageChars) return fail(413, 'image_too_large', 'One of the screenshots is too big. Please use pictures under about 1 MB (the site shrinks them automatically).', cors);
    const m = IMAGE_RE.exec(u);
    if (!m || m[2].length < 200 || !sniffImage(m[2])) return fail(415, 'bad_image_type', 'Please upload JPEG, PNG or WebP screenshots.', cors);
  }
  const lang = ['he', 'en'].includes(body.lang) ? body.lang : 'auto';
  const hint = lang === 'he' ? ' The app is in Hebrew (right to left).' : lang === 'en' ? ' The app is in English.' : '';

  const est = images.length * (EXTRACT.promptTokens * NEURONS_IN + EXTRACT.maxTokens * NEURONS_OUT);
  const limited = await chargeAi(env, ip, est, cors, 'extract', images.length);
  if (limited) return limited;

  const t0 = Date.now();
  let outs;
  try {
    outs = await Promise.all(images.map((img) => readOne(env, img.trim(), hint).catch((e) => ({ error: e }))));
  } catch (e) { outs = []; }
  if (outs.some((o) => o.error && o.error.code === 'daily_cap')) return fail(429, 'daily_cap', 'The AI has used up today’s free allowance. Please try again tomorrow.', cors);
  const good = outs.map((o, i) => (o.j ? Object.assign(normalizeOne(o.j), { i }) : null)).filter(Boolean);
  outs.forEach((o, i) => { if (o.error) console.log('extract image', i, 'failed', o.error && o.error.message); });
  if (!good.length) return fail(502, outs.every((o) => o.error) ? 'ai_unavailable' : 'unreadable_answer', 'The AI couldn’t read those screenshots right now. Please try again in a minute.', cors);
  const merged = mergeResults(good);
  const neurons = Math.round(outs.reduce((a, o) => a + (o.neurons || 0), 0) * 10) / 10;
  const perImage = outs.map((o, i) => {
    const g = good.find((x) => x.i === i);
    return g ? { screen: g.screen, holdings: g.holdings.length, cash: g.cash.length, neurons: Math.round(o.neurons * 10) / 10, ms: o.ms, tokens: o.tokens } : { error: true };
  });
  console.log('extract-portfolio', JSON.stringify({ images: images.length, holdings: merged.holdings.length, neurons, ms: Date.now() - t0 })); // counts only, never content
  return json(Object.assign({ ok: true }, merged, {
    notes: good.map((g) => g.notes).filter(Boolean), images: perImage,
    model: (outs.find((o) => o.model) || {}).model, neurons, ms: Date.now() - t0, generated_at: new Date().toISOString(),
  }), 200, cors);
}
