# Stock Themes

A personal, static dashboard for browsing stocks grouped by theme: Gaming, Winter, Clothes, Food, Nuclear Energy,
Travel, Movies & Streaming, Sports & Fitness, Electric Cars & Energy, and AI & Tech. A stock can be in several themes.
It also covers the whole S&P 500 (browsable by GICS sector), about 250 popular US-listed ETFs, and Israeli stocks
(the TA-125 on the Tel Aviv Stock Exchange plus Israeli companies listed in the US).
Data comes from Yahoo Finance via the `yfinance` library. Not financial advice.

## Layout

```
categories.json            theme -> list of tickers (the source of truth for themes)
sp500.json                 S&P 500 constituents: ticker (Yahoo format), name, GICS sector, GICS sub-industry
etfs.json                  hand-curated ETF groups -> tickers
israel.json                Tel Aviv (.TA, TA-35/TA-90 index tag, Hebrew name) and US-listed Israeli stocks
extra_tickers.json         extra tickers to always fetch, shown under "Added by you" (fallback for site requests)
insights.json              "what it does / good / risk" lines for theme stocks (copied to site/data/insights.json)
scripts/update_sp500.py    refreshes sp500.json from Wikipedia (run by hand)
scripts/fetch_data.py      fetches prices + fundamentals and writes site/data/
worker/                    Cloudflare Worker (Workers AI): chart analysis, the Value Coach chat, ticker requests
site/                      the static site (index.html, app.js, styles.css, data/)
site/data/summary.json     every ticker's table fields + a 60-point 1Y sparkline, themes, SPY (the page loads this)
site/data/stocks/<T>.json  per-ticker detail: 1Y daily + 5Y weekly closes, description, news, ETF holdings (lazy)
site/data/fundamentals.json  cache of the slow per-ticker Yahoo .info calls (and news), reused between runs
site/data/insights.json    loaded lazily by the explore cards and the stock detail
screenshots/               screenshots from the Playwright check
```

## Refresh the data

```
python3 scripts/fetch_data.py                 # what the hourly workflow runs
python3 scripts/fetch_data.py --max-refresh 0 # prices + news, fundamentals only for brand-new tickers
python3 scripts/update_sp500.py               # now and then, when the S&P 500 changes; then run fetch_data.py
```

The fetch covers the S&P 500 + every theme ticker + the ETF list + israel.json (about 980 unique tickers), plus
the tickers people asked for on the site:

- **Added by you**: `fetch_data.py` reads the requested tickers from the Worker
  (`https://stock-themes-ai.barberpro-nj.workers.dev/requested-tickers`, override with the `REQUESTED_TICKERS_URL`
  environment variable, `""` turns it off; 10 s timeout, and if it fails the run just goes on without them) and
  the committed `extra_tickers.json` (`{"tickers": ["SOFI", "TEVA.TA"]}`). They join the universe like any other
  ticker, so yfinance validates them: tickers with data get `"added": true` in summary.json; the rest are listed in
  summary.json's `added` array with `"status": "not_found"` and show as "Not found on Yahoo". A new .TA ticker is
  treated as agorot from its first run.

- **Prices** come from batched `yf.download(..., group_by="ticker", threads=True)` calls, 100 tickers per call,
  5 years of daily bars, with up to two retry passes for tickers that came back empty. A ticker whose newest close
  is more than `STALE_DAYS` (10) days old counts as failed (Yahoo keeps returning old bars for delisted stocks).
- **Fundamentals** (name, market cap, P/E, dividend yield, sector, industry, description; for ETFs expense ratio,
  total assets, yield, category, fund family and top 10 holdings) need one slow request per ticker, so they are
  cached in `site/data/fundamentals.json`. Tickers missing from the cache are always fetched; cached entries
  older than 20 hours are refreshed oldest first, at most `MAX_REFRESH` (100) per run, with a 0.25 s pause between
  requests. With 16 runs a weekday, every ticker is refreshed about once a day. Market cap is scaled by the price
  move since the cached value was fetched; the 52-week range comes from the daily bars, so both stay current.
- **News** is fetched only for theme stocks and cached for 3 hours.
- **Currencies**: Yahoo quotes Tel Aviv (.TA) stocks in ILA (agorot). The script divides their prices, 52-week
  range and histories by 100 and writes them as ILS, shown as ₪. Yahoo's market cap for .TA stocks is already in
  shekels. summary.json also stores the USD/ILS rate (`fx.ILS`, from `ILS=X`), so mixed lists (watchlist,
  explore) sort and filter by market cap in dollars. Returns are in each stock's own currency. Forward P/E is
  dropped when Yahoo's quote and report currencies differ, because Yahoo mixes them there.
