#!/usr/bin/env python3
"""Fetch stock data for every ticker in categories.json via yfinance.

Writes site/data/stocks.json. Tickers that fail are retried (RETRIES extra passes, with a pause) and then
skipped with a warning. A ticker whose last close is older than STALE_DAYS is treated as failed
(usually delisted or taken private: Yahoo keeps returning the last few old bars).
Usage: python3 scripts/fetch_data.py
"""
import json
import logging
import math
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import yfinance as yf

ROOT = Path(__file__).resolve().parent.parent
CATEGORIES = ROOT / "categories.json"
OUT = ROOT / "site" / "data" / "stocks.json"
DELAY = 1.0  # seconds between tickers, to be polite
BENCHMARK = "SPY"
RETRIES = 2        # extra passes over failed tickers
RETRY_PAUSE = 5.0  # seconds before each retry pass
STALE_DAYS = 10    # last close older than this (calendar days) => treat as failed

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("fetch")
logging.getLogger("yfinance").setLevel(logging.CRITICAL)


def num(v):
    """Return a JSON-safe float or None."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


def pct(a, b):
    if a is None or b is None or b == 0:
        return None
    return (a / b - 1) * 100


def close_on_or_before(series, ts):
    s = series[series.index <= ts]
    return num(s.iloc[-1]) if len(s) else None


def series_points(s, decimals=2):
    return [[d.strftime("%Y-%m-%d"), round(float(v), decimals)] for d, v in s.items() if num(v) is not None]


def trim(text, limit=400):
    if not text:
        return None
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit].rsplit(" ", 1)[0]
    return cut.rstrip(",;:") + "…"


def parse_news(raw):
    out = []
    for item in raw or []:
        try:
            c = item.get("content", item)
            title = c.get("title")
            link = (
                (c.get("canonicalUrl") or {}).get("url")
                or (c.get("clickThroughUrl") or {}).get("url")
                or c.get("link")
            )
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


def fetch(ticker, with_details=True):
    t = yf.Ticker(ticker)
    hist = t.history(period="5y", interval="1d", auto_adjust=True)
    if hist is None or hist.empty or "Close" not in hist:
        raise ValueError("no price history")
    close = hist["Close"].dropna()
    if close.index.tz is not None:
        close.index = close.index.tz_localize(None)
    if len(close) < 2:
        raise ValueError("not enough history")

    last_ts = close.index[-1]
    age = (pd.Timestamp.now() - last_ts).days
    if age > STALE_DAYS:
        raise ValueError(f"stale data: last close {last_ts.date()} ({age} days ago), probably delisted")
    price = num(close.iloc[-1])
    prev = num(close.iloc[-2])
    one_year = close[close.index > last_ts - pd.DateOffset(years=1)]
    weekly = close.resample("W-FRI").last().dropna()

    d = {
        "ticker": ticker,
        "price": price,
        "change_1d": pct(price, prev),
        "return_1m": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(months=1))),
        "return_6m": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(months=6))),
        "return_ytd": pct(price, close_on_or_before(close, datetime(last_ts.year - 1, 12, 31, 23, 59))),
        "return_1y": pct(price, close_on_or_before(close, last_ts - pd.DateOffset(years=1))),
        "return_5y": pct(price, num(close.iloc[0])) if (last_ts - close.index[0]).days > 365 * 4.5 else None,
        "history_1y": series_points(one_year),
        "history_5y_weekly": series_points(weekly),
        "last_close_date": last_ts.strftime("%Y-%m-%d"),
    }
    if not with_details:
        return d

    info = {}
    try:
        info = t.info or {}
    except Exception as e:  # noqa: BLE001
        log.warning("%s: info failed (%s)", ticker, e)

    dy = num(info.get("dividendYield"))
    # Recent yfinance reports dividendYield in percent (2.24 = 2.24%). Fall back to the trailing fraction.
    if dy is None and num(info.get("trailingAnnualDividendYield")):
        dy = num(info.get("trailingAnnualDividendYield")) * 100
    d.update({
        "name": info.get("longName") or info.get("shortName") or ticker,
        "currency": info.get("currency") or "USD",
        "exchange": info.get("fullExchangeName") or info.get("exchange"),
        "market_cap": num(info.get("marketCap")),
        "pe": num(info.get("trailingPE")),
        "forward_pe": num(info.get("forwardPE")),
        "dividend_yield": dy,
        "beta": num(info.get("beta")),
        "low_52w": num(info.get("fiftyTwoWeekLow")) or num(one_year.min()),
        "high_52w": num(info.get("fiftyTwoWeekHigh")) or num(one_year.max()),
        "industry": info.get("industry"),
        "sector": info.get("sector"),
        "website": info.get("website"),
        "employees": info.get("fullTimeEmployees"),
        "summary": trim(info.get("longBusinessSummary")),
    })
    try:
        d["news"] = parse_news(t.news)
    except Exception as e:  # noqa: BLE001
        log.warning("%s: news failed (%s)", ticker, e)
        d["news"] = []
    return d


def equal_weight_index(members):
    """Equal-weight index (start = 100) built from daily returns of the members' 1y histories."""
    frames = {}
    for s in members:
        if s.get("history_1y"):
            ser = pd.Series({p[0]: p[1] for p in s["history_1y"]})
            frames[s["ticker"]] = ser
    if not frames:
        return []
    df = pd.DataFrame(frames).sort_index()
    rets = df.pct_change().mean(axis=1, skipna=True).fillna(0)
    idx = 100 * (1 + rets).cumprod()
    return [[d, round(float(v), 2)] for d, v in idx.items()]


