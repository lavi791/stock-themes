#!/usr/bin/env python3
"""Build and verify israel.json (Israeli stocks on TASE and in the US) with yfinance.

Index membership (TA-35 / TA-90 = rest of TA-125) comes from the Hebrew Wikipedia
template "תבנית:מדד תל אביב בסיס/נתונים", which a bot refreshes daily from TASE/Maya.
Each ticker is checked with yfinance: it needs a recent price (<= MAX_AGE_DAYS old) and
a name. Failures are retried once and then listed under "dropped".

Usage:  python3 scripts/verify_israel.py [--out israel.json]
"""
import argparse
import datetime as dt
import json
import sys
import time
from pathlib import Path

import yfinance as yf

MAX_AGE_DAYS = 10

NOTES = ("ILA = agorot (1/100 of a shekel); divide .TA prices by 100 to get ILS (₪). "
         "Every .TA ticker here is reported by Yahoo in ILA; US tickers are USD. "
         "TASE trades Mon-Fri since 5 Jan 2026 (first Friday session 9 Jan 2026; previously Sun-Thu). "
         "Yahoo intraday bars run ~09:55-17:30 Israel time Mon-Thu and ~09:55-13:50 on Fri "
         "(= 07:55-15:30 / 07:55-11:50 UTC in winter, one hour earlier in summer, Asia/Jerusalem DST). "
         "Closed on Jewish holidays and holiday eves. "
         "'index' TA-90 means the stock is in the TA-125 but not the TA-35. "
         "dual_listed_with points to the same company's Tel Aviv line.")
SOURCES = {
    "index_membership": "he.wikipedia.org Template:מדד תל אביב בסיס/נתונים (bot-updated daily from TASE/Maya)",
    "prices_names_sectors_currency": "Yahoo Finance via yfinance",
}
DELAY = 0.6

