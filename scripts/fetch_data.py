#!/usr/bin/env python3
"""Fetch prices and fundamentals for every ticker the site shows, via yfinance.

Universe: the S&P 500 (sp500.json) + every theme ticker (categories.json) + the ETF list (etfs.json)
+ Israeli stocks (israel.json: Tel Aviv .TA lines and US-listed Israeli companies).

Currency: Yahoo quotes .TA stocks in ILA (agorot). Prices, 52-week range and histories are divided by 100 and
written as ILS (shekels); market cap from Yahoo is already in ILS. summary.json carries fx.ILS (shekels per dollar)
so the page can sort and filter mixed-currency lists in dollars.

Prices: batched yf.download() calls (CHUNK tickers each, threads on), 5 years of daily bars.
Fundamentals (.info: name, market cap, P/E, dividend yield, summary, sector, ETF expense ratio/AUM...):
slow, one request per ticker, so they are cached in site/data/fundamentals.json. Tickers missing from the
cache are always fetched; cached entries older than FUND_TTL_H are refreshed oldest first, at most
MAX_REFRESH per run, so an hourly run stays short and every ticker is refreshed about once a day.
News is fetched for theme stocks every NEWS_TTL_H; other stocks (not ETFs) get theirs along with the daily fundamentals
refresh (one extra request per refreshed stock, for the research report's headlines), kept for NEWS_KEEP_H.

Output:
  site/data/summary.json         everything the tables need, for every ticker (small sparkline only)
  site/data/stocks/<TICKER>.json per-ticker detail (1Y daily + 5Y weekly closes, summary, news, holdings)
  site/data/fundamentals.json    the fundamentals/news cache (committed so the next run can reuse it)

A ticker whose newest close is older than STALE_DAYS counts as failed (delisted / taken private).
Added by you: tickers people asked for on the site (the Worker's /requested-tickers list, REQUESTED_TICKERS_URL)
plus extra_tickers.json are added to the universe as the "Added by you" group. Tickers Yahoo has no data for are
listed in summary.json's "added" list with status "not_found". If the Worker can't be reached the run goes on
without them.

Research fundamentals ("fin" in the cache and in data/stocks/<T>.json, never in summary.json): TTM revenue, growth,
margins, cash flow, debt, returns on capital, dividend safety, valuation multiples, analyst targets, and the last 4
fiscal years of revenue / net income / free cash flow / dividends paid. Read from the same .info call inside the
cached fundamentals refresh; the annual statements (Ticker.income_stmt / cashflow, two extra requests, plus
balance_sheet only when .info lacks debt/cash) are refetched at most weekly (FIN_TTL_H). Statements don't need
Yahoo's crumb, so when .info fails they still refresh the trend and fill the missing fields from the latest fiscal year.

Usage: python3 scripts/fetch_data.py [--max-refresh N] [--skip-fundamentals] [--refresh T,VZ,...]
"""
import argparse
import json
import logging
import math
import os
import re
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import yfinance as yf

ROOT = Path(__file__).resolve().parent.parent
CATEGORIES = ROOT / "categories.json"
SP500 = ROOT / "sp500.json"
ETFS = ROOT / "etfs.json"
ISRAEL = ROOT / "israel.json"
EXTRA = ROOT / "extra_tickers.json"
# Tickers requested on the site ("Add TICKER to the site"), served by the Cloudflare Worker in worker/.
# Set REQUESTED_TICKERS_URL="" to skip it.
REQUESTED_URL = os.environ.get("REQUESTED_TICKERS_URL",
                               "https://stock-themes-ai.barberpro-nj.workers.dev/requested-tickers")
REQUESTED_TIMEOUT = 10  # seconds
REQUESTED_MAX = 300
ADDED_TICKER_RE = re.compile(r"^(?:[A-Z]{1,5}(?:-[A-Z]{1,2})?|[A-Z0-9]{1,8}\.TA)$")
DATA = ROOT / "site" / "data"
SUMMARY = DATA / "summary.json"
FUNDAMENTALS = DATA / "fundamentals.json"
DETAIL_DIR = DATA / "stocks"
LEGACY = DATA / "stocks.json"

BENCHMARK = "SPY"
CHUNK = 100          # tickers per yf.download call
CHUNK_PAUSE = 2.0    # seconds between download chunks
RETRIES = 2          # extra download passes for tickers that came back empty
RETRY_PAUSE = 5.0
STALE_DAYS = 10      # newest close older than this (calendar days) => failed
INFO_DELAY = 0.25    # seconds between per-ticker .info calls, to be polite
FUND_TTL_H = 20      # refresh cached fundamentals older than this many hours...
MAX_REFRESH = 100    # ...but at most this many per run (tickers missing from the cache don't count)
NEWS_TTL_H = 3
NEWS_KEEP_H = 48     # non-theme stocks: headlines from the daily refresh are shown while younger than this
FIN_TTL_H = 7 * 24   # annual statements (4-year revenue / net income / FCF trend) change once a year: refetch weekly
SPARK_POINTS = 60
SUBUNITS = {"ILA": ("ILS", 100), "GBp": ("GBP", 100), "GBX": ("GBP", 100), "ZAc": ("ZAR", 100)}

