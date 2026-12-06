#!/usr/bin/env python3
"""Fetch the current S&P 500 constituents from Wikipedia and write sp500.json.

Each entry: ticker (Yahoo format, BRK.B -> BRK-B), name, sector (GICS), sub_industry (GICS).
Run it by hand now and then (the index changes a few times a quarter), then run fetch_data.py.
Usage: python3 scripts/update_sp500.py
"""
import json
from io import StringIO
from pathlib import Path

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "sp500.json"
URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
HEADERS = {"User-Agent": "stock-themes/1.0 (personal static dashboard; S&P 500 list refresh)"}


def main():
    r = requests.get(URL, headers=HEADERS, timeout=30)
    r.raise_for_status()
    tables = pd.read_html(StringIO(r.text), attrs={"id": "constituents"})
    df = tables[0]
    out = []
    for _, row in df.iterrows():
        sym = str(row["Symbol"]).strip().upper().replace(".", "-")
        out.append({
            "ticker": sym,
            "name": str(row["Security"]).strip(),
            "sector": str(row["GICS Sector"]).strip(),
            "sub_industry": str(row["GICS Sub-Industry"]).strip(),
        })
    out.sort(key=lambda d: d["ticker"])
    if len(out) < 480:
        raise SystemExit(f"only {len(out)} rows parsed, refusing to overwrite {OUT.name}")
    OUT.write_text(json.dumps(out, indent=1) + "\n")
    sectors = sorted({d["sector"] for d in out})
    print(f"wrote {OUT.name}: {len(out)} tickers, {len(sectors)} sectors: {', '.join(sectors)}")


if __name__ == "__main__":
    main()