def avg(values):
    vals = [v for v in values if v is not None]
    return sum(vals) / len(vals) if vals else None


def main():
    categories = json.loads(CATEGORIES.read_text())
    tickers = list(dict.fromkeys(t.upper() for ts in categories.values() for t in ts))
    stocks, failed = {}, []

    todo = tickers
    for attempt in range(RETRIES + 1):
        if attempt:
            if not todo:
                break
            log.info("retry pass %d for %d ticker(s): %s", attempt, len(todo), ", ".join(todo))
            time.sleep(RETRY_PAUSE)
        failed = []
        for i, tk in enumerate(todo):
            if i:
                time.sleep(DELAY)
            try:
                stocks[tk] = fetch(tk)
                log.info("ok   %-6s %s", tk, stocks[tk].get("name"))
            except Exception as e:  # noqa: BLE001
                failed.append(tk)
                level = log.warning if attempt == RETRIES else log.info
                level("%s %-6s fetch failed: %s", "skip" if attempt == RETRIES else "fail", tk, e)
        todo = failed

    benchmark = None
    try:
        time.sleep(DELAY)
        b = fetch(BENCHMARK, with_details=False)
        benchmark = {"ticker": BENCHMARK, "name": "SPDR S&P 500 ETF", "history_1y": b["history_1y"],
                     "return_1y": b["return_1y"], "change_1d": b["change_1d"],
                     "return_1m": b["return_1m"], "return_ytd": b["return_ytd"]}
    except Exception as e:  # noqa: BLE001
        log.warning("benchmark %s failed: %s", BENCHMARK, e)

    themes = {}
    for name, tks in categories.items():
        members = [stocks[t.upper()] for t in tks if t.upper() in stocks]
        themes[name] = {
            "count": len(tks),
            "with_data": len(members),
            "avg_change_1d": avg(m.get("change_1d") for m in members),
            "avg_return_1m": avg(m.get("return_1m") for m in members),
            "avg_return_ytd": avg(m.get("return_ytd") for m in members),
            "avg_return_1y": avg(m.get("return_1y") for m in members),
            "index_1y": equal_weight_index(members),
        }

    out = {
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "categories": categories,
        "themes": themes,
        "benchmark": benchmark,
        "stocks": stocks,
        "failed": failed,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False))
    log.info("wrote %s (%d stocks, %d failed: %s, %.0f KB)", OUT.relative_to(ROOT), len(stocks), len(failed),
             ", ".join(failed) or "none", OUT.stat().st_size / 1024)


if __name__ == "__main__":
    main()