# yfinance sector names -> GICS names used by the S&P 500 list, so non-S&P theme stocks group cleanly.
SECTOR_MAP = {
    "Technology": "Information Technology", "Healthcare": "Health Care", "Financial Services": "Financials",
    "Consumer Cyclical": "Consumer Discretionary", "Consumer Defensive": "Consumer Staples",
    "Basic Materials": "Materials", "Communication Services": "Communication Services", "Energy": "Energy",
    "Industrials": "Industrials", "Real Estate": "Real Estate", "Utilities": "Utilities",
}

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("fetch")
logging.getLogger("yfinance").setLevel(logging.CRITICAL)


def num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


def rnd(v, d=2):
    v = num(v)
    return None if v is None else round(v, d)


def rpx(v):
    """Round a price: 2 decimals, more for sub-dollar prices."""
    v = num(v)
    if v is None:
        return None
    return round(v, 2) if abs(v) >= 1 else round(v, 4)


def pct(a, b):
    if a is None or b is None or b == 0:
        return None
    return round((a / b - 1) * 100, 2)


def close_on_or_before(series, ts):
    s = series[series.index <= ts]
    return num(s.iloc[-1]) if len(s) else None


def series_points(s):
    return [[d.strftime("%Y-%m-%d"), rpx(v)] for d, v in s.items() if num(v) is not None]


def trim(text, limit=600):
    if not text:
        return None
    text = " ".join(str(text).split())
    if len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(",;:") + "…"


def now_utc():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.isoformat(timespec="seconds")


def age_hours(stamp):
    try:
        return (now_utc() - datetime.fromisoformat(stamp)).total_seconds() / 3600
    except (TypeError, ValueError):
        return float("inf")


def parse_news(raw):
    out = []
    for item in raw or []:
        try:
            c = item.get("content", item)
            title = c.get("title")
            link = ((c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url")
                    or c.get("link"))
            publisher = (c.get("provider") or {}).get("displayName") or c.get("publisher")
            date = c.get("pubDate") or c.get("displayTime")
            if not date and c.get("providerPublishTime"):
                date = datetime.fromtimestamp(c["providerPublishTime"], timezone.utc).isoformat()
            if title and link:
                out.append({"title": title, "link": link, "publisher": publisher, "date": date})
        except Exception:  # noqa: BLE001
            continue
        if len(out) >= 6:
            break
    return out


# ---------------------------------------------------------------- added tickers
def load_added():
    """Requested tickers from the Worker + extra_tickers.json -> {ticker: {"added_at", "source"}}. Never raises."""
    out = {}
    if EXTRA.exists():
        try:
            raw = json.loads(EXTRA.read_text())
            items = raw.get("tickers", []) if isinstance(raw, dict) else raw
            for t in items:
                tk = str(t.get("ticker") if isinstance(t, dict) else t).strip().upper()
                if len(tk) <= 12 and ADDED_TICKER_RE.match(tk):
                    out.setdefault(tk, {"added_at": None, "source": "file"})
        except Exception as e:  # noqa: BLE001
            log.warning("extra_tickers.json unreadable (%s), ignoring it", e)
    if REQUESTED_URL:
        try:
            req = urllib.request.Request(REQUESTED_URL, headers={"Accept": "application/json",
                                                                  "User-Agent": "stock-themes-fetch/1.0"})
            with urllib.request.urlopen(req, timeout=REQUESTED_TIMEOUT) as r:
                data = json.loads(r.read(1_000_000).decode("utf-8"))
            n = 0
            for t in (data.get("tickers") or [])[:REQUESTED_MAX]:
                tk = str((t or {}).get("ticker", "")).strip().upper()
                if len(tk) <= 12 and ADDED_TICKER_RE.match(tk) and tk not in out:
                    out[tk] = {"added_at": t.get("added_at"), "source": "request"}
                    n += 1
            log.info("requested tickers: %d from %s", n, REQUESTED_URL)
        except Exception as e:  # noqa: BLE001
            log.warning("requested tickers unavailable (%s), continuing without them", e)
    return out


# ---------------------------------------------------------------- prices
def download_prices(tickers):
    """Return {ticker: DataFrame[Close, High, Low]} (tz-naive, NaN rows dropped) for tickers with usable data."""
    frames, todo = {}, list(tickers)
    for attempt in range(RETRIES + 1):
        if not todo:
            break
        if attempt:
            log.info("price retry pass %d for %d ticker(s): %s", attempt, len(todo), " ".join(todo[:30]))
            time.sleep(RETRY_PAUSE)
        missing = []
        for i in range(0, len(todo), CHUNK):
            chunk = todo[i:i + CHUNK]
            if i:
                time.sleep(CHUNK_PAUSE)
            try:
                df = yf.download(chunk, period="5y", interval="1d", group_by="ticker", auto_adjust=True,
                                 threads=True, progress=False)
            except Exception as e:  # noqa: BLE001
                log.info("download chunk failed (%s)", e)
                missing += chunk
                continue
            for tk in chunk:
                try:
                    sub = df[tk] if isinstance(df.columns, pd.MultiIndex) else df
                    sub = sub[["Close", "High", "Low"]].dropna(subset=["Close"])
                except (KeyError, TypeError):
                    missing.append(tk)
                    continue
                if len(sub) < 2:
                    missing.append(tk)
                    continue
                if sub.index.tz is not None:
                    sub.index = sub.index.tz_localize(None)
                frames[tk] = sub
            log.info("prices: chunk %d-%d done (%d ok so far)", i + 1, i + len(chunk), len(frames))
        todo = missing
    return frames


def fix_unit_jumps(tk, df):
    """Yahoo sometimes stores a stretch of a sub-unit (agorot) series in the main unit, so the history jumps by
    ~100x overnight (e.g. many .TA stocks before 2026-05-18). Trust the newest bar and rescale earlier segments."""
    close = df["Close"]
    r = (close / close.shift(1)).to_numpy()
    factor, factors = 1.0, [1.0] * len(close)
    for i in range(len(close) - 1, 0, -1):
        factors[i] = factor
        if r[i] > 30:          # bars before i are ~100x too small
            factor *= 100.0
        elif r[i] < 1 / 30:    # bars before i are ~100x too large
            factor /= 100.0
    factors[0] = factor
    if any(f != 1.0 for f in factors):
        log.info("%-8s fixed %d bar(s) stored in the wrong unit", tk, sum(f != 1.0 for f in factors))
        df = df.mul(pd.Series(factors, index=df.index), axis=0)
    return df


def price_metrics(tk, df):
    close = df["Close"]
    last_ts = close.index[-1]
    age = (pd.Timestamp.now() - last_ts).days
    if age > STALE_DAYS:
        raise ValueError(f"stale data: last close {last_ts.date()} ({age} days ago), probably delisted")
    price, prev = num(close.iloc[-1]), num(close.iloc[-2])
    one_year = df[df.index > last_ts - pd.DateOffset(years=1)]
    weekly = close.resample("W-FRI").last().dropna()
    return {
        "price": rpx(price),
        "change_1d": pct(price, prev),
        "return_1m": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(months=1))),
        "return_6m": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(months=6))),
        "return_ytd": pct(price, close_on_or_before(close, datetime(last_ts.year - 1, 12, 31, 23, 59))),
        "return_1y": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(years=1))),
        "return_5y": pct(price, num(close.iloc[0])) if (last_ts - close.index[0]).days > 365 * 4.5 else None,
        "low_52w": rpx(one_year["Low"].min() if one_year["Low"].notna().any() else one_year["Close"].min()),
        "high_52w": rpx(one_year["High"].max() if one_year["High"].notna().any() else one_year["Close"].max()),
        "last_close_date": last_ts.strftime("%Y-%m-%d"),
        # simple moving averages of the daily closes (the screener's "above/below the 50/200-day average")
        "sma50": rpx(close.iloc[-50:].mean()) if len(close) >= 50 else None,
        "sma200": rpx(close.iloc[-200:].mean()) if len(close) >= 200 else None,
        "_close_1y": one_year["Close"],
        "_weekly": weekly,
    }


