"""Import pre-made translations/overviews into the SQLite cache (one-off backfill).

Usage:
  python pipeline/import_translations.py translations <dir-or-file.json> [--model NAME]
  python pipeline/import_translations.py overviews <file.json> [--model NAME]
  python pipeline/import_translations.py diseases <file.json> [--model NAME]
  python pipeline/import_translations.py warnings <dir-or-file.json> [--model NAME]
  python pipeline/import_translations.py travelmed <file.json> [--check]
  ... translations | warnings | travelmed ... [--check] [--accept KEY ...]

translations: JSON list (or a directory of JSON lists) of
  {"hash": <epidemics.content_hash>, "headline_en", "description_en", "summary_zh", "summary_en"}
overviews: JSON object {ISO2: {"zh": ..., "en": ..., "v": <copied from the input>}}; items_hash is
  export.overview_fingerprint (the exact payload the model was given + the CDC version of each notice in it), read
  from DIR/overviews/hashes.json written by `pipeline pending` (or --hashes; required) and equal to the overview's "v":
  a country whose payload changed since its input was written is not imported (#55).
  Write overviews from a `pending` run made AFTER importing that run's translations (`pending --only overviews`), or
  the countries whose notices were just translated come back as "changed since pending". The exporter publishes an
  overview only while its fingerprint matches the current payload.
diseases: JSON object {zh: en} stored in the disease_names table (data/manual/diseases.json still takes precedence).
warnings: JSON list (or a directory of JSON lists) of {"hash", "kind", "zh", "en"} for MOFA (BOCA) travel-warning
  summaries and area names (from `python -m pipeline pending`), stored in mofa_translations.
travelmed: JSON list of {"kind", "zh", "en"} for travel prescription page text (from `python -m pipeline pending`,
  travelmed/in/lines.json), merged into data/manual/travelmed_lines_en.json. Only text that is pending is accepted.
  --check writes nothing and lists refused and blocked items; exit status 1 if anything is listed.

High-risk facts (#53, pipeline/factcheck.py): an item of translations, warnings or travelmed whose English loses or
changes a number or month of the Chinese, or drops or reverses its polarity (陰性/陽性 ↔ negative/positive, 無/未 ↔
no/not/none for cases and confirmation, 解除 ↔ lifted, 增加/上升 ↔ increase, 減少/下降 ↔ decrease; summaries:
reversals only) is BLOCKED: it is not imported, so its text stays pending (untranslated, or the previous translation
stays), and a "blocked: <key> ... | <reason>" line names it. The other items of the batch are imported. After checking
an item by hand, import it with --accept <key> (content hash or epidemic id; warnings: hash; travelmed: the tm-...
key printed). With --check nothing is written and the exit status is 1 while anything is blocked.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from datetime import timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# run as a script, Python puts pipeline/ first on sys.path, where pipeline/http.py would shadow the stdlib `http`
sys.path = [p for p in sys.path if Path(p or ".").resolve() != ROOT / "pipeline"]
sys.path.insert(0, str(ROOT))

from pipeline import common as C  # noqa: E402
from pipeline import db  # noqa: E402
from pipeline import export as X  # noqa: E402
from pipeline.factcheck import (  # noqa: E402,F401
    attribution_notes, contact_notes, digest_checks, number_notes, obligation_notes, polarity_notes, risk_notes,
    summary_notes, unit_notes)

TPE = timezone(timedelta(hours=8))
CJK = re.compile(r"[\u2e80-\u9fff\uf900-\ufaff]")
REQUIRED = ("headline_en", "description_en", "summary_zh", "summary_en")

def translation_checks(conn: sqlite3.Connection, items: list[dict]) -> list[dict]:
    """Epidemic digests: [{hash, id, field, zh, en, notes}] for every field whose facts differ from CDC's Chinese:
    headline_en / description_en (numbers, months, polarity: risk_notes), summary_en / summary_zh (reversals only:
    a summary may leave things out)."""
    rows = {r[0]: (r[1], r[2], r[3]) for r in conn.execute("SELECT content_hash, id, headline, description FROM epidemics")}
    out = []
    for it in items:
        r = rows.get(it.get("hash"))
        if not r:
            continue
        src = f"{r[1] or ''} {r[2] or ''}"
        for field, notes in digest_checks(r[1], r[2], it):
            zh = r[1] if field == "headline_en" else (r[2] or r[1]) if field == "description_en" else src
            out.append({"hash": it["hash"], "id": r[0], "field": field, "zh": zh, "en": str(it.get(field) or ""),
                        "notes": notes})
    return out


def warning_checks(items: list[dict]) -> list[dict]:
    """Travel-warning texts: [{hash, kind, field, zh, en, notes}] whose numbers, months or polarity differ from the
    Chinese."""
    out = []
    for it in items:
        notes = risk_notes(it.get("zh"), it.get("en"))
        if notes:
            out.append({"hash": it.get("hash"), "kind": it.get("kind"), "field": "en", "zh": str(it.get("zh") or ""),
                        "en": str(it.get("en") or ""), "notes": notes})
    return out


def travelmed_key(it: dict) -> str:
    """What --accept takes for a travel prescription line (these have no hash of their own)."""
    return "tm-" + C.sha1(str(it.get("kind") or ""), str(it.get("zh") or ""))[:12]


def travelmed_checks(items: list[dict]) -> list[dict]:
    out = []
    for it in items:
        notes = risk_notes(it.get("zh"), it.get("en"))
        if notes:
            out.append({"hash": travelmed_key(it), "kind": it.get("kind"), "field": "en", "zh": str(it.get("zh") or ""),
                        "en": str(it.get("en") or ""), "notes": notes})
    return out


def split_blocked(items: list[dict], checks: list[dict], accept=(), key=lambda it: it.get("hash")) -> tuple[list, list, list]:
    """(items to import, checks that block an item, checks a person accepted with --accept). An item is blocked as a
    whole when any of its fields has a note; `accept` holds hashes (or epidemic ids) checked by hand."""
    accept = {str(a).strip() for a in accept or () if str(a).strip()}
    accepted = [c for c in checks if c["hash"] in accept or (c.get("id") and c["id"] in accept)]
    blocking = [c for c in checks if c not in accepted]
    bad = {c["hash"] for c in blocking}
    return [it for it in items if key(it) not in bad], blocking, accepted


def load_items(path: Path) -> list[dict]:
    files = sorted(path.glob("*.json")) if path.is_dir() else [path]
    out: list[dict] = []
    for f in files:
        data = json.loads(f.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data = [dict(v, hash=k) for k, v in data.items()]
        out.extend(data)
    return out


def import_translations(conn: sqlite3.Connection, items: list[dict], model: str,
                        accept=(), reviewer: str = "") -> tuple[int, int, list[dict]]:
    """-> (imported, skipped as invalid, checks that blocked an item). Blocked items are not written (#53); an item
    accepted with --accept is written and its review recorded (translation_reviews: who, when, the notes), so the
    exporter publishes exactly that text."""
    todo, blocked, accepted = split_blocked(items, translation_checks(conn, items), accept)
    known = {r[0] for r in conn.execute("SELECT content_hash FROM epidemics")}
    now = C.iso_ts()
    ok = skipped = 0
    for it in todo:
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
    trans = db.get_translations(conn)
    for h in dict.fromkeys(c["hash"] for c in accepted):
        if h in trans:
            notes = "; ".join(n for c in accepted if c["hash"] == h for n in c["notes"])
            db.put_review(conn, "digest", h, X.translation_text_hash(trans[h]), reviewer or "manual (--accept)", notes)
    return ok, skipped, blocked


def import_warnings(conn: sqlite3.Connection, items: list[dict], model: str,
                    accept=(), reviewer: str = "") -> tuple[int, int, list[dict]]:
    """MOFA travel-warning texts -> mofa_translations, high-risk mismatches blocked like import_translations; an
    accepted item's review is recorded (mofa.apply_translations then publishes exactly that text)."""
    from pipeline import mofa
    todo, blocked, accepted = split_blocked(items, warning_checks(items), accept)
    ok, skipped = mofa.import_translations(conn, todo, model)
    for c in accepted:
        db.put_review(conn, "warning", c["hash"], C.sha1(C.nfkc(c["en"])), reviewer or "manual (--accept)",
                      "; ".join(c["notes"]))
    return ok, skipped, blocked


def held_items(conn: sqlite3.Connection) -> list[dict]:
    """Stored translations the exporter holds back (failing a fact check, not reviewed): digests and travel warnings."""
    from pipeline import mofa
    out = []
    held = X.held_translations(conn)
    rows = {r[0]: r for r in conn.execute("SELECT content_hash, id, headline FROM epidemics")}
    for h, checks in held.items():
        r = rows.get(h)
        for field, notes in checks:
            out.append({"kind": "digest", "hash": h, "id": r[1] if r else "", "field": field,
                        "zh": (r[2] if r else "") or "", "notes": notes})
    for h, (zh, en, notes) in mofa.held_translations(conn).items():
        out.append({"kind": "warning", "hash": h, "id": "", "field": "en", "zh": zh, "en": en, "notes": notes})
    # country overviews whose figures do not come from their notices (#53): keyed by ISO, accepted for that exact text
    conn.row_factory = sqlite3.Row
    rows_by_iso = X.rows_by_country(X.epidemic_rows(conn, C.window_start()))
    ovs = {r["iso"]: r for r in conn.execute("SELECT iso, zh, en FROM overviews")}
    for iso, notes in sorted(X.held_overviews(conn, rows_by_iso, X.published_translations(conn)).items()):
        o = ovs[iso]
        out.append({"kind": "overview", "hash": iso, "id": iso, "field": "overview", "zh": o["zh"], "en": o["en"],
                    "notes": notes})
    return out


def review(conn: sqlite3.Connection, accept=(), reviewer: str = "") -> tuple[list[dict], list[str]]:
    """-> (held items still held, keys accepted now). Accepting records a review for the stored text as it is."""
    from pipeline import mofa
    accept = {str(a).strip() for a in accept or () if str(a).strip()}
    done = []
    if accept:
        trans = db.get_translations(conn)
        for it in held_items(conn):
            if it["hash"] in accept or (it["id"] and it["id"] in accept):
                if it["kind"] == "digest":
                    db.put_review(conn, "digest", it["hash"], X.translation_text_hash(trans[it["hash"]]),
                                  reviewer or "manual (review)", "; ".join(it["notes"]))
                elif it["kind"] == "overview":
                    db.put_review(conn, "overview", it["hash"], X.overview_text_hash(it["zh"], it["en"]),
                                  reviewer or "manual (review)", "; ".join(it["notes"]))
                else:
                    db.put_review(conn, "warning", it["hash"], C.sha1(C.nfkc(it["en"])), reviewer or "manual (review)",
                                  "; ".join(it["notes"]))
                done.append(it["hash"])
    return held_items(conn), list(dict.fromkeys(done))


def import_overviews(conn: sqlite3.Connection, data: dict, model: str,
                     hashes: dict | None = None) -> tuple[int, int, list[str]]:
    """-> (imported, skipped, countries not imported because what the model was given is no longer current).

    `hashes` is DIR/overviews/hashes.json written by `python -m pipeline pending` ({ISO2: {"hash", "at"}}): the
    fingerprint (export.overview_fingerprint) of exactly the payload each overview is written from. Each overview must
    carry back the "v" of the input it was written from (DIR/overviews/in/countries_NN.json). It is imported only while
    that "v", the fingerprint in hashes.json and the current fingerprint are one and the same, and it is stored with
    that fingerprint, never with whatever is current at import time (#55): a CDC correction, a notice added, removed or
    aged out of the two-year window, a revised Chinese summary (including a first translation imported after pending),
    or an overview written from the input of an earlier `pending` run while a later one rewrote hashes.json — the
    country is left out, still pending (export shows the CDC notices) and listed. Without `hashes`, or without "v",
    nothing can be verified, so nothing is imported (every such country is listed). The overview is dated with the day
    of pending's "at" (the data it was written from), so importing the same output again changes nothing."""
    conn.row_factory = sqlite3.Row
    rows_by_iso = X.rows_by_country(X.epidemic_rows(conn, C.window_start()))
    trans = X.published_translations(conn)
    geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    ok = skipped = 0
    changed = []
    for iso, ov in data.items():
        rs = rows_by_iso.get(iso)
        if not isinstance(ov, dict) or not rs or not str(ov.get("zh", "")).strip() or not str(ov.get("en", "")).strip():
            skipped += 1
            continue
        h = (hashes or {}).get(iso)
        seen = h.get("hash") if isinstance(h, dict) else None
        if not seen or ov.get("v") != seen or seen != X.overview_fingerprint(rs, trans, iso, geo):
            changed.append(iso)
            continue
        conn.execute(
            "INSERT INTO overviews(iso,items_hash,zh,en,items,model,updated) VALUES(?,?,?,?,?,?,?)"
            " ON CONFLICT(iso) DO UPDATE SET items_hash=excluded.items_hash,zh=excluded.zh,en=excluded.en,"
            " items=excluded.items,model=excluded.model,updated=excluded.updated",
            (iso, seen, C.nfkc(ov["zh"]), C.nfkc(ov["en"]), len(rs), model, _input_day(h.get("at"))),
        )
        ok += 1
    conn.commit()
    return ok, skipped, changed


def _input_day(at) -> str:
    """Taipei date of pending's "at" (when the overview's input was taken); today when it is missing or unreadable."""
    from datetime import datetime
    try:
        t = datetime.fromisoformat(str(at))
        return (t if t.tzinfo else t.replace(tzinfo=TPE)).astimezone(TPE).date().isoformat()
    except (TypeError, ValueError):
        return C.today().isoformat()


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


def _print_blocked(blocked: list[dict], accepted: list[dict], check: bool) -> None:
    for c in blocked:
        print(f"blocked: {c['hash']} {c.get('id') or c.get('kind') or ''} {c['field']}: {c['en'][:80]} | {'; '.join(c['notes'])}")
    for c in accepted:
        print(f"accepted by hand: {c['hash']} {c.get('id') or c.get('kind') or ''} {c['field']}: {'; '.join(c['notes'])}")
    if blocked and not check:
        print("blocked items were not imported (their text stays pending); fix the English, or after checking by hand "
              "re-run with --accept <key> for each")


def data_isos(path) -> set[str]:
    try:
        return set(json.loads(Path(path).read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        return set()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["translations", "overviews", "diseases", "warnings", "travelmed", "review"])
    ap.add_argument("path", nargs="?", help="input file or directory (not used by review)")
    ap.add_argument("--model", default="batch-import")
    ap.add_argument("--db", default=str(ROOT / "data" / "safetravel.db"))
    ap.add_argument("--check", action="store_true",
                    help="translations / warnings / travelmed: report only, write nothing (exit 1 if anything is listed)")
    ap.add_argument("--hashes", help="overviews: the hashes.json `python -m pipeline pending` wrote "
                                     "(default: ../hashes.json next to the out/ directory)")
    ap.add_argument("--accept", action="append", default=[], metavar="KEY",
                    help="translations / warnings / travelmed: import this blocked item anyway after checking it by hand "
                         "(the key printed on its 'blocked:' line: content hash, epidemic id or tm-...); repeatable")
    ap.add_argument("--reviewer", default="", help="who checked the items accepted with --accept (recorded)")
    a = ap.parse_args()
    if a.kind == "review":
        conn = db.connect(a.db)
        left, done = review(conn, a.accept, a.reviewer)
        for h in done:
            print(f"accepted by hand: {h}")
        for it in left:
            print(f"held: {it['hash']} {it['kind']} {it['id']} {it['field']}: {str(it['zh'])[:60]} | {'; '.join(it['notes'])}")
        n_ov = len({i["hash"] for i in left if i["kind"] == "overview"})
        print(f"review: {len({i['hash'] for i in left if i['kind'] != 'overview'})} translations held back (Chinese shown), "
              f"accepted now {len(done)}; overviews held back (CDC notices shown): {n_ov}")
        return
    if not a.path:
        ap.error("path is required")
    if a.kind == "travelmed":
        from pipeline import travelmed
        items = json.loads(Path(a.path).read_text(encoding="utf-8"))
        checks = travelmed_checks(items)
        items, blocked, accepted = split_blocked(items, checks, a.accept, key=travelmed_key)
        st = travelmed.import_english(items, check_only=a.check)
        for r in st["refused"]:
            print(f"refused ({r['why']}): {r['kind']} {str(r['zh'])[:60]}")
        for c in st["check"]:  # digits the English writes as words, accepted items: informational
            print(f"note: {c['kind']} {c['zh'][:60]} -> {c['en'][:80]} | {'; '.join(c['notes'])}")
        _print_blocked(blocked, accepted, a.check)
        verb = "would import" if a.check else "imported"
        print(f"travelmed: {verb} {st['imported']}, refused {len(st['refused'])}, blocked {len({c['hash'] for c in blocked})}")
        raise SystemExit(1 if a.check and (st["refused"] or blocked) else 0)
    conn = sqlite3.connect(a.db)
    if a.kind in ("translations", "warnings"):
        items = load_items(Path(a.path))
        checks = translation_checks(conn, items) if a.kind == "translations" else warning_checks(items)
        todo, blocked, accepted = split_blocked(items, checks, a.accept)
        _print_blocked(blocked, accepted, a.check)
        n_blocked = len({c["hash"] for c in blocked})
        if a.check:
            print(f"{a.kind}: would import {len(todo)} items, blocked {n_blocked}")
            raise SystemExit(1 if blocked else 0)
        if a.kind == "translations":
            conn = db.connect(a.db)  # creates translation_reviews on databases older than the table
            ok, skipped, _ = import_translations(conn, items, a.model, a.accept, a.reviewer)
        else:
            conn = db.connect(a.db)  # creates mofa_translations on databases older than the table
            ok, skipped, _ = import_warnings(conn, items, a.model, a.accept, a.reviewer)
        print(f"{a.kind}: imported {ok}, skipped {skipped}, blocked {n_blocked}")
        return
    if a.kind == "diseases":
        ok, skipped = import_diseases(conn, json.loads(Path(a.path).read_text(encoding="utf-8")), a.model)
    else:
        hp = Path(a.hashes) if a.hashes else Path(a.path).resolve().parent.parent / "hashes.json"
        if not hp.is_file():
            print(f"overviews: no {hp}: cannot tell what the overviews were written from; nothing imported (#55)")
            raise SystemExit(1)
        hashes = json.loads(hp.read_text(encoding="utf-8"))
        ok, skipped, changed = import_overviews(conn, json.loads(Path(a.path).read_text(encoding="utf-8")), a.model, hashes)
        for iso in changed:
            print(f"changed since pending: {iso} (CDC corrected, added, removed or aged out a notice, or its Chinese "
                  "summary changed, e.g. translated after pending; or the overview lacks the \"v\" of the input it was "
                  "written from, or carries that of an older input); not imported, still pending")
        conn = db.connect(a.db)  # creates translation_reviews on databases older than the table
        held = [it for it in held_items(conn) if it["kind"] == "overview" and it["hash"] in data_isos(a.path)]
        for it in held:
            print(f"held: {it['hash']} overview: {'; '.join(it['notes'])}")
        if held:
            print("held overviews are stored but not published (the CDC notices are shown) until the overview is "
                  "rewritten, or checked by hand and accepted: python -m pipeline.import_translations review --accept ISO")
        print(f"{a.kind}: imported {ok}, skipped {skipped}, changed since pending {len(changed)}, held {len(held)}")
        return
    print(f"{a.kind}: imported {ok}, skipped {skipped}")


if __name__ == "__main__":
    main()
