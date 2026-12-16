"""Import pre-made translations/overviews into the SQLite cache (one-off backfill).

Usage:
  python pipeline/import_translations.py translations <dir-or-file.json> [--model NAME]
  python pipeline/import_translations.py overviews <file.json> [--model NAME]
  python pipeline/import_translations.py diseases <file.json> [--model NAME]
  python pipeline/import_translations.py warnings <dir-or-file.json> [--model NAME]
  python pipeline/import_translations.py travelmed <file.json> [--check]

translations: JSON list (or a directory of JSON lists) of
  {"hash": <epidemics.content_hash>, "headline_en", "description_en", "summary_zh", "summary_en"}
overviews: JSON object {ISO2: {"zh": ..., "en": ...}}; items_hash is computed from the current 2-year window
  exactly like the exporter does (ids + content hashes), so the pipeline will not regenerate them until the country's
  items change or CDC corrects one of them under the same id.
diseases: JSON object {zh: en} stored in the disease_names table (data/manual/diseases.json still takes precedence).
warnings: JSON list (or a directory of JSON lists) of {"hash", "kind", "zh", "en"} for MOFA (BOCA) travel-warning
  summaries and area names (from `python -m pipeline pending`), stored in mofa_translations.
travelmed: JSON list of {"kind", "zh", "en"} for travel prescription page text (from `python -m pipeline pending`,
  travelmed/in/lines.json), merged into data/manual/travelmed_lines_en.json. Only text that is pending is accepted.
  --check writes nothing and lists refused items and numbers/months to verify; exit status 1 if anything is listed.

translations and warnings also list ("check: ...") every headline_en / description_en / en in which a number or month
of the Chinese does not reappear (number_notes); with --check nothing is written and the exit status is 1 if anything
is listed, without it everything valid is imported as before and the list is only printed.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# run as a script, Python puts pipeline/ first on sys.path, where pipeline/http.py would shadow the stdlib `http`
sys.path = [p for p in sys.path if Path(p or ".").resolve() != ROOT / "pipeline"]
sys.path.insert(0, str(ROOT))

from pipeline import common as C  # noqa: E402
from pipeline import db  # noqa: E402
from pipeline import export as X  # noqa: E402

TPE = timezone(timedelta(hours=8))
CJK = re.compile(r"[\u2e80-\u9fff\uf900-\ufaff]")
REQUIRED = ("headline_en", "description_en", "summary_zh", "summary_en")

# ---- numbers and months of the Chinese that should reappear in the English (epidemic digests, travel warnings)
_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
          "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
_ORD = ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
        "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth",
        "nineteenth", "twentieth"]
_WORD_EXTRA = {1: "a|an|single|once", 2: "twice|double|both|pair", 3: "triple", 10: "decade", 12: "dozen",
               100: "hundred|century"}
_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"]
_THOUS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_LEAD0 = re.compile(r"(?<![\d.])0+(?=\d)")
_UNIT = {"萬": 10000, "千": 1000, "百": 100}


def _zh_numbers(zh: str) -> str:
    """CDC digest Chinese → plain digits: 2,746 → 2746, 8萬4,369 → 84369, 1.6萬 → 16000, 5成 → 50%,
    9/28 → 9月28日, 2025/3/1 → 2025年3月1日, 5-7月 → 5月-7月, 去(2025)年 → 去年 ("last year");
    億 amounts are left out (the English says "billion")."""
    zh = _LEAD0.sub("", _THOUS.sub("", zh))
    zh = re.sub(r"([今去前])\s*\(\s*\d{4}\s*\)\s*年", r"\1年", zh)
    zh = re.sub(r"(?<=\d)\s+(?=[萬億千百\d])|(?<=[萬億])\s+(?=\d)", "", zh)
    zh = re.sub(r"\d+(?:\.\d+)?億", "", zh)
    zh = re.sub(r"(\d+)成", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)(?=\s*[-~～至到]\s*\d+(?:\.\d+)?([萬千百]))", r"\1\2", zh)  # 2.4-2.8萬

    def mag(m):
        return str(int(round(float(m.group(1)) * _UNIT[m.group(2)] + (int(m.group(3)) if m.group(3) else 0))))
    zh = re.sub(r"(\d+(?:\.\d+)?)([萬千百])(\d{1,4}(?!\d))?", mag, zh)
    zh = re.sub(r"(\d{4})/(\d{1,2})/(\d{1,2})", r"\1年\2月\3日", zh)
    zh = re.sub(r"(?<!\d)(\d{1,2})\s*[-~～至到]\s*(?=\d{1,2}月)", r"\1月-", zh)

    def md(m):
        mo, d = int(m.group(1)), int(m.group(2))
        return f"{mo}月{d}日" if 1 <= mo <= 12 and 1 <= d <= 31 else m.group(0)
    return re.sub(r"(?<![\d/.])(\d{1,2})/(\d{1,2})(?![\d/])", md, zh)


def _en_numbers(en: str) -> str:
    """English side: 2,746 → 2746, 1.2 million → 1200000, 11/16 and 2026/11/16 → November 16."""
    en = _LEAD0.sub("", _THOUS.sub("", en))
    en = re.sub(r"(\d+(?:\.\d+)?)\s*(million|billion)",
                lambda m: str(int(round(float(m.group(1)) * (1e6 if m.group(2) == "million" else 1e9)))), en)

    def md(m):
        mo, d = int(m.group(2)), int(m.group(3))
        return f"{m.group(1) or ''}{_MONTHS[mo - 1]} {d}" if 1 <= mo <= 12 and 1 <= d <= 31 else m.group(0)
    return re.sub(r"(?<![\d/.])(\d{4}/)?(\d{1,2})/(\d{1,2})(?![\d/])", md, en)


def number_notes(zh, en) -> list[str]:
    """Months and numbers of the Chinese that do not reappear in the English (travelmed.fact_notes after normalising
    CDC's Chinese number and date forms); a small number written as a word ("3例" → "three cases") is fine.
    Notes for the routine to compare by hand; nothing is refused for them."""
    from pipeline.travelmed import fact_notes
    zh, en = str(zh or ""), str(en or "")
    low = en.lower()
    out = []
    for n in fact_notes(_zh_numbers(zh), _en_numbers(en)):
        m = re.fullmatch(r"number (\d+) not in the English", n)
        k = int(m.group(1)) if m else -1
        alt = "|".join(x for x in ((f"{_WORDS[k]}|{_ORD[k]}") if 0 <= k <= 20 else "", _WORD_EXTRA.get(k, "")) if x)
        if alt and re.search(rf"\b({alt})\b", low):
            continue
        out.append(n)
    return out


def translation_checks(conn: sqlite3.Connection, items: list[dict]) -> list[dict]:
    """Epidemic digests: [{hash, id, field, zh, en, notes}] for headline_en / description_en whose numbers or months
    differ from CDC's Chinese."""
    rows = {r[0]: (r[1], r[2], r[3]) for r in conn.execute("SELECT content_hash, id, headline, description FROM epidemics")}
    out = []
    for it in items:
        r = rows.get(it.get("hash"))
        if not r:
            continue
        for field, zh in (("headline_en", r[1]), ("description_en", r[2])):
            notes = number_notes(zh, it.get(field))
            if notes:
                out.append({"hash": it["hash"], "id": r[0], "field": field, "zh": zh, "en": str(it.get(field) or ""),
                            "notes": notes})
    return out


def warning_checks(items: list[dict]) -> list[dict]:
    """Travel-warning texts: [{hash, kind, field, zh, en, notes}] whose numbers or months differ from the Chinese."""
    out = []
    for it in items:
        notes = number_notes(it.get("zh"), it.get("en"))
        if notes:
            out.append({"hash": it.get("hash"), "kind": it.get("kind"), "field": "en", "zh": str(it.get("zh") or ""),
                        "en": str(it.get("en") or ""), "notes": notes})
    return out


def load_items(path: Path) -> list[dict]:
    files = sorted(path.glob("*.json")) if path.is_dir() else [path]
    out: list[dict] = []
    for f in files:
        data = json.loads(f.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data = [dict(v, hash=k) for k, v in data.items()]
        out.extend(data)
    return out


def import_translations(conn: sqlite3.Connection, items: list[dict], model: str) -> tuple[int, int]:
    known = {r[0] for r in conn.execute("SELECT content_hash FROM epidemics")}
    now = datetime.now(TPE).isoformat(timespec="seconds")
    ok = skipped = 0
    for it in items:
        h = it.get("hash")
        if h not in known or any(not str(it.get(k, "")).strip() for k in REQUIRED):
            skipped += 1
            continue
        conn.execute(
            "INSERT INTO translations(content_hash,headline_en,summary_zh,summary_en,description_en,model,created_at)"
            " VALUES(?,?,?,?,?,?,?) ON CONFLICT(content_hash) DO UPDATE SET headline_en=excluded.headline_en,"
            " summary_zh=excluded.summary_zh,summary_en=excluded.summary_en,description_en=excluded.description_en,"
            " model=excluded.model,created_at=excluded.created_at",
            (h, C.nfkc(it["headline_en"]), C.nfkc(it["summary_zh"]), C.nfkc(it["summary_en"]),
             C.nfkc(it["description_en"]), model, now),
        )
        ok += 1
    conn.commit()
    return ok, skipped


def import_overviews(conn: sqlite3.Connection, data: dict, model: str) -> tuple[int, int]:
    # Mirror pipeline.gemini._overview_inputs so the stored items_hash matches what the pipeline computes.
    conn.row_factory = sqlite3.Row
    rows_by_iso: dict[str, list] = {}
    for r in X.epidemic_rows(conn, C.window_start()):
        if r["is_global"]:
            continue
        for iso in dict.fromkeys(x for x in (r["isos"] or "").split(",") if x):
            rows_by_iso.setdefault(iso, []).append(r)
    now = datetime.now(TPE).date().isoformat()
    ok = skipped = 0
    for iso, ov in data.items():
        rs = rows_by_iso.get(iso)
        if not rs or not str(ov.get("zh", "")).strip() or not str(ov.get("en", "")).strip():
            skipped += 1
            continue
        conn.execute(
            "INSERT INTO overviews(iso,items_hash,zh,en,items,model,updated) VALUES(?,?,?,?,?,?,?)"
            " ON CONFLICT(iso) DO UPDATE SET items_hash=excluded.items_hash,zh=excluded.zh,en=excluded.en,"
            " items=excluded.items,model=excluded.model,updated=excluded.updated",
            (iso, X.overview_hash(rs), C.nfkc(ov["zh"]), C.nfkc(ov["en"]), len(rs), model, now),
        )
        ok += 1
    conn.commit()
    return ok, skipped


def import_diseases(conn: sqlite3.Connection, data: dict, model: str) -> tuple[int, int]:
    ok = skipped = 0
    for zh, en in data.items():
        zh, en = C.nfkc(str(zh)).strip(), C.nfkc(str(en or "")).strip()
        if not zh or not en or CJK.search(en):
            skipped += 1
            continue
        db.put_name(conn, "disease_names", zh, en, model)
        ok += 1
    return ok, skipped


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["translations", "overviews", "diseases", "warnings", "travelmed"])
    ap.add_argument("path")
    ap.add_argument("--model", default="batch-import")
    ap.add_argument("--db", default=str(ROOT / "data" / "safetravel.db"))
    ap.add_argument("--check", action="store_true",
                    help="translations / warnings / travelmed: report only, write nothing (exit 1 if anything is listed)")
    a = ap.parse_args()
    if a.kind == "travelmed":
        from pipeline import travelmed
        st = travelmed.import_english(json.loads(Path(a.path).read_text(encoding="utf-8")), check_only=a.check)
        for r in st["refused"]:
            print(f"refused ({r['why']}): {r['kind']} {str(r['zh'])[:60]}")
        for c in st["check"]:
            print(f"check: {c['kind']} {c['zh'][:60]} -> {c['en'][:80]} | {'; '.join(c['notes'])}")
        verb = "would import" if a.check else "imported"
        print(f"travelmed: {verb} {st['imported']}, refused {len(st['refused'])}, to check {len(st['check'])}")
        raise SystemExit(1 if a.check and (st["refused"] or st["check"]) else 0)
    conn = sqlite3.connect(a.db)
    if a.kind in ("translations", "warnings"):
        items = load_items(Path(a.path))
        checks = translation_checks(conn, items) if a.kind == "translations" else warning_checks(items)
        for c in checks:
            print(f"check: {c['hash']} {c.get('id') or c.get('kind') or ''} {c['field']}: {c['en'][:80]} | {'; '.join(c['notes'])}")
        if a.check:
            print(f"{a.kind}: would import {len(items)} items, to check {len(checks)}")
            raise SystemExit(1 if checks else 0)
        if a.kind == "translations":
            ok, skipped = import_translations(conn, items, a.model)
        else:
            from pipeline import mofa
            conn = db.connect(a.db)  # creates mofa_translations on databases older than the table
            ok, skipped = mofa.import_translations(conn, items, a.model)
        print(f"{a.kind}: imported {ok}, skipped {skipped}, to check {len(checks)}")
        return
    if a.kind == "diseases":
        ok, skipped = import_diseases(conn, json.loads(Path(a.path).read_text(encoding="utf-8")), a.model)
    else:
        ok, skipped = import_overviews(conn, json.loads(Path(a.path).read_text(encoding="utf-8")), a.model)
    print(f"{a.kind}: imported {ok}, skipped {skipped}")


if __name__ == "__main__":
    main()