# ---------------------------------------------------------------- calendar (earnings / dividend dates)
def _ts_date(v, tz="UTC"):
    """Unix seconds (or a date) -> 'YYYY-MM-DD' in the given time zone, None if missing."""
    if v is None:
        return None
    try:
        if hasattr(v, "strftime"):
            return v.strftime("%Y-%m-%d")
        ts = num(v)
        if not ts or ts <= 0:
            return None
        return pd.Timestamp(ts, unit="s", tz="UTC").tz_convert(tz).strftime("%Y-%m-%d")
    except Exception:  # noqa: BLE001
        return None


def calendar_dates(t, info, etf):
    """Next earnings date and the latest ex-dividend / dividend pay dates, from the .info call we already make.
    Only for stocks without a future earnings date in .info: one extra Ticker.calendar request. Runs only inside
    the cached fundamentals refresh, so the hourly price run doesn't get slower. Past dates are dropped later,
    when summary.json is written."""
    tz = info.get("exchangeTimezoneName") or "America/New_York"
    today = now_utc().strftime("%Y-%m-%d")
    out = {"calendar_at": iso(now_utc())}
    # earningsTimestamp is often the last report; earningsTimestampStart/End the next (maybe estimated) window.
    cands = []
    for key in ("earningsTimestamp", "earningsTimestampStart", "earningsTimestampEnd"):
        dt = _ts_date(info.get(key), tz)
        if dt and dt >= today:
            cands.append((dt, key))
    ex_div, pay = _ts_date(info.get("exDividendDate")), _ts_date(info.get("dividendDate"))
    if not etf and not cands:
        try:
            cal = t.calendar or {}
            for dt in cal.get("Earnings Date") or []:
                dt = _ts_date(dt)
                if dt and dt >= today:
                    cands.append((dt, "calendar"))
            ex_div = ex_div or _ts_date(cal.get("Ex-Dividend Date"))
            pay = pay or _ts_date(cal.get("Dividend Date"))
        except Exception:  # noqa: BLE001
            pass
    if cands:
        dt, key = min(cands)
        out["earnings_date"] = dt
        if key != "earningsTimestamp" and info.get("isEarningsDateEstimate"):
            out["earnings_est"] = True
    if ex_div:
        out["ex_div_date"] = ex_div
    if pay:
        out["div_pay_date"] = pay
    return out