# (ticker or [candidate tickers], English name, Hebrew name, index)
TASE = [
    # ---- TA-35 ----
    ("ESLT.TA", "Elbit Systems", "אלביט מערכות", "TA-35"),
    ("TEVA.TA", "Teva Pharmaceutical", "טבע", "TA-35"),
    ("LUMI.TA", "Bank Leumi", "בנק לאומי", "TA-35"),
    ("POLI.TA", "Bank Hapoalim", "בנק הפועלים", "TA-35"),
    ("PHOE.TA", "The Phoenix Financial", "הפניקס", "TA-35"),
    ("TSEM.TA", "Tower Semiconductor", "טאואר", "TA-35"),
    ("DSCT.TA", "Israel Discount Bank", "בנק דיסקונט", "TA-35"),
    ("ENLT.TA", "Enlight Renewable Energy", "אנלייט אנרגיה", "TA-35"),
    ("NVMI.TA", "Nova", "נובה", "TA-35"),
    ("MZTF.TA", "Mizrahi Tefahot Bank", "בנק מזרחי טפחות", "TA-35"),
    ("CYBR.TA", "Palo Alto Networks", "פאלו אלטו", "TA-35"),
    ("HARL.TA", "Harel Insurance & Finance", "הראל השקעות", "TA-35"),
    ("CLIS.TA", "Clal Insurance", "כלל ביטוח", "TA-35"),
    ("BEZQ.TA", "Bezeq", "בזק", "TA-35"),
    ("OPCE.TA", "OPC Energy", "או.פי.סי אנרגיה", "TA-35"),
    ("ORA.TA", "Ormat Technologies", "אורמת טכנולוגיות", "TA-35"),
    ("NICE.TA", "NICE", "נייס", "TA-35"),
    ("AZRG.TA", "Azrieli Group", "קבוצת עזריאלי", "TA-35"),
    ("NXSN.TA", "Next Vision", "נקסט ויז'ן", "TA-35"),
    ("NVPT.TA", "Navitas Petroleum", "נאוויטס פטרוליום", "TA-35"),
    ("TASE.TA", "Tel Aviv Stock Exchange", "הבורסה לניירות ערך", "TA-35"),
    ("MGDL.TA", "Migdal Insurance", "מגדל ביטוח", "TA-35"),
    ("BIG.TA", "BIG Shopping Centers", "ביג מרכזי קניות", "TA-35"),
    ("MGOR.TA", "Mega Or Holdings", "מגה אור", "TA-35"),
    ("MMHD.TA", "Menora Mivtachim", "מנורה מבטחים", "TA-35"),
    ("FIBI.TA", "First International Bank", "הבנק הבינלאומי", "TA-35"),
    ("ICL.TA", "ICL Group", "איי.סי.אל", "TA-35"),
    ("MLSR.TA", "Melisron", "מליסרון", "TA-35"),
    ("CAMT.TA", "Camtek", "קמטק", "TA-35"),
    ("NWMD.TA", "NewMed Energy", "ניו-מד אנרג'י", "TA-35"),
    ("DORL.TA", "Doral Group Renewable Energy", "דוראל אנרגיה", "TA-35"),
    ("DLEKG.TA", "Delek Group", "קבוצת דלק", "TA-35"),
    ("STRS.TA", "Strauss Group", "שטראוס", "TA-35"),
    ("ELAL.TA", "El Al Israel Airlines", "אל על", "TA-35"),
    ("SPEN.TA", "Shapir Engineering", "שפיר הנדסה", "TA-35"),
    # ---- TA-90 (rest of TA-125) ----
    ("MTRX.TA", "Matrix IT", "מטריקס", "TA-90"),
    ("FTAL.TA", "Fattal Holdings", "מלונות פתאל", "TA-90"),
    ("MAXO.TA", "Max Stock", "מקס סטוק", "TA-90"),
    ("ISRA.TA", "Isramco Negev 2", "ישראמקו", "TA-90"),
    ("ENRG.TA", "Energix Renewable Energies", "אנרג'יקס", "TA-90"),
    ("RATI.TA", "Ratio Energies", "רציו", "TA-90"),
    ("MVNE.TA", "Mivne Real Estate", "מבנה נדל\"ן", "TA-90"),
    ("RIT1.TA", "Reit 1", "ריט 1", "TA-90"),
    ("ELTR.TA", "Electra", "אלקטרה", "TA-90"),
    ("SKBN.TA", "Shikun & Binui", "שיכון ובינוי", "TA-90"),
    ("GNRS.TA", "Generation Capital", "ג'נריישן קפיטל", "TA-90"),
    ("BSEN.TA", "Bet Shemesh Engines", "מנועי בית שמש", "TA-90"),
    ("NOFR.TA", "Nofar Energy", "נופר אנרגיה", "TA-90"),
    ("PAZ.TA", "Paz Retail and Energy", "פז", "TA-90"),
    ("PTNR.TA", "Partner Communications", "פרטנר", "TA-90"),
    ("AMOT.TA", "Amot Investments", "אמות", "TA-90"),
    ("DIMRI.TA", "Y.H. Dimri", "דמרי", "TA-90"),
    ("ALHE.TA", "Alony Hetz", "אלוני חץ", "TA-90"),
    ("MTAV.TA", "Meitav Investment House", "מיטב", "TA-90"),
    ("HLAN.TA", "Hilan", "חילן", "TA-90"),
    ("KEN.TA", "Kenon Holdings", "קנון", "TA-90"),
    ("CEL.TA", "Cellcom Israel", "סלקום", "TA-90"),
    ("ORL.TA", "Bazan Oil Refineries", "בזן (בתי זיקוק)", "TA-90"),
    ("ENOG.TA", "Energean", "אנרג'יאן", "TA-90"),
    ("FIBIH.TA", "FIBI Holdings", "פ.י.ב.י. אחזקות", "TA-90"),
    ("FORTY.TA", "Formula Systems", "פורמולה מערכות", "TA-90"),
    ("ONE.TA", "One Technologies", "וואן טכנולוגיות", "TA-90"),
    ("SAE.TA", "Shufersal", "שופרסל", "TA-90"),
    ("MSKE.TA", "Meshek Energy", "משק אנרגיה", "TA-90"),
    ("TRPZ.TA", "Turpaz Industries", "תורפז", "TA-90"),
    ("ECNR.TA", "Econergy", "אקונרג'י", "TA-90"),
    ("NYAX.TA", "Nayax", "נאייקס", "TA-90"),
    ("INRM.TA", "Inrom Construction", "אינרום", "TA-90"),
    ("ILCO.TA", "Israel Corporation", "החברה לישראל", "TA-90"),
    ("KSTN.TA", "Keystone REIT", "קיסטון ריט", "TA-90"),
    ("RMLI.TA", "Rami Levy", "רמי לוי", "TA-90"),
    ("ARGO.TA", "Argo Properties", "ארגו פרופרטיז", "TA-90"),
    ("ARPT.TA", "Airport City", "איירפורט סיטי", "TA-90"),
    ("ISCD.TA", "Isracard", "ישראכרט", "TA-90"),
    ("AURA.TA", "Aura Investments", "אאורה", "TA-90"),
    ("PRTC.TA", "Priortech", "פריורטק", "TA-90"),
    ("FOX.TA", "Fox-Wizel", "פוקס", "TA-90"),
    ("ISRO.TA", "Isrotel", "ישרוטל", "TA-90"),
    ("ASHG.TA", "Ashtrom Group", "אשטרום", "TA-90"),
    ("GVYM.TA", "Gav-Yam", "גב-ים", "TA-90"),
    ("IDIN.TA", "IDI Insurance", "איי.די.איי ביטוח", "TA-90"),
    ("AYAL.TA", "Ayalon Insurance", "איילון ביטוח", "TA-90"),
    ("VRDS.TA", "Veridis Environment", "ורידיס", "TA-90"),
    ("MISH.TA", "Mivtach Shamir", "מבטח שמיר", "TA-90"),
    ("SCOP.TA", "Scope Metals", "סקופ", "TA-90"),
    ("ISCN.TA", "Israel Canada", "ישראל קנדה", "TA-90"),
    (["RMON.TA", "RIMO.TA"], "Rimon Consulting & Management", "רימון", "TA-90"),
    ("IES.TA", "IES Holdings", "איי.אי.אס", "TA-90"),
    (["DELG.TA", "DELT.TA"], "Delta Galil", "דלתא גליל", "TA-90"),
    ("MRIN.TA", "More Investment House", "מור בית השקעות", "TA-90"),
    ("DNYA.TA", "Danya Cebus", "דניה סיבוס", "TA-90"),
    (["RPOL.TA", "RPOP.TA", "RPL.TA"], "R.P. Optical Lab", "אר פי אופטיקל לאב", "TA-90"),
    ("IBI.TA", "IBI Investment House", "IBI בית השקעות", "TA-90"),
    ("EQTL.TA", "Equital", "אקויטל", "TA-90"),
    ("DANE.TA", "Danel", "דנאל", "TA-90"),
    ("NTML.TA", "Neto Malinda", "נטו מלינדה", "TA-90"),
    ("AFPR.TA", "AFI Properties", "אפי נכסים", "TA-90"),
    ("AFRE.TA", "Africa Israel Residences", "אפריקה ישראל מגורים", "TA-90"),
    ("BLSR.TA", "Blue Square Real Estate", "רבוע כחול נדל\"ן", "TA-90"),
    ("YHNF.TA", "M. Yochananof", "יוחננוף", "TA-90"),
    ("LAHAV.TA", "Lahav L.R.", "להב", "TA-90"),
    ("PRSK.TA", "Prashkovsky", "פרשקובסקי", "TA-90"),
    (["SBEN.TA", "SKBNE.TA", "SKEN.TA"], "Shikun & Binui Energy", "שיכון ובינוי אנרגיה", "TA-90"),
    ("SMT.TA", "Summit Real Estate", "סאמיט", "TA-90"),
    ("OPK.TA", "OPKO Health", "אופקו", "TA-90"),
    ("AZRM.TA", "Azorim", "אזורים", "TA-90"),
    (["TDGR.TA", "TDHR.TA", "TIDR.TA"], "Tidhar Group", "קבוצת תדהר", "TA-90"),
    (["LAPD.TA", "LPD.TA"], "Lapidoth Capital", "לפידות קפיטל", "TA-90"),
    ("CRSM.TA", "Carasso Motors", "קרסו מוטורס", "TA-90"),
    ("ELCO.TA", "Elco", "אלקו", "TA-90"),
    (["AMPA.TA", "AMPL.TA"], "Ampa", "אמפא", "TA-90"),
    (["AMRM.TA", "AMRAM.TA"], "Amram Avraham Construction", "עמרם אברהם", "TA-90"),
    ("TMRP.TA", "Tamar Petroleum", "תמר פטרוליום", "TA-90"),
    ("UNMI.TA", "Universal Motors Israel", "יוניברסל מוטורס", "TA-90"),
    (["VILR.TA", "VILA.TA"], "Villar International", "וילאר", "TA-90"),
    (["TLSY.TA", "TLSI.TA"], "Telsys", "טלסיס", "TA-90"),
    ("ISRS.TA", "Isras Investment", "ישרס", "TA-90"),
    (["WSGT.TA", "WESR.TA", "WSUR.TA"], "WeSure Global Tech", "ווישור", "TA-90"),
    (["AFHL.TA", "AFCN.TA"], "Afcon Holdings", "אפקון", "TA-90"),
    (["ISHI.TA", "ISSY.TA"], "Israel Shipyards", "מספנות ישראל", "TA-90"),
    (["DLTI.TA", "DLBR.TA"], "Delta Israel Brands", "דלתא ישראל מותגים", "TA-90"),
    ("DRTS.TA", "Alpha Tau Medical", "אלפא תאו", "TA-90"),
    ("BGRA.TA", "Bagira M. Holdings", "בגירה", "TA-90"),
    (["AVSR.TA", "ABSR.TA", "AVIS.TA"], "Avisror", "אביסרור", "TA-90"),
]

