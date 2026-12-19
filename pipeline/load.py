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
    """Insert new rows of TCDCTravelAlertAll.csv and record which rows this file lists, where, and how often (#62).

    CDC's CSV has no version field: rows that share an `effective` timestamp are ordered by the downloads
    (export.version_key). So each distinct file is one load (alert_loads.seq) and every row it lists gets last_load =
    that load, seen_pos = its first position (0 = top; CDC lists newer rows first) and seen_count = how many times
    the file prints it. since_load moves to this load when the row was not listed by the previous load (it came
    back: a restore after a withdrawal) or is printed more times than before (CDC printed it again). The same file
    loaded again (a failed download reuses it, an offline run) changes nothing, so the database stays idempotent."""
    path = path or C.raw_dir() / "TCDCTravelAlertAll.csv"
    rows = read_csv(path)
    now = C.iso_ts()
    cols = C.ALERT_COLUMNS
    listed: dict[str, list] = {}  # content_hash -> [values, first position, count]
    for r in rows:
        v = [C.nfkc(r.get(c)) for c in cols]
        if not v[1]:
            continue
        h = C.sha1(*v)
        if h in listed:
            listed[h][2] += 1
        else:
            listed[h] = [v, len(listed), 1]
    sha = C.sha1(*sorted(f"{h}:{x[1]}:{x[2]}" for h, x in listed.items()))
    prev = conn.execute("SELECT seq, sha FROM alert_loads ORDER BY seq DESC LIMIT 1").fetchone()
    new = 0
    with conn:
        if prev is None or prev["sha"] != sha:
            seq = conn.execute("INSERT INTO alert_loads(loaded_at, sha, rows) VALUES(?,?,?)", (now, sha, len(rows))).lastrowid
            for h, (v, pos, n) in listed.items():
                cur = conn.execute(
                    f"INSERT OR IGNORE INTO alerts_raw(content_hash,{','.join(cols)},first_seen,last_load,since_load,"
                    f"seen_count,seen_pos) VALUES(?,{','.join('?' * len(cols))},?,?,?,?,?)", (h, *v, now, seq, seq, n, pos))
                if cur.rowcount:
                    new += 1
                    continue
                old = conn.execute("SELECT last_load, since_load, seen_count FROM alerts_raw WHERE content_hash=?",
                                   (h,)).fetchone()
                # first load with download tracking (no previous load): every stored row counts as listed before, so
                # the order known from first_seen is kept
                back = prev is not None and old["last_load"] != prev["seq"]
                again = old["seen_count"] is not None and n > old["seen_count"]
                since = seq if back or again else old["since_load"]
                conn.execute("UPDATE alerts_raw SET last_load=?, since_load=?, seen_count=?, seen_pos=? WHERE content_hash=?",
                             (seq, since, n, pos, h))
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
        if prev is None or rec["sent"] >= prev["sent"]:  # duplicate ids: latest 'sent' wins
            parsed[iid] = rec
    new = changed = 0
    with conn:
        for rec in parsed.values():
            rec["row_hash"] = C.sha1(*[str(rec[k]) for k in sorted(rec) if k != "id"])
            old = conn.execute("SELECT row_hash FROM epidemics WHERE id=?", (rec["id"],)).fetchone()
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
        # an id the file no longer lists was withdrawn by CDC (the CSV is the full history; #56): kept, not exported;
        # an id listed again comes back. The same file again changes nothing.
        listed = list(parsed)
        conn.execute("CREATE TEMP TABLE IF NOT EXISTS _epid_listed(id TEXT PRIMARY KEY)")
        conn.execute("DELETE FROM _epid_listed")
        conn.executemany("INSERT OR IGNORE INTO _epid_listed(id) VALUES(?)", [(i,) for i in listed])
        gone = conn.execute("UPDATE epidemics SET withdrawn_at=? WHERE withdrawn_at IS NULL AND id NOT IN "
                            "(SELECT id FROM _epid_listed)", (C.iso_ts(),)).rowcount
        back = conn.execute("UPDATE epidemics SET withdrawn_at=NULL WHERE withdrawn_at IS NOT NULL AND id IN "
                            "(SELECT id FROM _epid_listed)").rowcount
        if gone or back:
            C.log.warning("epidemics: %d announcements no longer listed by CDC (withdrawn), %d listed again", gone, back)
    total = conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0]
    st = db.get_source_state(conn, "epidemics")
    db.set_source_state(conn, "epidemics", url=st.get("url") or C.EPID_URL, rows=len(rows))
    # fetched_at is only ever set by a successful download (__main__.record_fetch): a CSV file of unknown age must not
    # stand in for it (#56; a fresh checkout gives every file the checkout time)
    C.log.info("epidemics: %d csv rows, %d new, %d changed, %d total in db", len(rows), new, changed, total)
    return {"csv_rows": len(rows), "new": new, "changed": changed, "total": total}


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
