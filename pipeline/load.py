"""Load the CDC CSVs from data/raw into SQLite (idempotent upserts)."""
from __future__ import annotations

import csv
import io
import re
from pathlib import Path

from . import common as C
from . import db

_ISO2 = re.compile(r"^[A-Za-z]{2}$")
_EPID_ID = re.compile(r"[?&]epidemicId=([\w-]+)")


def read_csv(path: Path) -> list[dict]:
    """Read a CDC CSV as plain strings (never NA-coerce: Namibia is 'NA')."""
    text = Path(path).read_bytes().decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text, newline="")))


def load_alerts(conn, path: Path | None = None) -> dict:
    path = path or C.raw_dir() / "TCDCTravelAlertAll.csv"
    rows = read_csv(path)
    now = C.iso_ts()
    cols = C.ALERT_COLUMNS
    new = 0
    with conn:
        for r in rows:
            v = [C.nfkc(r.get(c)) for c in cols]
            if not v[1]:
                continue
            cur = conn.execute(
                f"INSERT OR IGNORE INTO alerts_raw(content_hash,{','.join(cols)},first_seen) VALUES(?,{','.join('?' * len(cols))},?)",
                (C.sha1(*v), *v, now))
            new += cur.rowcount
    total = conn.execute("SELECT COUNT(*) FROM alerts_raw").fetchone()[0]
    st = db.get_source_state(conn, "alerts")
    db.set_source_state(conn, "alerts", url=st.get("url") or C.ALERTS_URL, rows=len(rows))
    # fetched_at is only ever set by a successful download (__main__.record_fetch): a CSV file of unknown age must not
    # stand in for it (#56; a fresh checkout gives every file the checkout time)
    C.log.info("alerts: %d csv rows, %d new, %d total in db", len(rows), new, total)
    return {"csv_rows": len(rows), "new": new, "total": total}


def epidemic_id(web: str, headline: str, effective: str) -> str:
    m = _EPID_ID.search(web or "")
    return m.group(1) if m else "h" + C.sha1(headline, effective)[:16]


def load_epidemics(conn, path: Path | None = None) -> dict:
    path = path or C.raw_dir() / "TCDCIntlEpid.csv"
    rows = read_csv(path)
    today = C.today().isoformat()
    parsed: dict[str, dict] = {}
    for r in rows:
        head = C.nfkc(r.get("headline"))
        desc = C.nfkc(r.get("description"))
        eff = C.nfkc(r.get("effective"))
        if not eff:
            continue
        web = (r.get("web") or "").strip()
        iid = epidemic_id(web, head, eff)
        isos = [x.strip().upper() for x in (r.get("ISO3166") or "").split(",") if _ISO2.match(x.strip())]
        area_zh = C.nfkc(r.get("areaDesc"))
        rec = {
            "id": iid, "content_hash": C.sha1(head, desc), "sent": C.nfkc(r.get("sent")), "effective": eff,
            "expires": C.nfkc(r.get("expires")), "headline": head, "description": desc,
            "disease": C.nfkc(r.get("alert_disease")), "area_zh": area_zh,
            "area_en": C.clean_en_name(C.nfkc(r.get("areaDesc_EN"))), "isos": ",".join(isos),
            "is_global": 1 if area_zh.startswith("全球") else 0, "url": web,
            "area_detail": C.nfkc(r.get("areaDetail")), "iso_sub": C.nfkc(r.get("ISO3166_2")),
        }
        prev = parsed.get(iid)
        # duplicate ids (two versions of one notice in the file): the latest 'sent' wins; on equal times the choice must
        # not depend on the row order of the download (#55: an order flip would make the overview flap), so the later
        # 'effective', then the larger content hash, wins
        if prev is None or (rec["sent"], rec["effective"], rec["content_hash"]) > (prev["sent"], prev["effective"], prev["content_hash"]):
            if prev is not None and rec["sent"] == prev["sent"] and rec["content_hash"] != prev["content_hash"]:
                C.log.warning("epidemics: two versions of %s with the same sent time; using %s", iid, rec["content_hash"][:8])
            parsed[iid] = rec
        elif prev["sent"] == rec["sent"] and prev["content_hash"] != rec["content_hash"]:
            C.log.warning("epidemics: two versions of %s with the same sent time; using %s", iid, prev["content_hash"][:8])
    new = changed = withdrawn = 0
    with conn:
        for rec in parsed.values():
            old = conn.execute("SELECT row_hash, headline, description, content_hash FROM epidemics WHERE id=?",
                               (rec["id"],)).fetchone()
            if old is not None and old[3] != rec["content_hash"] and _same_text(old[1], rec["headline"]) \
                    and _same_text(old[2], rec["description"]):
                # only white space differs (NFKC is applied to both): the same notice, not a correction. Keep the stored
                # text and hash, so its translation and the country overview stay valid (#55)
                rec["headline"], rec["description"], rec["content_hash"] = old[1], old[2], old[3]
            rec["row_hash"] = C.sha1(*[str(rec[k]) for k in sorted(rec) if k != "id"])
            if old is None:
                new += 1
            elif old[0] != rec["row_hash"]:
                changed += 1
            else:
                continue
            conn.execute(
                "INSERT INTO epidemics(id,content_hash,row_hash,sent,effective,expires,headline,description,disease,area_zh,"
                "area_en,isos,is_global,url,area_detail,iso_sub,first_seen,updated_at) VALUES"
                "(:id,:content_hash,:row_hash,:sent,:effective,:expires,:headline,:description,:disease,:area_zh,"
                ":area_en,:isos,:is_global,:url,:area_detail,:iso_sub,:today,:today)"
                " ON CONFLICT(id) DO UPDATE SET content_hash=excluded.content_hash,row_hash=excluded.row_hash,sent=excluded.sent,"
                "effective=excluded.effective,expires=excluded.expires,headline=excluded.headline,description=excluded.description,"
                "disease=excluded.disease,area_zh=excluded.area_zh,area_en=excluded.area_en,isos=excluded.isos,"
                "is_global=excluded.is_global,url=excluded.url,area_detail=excluded.area_detail,iso_sub=excluded.iso_sub,"
                "updated_at=excluded.updated_at", {**rec, "today": today})
        withdrawn = _drop_withdrawn(conn, parsed)
    total = conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0]
    st = db.get_source_state(conn, "epidemics")
    db.set_source_state(conn, "epidemics", url=st.get("url") or C.EPID_URL, rows=len(rows))
    # fetched_at is only ever set by a successful download (__main__.record_fetch): a CSV file of unknown age must not
    # stand in for it (#56; a fresh checkout gives every file the checkout time)
    C.log.info("epidemics: %d csv rows, %d new, %d changed, %d withdrawn, %d total in db", len(rows), new, changed,
               withdrawn, total)
    return {"csv_rows": len(rows), "new": new, "changed": changed, "withdrawn": withdrawn, "total": total}