# (ticker, English name, Hebrew name or None, matching TASE ticker to test or None)
US = [
    ("TEVA", "Teva Pharmaceutical", "טבע", "TEVA.TA"),
    ("CHKP", "Check Point Software", "צ'ק פוינט", None),
    ("NICE", "NICE", "נייס", "NICE.TA"),
    ("CYBR", "CyberArk", "סייברארק", None),
    ("WIX", "Wix.com", "וויקס", None),
    ("MNDY", "monday.com", "מאנדיי.קום", None),
    ("GLBE", "Global-e Online", "גלובל-אי", None),
    ("SEDG", "SolarEdge", "סולאראדג'", None),
    ("ESLT", "Elbit Systems", "אלביט מערכות", "ESLT.TA"),
    ("TSEM", "Tower Semiconductor", "טאואר", "TSEM.TA"),
    ("NVMI", "Nova", "נובה", "NVMI.TA"),
    ("CAMT", "Camtek", "קמטק", "CAMT.TA"),
    ("FVRR", "Fiverr", "פייבר", None),
    ("INMD", "InMode", "אינמוד", None),
    ("PLTK", "Playtika", "פלייטיקה", None),
    ("ZIM", "ZIM Integrated Shipping", "צים", None),
    ("ORA", "Ormat Technologies", "אורמת טכנולוגיות", "ORA.TA"),
    ("ICL", "ICL Group", "איי.סי.אל", "ICL.TA"),
    ("KRNT", "Kornit Digital", "קורנית", None),
    ("SPNS", "Sapiens International", "סאפיינס", None),
    ("NNOX", "Nano-X Imaging", "ננו-אקס", None),
    ("CLBT", "Cellebrite", "סלברייט", None),
    ("RSKD", "Riskified", "ריסקיפייד", None),
    ("SSYS", "Stratasys", "סטרטסיס", None),
    ("ITRN", "Ituran", "איתוראן", None),
    ("ODD", "Oddity Tech", "אודיטי", None),
    ("CGNT", "Cognyte Software", "קוגנייט", None),
    ("NYAX", "Nayax", "נאייקס", "NYAX.TA"),
    ("ALLT", "Allot", "אלוט", "ALLT.TA"),
    ("SILC", "Silicom", "סיליקום", None),
    ("AUDC", "AudioCodes", "אודיוקודס", "AUDC.TA"),
    ("TARO", "Taro Pharmaceutical", "טארו", None),
    ("PAYO", "Payoneer", "פיוניר", None),
    ("PGY", "Pagaya Technologies", "פגאיה", None),
    ("URGN", "UroGen Pharma", "יורוג'ן", None),
    ("CRNT", "Ceragon Networks", "סרגון", None),
    ("MBLY", "Mobileye", "מובילאיי", None),
    ("INVZ", "Innoviz Technologies", "אינוביז", None),
    ("ARBE", "Arbe Robotics", "ארבה רובוטיקס", "ARBE.TA"),
    ("VLN", "Valens Semiconductor", "ואלנס", None),
        ("FROG", "JFrog", "ג'ייפרוג", None),
    ("SMWB", "Similarweb", "סימילרווב", None),
    ("TBLA", "Taboola", "טאבולה", None),
    ("LMND", "Lemonade", "למונייד", None),
    ("VRNS", "Varonis Systems", "ורוניס", None),
    ("DOX", "Amdocs", "אמדוקס", None),
    ("RDWR", "Radware", "רדוויר", None),
    ("GILT", "Gilat Satellite Networks", "גילת רשתות לווין", "GILT.TA"),
    ("MGIC", "Magic Software", "מג'יק", "MGIC.TA"),
    ("FORTY", "Formula Systems", "פורמולה מערכות", "FORTY.TA"),
    ("PTNR", "Partner Communications", "פרטנר", None),
    ("KMDA", "Kamada", "קמהדע", "KMDA.TA"),
    ("CGEN", "Compugen", "קומפיוג'ן", "CGEN.TA"),
    ("PLX", "Protalix BioTherapeutics", "פרוטליקס", None),
    ("BLRX", "BioLineRx", "ביוליין", "BLRX.TA"),
    ("BWAY", "Brainsway", "בריינסוויי", "BWAY.TA"),
    ("MDWD", "MediWound", "מדיוונד", None),
    ("NNDM", "Nano Dimension", "ננו דיימנשן", None),
    ("ELLO", "Ellomay Capital", "אלומיי קפיטל", "ELLO.TA"),
    ("PERI", "Perion Network", "פריון", "PERI.TA"),
    ("CEVA", "CEVA", "סיווה", None),
    ("RDCM", "Radcom", "רדקום", None),
    ("ENLT", "Enlight Renewable Energy", "אנלייט אנרגיה", "ENLT.TA"),
    ("SLGL", "Sol-Gel Technologies", "סול-ג'ל", None),
    ("EVGN", "Evogene", "אבוג'ן", "EVGN.TA"),
    ("ORMP", "Oramed Pharmaceuticals", "אורמד", "ORMP.TA"),
    ("ICCM", "IceCure Medical", "אייסקיור", None),
    ("DRTS", "Alpha Tau Medical", "אלפא תאו", "DRTS.TA"),
    ("GAUZ", "Gauzy", "גאוזי", None),
    ("ELTK", "Eltek", "אלטק", None),
    ("ENLV", "Enlivex Therapeutics", "אנליבקס", None),
    ("ENTX", "Entera Bio", None, None),
    ("CMMB", "Chemomab Therapeutics", None, None),
    ("WLDS", "Wearable Devices", None, None),
    ("RVSN", "Rail Vision", None, None),
]


