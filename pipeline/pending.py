"""Export the AI work that is still pending, for an external translator (e.g. a scheduled Claude session).

    python -m pipeline pending --out DIR [--chunk 25]

Writes:
  DIR/translations/in/chunk_NNN.json   untranslated epidemic digests (hash, id, date, headline, description, ...)
  DIR/overviews/in/countries_NN.json   countries whose 2-year item set changed since their stored overview (each with
                                       "v", its input version, which the written overview must copy)
  DIR/overviews/hashes.json            {ISO2: {"hash", "at"}}: the fingerprint of those inputs, read back on import
  DIR/diseases/in/names.json           disease names (zh) with no English name in the dictionary or the DB
  DIR/warnings/in/chunk_NNN.json       MOFA (BOCA) travel-warning summaries / area names with no English yet
  DIR/travelmed/in/lines.json          travel prescription page text (lines, labels, mission cities) with no English yet
  DIR/README.txt                       the expected output format (what import_translations.py consumes)

Exits 0 and prints JSON counts. The translator writes DIR/translations/out/*.json and DIR/overviews/out/*.json,
then runs `python pipeline/import_translations.py translations DIR/translations/out` and
`python pipeline/import_translations.py overviews DIR/overviews/out/all.json` (and `diseases DIR/diseases/out/names.json`), followed by `python -m pipeline export`.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import common as C
from . import db
from . import export as X

OVERVIEW_HASHES = "hashes.json"  # DIR/overviews/hashes.json, next to in/ and out/ (not an input for the translator)

README = """Output format (one file per input chunk, same name, under ../out/):

translations/out/chunk_NNN.json : JSON list, one object per input item in the same order:
  {"hash": <copied>, "headline_en": str, "description_en": str, "summary_zh": str (<=40 chars, Traditional Chinese),
   "summary_en": str (<=30 words)}