- A full run with an empty cache takes about 15 minutes; a normal hourly run with a warm cache takes about 3–4
  minutes (most of it the 100 fundamentals refreshes and the news).

Not every old theme ticker survived: EA (taken private), VAIL, WBD and ROKU were removed in December 2026 because
Yahoo no longer has current data for them. SPLG was renamed SPYM; IRBO was closed and dropped from `etfs.json`.
In December 2026 Yahoo returned only one or two bars for the S&P 500 members AES and TECH, so they show as
"Fetch failed" (they are retried every run). Several Tel Aviv histories have a stretch stored in shekels instead
of agorot (a 100x jump, mostly at 2026-05-18); `fix_unit_jumps` in fetch_data.py trusts the newest bar and
rescales the earlier stretch.

The GitHub Actions workflow (`.github/workflows/refresh.yml`) runs `fetch_data.py` hourly at :35, Monday to
Friday, 06:35–21:35 UTC, which covers Tel Aviv trading (about 07:00–15:30 UTC, an hour earlier in summer) and US
market hours. It commits everything under `site/data/` and deploys `site/` to GitHub Pages. `update_sp500.py` is not part of the
workflow: run it by hand and commit `sp500.json`.

## View the site

```
cd site
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` directly from disk won't work, because the page
loads `data/summary.json` with `fetch`.) Routes are hash-based: `#/theme/Gaming`, `#/explore?theme=Food`,
`#/all?sector=Health%20Care`, `#/etfs?cat=Bonds`, `#/israel?tab=us`, `#/stock/NKE`, `#/leaderboard`, `#/watchlist`, `#/edit`,
`#/screener?type=stock&peMax=15&divMin=3`, `#/added`.

## Pages

- **Themes** (home): an "Explore a theme" picker (see below), a card per theme with today's and 1-year averages,
  a 1-year sparkline, a "Top 3 themes this year" teaser (YTD), an **S&P 500 sectors** heatmap (each sector's
  average move today, click to browse it) and today's top gainers and decliners among theme stocks.
- **Explore** (`#/explore`, and inline on the home page): pick any theme (yours included) to get a card per stock
  with price, 1D/1Y change, a sparkline, a star, and three short lines: **what the company does**, **👍 one
  strength** and **👎 one risk**. The text comes from `insights.json` (AI-written, shown with its disclaimer). For
  stocks without an entry (S&P-only stocks, ETFs, tickers you added) the description falls back to the start of
  the Yahoo business summary, and the strength/risk lines are generated from the numbers (1Y/YTD return, dividend,
  P/E vs the sector median, 52-week position, expense ratio...); those lines carry an "auto" tag.
- **Theme page**: summary stats, the equal-weight theme index vs SPY, related ETFs, and a filterable, sortable
  stock table.
- **All stocks** (`#/all`): the S&P 500 plus every theme stock, with sector chips (with counts), the sector's
  average 1D/1Y/YTD move, the same filters as theme pages (search, max P/E, min cap, pays dividend) plus an
  "S&P 500 only" switch. The table renders 50 rows at a time (more load as you scroll) and draws sparklines only
  for rows on screen.
- **ETFs** (`#/etfs`): category chips, average moves, median expense ratio, and a sortable table (price, 1D, 1M,
  YTD, 1Y, AUM, expense ratio, yield, 52-week range, trend) with search, max expense ratio and min AUM filters.
  Leveraged and inverse funds sit in their own clearly labeled group with a warning.
- **Israel 🇮🇱** (`#/israel`): two tabs, "Tel Aviv (TASE)" and "Israeli stocks in the US", with TA-35 / all
  TA-125 chips, sector chips, the usual filters, and the same table with stars and sparklines. Hebrew names show
  under the English name. A US row whose company also trades in Tel Aviv gets an "also on TASE" link (only when
  that Tel Aviv line is in the data). Explore has an "Israel" option too (the 20 largest US-listed Israeli
  companies plus the TA-35).
- **🎲 Random**: the header button, and the buttons on Home, All stocks and ETFs, open a random S&P 500 stock.
  On All stocks it picks from the selected sector, on ETFs from the selected ETF group, and on Israel from
the selected tab, index and sector. The detail view has
  "🎲 Another random one" (same pool) and "Add to theme…", which adds the stock to one of your themes (or a new
  one) using the same browser storage as My themes.
- **Stock detail**: the what-it-does/strength/risk block, sector (or ETF group), S&P 500 badge and theme chips,
  price chart (1M/6M/1Y/5Y), key stats (for ETFs: AUM, expense ratio, yield, category, fund family and top
  holdings instead of P/E), description and news. The chart data loads lazily from `data/stocks/<TICKER>.json`.