# ---------------------------------------------------------------- fundamentals
def fetch_info(tk, is_etf, old_fin=None):
    t = yf.Ticker(tk)
    info = t.info or {}
    if not info or (info.get("quoteType") is None and info.get("longName") is None and info.get("shortName") is None):
        raise ValueError("empty info")
    etf = is_etf or info.get("quoteType") == "ETF"
    # Without Yahoo's crumb (rate-limited) .info can come back with only a handful of keys: flag it, so the
    # refresh keeps the older cached values for whatever is missing instead of blanking them.
    partial = len(info) < 40
    dy = num(info.get("dividendYield"))  # recent yfinance: percent (2.24 = 2.24%)
    if dy is None and num(info.get("trailingAnnualDividendYield")):
        dy = num(info.get("trailingAnnualDividendYield")) * 100
    if dy is None and etf and num(info.get("yield")) is not None:
        dy = num(info.get("yield")) * 100
    d = {
        "fetched_at": iso(now_utc()),
        "type": "etf" if etf else "stock",
        "name": info.get("longName") or info.get("shortName"),
        "currency": info.get("currency"),
        "exchange": info.get("fullExchangeName") or info.get("exchange"),
        "info_price": num(info.get("regularMarketPrice") or info.get("currentPrice") or info.get("navPrice")),
        "financial_currency": info.get("financialCurrency"),
        "dividend_yield": rnd(dy, 3),
        "summary": trim(info.get("longBusinessSummary")),
        "website": info.get("website"),
        **calendar_dates(t, info, etf),
    }
    if partial:
        d["partial"] = True
    if etf:
        er = num(info.get("netExpenseRatio"))
        if er is None and num(info.get("annualReportExpenseRatio")) is not None:
            er = num(info.get("annualReportExpenseRatio")) * 100
        d.update({
            "expense_ratio": rnd(er, 3),
            "aum": num(info.get("totalAssets")),
            "category": info.get("category"),
            "fund_family": info.get("fundFamily"),
            "beta": rnd(info.get("beta3Year") or info.get("beta"), 2),
        })
        try:
            th = t.funds_data.top_holdings
            if th is not None and len(th):
                d["holdings"] = [[str(sym), str(row.get("Name") or sym), rnd(num(row.get("Holding Percent")) * 100, 2)
                                  if num(row.get("Holding Percent")) is not None else None]
                                 for sym, row in th.head(10).iterrows()]
        except Exception:  # noqa: BLE001
            pass
    else:
        d.update({
            "market_cap": num(info.get("marketCap")),
            "pe": rnd(info.get("trailingPE"), 2),
            # Yahoo mixes currencies in forward P/E when the quote and the reports differ (e.g. ILA vs USD).
            "forward_pe": rnd(info.get("forwardPE"), 2) if (info.get("currency") == info.get("financialCurrency")
                                                             or info.get("currency") not in SUBUNITS) else None,
            "beta": rnd(info.get("beta"), 2),
            "industry": info.get("industry"),
            "sector": info.get("sector"),
            "employees": info.get("fullTimeEmployees"),
        })
        fin = financials(tk, t, info, old_fin)
        if fin:
            d["fin"] = fin
    return d


# ---------------------------------------------------------------- research fundamentals ("fin")
def _row(df, *names):
    """First matching statement row -> {year: value} (NaN dropped), or {}."""
    if df is None or getattr(df, "empty", True):
        return {}
    for n in names:
        if n in df.index:
            out = {}
            for col, v in df.loc[n].items():
                v = num(v)
                if v is not None and hasattr(col, "year"):
                    out[col.year] = v
            if out:
                return out
    return {}


def _pct100(v, d=1):
    """Yahoo ratio (0.123) -> percent (12.3)."""
    v = num(v)
    return None if v is None else round(v * 100, d)


