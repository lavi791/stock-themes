# Stock Themes

A personal, static dashboard for browsing stocks grouped by theme: Gaming, Winter, Clothes, Food, Nuclear Energy,
Travel, Movies & Streaming, Sports & Fitness, Electric Cars & Energy, and AI & Tech. A stock can be in several themes.
Data comes from Yahoo Finance via the `yfinance` library. Not financial advice.

## Layout

```
categories.json          theme -> list of tickers (the source of truth)
scripts/fetch_data.py    fetches data for every ticker and writes site/data/stocks.json
site/                    the static site (index.html, app.js, styles.css, data/)
screenshots/             screenshots from the Playwright check
```

## Refresh the data

```
python3 scripts/fetch_data.py
```

It reads `categories.json`, fetches each ticker (with a 1 s pause between tickers), plus SPY as a
benchmark, and writes `site/data/stocks.json`. Tickers that fail get up to two retry passes (`RETRIES`, with a
pause in between) to ride out transient Yahoo errors. A ticker whose newest close is more than `STALE_DAYS` (10)
days old counts as failed, because Yahoo keeps returning a few old bars for delisted or taken-private stocks.
What still fails is logged as a warning and skipped; the site shows it as "Fetch failed" or "No data yet".
A full run (66 tickers) takes about two minutes.

Removed in December 2026 because Yahoo no longer has current data for them: EA (taken private), VAIL,
WBD and ROKU. Polaris (PII) replaced VAIL in Winter; Lionsgate (LION) and AMC filled out Movies & Streaming.

## View the site

```
cd site
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` directly from disk won't work, because the page
loads `data/stocks.json` with `fetch`.) Routes are hash-based: `#/theme/Gaming`, `#/stock/NKE`, `#/leaderboard`,
`#/watchlist`, `#/edit`.

## Pages

- **Themes** (home): a card per theme with today's and 1-year averages, a 1-year sparkline, a "Top 3 themes this
  year" teaser (YTD) and today's top gainers and decliners.
- **Theme page**: summary stats, the equal-weight theme index vs SPY, and a filterable, sortable stock table.
- **Leaderboard**: every theme (yours included) ranked by the equal-weight average return of its stocks for
  Today, 1 Month, YTD or 1 Year, with a green/red return bar, the best and worst stock, and SPY as a benchmark
  row in its ranked position. Click a theme to open it.
- **Watchlist**: click the star on any table row, on a stock's detail view, or in the gainers/decliners lists.
  Starred stocks appear here in the same sortable table, with their themes as chips. Stars are saved in this
  browser's localStorage only (`st.watchlist.v1`).
- **My themes**: the browser-side theme editor (below).

## Add or change themes

**Option A: edit the file.** Add a key to `categories.json`, for example:

```json
"Travel": ["ABNB", "BKNG", "MAR", "DAL"]
```

Then run `python3 scripts/fetch_data.py`.

**Option B: in the browser.** Open **My themes**, create a theme, and add or remove tickers. Edits are saved
in this browser's localStorage only. Tickers you add show as "No data yet" until the next refresh. To make
the edits permanent, click **Export categories.json**, replace the project's `categories.json` with the
downloaded file, and run the fetch script. **Reset to file** throws away the browser edits.

Theme emoji: all ten built-in themes have icons (`DEFAULT_ICONS` in `site/app.js`). Themes you create in the browser keep
the emoji you pick there (in localStorage). Other themes get a chart icon.

## Notes

- Leaderboard and watchlist returns are computed in the browser from each stock's `change_1d`, `return_1m`,
  `return_ytd` and `return_1y`. Stocks without data are left out of a theme's average.
- Theme numbers: "avg" figures are the plain average of the member stocks' returns. The theme index is an
  equal-weight index, rebalanced daily and starting at 100, compared with SPY normalized to 100.
- Charts use TradingView Lightweight Charts 4.2.0 from cdn.jsdelivr.net, and the Inter font comes from
  Google Fonts. Offline, the charts fall back to simple SVG lines.