# Context for tickers that are expected to fail (shown next to the yfinance reason).
DROP_CONTEXT = {
    "CYBR": "CyberArk was acquired by Palo Alto Networks; the Tel Aviv line now trades as CYBR.TA (Palo Alto Networks)",
    "TARO": "Taro was taken private by Sun Pharma (2024)",
    "SPNS": "Sapiens was taken private (Advent International deal)",
    "MGIC": "Magic Software no longer has a live Nasdaq quote on Yahoo (merged/delisted)",
    "PTNR": "Partner's US ADS is no longer quoted; the Tel Aviv line PTNR.TA is kept",
}


def check(sym):
    """Return dict with price info or raise."""
    tk = yf.Ticker(sym)
    h = tk.history(period="1mo", auto_adjust=False)
    if h is None or h.empty:
        raise ValueError("no price history in the last month")
    last = h.index[-1]
    age = (dt.datetime.now(last.tzinfo) - last).days
    try:
        info = tk.info or {}
    except Exception:
        info = {}
    name = info.get("longName") or info.get("shortName")
    return {
        "last_date": last.date().isoformat(),
        "age_days": age,
        "last_close": float(h["Close"].iloc[-1]),
        "yahoo_name": name,
        "sector": info.get("sector"),
        "currency": info.get("currency"),
        "exchange": info.get("exchange"),
    }