def financials(tk, t, info, old):
    """Compact research fundamentals for a stock. `info` may be {} (the .info call failed): then only the statements
    are used. `old` = the cached "fin" (its statement trend is kept when it's younger than FIN_TTL_H)."""
    info = info or {}
    old = old or {}
    ccy = info.get("currency")
    sub = SUBUNITS.get(ccy, (None, 1))[1]  # analyst targets are quoted like the price (agorot for .TA)
    f = {
        "ccy": info.get("financialCurrency") or old.get("ccy"),
        "rev": num(info.get("totalRevenue")), "rev_g": _pct100(info.get("revenueGrowth")),
        "earn_g": _pct100(info.get("earningsGrowth")),
        "gm": _pct100(info.get("grossMargins")), "om": _pct100(info.get("operatingMargins")),
        "nm": _pct100(info.get("profitMargins")),
        "fcf": num(info.get("freeCashflow")), "ocf": num(info.get("operatingCashflow")),
        "ebitda": num(info.get("ebitda")),
        "debt": num(info.get("totalDebt")), "cash": num(info.get("totalCash")),
        # Yahoo's debtToEquity is in percent (120 = 1.2x)
        "de": rnd(num(info.get("debtToEquity")) / 100, 2) if num(info.get("debtToEquity")) is not None else None,
        "cr": rnd(info.get("currentRatio"), 2),
        "roe": _pct100(info.get("returnOnEquity")), "roa": _pct100(info.get("returnOnAssets")),
        "div_rate": rnd(num(info.get("dividendRate")) / sub, 4) if num(info.get("dividendRate")) is not None else None,
        "payout": _pct100(info.get("payoutRatio")),
        "div5y": rnd(info.get("fiveYearAvgDividendYield"), 2),  # already in percent
        "eps": rnd(num(info.get("trailingEps")), 3), "feps": rnd(num(info.get("forwardEps")), 3),
        "peg": rnd(info.get("trailingPegRatio") or info.get("pegRatio"), 2),
        "ps": rnd(info.get("priceToSalesTrailing12Months"), 2), "pb": rnd(info.get("priceToBook"), 2),
        "ev_ebitda": rnd(info.get("enterpriseToEbitda"), 2),
        "shares": num(info.get("sharesOutstanding")),
        "tgt_mean": rnd(num(info.get("targetMeanPrice")) / sub, 2) if num(info.get("targetMeanPrice")) else None,
        "tgt_high": rnd(num(info.get("targetHighPrice")) / sub, 2) if num(info.get("targetHighPrice")) else None,
        "tgt_low": rnd(num(info.get("targetLowPrice")) / sub, 2) if num(info.get("targetLowPrice")) else None,
        "rec_mean": rnd(info.get("recommendationMean"), 2),
        "rec_key": info.get("recommendationKey") if info.get("recommendationKey") not in (None, "none") else None,
        "n_analysts": info.get("numberOfAnalystOpinions"),
    }
    if sub != 1:  # per-share figures in agorot -> shekels
        for k in ("eps", "feps"):
            if f[k] is not None and info.get("financialCurrency") == ccy:
                f[k] = rnd(f[k] / sub, 3)
    if not info:  # .info failed: keep the older .info-based values instead of blanking them
        for k, v in old.items():
            if f.get(k) is None and k not in ("years", "years_at"):
                f[k] = v
    # annual statements: last 4 fiscal years, refetched at most weekly
    years, years_at = old.get("years"), old.get("years_at")
    if not years or age_hours(years_at) > FIN_TTL_H:
        try:
            inc, cf = t.income_stmt, t.cashflow
            rev = _row(inc, "Total Revenue", "Operating Revenue")
            ni = _row(inc, "Net Income Common Stockholders", "Net Income")
            gp, op = _row(inc, "Gross Profit"), _row(inc, "Operating Income", "Total Operating Income As Reported")
            fcf = _row(cf, "Free Cash Flow")
            ocf = _row(cf, "Operating Cash Flow")
            dv = _row(cf, "Cash Dividends Paid", "Common Stock Dividend Paid")
            ys = sorted(set(rev) | set(ni) | set(fcf), reverse=True)[:4]
            years = [{k: v for k, v in {"y": y, "rev": rev.get(y), "ni": ni.get(y), "fcf": fcf.get(y),
                                        "ocf": ocf.get(y), "gp": gp.get(y), "op": op.get(y),
                                        "div": abs(dv[y]) if y in dv else None}.items() if v is not None}
                     for y in sorted(ys)]
            years = [y for y in years if len(y) > 1] or None
            years_at = iso(now_utc())
            if any(f[k] is None for k in ("debt", "cash", "de", "cr", "roe", "roa")):
                try:
                    bs = t.balance_sheet
                    if years:
                        years[-1].update({k: v for k, v in {
                            "debt": _row(bs, "Total Debt").get(years[-1]["y"]),
                            "cash": _row(bs, "Cash Cash Equivalents And Short Term Investments",
                                         "Cash And Cash Equivalents").get(years[-1]["y"]),
                            "eq": _row(bs, "Stockholders Equity", "Common Stock Equity").get(years[-1]["y"]),
                            "assets": _row(bs, "Total Assets").get(years[-1]["y"]),
                            "ca": _row(bs, "Current Assets").get(years[-1]["y"]),
                            "cl": _row(bs, "Current Liabilities").get(years[-1]["y"]),
                        }.items() if v is not None})
                except Exception:  # noqa: BLE001
                    pass
        except Exception as e:  # noqa: BLE001
            log.info("statements %-6s failed: %s", tk, e)
    if years:
        f["years"], f["years_at"] = years, years_at
        last = years[-1]
        prev = years[-2] if len(years) > 1 else {}
        basis = []
        def fill(k, v):
            if f.get(k) is None and v is not None:
                f[k] = v
                basis.append(k)
        r, n = last.get("rev"), last.get("ni")
        fill("rev", r)
        fill("rev_g", pct(r, prev.get("rev")) if r and prev.get("rev") else None)
        fill("earn_g", pct(n, prev.get("ni")) if n and prev.get("ni") and prev["ni"] > 0 else None)
        if r:
            fill("gm", rnd(last["gp"] / r * 100, 1) if last.get("gp") is not None else None)
            fill("om", rnd(last["op"] / r * 100, 1) if last.get("op") is not None else None)
            fill("nm", rnd(n / r * 100, 1) if n is not None else None)
        fill("fcf", last.get("fcf"))
        fill("ocf", last.get("ocf"))
        fill("debt", last.get("debt"))
        fill("cash", last.get("cash"))
        eq = last.get("eq")
        fill("de", rnd(last["debt"] / eq, 2) if last.get("debt") is not None and eq and eq > 0 else None)
        fill("cr", rnd(last["ca"] / last["cl"], 2) if last.get("ca") and last.get("cl") else None)
        fill("roe", rnd(n / eq * 100, 1) if n is not None and eq and eq > 0 else None)
        fill("roa", rnd(n / last["assets"] * 100, 1) if n is not None and last.get("assets") else None)
        fill("payout", rnd(last["div"] / n * 100, 1) if last.get("div") and n and n > 0 else None)
        if last.get("div") and last.get("fcf") and last["fcf"] > 0:
            f["fcf_payout"] = rnd(last["div"] / last["fcf"] * 100, 1)  # dividends paid / free cash flow, last FY
        if basis:
            f["fy_basis"] = {"year": last["y"], "fields": basis}  # these came from the fiscal year, not TTM
        elif info and not basis:
            f.pop("fy_basis", None)
    f["fin_at"] = iso(now_utc()) if info else old.get("fin_at")
    return {k: v for k, v in f.items() if v is not None}