- **Leaderboard**: every theme (yours included), or with the Themes/Sectors switch every S&P 500 sector, ranked by
  the equal-weight average return of its stocks for Today, 1 Month, YTD or 1 Year, with a green/red return bar,
  the best and worst stock, and SPY as a benchmark row in its ranked position.
- **Watchlist**: click the star on any row (stocks and ETFs), on a detail view or an explore card. Starred
  tickers appear here in the same sortable table. Stars are saved in this browser's localStorage only
  (`st.watchlist.v1`).
- **My themes**: the browser-side theme editor (below).
- **Search** (header button, or press `/` or Ctrl+K anywhere): instant, typo-tolerant search over every ticker,
  English name, Hebrew name (`name_he`) and theme, with Stock / ETF / 🇮🇱 / Theme badges. Arrow keys + Enter open
  the detail. When a ticker-like query isn't on the site, "➕ Add TICKER to the site" sends it to the Worker's
  request list; it appears after the next hourly refresh (the workflow runs Monday to Friday, 06:35–21:35 UTC).
- **Added by you** (`#/added`, linked from All stocks and the search box): every requested ticker with its status
  (on the site / waiting for the next update / not found on Yahoo), the live ones in the usual table, and an add form.
  Added stocks also show up in All stocks.
- **Screener** (`#/screener`): rules over every ticker in summary.json, applied in the browser: type (stocks, ETFs,
  Israel), sector / theme / ETF group, P/E range, minimum dividend yield, minimum market cap in dollars (ILS
  converted; ETFs use assets), 1D/1M/YTD/1Y return ranges, distance below the 52-week high and above the 52-week low,
  maximum expense ratio, and price vs the 50/200-day moving averages (`sma50`/`sma200` in summary.json). Presets:
  Cheap & paying dividends, Near 52-week low, Strong momentum, Big & steady, Low-cost ETFs. The rules live in the URL
  (bookmark or "Copy link"); "Save screen" keeps named screens in localStorage (`st.screens.v1`).
- **🤖 Analyze chart with AI** (stock detail): the browser computes a compact technical summary for the selected
  range from the detail file (last price, change, 20/50/200-day averages and where the price sits, RSI(14), 52-week
  distance, volatility, max drawdown, swing highs/lows as rough support/resistance, ~30 sampled closes) and the
  Worker turns it into a beginner-level read in sections (Trend, Momentum, Key levels, Volatility & risk, What to
  watch, a one-line summary). Results are cached per ticker + range + close date in sessionStorage. The
  "Averages & levels" toggle draws the 50/200-day averages (10/40-week on 5Y) and the support/resistance lines on the
  chart. The 200-day line only starts about 200 trading days into the one-year history.
- **🎩 The Value Coach** (floating button on every page): a chat persona, an AI inspired by Warren Buffett's
  investing ideas (it says it is an AI, not him, and not financial advice). It uses the open stock or theme as
  context ("Talking about: NKE"), has starter questions, streams its answers, renders Markdown safely (HTML is
  escaped first), keeps the conversation in sessionStorage (`st.coach.v1`, clear button in the header) and shows
  friendly messages for rate limits and offline. Full screen on phones.

## Add or change themes

**Option A: edit the file.** Add a key to `categories.json`, for example:

```json
"Travel": ["ABNB", "BKNG", "MAR", "DAL"]
```

Then run `python3 scripts/fetch_data.py`. To give the new theme explore text, add its tickers to
`insights.json` and copy it to `site/data/insights.json` (without an entry the auto-generated lines are shown).

**Option B: in the browser.** Open **My themes**, create a theme, and add or remove tickers. Edits are saved
in this browser's localStorage only. S&P 500 stocks and listed ETFs already have data; other tickers you add show
as "No data yet" until the next refresh. To make
the edits permanent, click **Export categories.json**, replace the project's `categories.json` with the
downloaded file, and run the fetch script. **Reset to file** throws away the browser edits.

Theme emoji: all ten built-in themes have icons (`DEFAULT_ICONS` in `site/app.js`). Themes you create in the browser keep
the emoji you pick there (in localStorage). Other themes get a chart icon.

## Notes

- Leaderboard, sector and watchlist returns are computed in the browser from each ticker's `change_1d`,
  `return_1m`, `return_ytd` and `return_1y` in summary.json. Stocks without data are left out of an average.
- Theme numbers: "avg" figures are the plain average of the member stocks' returns. The theme index is an
  equal-weight index, rebalanced daily and starting at 100, compared with SPY normalized to 100. For themes from
  categories.json it is computed daily by fetch_data.py; for themes you edited in the browser it is built from
  the 60-point sparklines, so it is a little coarser.
