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
worker/weekly.js           the weekly portfolio debate (sync, scheduler, WeeklyHub Durable Object, reports)
site/                      the static site (index.html, app.js, styles.css, data/)
site/data/summary.json     every ticker's table fields + a 60-point 1Y sparkline, themes, SPY (the page loads this)
site/data/stocks/<T>.json  per-ticker detail: 1Y daily + 5Y weekly closes, description, news, ETF holdings (lazy)
site/data/fundamentals.json  cache of the slow per-ticker Yahoo .info calls (and news), reused between runs
site/data/insights.json    loaded lazily by the explore cards and the stock detail
site/js/extras.js          shared helpers for the pages below: "My stuff" menu, ticker picker, SVG charts, PWA bits
site/js/portfolio.js       My portfolio (#/portfolio)
site/js/portfolio-import.js  📷 Import from screenshot on the Portfolio page (+ css/portfolio-import.css)
site/js/practice.js        Practice account (#/practice)
site/js/lessons.js         Learn: 10 beginner lessons + quizzes (#/learn)
site/js/calendar.js        Earnings / ex-dividend calendar (#/calendar)
site/css/extras.css        styles for those pages
worker-alerts/             Cloudflare Worker stock-themes-alerts: price alerts + daily summary via ntfy, AI news tags
site/js/alerts.js          Alerts (#/alerts) + the "🔔 Set alert" button on stock pages
site/js/news.js            News (#/news) with AI good/bad/neutral tags (also tags the stock detail's news list)
site/css/alerts-news.css   styles for those two pages
site/js/debate.js          AI Debate (#/debate): Defender vs Attacker + Judge, verdict card, price ladder
site/js/debate-core.js     the debate's facts pack, candidate levels and plan check (shared: browser + worker/weekly.js),
                           plus the research report's peers, facts pack and plan check (pickPeers, buildResearchPack)
site/js/research.js        🔬 Research (#/research): the Research Analyst's report + "🔬 Full research report" on stock pages
site/css/research.css      styles for it (incl. the print / "Save as PDF" stylesheet)
worker/research.js         the Worker's POST /research (the report's AI steps, scenarios and verdict)
worker/portfolio-import.js the Worker's POST /extract-portfolio (reads brokerage-app screenshots)
site/js/weekly.js          Weekly portfolio debate (#/weekly) + its settings card on the Portfolio page
site/css/weekly.css        styles for it
site/css/debate.css        styles for the AI Debate page
site/manifest.webmanifest, site/sw.js, site/icons/   installable app (PWA) + offline support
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
- **News** for theme stocks is refreshed every 3 hours. Every other stock (not ETFs) gets its 6 latest headlines along
  with its daily fundamentals refresh (one extra request, ~0.3 s, per refreshed stock; about +30–50 s on an hourly
  run that refreshes 100 tickers), shown in the detail file while younger than 48 hours (`NEWS_KEEP_H`). The research
  report needs them; before, only theme stocks had headlines.
- **Research fundamentals** (`fin` in the cache and in `data/stocks/<T>.json`, never in summary.json), read from the
  same `.info` call as the other fundamentals: TTM revenue and revenue/earnings growth, gross/operating/net margins,
  free and operating cash flow, EBITDA, total debt and cash, debt/equity (as a ratio, Yahoo's percent / 100), current
  ratio, ROE/ROA, dividend rate, payout ratio, 5-year average yield, trailing/forward EPS, PEG, price/sales,
  price/book, EV/EBITDA, shares outstanding, analyst targets (mean/high/low; .TA targets divided by 100 like the
  prices), recommendation mean/key and the number of analysts. `years` holds the last 4 fiscal years of revenue, net
  income, free cash flow, operating cash flow, gross profit, operating income and dividends paid, from
  `Ticker.income_stmt` / `Ticker.cashflow`; these two requests (plus `balance_sheet` only when `.info` lacks debt/cash)
  are refetched at most weekly (`FIN_TTL_H`), since annual numbers change once a year. Fields `.info` doesn't have are
  filled from the latest fiscal year and listed in `fin.fy_basis` (shown as "FY25" on the report);
  `fcf_payout` = dividends paid ÷ free cash flow. When Yahoo rate-limits the crumb, `.info` can come back with only a
  few keys: such a partial answer keeps the older cached values for the missing fields (and the old timestamp, so the
  next run tries again), and when `.info` fails completely the statements and news (which don't need the crumb) are
  still refreshed. `--refresh T,VZ` refetches the fundamentals of the named tickers right away.
- **Currencies**: Yahoo quotes Tel Aviv (.TA) stocks in ILA (agorot). The script divides their prices, 52-week
  range and histories by 100 and writes them as ILS, shown as ₪. Yahoo's market cap for .TA stocks is already in
  shekels. summary.json also stores the USD/ILS rate (`fx.ILS`, from `ILS=X`), so mixed lists (watchlist,
  explore) sort and filter by market cap in dollars. Returns are in each stock's own currency. Forward P/E is
  dropped when Yahoo's quote and report currencies differ, because Yahoo mixes them there.
- **Calendar dates** (earnings and dividends) are read from the same `.info` call as the fundamentals
  (`earningsTimestamp`/`earningsTimestampStart`/`End`, `isEarningsDateEstimate`, `exDividendDate`, `dividendDate`,
  converted to dates in the exchange's time zone), so they refresh with the fundamentals, about once a day per
  ticker, and the hourly price run isn't slower. Only for a stock with no future earnings date in `.info` does it
  make one extra `Ticker.calendar` request. summary.json gets `earnings_date` (+ `earnings_est: true` when Yahoo
  marks it as an estimate), `ex_div_date` and `div_pay_date`, each only when it is today or later; missing values
  are simply left out.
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
`#/screener?type=stock&peMax=15&divMin=3`, `#/added`, `#/upload`.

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
- **📷 Chart AI** (`#/upload`, in the nav; also linked from the stock detail's AI section as "Have a chart from
  somewhere else? Upload it", which pre-fills the note with the ticker): upload a screenshot or photo of any price
  chart (drop zone, file picker with `accept="image/*"` so phones offer the camera/gallery, or Ctrl+V paste). The
  browser shrinks it with a canvas (max 1280px on the long side, JPEG quality 0.85, lower if still too big) and shows
  a preview; an optional note ("What is this chart? e.g. TSLA, daily") goes along. The Worker's vision model
  returns a verdict badge (🟢 Bullish / 🔴 Bearish / ⚪ Neutral / unclear, with low/medium/high confidence), a
  one-line summary, an honest "Should I buy or sell?" answer ("Technically this chart looks bullish… a trader might
  wait for a close above X", plus a line that a chart alone doesn't make a good investment and this isn't personal
  advice), cards for what it shows, trend, patterns (with confidence), key levels and momentum/volume (only when
  visible), and "What would change the picture". Non-chart images get a friendly "this doesn't look like a price
  chart". "Ask the Value Coach about this" opens the chat with the analysis as its context. The last 5 reads (text plus
  a 160px thumbnail, never the full image) are kept in localStorage (`st.chartAi.history.v1`).
- **⚖️ AI Debate** (`#/debate`, in the nav; also "⚖️ Debate this stock" on every stock detail): pick a stock or
  ETF, a horizon (Swing trade, days–weeks / Long-term investment, months–years) and optionally "I already own it at
  ___". Three AI agents fight it out, streamed round by round: 🛡️ **the Defender** (case for buying) and ⚔️ **the
  Attacker** (case against) each give an opening and a rebuttal, then ⚖️ **the Judge** rules: Buy / Hold-wait /
  Sell-avoid with confidence, a scorecard (business quality, valuation, trend/momentum, risk, overall winner), an
  entry plan, a stop-loss and two take-profits, its reasoning and "what would change my mind".
  - **Facts pack** (computed in the browser so all three argue from the same numbers; `js/debate-core.js` `buildPack`,
    the same file the Worker bundles for the weekly debate):
    price and currency, 1D/1M/6M/YTD/1Y/5Y returns, market cap, P/E, forward P/E, dividend yield, beta, sector/themes,
    what-it-does/good/risk insights, 20/50/200-day averages and the distance from each, RSI(14), 52-week range,
    an ATR-like volatility (average absolute daily move over 14 closes, since only closes are stored), swing
    support/resistance from the 1-year closes, max drawdown, next earnings (flagged when inside the horizon), the
    5 latest headlines, and expense ratio/AUM for ETFs. Capped at 4,000 characters by the Worker.
  - **Candidate levels** (fixed rules, each shown with its formula under "Facts & candidate levels"): stops S… =
    nearest/second support − 0.5×ATR, price − 2×ATR (swing) or 3×ATR (long), just below the 50-day (swing) or
    200-day (long) average, and −15% max loss (long); take-profits T… = swing-high resistances and the 52-week
    high, plus R2/R3 = entry + 2× / 3× (entry − stop); entries E0 = buy now, E1… = pullback to support or to the
    50/200-day average. The Judge must pick by ID; the browser then checks the picks (stop below the entry by at
    least 1×ATR swing / 2×ATR long, targets above the price, TP2 beyond TP1) and falls back to a rule default with
    a small note when a pick doesn't fit. "Sell / avoid" without a position shows no levels, only the price that
    would make it a buy; "own it" + Sell shows an exit plan (sell now, or sell into a bounce with a safety stop).
  - **Verdict card**: verdict badge, scorecard, a vertical price ladder (TP2, TP1, price, entry, your buy price,
    stop, with % from now and the reward/risk ratio), a 1–2%-risk position-size hint (shares per 10,000), and
    buttons: 🔔 set alerts at the stop and targets (through the alerts Worker), 🎮 Try it in Practice (opens the
    practice ticket for that ticker; the practice account has no stop/target fields), 🎩 Ask the Value Coach (with
    the stock as context) and Debate again. The last 10 debates (text only) are kept in localStorage
    (`st.debate.history.v1`) and can be reopened on the page.
- **🔬 Research** (`#/research`, in the nav; also "🔬 Full research report" on every stock detail): pick a stock, a
  horizon (Long-term / Swing) and optionally "I own it at ___". **The Research Analyst** writes a research note in
  seven AI steps, streamed section by section: 1 Business overview (segments, moat), 2 Financial health (growth,
  margins, cash flow, debt, dividend safety: dividends paid vs free cash flow), 3 Valuation (vs the peers and the peer
  medians, vs its own history: approximate P/E at each fiscal year-end, yield vs its 5-year average, the 5-year price
  range; analyst targets), 4 Technical picture, 5 News, catalysts & risks, 6 Bull / base / bear 12-month targets with
  probabilities, built from "scenario anchors" the browser computes (analyst targets, forward EPS × the peers' P/E
  range, a bear check of trailing EPS × the lowest peer P/E, the 52-week range), and 7 the Final verdict: "Buy",
  "Wait for a better price" or "Don't buy / avoid" (owners: "Buy" more / "Hold" / "Sell"), confidence, a one-paragraph
  thesis, a 12-month fair-value range, an entry plan, stop-loss and take-profit IDs, 3 things to watch and what would
  change the verdict.
  - **Facts pack** (`buildResearchPack` in `js/debate-core.js`): the debate's facts pack and candidate levels, plus
    the `fin` fundamentals and 4-year trend, the peer table, valuation history, scenario anchors and the headlines.
    Each fact carries groups (`id biz fin val tech news peer scen`) so each AI step only gets what it needs.
  - **Peers** (`pickPeers`): 4–6 stocks from the same industry (then the same sector), same currency only, ranked by
    market-cap closeness; share-class twins skipped. Their margins come from their detail files.
  - **Levels**: the stop / targets / entries are the debate's candidate levels, picked by ID and checked by the same
    `resolvePlan` (the recommendation is mapped to the debate verdict: Buy → Buy, Wait / Hold → Hold / wait,
    Don't buy / Sell → Sell / avoid).
  - **Page**: a research-note header (company, price, verdict badge, fair-value range bar against the price, the
    52-week range and the scenario targets), a key-stats grid (FY-based values marked "FY25"), revenue and net income /
    FCF bar charts for 4 fiscal years, the peer table with the stock highlighted, the streamed sections, scenario
    cards, and the verdict card with the debate's price ladder. Buttons: ⚖️ Debate this stock, 🔔 Set alerts at stop &
    targets, 🎮 Try it in Practice, 🎩 Ask the Value Coach, 📄 Save as PDF (print stylesheet + `window.print()`). The
    "Facts & candidate levels" panel shows everything the AI got. The last 10 reports are kept in localStorage
    (`st.research.history.v1`).
- **⚖️ Weekly portfolio debate** (`#/weekly`, in the My stuff menu, and the **Weekly debate** card on the Portfolio
  page): once a week the AI Debate runs automatically on every holding ("I own it at <average buy price>", long-term or
  swing horizon, your choice) and, if you tick **Include my watchlist** (off by default), on the watchlist as "not
  owned". The card has an on/off switch, the day and time (Israel time, default **Saturday 09:00** so it doesn't use
  the weekday AI budget), the horizon, **Sync now**, a device link to open the reports on another device, and
  **Delete my data on the server**. The report page has a report selector (the last 8), a summary bar (portfolio value
  and P/L from summary.json prices, Buy/Hold/Sell counts, how many changed), "What changed" (verdict e.g. Hold → Sell,
  or a stop that moved more than 0.5%), and a card per stock: verdict badge + confidence, a changed/new tag, the
  scorecard, the price ladder with stop, TP1, TP2 and reward/risk (validated exactly like the AI Debate page), the
  Judge's reasoning and "what would change my mind", and the full debate (expandable). **▶ Run now** starts a run
  immediately (once a day). **🔔 Update my alerts to the new stops** replaces the "Weekly debate stop" alerts with a
  "below" alert at each holding's new stop (never automatic). When a run finishes, one ntfy notification arrives,
  e.g. "⚖️ Weekly portfolio debate: 1 Sell, 2 Buy. Changed: NKE Hold→Sell · VOO stop $600.00→$630.01 … Portfolio
  $4,865 (P/L −4.6%)", which opens the report.
  - **Privacy:** the portfolio normally stays in the browser. While the feature is on, the holdings (ticker, shares,
    average price, currency, and the watchlist if included) are synced, debounced, whenever they change, to the
    `stock-themes-ai` Worker on your own Cloudflare account, under a private random **sync key** the browser made
    (`st.weekly.v1` in localStorage). The server stores everything under SHA-256 of the key and every read needs the
    key (wrong or missing key: 404/401). Switching off deletes the holdings there; the delete button removes the
    reports too.
- **🎩 The Value Coach** (floating button on every page): a chat persona, an AI inspired by Warren Buffett's
  investing ideas (it says it is an AI, not him, and not financial advice). It uses the open stock or theme as
  context ("Talking about: NKE"), has starter questions, streams its answers, renders Markdown safely (HTML is
  escaped first), keeps the conversation in sessionStorage (`st.coach.v1`, clear button in the header) and shows
  friendly messages for rate limits and offline. Full screen on phones.
- **Navigation**: Portfolio, Practice, Watchlist, Calendar and My themes live in the **My stuff** menu (a dropdown on
  desktop, a bottom sheet on phones); **🎓 Learn** has its own tab. The header always uses the short labels (it is capped
  at 1200px, so the long ones overflowed at 1600px+), and between 721 and 1400px the nav gets its own scrollable row,
  like on phones (set in `css/research.css`, since the 🔬 Research link made the one-row header too wide).
- **💼 My portfolio** (`#/portfolio`): add holdings (ticker with autocomplete over every ticker on the site, shares,
  average buy price, buy date; the currency is detected, `.TA` means ₪). The table shows price, value, cost, profit/loss
  in money and %, today's change and weight; totals in dollars or shekels (toggle, using `fx.ILS` at today's rate, so
  profit ignores past currency moves). An allocation donut (by holding or by sector / ETF group) and a "your holdings vs
  the S&P 500" chart: every purchase is compared with putting the same money into SPY on the same day (daily closes
  when every buy date is within a year, weekly from the 5-year file otherwise; dividends not included). Edit, delete,
  **Export** a JSON backup and **Import** it again (replace or merge). Saved only in this browser (`st.portfolio.v1`).
  The stock detail has "💼 Add to my portfolio" (opens the form with the ticker filled in).
  - **Cash** in ₪ and $ (`cash: {ILS, USD}` in `st.portfolio.v1`, edit it with ✏️ on the 💵 Cash row): counted in the
    portfolio value, the weights and the allocation donut, not in profit / loss. **₪ is the main currency** by default
    (the $ toggle is remembered once picked). The strip shows it like an Israeli broker: portfolio value, **daily
    change** (against yesterday's whole portfolio, cash included), **total change** (on the money invested) and cash.
  - **Screenshot price fallback:** a holding whose ticker isn't in `summary.json` yet keeps the price read from the
    screenshot (`fallback: {price, currency, date}`), labelled "price from your screenshot (date)", until the hourly
    update adds the ticker (it is requested through `/request-ticker` when saved).
  - **📷 Import from screenshot:** pick, drop or paste 1–4 screenshots of the broker's app (Hebrew right-to-left or
    English). They are shrunk in the browser (≤1600px JPEG), sent once to `/extract-portfolio` and never stored. A
    review table comes back before anything is saved: each holding is matched to a ticker by its printed symbol, a
    small built-in alias list (e.g. "ANTHROPIC PBC" → `ANT`, "NVIDIA" → `NVDA`) or a fuzzy match on the English and
    Hebrew names in `summary.json`, with a confidence chip (sure / likely / check / no match; a screenshot price far
    from the site's lowers it). Unmatched rows get a ticker search box. Shares, average cost and its currency are
    editable; a missing cost is derived from price + gain %, a missing quantity from the ₪ value (marked in orange).
    Rows can be unticked or added by hand (holdings the screenshots don't show), cash goes into the ₪/$ cash fields,
    and "Total from screenshot ₪X vs total of rows ₪Y" (plus the number of holdings the broker's allocation lists)
    shows what's missing. Save with **Replace my portfolio** or **Merge** (same ticker → updated, others kept). Saving
    fires the usual `st:portfolio` event, so the weekly debate re-syncs when it's on. Reading more screenshots adds to
    the rows.
- **🎮 Practice account** (`#/practice`): paper trading with $10,000 of fake cash at the latest site price (as of the
  last hourly update; ₪ stocks converted to dollars), buy by dollar amount or shares, fractional shares, sell part or
  all, holdings with profit/loss, transaction history, and the account's return vs SPY since the start (SPY's price
  when the account started vs now). Eight achievements (first trade, ETF, Tel Aviv stock, 5 positions, a profitable
  sale, 10 trades, beat the S&P, up 5%). Reset starts over. Separate from the real portfolio (`st.practice.v1`).
  The stock detail has "🎮 Buy in practice".
- **🎓 Learn** (`#/learn`, `#/learn/pe`…): ten short beginner lessons (what a stock is, stock vs ETF, price & market
  cap, P/E, dividends, risk & diversification, reading a chart, value investing, fees, beginner mistakes), each with a
  live example computed from summary.json, a 3-question quiz with instant feedback, a checkmark when done
  (`st.lessons.v1`) and "🎩 Ask the Value Coach about this", which opens the chat with the lesson as its topic and a
  question ready to send (the Worker gets no stock context for lessons, so the topic is in the question itself).
- **📅 Calendar** (`#/calendar`): upcoming earnings and ex-dividend dates for the next 30 or 60 days, grouped by week
  and day, filterable by "My stocks" (watchlist + portfolio + practice holdings), "My themes" or "All", and by event
  type. Estimated earnings dates are marked "est.". The stock detail shows "Next earnings: …" and the next ex-dividend
  date.
- **📱 Install as an app**: `manifest.webmanifest` (relative `start_url`/`scope` `./`, so it works under
  `/stock-themes/` on GitHub Pages and on localhost), icons in `site/icons/` (192, 512, maskable 512, Apple 180;
  drawn with PIL), iOS meta tags. An "Install app" button appears (footer and My stuff menu) when the browser offers
  it; on iPhone it explains Share → Add to Home Screen. `sw.js`: the app shell is served from the cache first and
  refreshed in the background; `data/*.json` is network-first with a cache fallback, so the site opens offline with
  the last data and an "offline, showing data from …" banner; the Worker API (`*.workers.dev`, any POST) is never
  cached. **Bump `VERSION` in `sw.js` when you change front-end files**: the new worker activates right away and the
  page shows a "New version – Refresh" toast.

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
| `POST /analyze-image` | `{image: "data:image/jpeg;base64,...", note}` (JPEG/PNG/WebP, ≤1.5M base64 chars) → `{is_chart, message}` or `{is_chart: true, analysis: {asset, timeframe, chart_type, price: {first, last, low, high}, what_it_shows, trend_direction, trend, patterns: [{name, confidence, detail}], support, resistance, key_levels, momentum_volume, signal, confidence, trader_view, what_would_change_it, one_line}, buy_or_sell: {answer, caveat}, model, neurons}` |
| `POST /chat` | `{messages: [{role, content}], context, stream}` → Server-Sent Events (`data: {"t": "..."}` … `data: {"done": true}`), or JSON `{reply}` with `stream: false` |
| `POST /debate` | `{ticker, horizon: "swing"\|"long", owned_at, currency_symbol, facts: [[label, value], ...], levels: {stops, targets, entries: [{id, price, rule}], rr: [{stop_id, r2, r3}]}}` → Server-Sent Events: `{"ev":"meta"}`, then per round `{"ev":"start","round","role"}`, `{"ev":"t","round","t"}` tokens, `{"ev":"end","round","text"}`; then `{"ev":"judge","judge":{verdict, confidence, headline, scorecard, overall_winner, entry_plan: {action, entry_id, note}, stop_loss_id, take_profit_1_id, take_profit_2_id, buy_trigger_id, exit_plan, reasoning, what_would_change_my_mind}}` and `{"ev":"done","neurons","calls","ms"}` (or `{"ev":"error","message"}`) |
| `POST /research` | `{ticker, horizon, owned_at, price, currency_symbol, facts: [[label, value, groups], ...], levels}` → Server-Sent Events: `{"ev":"meta","steps"}`, per section `{"ev":"start","step","id","title"}`, `{"ev":"t","step","t"}`, `{"ev":"end","step","text"}`; `{"ev":"scenarios","scenarios":{bull, base, bear: {target, probability, story, basis}, expected}}`; `{"ev":"verdict","verdict":{recommendation, confidence, headline, thesis, fair_value: {low, high, basis}, entry_plan, stop_loss_id, take_profit_1_id, take_profit_2_id, buy_trigger_id, exit_plan, watch, what_would_change_it}}`; `{"ev":"done","neurons","calls","ms"}` (or `{"ev":"error","message"}`) |
| `POST /extract-portfolio` | `{images: ["data:image/jpeg;base64,...", ...] (1–4, each like /analyze-image), lang: "he"\|"en"\|"auto"}` → `{holdings: [{name, symbol, quantity, avg_cost, price, currency: USD\|ILS\|ILA, value_ils, pct_of_portfolio, gain_pct, asset_type: stock\|etf\|other}], cash: [{currency, amount}], totals: {total_value_ils, daily_change, daily_change_pct, total_change, total_change_pct}, groups: [{label, kind, count, value_ils, pct}], notes, images: [{screen, holdings, neurons, ms}], model, neurons}` |
| `POST /request-ticker` | `{ticker}` → validates (`^[A-Z]{1,5}(-[A-Z]{1,2})?$` or `^[A-Z0-9]{1,8}\.TA$`, 12 chars max) and stores it in KV |
| `GET /requested-tickers` | the requested list, public JSON (read by `fetch_data.py`) |
| `POST /weekly/sync` | `{key, enabled, day: 0–6, time: "HH:MM" (Israel, :00/:30), horizon: "long"\|"swing", watch, holdings: [{ticker, shares, price, currency}], watchlist}` (max 60 each); switching off clears the holdings |
| `POST /weekly/status` | `{key}` → settings, next run, run progress, the report list |
| `POST /weekly/report` | `{key, id?}` → one report with all its stocks (latest without `id`) |
| `POST /weekly/run` | `{key}` → start a run now (once a day per key) |
| `POST /weekly/delete` | `{key}` → delete the portfolio, settings, run and reports of this key |
| `GET /health` | model, limits and today's usage (incl. the weekly debates today) |

**Model**: `@cf/google/gemma-4-26b-a4b-it` (Gemma 4, 26B mixture-of-experts with ~4B active, thinking turned off
with `chat_template_kwargs.enable_thinking: false`). It writes the warmest, clearest answers of the free models
tested (Llama 3.3 70B, Llama 4 Scout, Mistral Small 3.1, gpt-oss-120b) and is the cheapest: $0.10/M input and
$0.30/M output tokens, i.e. about 9 neurons per 1,000 input and 27 per 1,000 output tokens. A chart analysis uses
about 9–16 neurons, a chat answer about 10–25 (Llama 3.3 70B would be ~35–140). If Gemma errors, the Worker retries
once with `@cf/meta/llama-4-scout-17b-16e-instruct`.

**Chart images** (`/analyze-image`) use the same Gemma 4 model, which is multimodal. On generated test charts with
known answers (uptrend 50→120, candlestick downtrend 200→90 with volume, sideways 94–107, a chart with no axis labels,
a landscape drawing and a plain blue square) it got every trend and verdict right, read first/last prices and ranges
from the axis within a few percent, said "can't read" for the unlabeled axis, and rejected both non-charts. It costs
about 18–22 neurons per chart (≈1,100 input tokens, the image is ≈280 of them) and ~10–14 for a non-chart, in
4–10 s. Llama 4 Scout was as accurate but used ~80 neurons and ~18 s; Llama 3.2 11B Vision (license accepted on the
account) ignored the JSON format and called the landscape a chart. The model answers in JSON, which the Worker
validates and normalizes (numbers only where readable, signal forced to Bullish / Bearish / Neutral / unclear).
Images are checked by MIME type and magic bytes, used for the one AI call and never stored or logged.

**Portfolio screenshots** (`/extract-portfolio`, `worker/portfolio-import.js`) make one Gemma 4 vision call per image
(in parallel, 900 max tokens, temperature 0.1, one retry if the JSON doesn't parse) and merge the results: holdings
de-duplicated by symbol or normalized name ("NVIDIA Corporation" = "NVIDIA CORP"), the first readable value of each
field wins; cash by currency; totals and the allocation groups first seen. The prompt teaches the Hebrew broker labels
(כמות נוכחית, שער עלות, שער בסיס, מטבע תצוגה, מהתיק %, שווי נוכחי במטבע ראשי, שווי תיק, שינוי יומי/כולל, פילוח תיק:
ני"ע זרים / קרנות סל / מזומן…) and right-to-left rows, says null when unreadable, never guess a number or a ticker,
and to ignore account numbers and personal details; every returned string is scrubbed again (runs of 5+ digits,
e-mails, phones). Only counts are logged. Measured: **about 19–24 neurons per screenshot** (≈1,700 input tokens of
which the image is a fixed ~280 whatever its size, 190–310 output), 3–11 s. On the owner's real screenshots it read
the holding page (name, quantity, cost, price, currency, gain %, usually the ₪ value) and the home page (total, daily
and total change, the three allocation groups, cash) correctly; the % of portfolio row was usually missed and the
half-visible list row at the top was sometimes skipped.

**AI Debate** (`/debate`) runs five calls in sequence on the same model, each seeing the earlier rounds: Defender
opening, Attacker opening, Defender rebuttal, Attacker rebuttal (streamed, ~320 max tokens each), then the Judge
(JSON, 750 max tokens, retried once at a lower temperature if the JSON doesn't parse; unknown level IDs are dropped).
All three are told to use only the facts pack, quote its numbers and never invent news or prices; the Judge's
verdict follows its overall winner, and "Buy" can still come with a wait-for-pullback entry. Measured cost (Workers
AI usage, reported in the `done` event and logged): **about 120–137 neurons per debate**, 18–55 s.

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
- Chart images: at most 10 per IP per hour (`IMAGE_PER_IP_HOUR`), and each one counts as 2 AI calls
  (`IMAGE_WEIGHT`) in the per-IP hourly/daily and global daily call caps, charged an estimated 35 neurons up front.
  Bodies over 1.6 MB or data URLs over 1.5M characters get 413; anything but a real JPEG/PNG/WebP gets 415.
- AI debates: at most 6 per IP per hour (`DEBATE_PER_IP_HOUR`), each counts as 5 AI calls (`DEBATE_WEIGHT`) in the
  per-IP and global call caps, and is charged its estimated neurons up front (~130–140, from the real prompt sizes and
  max tokens). Body ≤ 16 KB; facts pack capped at 4,000 characters, at most 8 levels per group.
- Research reports: at most 4 per IP per hour (`RESEARCH_PER_IP_HOUR`), each counts as 7 AI calls (`RESEARCH_WEIGHT`)
  in the per-IP and global call caps, and is charged its estimated neurons up front (~140–190 from the real prompt
  sizes and max tokens). Body ≤ 24 KB; facts pack capped at 7,000 characters.
- Portfolio screenshots: at most 6 extractions per IP per hour (`EXTRACT_PER_IP_HOUR`), each screenshot counts as
  `IMAGE_WEIGHT` (2) AI calls in the per-IP and global call caps (a 4-screenshot import = 8), charged ~40 estimated
  neurons per screenshot up front. 1–4 images, each ≤1.5M base64 characters and a real JPEG/PNG/WebP (415 otherwise),
  body ≤ 6.4 MB.
- Input caps: 24 KB body, chat messages 1,500 characters, the last 10 messages (9,000 characters) of history,
  700 output tokens for chat and 800 for chart analysis. Requested tickers: 300 max, 10 new ones per IP per hour.
- Limits can be changed without editing code: `wrangler deploy --var AI_PER_IP_HOUR:60` (also `AI_PER_IP_DAY`,
  `DAILY_NEURONS`, `DAILY_CALLS`, `IMAGE_PER_IP_HOUR`, `IMAGE_WEIGHT`, `EXTRACT_PER_IP_HOUR`, `DEBATE_PER_IP_HOUR`, `DEBATE_WEIGHT`, `RESEARCH_PER_IP_HOUR`, `RESEARCH_WEIGHT`).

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

**Research Analyst** (`/research`, `worker/research.js`) runs 7 calls in sequence on the same model: five streamed
sections (380 max tokens each; each gets only its fact groups, e.g. valuation = identity + valuation + peers, the
technical section also the candidate levels), the scenarios (JSON, 420 max tokens, retried once; targets must be
between 0.2× and 5× the price, sorted bear < base < bull, probabilities normalized to 100) and the verdict (JSON,
700 max tokens, retried once; it sees every fact, the levels, the first 650 characters of each section and the
scenarios; unknown level IDs are dropped, the fair value must be within 0.2×–5× the price). The prompts: use only the
facts and quote them, never invent data, plain English, be decisive, no disclaimers; the verdict is told to pick a stop
inside the band the debate's check accepts. Measured cost (Workers AI usage, in the `done` event and logged): **about
136–151 neurons per report** (≈200 when a JSON step needs its retry), 31–61 s.

**Weekly portfolio debate** (`worker/weekly.js`):

- **Where it runs:** in `stock-themes-ai`, because it already has the debate prompts, the Judge validation and the
  global neuron counter. A cron trigger (`*/10 * * * *`) calls the `WeeklyHub` Durable Object (SQLite, one global
  instance), which starts the runs that are due (the person's day + time in `Asia/Jerusalem`, up to a day late after an
  outage, never for a time before the feature was switched on) and then works through each run's queue in its
  **alarm** handler: 2 debates per batch (each ~30–45 s, well inside the alarm's 15-minute wall limit; a cron
  invocation itself only gets 30 s), the next batch a minute later, and every cron tick re-kicks a stalled queue.
  Progress (queue, index, tries, skipped/failed) lives in the DO, so nothing is lost between ticks.
- **Same numbers as the browser:** the Worker reads the published `data/summary.json`, `data/stocks/<T>.json` and
  `data/insights.json` (never Yahoo) and builds the facts pack and the candidate levels with `site/js/debate-core.js`,
  the same file `js/debate.js` uses (wrangler bundles it). The Judge's picks are checked with the same
  `resolvePlan`. Each holding is debated "own it at <average price>" (several lots are merged into one position).
- **Caps:** at most **12 debates per run** (`WEEKLY_MAX_DEBATES`), biggest positions (in dollars) first, then the
  watchlist; the rest are listed as skipped. Each debate is charged up front (~150 estimated neurons, ~120–130
  measured; a 3-stock run measured 374–377 neurons) to the same global counter as the site, as kind `weekly`: no
  per-IP limits, but it must leave `WEEKLY_RESERVE` (1,500) of the 8,500-neuron daily cap free for the person's own
  use, so a 12-stock run (~1,500–1,800 neurons) never blocks the site. When the budget is near, the run pauses and
  resumes after midnight UTC. A ticker whose debate fails is retried once in a later batch, then marked failed. At
  most 3 sync keys (`WEEKLY_MAX_KEYS`), 60 syncs an hour per key, 16 KB bodies, the usual Origin check + burst limit.
- **Reports:** the last 8 per key. Each stock keeps the verdict, confidence, headline, scorecard, the checked plan
  (stop, TP1, TP2, entry/exit/trigger, reward/risk, notes), reasoning, "what would change my mind", the facts pack and
  levels, the 4-turn transcript, and `changed` vs the same ticker in the previous report. The summary has the value
  and P/L (from summary.json prices, ₪ converted at `fx.ILS`), Buy/Hold/Sell counts, the changes, failed/skipped and
  neurons.
- **Notification:** one ntfy message (≤1,000 characters) through a **service binding** to `stock-themes-alerts`'s RPC
  entrypoint `Notify` (only reachable through the binding, max 20 a day), so the ntfy topic secret stays in that
  Worker alone, with its 429 retries (10 attempts). If ntfy still refuses, the next two cron ticks try again.
- **Testing:** `POST /__weekly` (`{"action": "tick"|"process"|"start"|"fake"|"state"|"due", ...}`) exists only while
  the `ADMIN_KEY` secret is set and needs the `X-Admin-Key` header: `wrangler secret put ADMIN_KEY`, test,
  `wrangler secret delete ADMIN_KEY`. It is deleted now. Deploy `worker-alerts` before `worker` (the binding needs the
  `Notify` entrypoint).

## Phone alerts, daily summary and AI news tags (second Worker)

`worker-alerts/` is a separate Cloudflare Worker, `stock-themes-alerts`, live at
**https://stock-themes-alerts.barberpro-nj.workers.dev** (the `API` constant in `site/js/alerts.js`). Like the AI
Worker it never calls Yahoo (Yahoo blocks Cloudflare IPs): it reads the published
`https://lavi791.github.io/stock-themes/data/summary.json`. Notifications go through [ntfy](https://ntfy.sh): the
Worker POSTs to `https://ntfy.sh/<topic>` with `Title`, `Tags`, `Priority` and `Click` (a link to the stock page),
and the free ntfy phone app, subscribed to the same topic, shows them.

**On the phone:** install ntfy (Android / iPhone / F-Droid), tap ＋, enter the private topic name (server
`ntfy.sh`), then press **Test notification** on the site's 🔔 Alerts page (in the "My stuff" menu).

| Endpoint | What it does |
| --- | --- |
| `GET /alerts` · `POST /alerts` · `DELETE /alerts/:id` · `POST /alerts/:id/rearm` | price alerts: `{ticker, condition: above\|below\|change_pct_up\|change_pct_down, value, note, repeat}`, max 100 |
| `GET /following` · `POST /following` | `{watchlist, portfolio, themes}` used by the daily summary |
| `GET /settings` · `POST /settings` | `{summary_enabled, summary_time}` (UTC, 06:00–21:45 in 15-minute steps, default 21:15) |
| `POST /test` · `POST /test-summary` | send a test notification / today's summary now |
| `POST /news-tag` | `{items: [{id, ticker, title, publisher, name?}]}` (max 15) → `[{id, tag: good\|bad\|neutral, why}]` |
| `GET /health` | crons, limits, today's AI use, last check |

**Crons** (UTC):

- `*/15 6-21 * * 1-5`: price alerts. Fetches summary.json and acts only if its `updated_at` changed since the
  last check (or a new alert hasn't been checked yet). Alert levels are in the stock's own currency (₪ for
  `.TA`, $ for US). A fired alert is marked `triggered` with the time and doesn't fire again; with **repeat** it
  re-arms once the price goes back across the level. If ntfy refuses the message the alert stays active and is
  retried on the next run. This cron also sends the daily summary when you picked a custom time.
- `15 21 * * 1-5`: the daily summary, after the US close: SPY, each theme's average move, your watchlist and
  portfolio's best and worst, the 3 biggest S&P movers, the TA-35 average and one AI sentence ("Today in one
  line", Gemma 4, told to use only the given numbers and give no advice). One ntfy message, under 1,000
  characters, sent once per day.

**Following list:** the site posts your watchlist (`st.watchlist.v1`), portfolio tickers (`st.portfolio.v1`) and
theme names, debounced, on load and whenever they change, but only from a browser that has opened the Alerts
page (so other visitors to the public site never overwrite it).

**News tags:** headlines are batched (up to 15 per AI call) and judged from the headline only (neutral when
unclear, no advice). Each result is cached in KV for 7 days by a hash of ticker + headline, so a headline is
analyzed once; the browser also caches tags in localStorage (`st.newsTags.v1`). Measured cost: about 19 neurons
for a call with 15 new headlines (~1.3 per headline); the summary's AI line is about 4.

**Limits:** CORS and an Origin check: writes (POST/DELETE) only from `https://lavi791.github.io`,
`http://localhost:8000` and `http://127.0.0.1:8000` (the `ALLOWED_ORIGINS` var), anything else gets 403. Per IP:
a burst limit of 30 requests a minute (Rate Limiting binding), 120 writes an hour, 6 test notifications an hour
(30 a day in total), 4 test summaries an hour (12 a day), 40 news-tag AI calls an hour and 200 a day. Global: this
Worker stops AI calls at 2,000 neurons a day (`DAILY_NEURONS` var; the 10,000 free neurons are shared with
stock-themes-ai). Alerts, the following list, settings and all counters live in one SQLite Durable Object
(`AlertsHub`), which is read-after-write consistent; settings and the following list are mirrored to KV, which
also holds the news-tag cache.

**ntfy rate limits:** ntfy.sh limits anonymous publishing per IP, and Cloudflare Workers share outgoing IPs, so
ntfy sometimes answers 429 ("daily message quota reached"). The Worker retries (5 times for buttons, 10 in crons).
For reliable delivery, create a free ntfy.sh account, make an access token and run
`wrangler secret put NTFY_TOKEN`: the quota then counts against your account instead of the shared IP.

**Change the ntfy topic** (e.g. if it leaked): pick a new long random name, then

```
cd worker-alerts
wrangler secret put NTFY_TOPIC        # paste the new topic; it is never stored in the repo or the site
wrangler secret put OWNER_CODE        # a password you choose; locks your alerts so other visitors can't see or change them
```

and subscribe to the new topic in the ntfy app (unsubscribe from the old one).

**Redeploy / maintain:**

```
cd worker-alerts
wrangler deploy                      # Worker, KV, Durable Object, AI binding, the two crons
wrangler tail                        # live logs (each cron run logs what it did)
```

For testing, a `POST /__cron?job=alerts|summary|cron|reset` route runs the cron code by hand (`force=1` ignores
the unchanged-data shortcut; `job=reset&all=1` wipes alerts, following and settings). It only exists while the
`ADMIN_KEY` secret is set and needs the header `X-Admin-Key`: `wrangler secret put ADMIN_KEY`, test, then
`wrangler secret delete ADMIN_KEY`. It is deleted now. `worker-alerts/.wrangler/` is git-ignored.