def refresh_fundamentals(cache, tickers, etf_set, max_refresh, force=(), theme_set=frozenset()):
    missing = [t for t in tickers if t not in cache]
    forced = [t for t in force if t in tickers and t not in missing]
    stale = sorted((t for t in tickers if t in cache and t not in forced
                    and age_hours(cache[t].get("fetched_at")) > FUND_TTL_H),
                   key=lambda t: cache[t].get("fetched_at") or "")
    todo = missing + forced + stale[:max_refresh]
    log.info("fundamentals: %d cached, %d missing, %d stale -> fetching %d", len(tickers) - len(missing),
             len(missing), len(stale), len(todo))
    for attempt in range(2):
        if attempt:
            if not todo:
                break
            log.info("fundamentals retry for %d ticker(s)", len(todo))
            time.sleep(RETRY_PAUSE)
        failed = []
        for i, tk in enumerate(todo):
            if i:
                time.sleep(INFO_DELAY)
            old = cache.get(tk, {})
            try:
                new = fetch_info(tk, tk in etf_set, old.get("fin"))
                if new.pop("partial", False) and old:  # keep older values for the fields Yahoo left out
                    for k, v in old.items():
                        if new.get(k) is None:
                            new[k] = v
                    new["fetched_at"] = old.get("fetched_at")  # so the next run tries again
                    if isinstance(old.get("fin"), dict) and isinstance(new.get("fin"), dict):
                        for k, v in old["fin"].items():
                            new["fin"].setdefault(k, v)
                if "news" in old:  # keep the news cache across fundamentals refreshes
                    new["news"], new["news_at"] = old["news"], old.get("news_at")
                if new.get("type") == "stock" and tk not in theme_set:  # theme stocks: refresh_news, every 3 h
                    try:
                        new["news"], new["news_at"] = parse_news(yf.Ticker(tk).news), iso(now_utc())
                    except Exception as e:  # noqa: BLE001
                        log.info("news %-6s failed: %s", tk, e)
                cache[tk] = new
            except Exception as e:  # noqa: BLE001
                failed.append(tk)
                log.info("info %-6s failed: %s", tk, e)
                # The statements don't need Yahoo's crumb: refresh the research trend for a cached stock anyway.
                if old and old.get("type") == "stock" and tk not in etf_set and attempt == 1:
                    try:
                        tt = yf.Ticker(tk)
                        fin = financials(tk, tt, {}, old.get("fin"))
                        if fin:
                            old["fin"] = fin
                        if tk not in theme_set:  # the news endpoint doesn't need the crumb either
                            old["news"], old["news_at"] = parse_news(tt.news), iso(now_utc())
                    except Exception:  # noqa: BLE001
                        pass
            if (i + 1) % 100 == 0:
                log.info("fundamentals: %d/%d", i + 1, len(todo))
        todo = failed
    if todo:
        log.warning("fundamentals still failing (kept old data if any): %s", ", ".join(todo))


def refresh_news(cache, tickers):
    todo = [t for t in tickers if t in cache and age_hours(cache[t].get("news_at")) > NEWS_TTL_H]
    log.info("news: refreshing %d of %d theme tickers", len(todo), len(tickers))
    for i, tk in enumerate(todo):
        if i:
            time.sleep(INFO_DELAY)
        try:
            cache[tk]["news"] = parse_news(yf.Ticker(tk).news)
            cache[tk]["news_at"] = iso(now_utc())
        except Exception as e:  # noqa: BLE001
            log.info("news %-6s failed: %s", tk, e)


# ---------------------------------------------------------------- output helpers
def equal_weight_index(closes):
    if not closes:
        return []
    df = pd.DataFrame(closes).sort_index()
    rets = df.pct_change().mean(axis=1, skipna=True).fillna(0)
    idx = 100 * (1 + rets).cumprod()
    return [[d.strftime("%Y-%m-%d"), round(float(v), 2)] for d, v in idx.items()]


def avg(values):
    vals = [v for v in values if v is not None]
    return round(sum(vals) / len(vals), 2) if vals else None