- Sectors are the GICS sectors from the S&P 500 list. Theme stocks outside the S&P 500 get Yahoo's sector mapped
  to the GICS name (Technology -> Information Technology, Healthcare -> Health Care, and so on).
- Charts use TradingView Lightweight Charts 4.2.0 from cdn.jsdelivr.net, and the Inter font comes from
  Google Fonts. Offline, the charts fall back to simple SVG lines.

## AI backend (Cloudflare Worker)

`worker/` is a Cloudflare Worker, `stock-themes-ai`, live at **https://stock-themes-ai.barberpro-nj.workers.dev**.
The site's base URL is the `AI_BASE` constant at the top of the AI section in `site/app.js`. No secrets are needed.

| Endpoint | What it does |
| --- | --- |
| `POST /analyze-chart` | `{ticker, name, range, currency, from, to, stats, closes}` → `{sections: [{title, body}], summary, markdown, model}` |
| `POST /chat` | `{messages: [{role, content}], context, stream}` → Server-Sent Events (`data: {"t": "..."}` … `data: {"done": true}`), or JSON `{reply}` with `stream: false` |
| `POST /request-ticker` | `{ticker}` → validates (`^[A-Z]{1,5}(-[A-Z]{1,2})?$` or `^[A-Z0-9]{1,8}\.TA$`, 12 chars max) and stores it in KV |
| `GET /requested-tickers` | the requested list, public JSON (read by `fetch_data.py`) |
| `GET /health` | model, limits and today's usage |

**Model**: `@cf/google/gemma-4-26b-a4b-it` (Gemma 4, 26B mixture-of-experts with ~4B active, thinking turned off
with `chat_template_kwargs.enable_thinking: false`). It writes the warmest, clearest answers of the free models
tested (Llama 3.3 70B, Llama 4 Scout, Mistral Small 3.1, gpt-oss-120b) and is the cheapest: $0.10/M input and
$0.30/M output tokens, i.e. about 9 neurons per 1,000 input and 27 per 1,000 output tokens. A chart analysis uses
about 9–16 neurons, a chat answer about 10–25 (Llama 3.3 70B would be ~35–140). If Gemma errors, the Worker retries
once with `@cf/meta/llama-4-scout-17b-16e-instruct`.

**Limits** (the Workers AI free allowance is 10,000 neurons a day):

- CORS and an Origin check: POSTs are answered only for `https://lavi791.github.io` (the `ALLOWED_ORIGINS` var)
  and `http://localhost:*` / `http://127.0.0.1:*` for testing; other origins (or none) get 403. GETs are public.
- Per IP: 30 AI calls an hour and 120 a day, plus a burst limit of 8 a minute (Rate Limiting binding, approximate).
- Global: AI calls stop for the day at an estimated 8,500 neurons or 600 calls, whichever comes first (resets at
  midnight UTC). The estimate charges each call for its input size plus the full `max_tokens`, so it runs above
  real use (30 estimated vs ~10–25 real): in practice that's 280–400 AI calls a day before the cap, plenty for one person chatting a lot.
- Counters live in one Durable Object (`UsageCounter`, SQLite, free plan) so they are exact; KV only holds the
  requested-ticker list (KV reads can be a minute stale and the free plan allows 1,000 KV writes a day). IPs are
  stored only as hashes.
- Input caps: 24 KB body, chat messages 1,500 characters, the last 10 messages (9,000 characters) of history,
  700 output tokens for chat and 800 for chart analysis. Requested tickers: 300 max, 10 new ones per IP per hour.
- Limits can be changed without editing code: `wrangler deploy --var AI_PER_IP_HOUR:60` (also `AI_PER_IP_DAY`,
  `DAILY_NEURONS`, `DAILY_CALLS`).

**Redeploy** (wrangler 4):

```
cd worker
wrangler deploy                      # uses wrangler.toml: account, AI binding, KV namespace, Durable Object
wrangler tail                        # live logs
wrangler kv key get --remote --namespace-id 707c6848b5f146b1a0aa68815d1db22d requested-tickers   # the request list
wrangler kv key delete --remote --namespace-id 707c6848b5f146b1a0aa68815d1db22d requested-tickers # clear it
```

Set up from scratch on another account: `wrangler kv namespace create stock-themes-ai`, put its id and your
`account_id` in `worker/wrangler.toml`, `wrangler deploy`, then update `AI_BASE` in `site/app.js`,
`REQUESTED_TICKERS_URL` in `scripts/fetch_data.py` and `ALLOWED_ORIGINS` if the site moves.