def _same_text(a, b) -> bool:
    return re.sub(r"\s+", "", C.nfkc(a or "")) == re.sub(r"\s+", "", C.nfkc(b or ""))


WITHDRAWN_MAX = 20  # more notices than this (or than 5 % of the file's date range) missing at once: a broken download


def _drop_withdrawn(conn, parsed: dict) -> int:
    """Notices CDC took down (#55): a stored notice whose date lies inside the downloaded file's date range but whose id
    the file no longer has is removed, so the site, the overview input and its fingerprint stop showing it. Older
    notices (before the file's first date) are kept. A file that misses many notices at once is treated as a broken
    download and nothing is removed (logged)."""
    if not parsed:
        return 0
    first = min(r["effective"] for r in parsed.values())
    stored = [r[0] for r in conn.execute("SELECT id FROM epidemics WHERE effective >= ?", (first,))]
    gone = [i for i in stored if i not in parsed]
    if not gone:
        return 0
    if len(gone) > WITHDRAWN_MAX or len(gone) > 0.05 * max(len(stored), 1):
        C.log.warning("epidemics: %d stored notices missing from the download; not removed (broken file?)", len(gone))
        return 0
    for i in gone:
        C.log.warning("epidemics: %s is no longer in CDC's file; removed (withdrawn)", i)
    conn.executemany("DELETE FROM epidemics WHERE id=?", [(i,) for i in gone])
    return len(gone)


def load_all(conn) -> dict:
    out = {}
    a = C.raw_dir() / "TCDCTravelAlertAll.csv"
    e = C.raw_dir() / "TCDCIntlEpid.csv"
    if a.exists():
        out["alerts"] = load_alerts(conn, a)
    else:
        C.log.warning("missing %s", a)
    if e.exists():
        out["epidemics"] = load_epidemics(conn, e)
    else:
        C.log.warning("missing %s", e)
    try:  # MOFA/MAC travel warnings (docs/WARNINGS.md); never blocks the CDC data
        from . import mofa
        out["warnings"] = mofa.load(conn)
    except Exception as ex:  # pragma: no cover
        C.log.exception("travel warnings not loaded: %s", ex)
    return out