def write_if_changed(path, text):
    if path.exists() and path.read_text() == text:
        return False
    path.write_text(text)
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-refresh", type=int, default=MAX_REFRESH, help="max stale fundamentals to refresh")
    ap.add_argument("--skip-fundamentals", action="store_true", help="prices only, reuse the cache as is")
    ap.add_argument("--refresh", default="", help="comma-separated tickers whose fundamentals are refetched now")
    args = ap.parse_args()
    t0 = time.time()

    categories = json.loads(CATEGORIES.read_text())
    sp500 = {d["ticker"]: d for d in json.loads(SP500.read_text())} if SP500.exists() else {}
    etf_groups = json.loads(ETFS.read_text()) if ETFS.exists() else {}
    etf_of = {}
    for g, tks in etf_groups.items():
        for tk in tks:
            etf_of.setdefault(tk.upper(), g)
    israel = {}
    if ISRAEL.exists():
        for g, rows in json.loads(ISRAEL.read_text()).get("groups", {}).items():
            for r in rows:
                israel.setdefault(r["ticker"].upper(), dict(r, group=g))
    theme_tks = list(dict.fromkeys(t.upper() for ts in categories.values() for t in ts))
    themes_of = {}
    for name, tks in categories.items():
        for tk in tks:
            themes_of.setdefault(tk.upper(), []).append(name)
    added = load_added()
    universe = list(dict.fromkeys(theme_tks + list(sp500) + list(etf_of) + list(israel) + [BENCHMARK] + list(added)))
    log.info("universe: %d tickers (%d S&P 500, %d theme, %d ETF, %d Israel, %d added by you)", len(universe),
             len(sp500), len(theme_tks), len(etf_of), len(israel), len(added))

    cache = json.loads(FUNDAMENTALS.read_text()) if FUNDAMENTALS.exists() else {}

    # 1) prices
    frames = download_prices(universe)
    fx = {}
    try:
        ils = yf.download("ILS=X", period="5d", interval="1d", auto_adjust=True, progress=False)["Close"].dropna()
        fx["ILS"] = round(float(ils.iloc[-1].iloc[0] if hasattr(ils.iloc[-1], "iloc") else ils.iloc[-1]), 4)
    except Exception as e:  # noqa: BLE001
        log.warning("USD/ILS rate failed: %s", e)
    # .TA lines are quoted in agorot even before their first fundamentals fetch (e.g. a newly added ticker)
    raw_ccy = {tk: (israel.get(tk, {}).get("currency") or cache.get(tk, {}).get("currency")
                    or ("ILA" if tk.endswith(".TA") else "USD")) for tk in universe}
    metrics, failed = {}, []
    for tk in universe:
        if tk not in frames:
            failed.append(tk)
            log.warning("skip %-6s no price data from Yahoo", tk)
            continue
        if raw_ccy[tk] in SUBUNITS:  # agorot -> shekels (and similar sub-units)
            frames[tk] = fix_unit_jumps(tk, frames[tk]) / SUBUNITS[raw_ccy[tk]][1]
        try:
            metrics[tk] = price_metrics(tk, frames[tk])
        except Exception as e:  # noqa: BLE001
            failed.append(tk)
            log.warning("skip %-6s %s", tk, e)
    t_prices = time.time() - t0
    log.info("prices done in %.0fs: %d ok, %d failed", t_prices, len(metrics), len(failed))

    # 2) fundamentals + news (cached)
    if not args.skip_fundamentals:
        force = [x.strip().upper() for x in args.refresh.split(",") if x.strip()]
        refresh_fundamentals(cache, [t for t in universe if t in metrics], set(etf_of), args.max_refresh, force,
                             frozenset(theme_tks))
        refresh_news(cache, [t for t in theme_tks if t in metrics])
    t_fund = time.time() - t0 - t_prices

    # 3) shared sparkline dates: SPY's last year of trading days, evenly sampled
    spy = metrics.get(BENCHMARK)
    ref_dates = list((spy or next(iter(metrics.values())))["_close_1y"].index)
    step = (len(ref_dates) - 1) / (SPARK_POINTS - 1)
    spark_dates = [ref_dates[round(i * step)] for i in range(SPARK_POINTS)]

    stocks, details = {}, {}
    today = now_utc().strftime("%Y-%m-%d")
    for tk, m in metrics.items():
        f = cache.get(tk, {})
        etf = tk in etf_of or f.get("type") == "etf"
        sp = sp500.get(tk)
        il = israel.get(tk)
        ccy = f.get("currency") or raw_ccy[tk]
        div = 1
        if ccy in SUBUNITS:
            ccy, div = SUBUNITS[ccy]
        c1y = m["_close_1y"]
        spark = [rpx(v) for v in c1y.reindex(c1y.index.union(spark_dates)).ffill().reindex(spark_dates)]
        price = m["price"]
        d = {
            "ticker": tk, "type": "etf" if etf else "stock",
            "name": (il and il.get("name")) or f.get("name") or (sp and sp["name"]) or tk,
            "price": price, "currency": ccy,
            **{k: m[k] for k in ("change_1d", "return_1m", "return_ytd", "return_1y", "low_52w", "high_52w",
                                 "last_close_date", "sma50", "sma200")},
            "dividend_yield": f.get("dividend_yield"),
            # calendar (cached with the fundamentals): only dates from today on
            **{k: f[k] for k in ("earnings_date", "ex_div_date", "div_pay_date") if (f.get(k) or "") >= today},
            "earnings_est": True if f.get("earnings_est") and (f.get("earnings_date") or "") >= today else None,
            "spark": spark,
        }
        if etf:
            d.update({"etf_group": etf_of.get(tk), "category": f.get("category"),
                      "expense_ratio": f.get("expense_ratio"), "aum": f.get("aum")})
        else:
            cap = f.get("market_cap")  # Yahoo gives it in the main unit (ILS for .TA), not agorot
            ip = f.get("info_price")
            if cap and ip and price:  # scale the daily-cached market cap with the price move since
                cap = cap * price / (ip / div)
            ysec = (il and il.get("sector")) or f.get("sector")
            d.update({
                "market_cap": round(cap) if cap else None, "pe": f.get("pe"),
                "sector": (sp and sp["sector"]) or SECTOR_MAP.get(ysec, ysec),
                "industry": f.get("industry") or (sp and sp["sub_industry"]),
            })
            if sp:
                d["sp500"] = True
            if il:
                d.update({"il": "tase" if il["group"].startswith("Tel Aviv") else "us", "name_he": il.get("name_he"),
                          "ta_index": il.get("index"), "dual": il.get("dual_listed_with")})
        if tk in themes_of:
            d["themes"] = themes_of[tk]
        if tk in added:
            d["added"] = True
        stocks[tk] = {k: v for k, v in d.items() if v is not None}
        details[tk] = {k: v for k, v in {
            "ticker": tk,
            "history_1y": series_points(c1y),
            "history_5y_weekly": series_points(m["_weekly"]),
            "return_6m": m["return_6m"], "return_5y": m["return_5y"],
            "exchange": f.get("exchange"), "summary": f.get("summary"), "website": f.get("website"),
            "employees": f.get("employees"), "forward_pe": f.get("forward_pe"), "beta": f.get("beta"),
            "sub_industry": sp and sp["sub_industry"], "fund_family": f.get("fund_family"),
            "holdings": f.get("holdings"),
            "fin": f.get("fin"),  # research fundamentals + 4-year trend (detail file only, not summary.json)
            "news": f.get("news") if tk in themes_of or (not etf and age_hours(f.get("news_at")) < NEWS_KEEP_H) else None,
            "fundamentals_at": f.get("fetched_at"),
        }.items() if v is not None}

    for d in stocks.values():  # only link a dual listing that is in the data
        if d.get("dual") and d["dual"] not in stocks:
            del d["dual"]

    themes = {}
    for name, tks in categories.items():
        members = [t.upper() for t in tks if t.upper() in stocks]
        themes[name] = {
            "count": len(tks), "with_data": len(members),
            "avg_change_1d": avg(stocks[t].get("change_1d") for t in members),
            "avg_return_1m": avg(stocks[t].get("return_1m") for t in members),
            "avg_return_ytd": avg(stocks[t].get("return_ytd") for t in members),
            "avg_return_1y": avg(stocks[t].get("return_1y") for t in members),
            "index_1y": equal_weight_index({t: metrics[t]["_close_1y"] for t in members}),
        }

    benchmark = None
    if spy:
        benchmark = {"ticker": BENCHMARK, "name": "SPDR S&P 500 ETF", "history_1y": series_points(spy["_close_1y"]),
                     **{k: spy[k] for k in ("change_1d", "return_1m", "return_ytd", "return_1y")}}

    updated = iso(now_utc())
    out = {
        "updated_at": updated,
        "categories": categories,
        "etf_groups": etf_groups,
        "themes": themes,
        "benchmark": benchmark,
        "spark_dates": [d.strftime("%Y-%m-%d") for d in spark_dates],
        "fx": fx,
        "stocks": stocks,
        "failed": failed,
        # "Added by you": requested on the site or listed in extra_tickers.json
        "added": [{"ticker": tk, "added_at": a["added_at"], "source": a["source"],
                   "status": "live" if tk in stocks else "not_found"} for tk, a in added.items()],
    }
    DETAIL_DIR.mkdir(parents=True, exist_ok=True)
    SUMMARY.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False))
    FUNDAMENTALS.write_text(json.dumps(dict(sorted(cache.items())), separators=(",", ":"), allow_nan=False))
    changed = 0
    for tk, d in details.items():
        d["updated_at"] = updated
        changed += write_if_changed(DETAIL_DIR / f"{tk}.json", json.dumps(d, separators=(",", ":"), allow_nan=False))
    keep = {f"{tk}.json" for tk in details}
    for p in DETAIL_DIR.glob("*.json"):
        if p.name not in keep:
            p.unlink()
    if LEGACY.exists():
        LEGACY.unlink()
    log.info("wrote summary.json (%d tickers, %.0f KB), %d detail files (%d changed), fundamentals.json (%.0f KB)",
             len(stocks), SUMMARY.stat().st_size / 1024, len(details), changed, FUNDAMENTALS.stat().st_size / 1024)
    log.info("failed (%d): %s", len(failed), ", ".join(failed) or "none")
    log.info("timing: prices %.0fs, fundamentals/news %.0fs, total %.0fs", t_prices, t_fund, time.time() - t0)


if __name__ == "__main__":
    main()