overviews/out/all.json : JSON object {ISO2: {"zh": str (2-3 sentences, <=120 chars), "en": str (2-3 sentences, <=70 words),
  "v": <copied unchanged from that country's input>}} covering every country listed in overviews/in/*.json. An overview
  without "v", or with the "v" of an older input, is not imported.

diseases/out/names.json : JSON object {zh: en} for every name in diseases/in/names.json (standard WHO English name).

warnings/out/chunk_NNN.json : JSON list, one object per input item in the same order:
  {"hash": <copied>, "kind": <copied>, "zh": <copied unchanged>, "en": str (English, no Chinese characters)}

travelmed/out/lines.json : JSON list, one object per input item in the same order:
  {"kind": <copied>, "zh": <copied unchanged>, "en": str (English, no Chinese characters, plain text)}
"""


def pending_translations(conn) -> list[dict]:
    """Digests without a published translation: never translated, or held back by the fact check (#53), so the
    routine translates those again (the item records the reasons under "held")."""
    held = X.held_translations(conn)
    rows = conn.execute(
        "SELECT e.content_hash, e.id, e.effective, e.headline, e.description, e.disease, e.area_zh, e.area_en,"
        " t.content_hash AS t_hash FROM epidemics e LEFT JOIN translations t ON t.content_hash = e.content_hash"
        " ORDER BY e.effective DESC"
    ).fetchall()
    rows = [r for r in rows if r["t_hash"] is None or r["content_hash"] in held]
    seen, out = set(), []
    for r in rows:
        if r["content_hash"] in seen:
            continue
        seen.add(r["content_hash"])
        it = {"hash": r["content_hash"], "id": r["id"], "date": X._day(r["effective"]), "headline": r["headline"],
              "description": r["description"], "disease": r["disease"], "area_zh": r["area_zh"], "area_en": r["area_en"]}
        if r["content_hash"] in held:
            it["held"] = ["; ".join(ns) for _f, ns in held[r["content_hash"]]]
        out.append(it)
    return out


def pending_overviews(conn) -> list[dict]:
    """Same inputs the Gemini job would use (pipeline.gemini._overview_inputs), limited to changed countries."""
    from . import gemini
    return gemini.overviews_pending(conn, C.window_start())


def pending_diseases(conn) -> list[str]:
    from . import gemini
    return gemini.missing_diseases(conn, retry_limit=False)


def pending_warnings(conn) -> list[dict]:
    from . import mofa
    return mofa.pending(conn)


def write_overviews(out: Path, ovs: list[dict], batch: int) -> None:
    """DIR/overviews/in/countries_NN.json (the payload the model gets) and DIR/overviews/hashes.json (its fingerprint,
    which import_translations.py overviews requires and stores, so an overview is never stamped with items or
    summaries that changed while it was being written, #55). Old input files are removed first."""
    odir = out / "overviews" / "in"
    odir.mkdir(parents=True, exist_ok=True)
    for f in odir.glob("countries_*.json"):
        f.unlink()
    (out / "overviews" / "out").mkdir(parents=True, exist_ok=True)
    # "v": the version (fingerprint) of this input; the overview written from it must carry it back unchanged, so an
    # overview written from an older input is refused even when a later `pending` rewrote hashes.json (#55)
    public = [{**{k: v for k, v in o.items() if not k.startswith("_")}, "v": o["_hash"]} for o in ovs]
    for k in range(0, len(public), batch):
        (odir / f"countries_{k // batch:02d}.json").write_text(
            json.dumps(public[k:k + batch], ensure_ascii=False, indent=0), encoding="utf-8")
    at = C.iso_ts()
    (out / "overviews" / OVERVIEW_HASHES).write_text(
        json.dumps({o["iso"]: {"hash": o["_hash"], "at": at} for o in ovs}, ensure_ascii=False, indent=0), encoding="utf-8")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m pipeline pending")
    ap.add_argument("--out", required=True)
    ap.add_argument("--chunk", type=int, default=25)
    ap.add_argument("--overview-batch", type=int, default=30, help="countries per overview input file")
    ap.add_argument("--only", choices=["overviews"],
                    help="overviews: write only DIR/overviews (in/ + hashes.json), e.g. after importing this run's "
                         "translations, so the overviews are written from the summaries they will be checked against")
    a = ap.parse_args(argv)
    out = Path(a.out)
    conn = db.connect()
    if a.only == "overviews":
        ovs = pending_overviews(conn)
        write_overviews(out, ovs, a.overview_batch)
        print(json.dumps({"overviews": len(ovs), "overview_files": -(-len(ovs) // a.overview_batch) if ovs else 0}))
        return 0

    items = pending_translations(conn)
    tdir = out / "translations" / "in"
    tdir.mkdir(parents=True, exist_ok=True)
    (out / "translations" / "out").mkdir(parents=True, exist_ok=True)
    for k in range(0, len(items), a.chunk):
        (tdir / f"chunk_{k // a.chunk:03d}.json").write_text(
            json.dumps(items[k:k + a.chunk], ensure_ascii=False, indent=0), encoding="utf-8")

    ovs = pending_overviews(conn)
    write_overviews(out, ovs, a.overview_batch)

    dis = pending_diseases(conn)
    ddir = out / "diseases" / "in"
    ddir.mkdir(parents=True, exist_ok=True)
    (out / "diseases" / "out").mkdir(parents=True, exist_ok=True)
    if dis:
        (ddir / "names.json").write_text(json.dumps(dis, ensure_ascii=False, indent=0), encoding="utf-8")

    warns = pending_warnings(conn)
    wdir = out / "warnings" / "in"
    wdir.mkdir(parents=True, exist_ok=True)
    (out / "warnings" / "out").mkdir(parents=True, exist_ok=True)
    for k in range(0, len(warns), a.chunk):
        (wdir / f"chunk_{k // a.chunk:03d}.json").write_text(
            json.dumps(warns[k:k + a.chunk], ensure_ascii=False, indent=0), encoding="utf-8")

    from . import travelmed
    tms = travelmed.pending_english()
    tmdir = out / "travelmed" / "in"
    tmdir.mkdir(parents=True, exist_ok=True)
    (out / "travelmed" / "out").mkdir(parents=True, exist_ok=True)
    if tms:
        (tmdir / "lines.json").write_text(json.dumps(tms, ensure_ascii=False, indent=0), encoding="utf-8")

    (out / "README.txt").write_text(README, encoding="utf-8")
    counts = {"translations": len(items), "translation_chunks": -(-len(items) // a.chunk) if items else 0,
              "overviews": len(ovs), "overview_files": -(-len(ovs) // a.overview_batch) if ovs else 0,
              "diseases": len(dis),
              "warnings": len(warns), "warning_chunks": -(-len(warns) // a.chunk) if warns else 0,
              "travelmed": len(tms)}
    print(json.dumps(counts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