def check_with_retry(sym):
    for attempt in (1, 2):
        try:
            r = check(sym)
            time.sleep(DELAY)
            return r, None
        except Exception as e:  # noqa: BLE001
            err = str(e).splitlines()[0][:160]
            time.sleep(DELAY * (3 if attempt == 1 else 1))
    return None, err


def validate(r):
    if r is None:
        return "no data"
    if r["age_days"] > MAX_AGE_DAYS:
        return f"stale price (last {r['last_date']})"
    if not r["yahoo_name"]:
        return "no name from Yahoo"
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "israel.json"))
    args = ap.parse_args()

    tase, us, dropped, log = [], [], [], {}

    for cands, en, he, idx in TASE:
        cands = cands if isinstance(cands, list) else [cands]
        ok = None
        last_reason = None
        for sym in cands:
            r, err = check_with_retry(sym)
            reason = err or validate(r)
            log[sym] = r or err
            if not reason:
                ok = (sym, r)
                break
            last_reason = reason
        if ok:
            sym, r = ok
            tase.append({"ticker": sym, "name": en, "name_he": he, "yahoo_name": r["yahoo_name"],
                         "sector": r["sector"], "index": idx, "currency": r["currency"],
                         "last_price_date": r["last_date"]})
            print(f"OK   {sym:10} {r['currency']} {r['last_date']} {r['yahoo_name']} | {r['sector']}", flush=True)
        else:
            dropped.append({"ticker": "/".join(cands), "name": en, "group": "Tel Aviv (TASE)",
                            "index": idx, "reason": last_reason})
            print(f"DROP {'/'.join(cands)} {en}: {last_reason}", flush=True)

    tase_ok = {t["ticker"] for t in tase}
    for sym, en, he, ta in US:
        r, err = check_with_retry(sym)
        reason = err or validate(r)
        log[sym] = r or err
        if reason:
            if sym in DROP_CONTEXT:
                reason = f"{reason}; {DROP_CONTEXT[sym]}"
            dropped.append({"ticker": sym, "name": en, "group": "Israeli stocks in the US", "reason": reason})
            print(f"DROP {sym} {en}: {reason}", flush=True)
            continue
        dual = None
        if ta:
            if ta in tase_ok:
                dual = ta
            else:
                r2, err2 = check_with_retry(ta)
                if r2 and not validate(r2):
                    dual = ta
                    log[ta] = r2
                    print(f"     dual {ta}: {r2['yahoo_name']} {r2['currency']}", flush=True)
                else:
                    print(f"     no dual {ta}: {err2 or validate(r2)}", flush=True)
        us.append({"ticker": sym, "name": en, "name_he": he, "yahoo_name": r["yahoo_name"],
                   "sector": r["sector"], "currency": r["currency"], "exchange": r["exchange"],
                   "dual_listed_with": dual, "last_price_date": r["last_date"]})
        print(f"OK   {sym:10} {r['currency']} {r['exchange']} {r['last_date']} {r['yahoo_name']} | {r['sector']}", flush=True)

    for row in tase + us:  # keep the site's schema small; Yahoo's legal name is kept for reference
        row.setdefault("name_he", None)
    out = {
        "generated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        "groups": {"Tel Aviv (TASE)": tase, "Israeli stocks in the US": us},
        "notes": NOTES,
        "sources": SOURCES,
        "dropped": dropped,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"\nTASE {len(tase)}  US {len(us)}  dropped {len(dropped)}")


if __name__ == "__main__":
    sys.exit(main())
