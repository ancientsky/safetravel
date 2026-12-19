import json
import shutil

import pytest

from pipeline import common as C
from pipeline import slides_auto as A
from pipeline import validate as VAL

PNG = C.ROOT / "web" / "slides" / "assets" / "cdc-logo.png"


def make_web(tmp_path, *names):
    """A minimal web/ copy: the real slides.json + airports.json + assets, and the given files in slides/auto/."""
    web = tmp_path / "web"
    shutil.copytree(C.ROOT / "web" / "slides" / "assets", web / "slides" / "assets")
    shutil.copy(C.ROOT / "web" / "slides" / "slides.json", web / "slides" / "slides.json")
    shutil.copy(C.ROOT / "web" / "slides" / "airports.json", web / "slides" / "airports.json")
    (web / "slides" / "auto").mkdir()
    for n in names:
        shutil.copy(PNG, web / "slides" / "auto" / n)
    return web


def test_parse_tokens():
    p = A.parse("01_猴痘宣導_上架2026-11-10_下架2026-12-31_10秒_橫式_英文_加頁尾.png")
    assert p == {"title": "猴痘宣導", "order": 1, "from": "2026-11-10", "until": "2026-12-31", "duration": 10,
                 "orient": "landscape", "lang": "en", "brand": True}
    # English tokens, spaces, full-width digits (NFKC), single-digit month/day
    p = A.parse("Mpox poster until2026-1-5 ８s portrait.JPG")
    assert (p["title"], p["until"], p["duration"], p["orient"]) == ("Mpox poster", "2026-01-05", 8, "portrait")
    assert A.parse("海報.webp") == {"title": "海報", "order": None}


@pytest.mark.parametrize("name, msg", [
    ("x_下架2026-02-30.png", "no such date"),
    ("x_上架2026-12-01_下架2026-11-01.png", "after"),
    ("x_99秒.png", "3..60"),
    ("x_直式_橫式.png", "conflicting"),
])
def test_parse_rejects(name, msg):
    with pytest.raises(A.NameError_, match=msg):
        A.parse(name)


def test_scan_pairs_orientations_orders_and_skips(tmp_path):
    web = make_web(tmp_path, "02_登革熱 防蚊.png", "01_猴痘_直式_下架2026-12-31.png", "01_猴痘_橫式.png",
                   "_草稿.png", "notes.txt")
    doc, errors, warnings = A.scan(web)
    assert not errors and not warnings
    s = doc["slides"]
    assert [x["alt"] for x in s] == ["猴痘", "登革熱 防蚊"]
    assert s[0]["src"] == "slides/auto/01_%E7%8C%B4%E7%97%98_%E7%9B%B4%E5%BC%8F_%E4%B8%8B%E6%9E%B62026-12-31.png"
    assert s[0]["src_landscape"].startswith("slides/auto/01_") and s[0]["until"] == "2026-12-31"
    assert "src_landscape" not in s[1] and s[1]["id"].startswith("auto-")
    assert A.write(web, doc) is True and A.write(web, doc) is False  # idempotent
    assert VAL.validate_slides(web) == []


def test_bad_name_strict_fails_lenient_skips(tmp_path, capsys):
    web = make_web(tmp_path, "ok.png", "壞_下架2026-13-01.png")
    assert A.main([str(web)]) == 1
    assert "壞_下架2026-13-01.png" in capsys.readouterr().out
    assert A.main([str(web), "--lenient"]) == 0
    doc = json.loads((web / "slides" / "auto" / "index.json").read_text(encoding="utf-8"))
    assert [x["alt"] for x in doc["slides"]] == ["ok"]


def test_validator_rejects_tampered_index(tmp_path):
    web = make_web(tmp_path, "a.png")
    doc, _, _ = A.scan(web)
    doc["slides"][0]["src"] = "slides/auto/missing.png"
    doc["slides"].append({**doc["slides"][0], "src": "https://evil.example/x.png"})
    A.write(web, doc)
    msgs = " ".join(VAL.validate_slides(web))
    assert "does not exist" in msgs and "url-encoded" in msgs and "duplicate id" in msgs


def test_committed_index_matches_the_folder():
    doc, errors, _ = A.scan(C.ROOT / "web")
    assert not errors
    committed = (C.ROOT / "web" / "slides" / "auto" / "index.json").read_text(encoding="utf-8")
    assert json.loads(committed) == doc, "run: python -m pipeline.slides_auto web"


def test_alert_routes_need_known_airports(tmp_path):
    web = make_web(tmp_path)
    p = web / "slides" / "slides.json"
    m = json.loads(p.read_text(encoding="utf-8"))
    alert = next(s for s in m["slides"] if s.get("routes"))
    alert["routes"] = [["FIH", "XXX", "TPE"], ["FIH"]]
    p.write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
    msgs = " ".join(VAL.validate_slides(web))
    assert "'XXX' is not in web/slides/airports.json" in msgs and "2-4 airport codes" in msgs


def test_alert_slide_is_a_temporary_measure_with_bulletin_checker_and_end_date(tmp_path, monkeypatch):
    """#63: every active alert poster is a temporary border measure: official bulletin (cdc.gov.tw link + date), who
    checked it and when, and the slide's Taiwan-time `until`. Missing parts are violations; fields left empty for the
    maintainer (bulletin date, checker, check day) are warnings."""
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-12-19T12:00:00+08:00")
    web = make_web(tmp_path)
    p = web / "slides" / "slides.json"
    real = json.loads(p.read_text(encoding="utf-8"))
    alerts = [s for s in real["slides"] if s["template"] == "alert"]
    assert alerts and all(s.get("until") and s.get("measure", {}).get("bulletin_url", "").startswith("https://www.cdc.gov.tw/")
                          for s in alerts)
    warns: list[str] = []
    assert VAL.validate_slides(web, warns) == []
    # the shipped posters: bulletin date, checker and check day were filled in by the maintainer, so nothing is left to do
    assert all(s["measure"]["bulletin_date"] and s["measure"]["verified_by"] and s["measure"]["verified_on"] for s in alerts)
    assert not any("TODO (maintainer)" in w for w in warns)
    # left empty (a new measure before the maintainer has checked it; never invented): a warning that names the fields
    for s in alerts:
        s["measure"].update(bulletin_date="", verified_by="", verified_on="")
    p.write_text(json.dumps(real, ensure_ascii=False), encoding="utf-8")
    warns = []
    assert VAL.validate_slides(web, warns) == []
    assert any("TODO (maintainer)" in w and "verified_by" in w and "bulletin_date" in w and "verified_on" in w for w in warns)

    def errors(mutate) -> str:
        m = json.loads(json.dumps(real))
        mutate(next(s for s in m["slides"] if s["template"] == "alert"))
        p.write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
        return " ".join(VAL.validate_slides(web))

    assert "needs 'measure'" in errors(lambda s: s.pop("measure"))
    assert "needs the slide's 'until'" in errors(lambda s: s.pop("until"))
    assert "bulletin_url" in errors(lambda s: s["measure"].update(bulletin_url="https://example.com/x"))
    assert "missing key 'verified_by'" in errors(lambda s: s["measure"].pop("verified_by"))
    assert "unexpected key 'note'" in errors(lambda s: s["measure"].update(note="x"))
    assert "must be YYYY-MM-DD" in errors(lambda s: s["measure"].update(bulletin_date="2026/11/24"))
    assert "after the end date" in errors(lambda s: s["measure"].update(bulletin_date="2027-03-01"))
    assert "nobody is named" in errors(lambda s: s["measure"].update(verified_on="2026-12-01"))
    assert "in the future" in errors(lambda s: s["measure"].update(verified_by="A", verified_on="2999-01-01"))
    assert "before the bulletin date" in errors(lambda s: s["measure"].update(bulletin_date="2026-11-24", verified_by="A", verified_on="2026-11-01"))
    assert errors(lambda s: s.update(active=False, measure=None) or s.pop("measure")) == ""  # a paused poster needs nothing
    # filled in completely: no violation, no warning for that poster
    m = json.loads(json.dumps(real))
    for s in m["slides"]:
        if s["template"] == "alert":
            s["measure"].update(bulletin_date="2026-11-24", verified_by="A Checker", verified_on="2026-12-01")
    p.write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
    warns = []
    assert VAL.validate_slides(web, warns) == [] and warns == []


# ---------------------------------------------------------------- #63 r4: PNG exports of renewed / expired posters
def _export(web, manifest, ids=None):
    """web/slides/export as scripts/export-slides.mjs writes it for `manifest`: index rows with the version each PNG
    was rendered from, and (dummy) PNG files."""
    d = web / "slides" / "export"
    d.mkdir(parents=True, exist_ok=True)
    rows = []
    for s in manifest["slides"]:
        if s.get("active") is False or (ids and s["id"] not in ids):
            continue
        row = {"id": s["id"], "sha256": VAL.slide_render_hash(s, manifest.get("brand")),
               "portrait": f"{s['id']}-portrait.png", "landscape": f"{s['id']}-landscape.png"}
        if s.get("until"):
            row["until"] = s["until"]
        rows.append(row)
        for o in ("portrait", "landscape"):
            shutil.copy(PNG, d / row[o])
    (d / "index.json").write_text(json.dumps({"version": 1, "slides": rows}), encoding="utf-8")


def _renew(m):
    for s in m["slides"]:
        if s.get("measure"):
            s["until"] = "2027-05-27"
            s["measure"].update(bulletin_date="2027-01-04", verified_by="Test Checker", verified_on="2027-01-05")


def test_renewal_makes_the_old_exports_stale_and_deploys_prune_them(tmp_path):
    """#63 r4 (reviewer: after a simulated renewal the four old images could still be downloaded): once the measure is
    renewed in slides.json, the PNGs rendered from the old measure are stale at once — validate says so (warning by
    default, violation with --exports), and --prune-exports removes exactly those four before a deploy."""
    web = make_web(tmp_path)
    p = web / "slides" / "slides.json"
    real = json.loads(p.read_text(encoding="utf-8"))
    _export(web, real)
    assert VAL.stale_exports(web, "2027-01-10") == []
    _renew(real)
    p.write_text(json.dumps(real, ensure_ascii=False), encoding="utf-8")
    stale = VAL.stale_exports(web, "2027-01-10")
    assert sorted(f for f, _ in stale) == ["ebola-drc-en-landscape.png", "ebola-drc-en-portrait.png",
                                           "ebola-drc-zh-landscape.png", "ebola-drc-zh-portrait.png"]
    assert all("older version" in why for _, why in stale)
    gone = VAL.prune_exports(web, "2027-01-10")
    assert len(gone) == 4 and not list((web / "slides" / "export").glob("ebola-*.png"))
    assert (web / "slides" / "export" / "report-zh-portrait.png").exists()  # unchanged posters stay
    # after the re-render (slides.yml) the new images are current again
    _export(web, real)
    assert VAL.stale_exports(web, "2027-05-27") == []


def test_expired_and_unversioned_exports_are_stale(tmp_path):
    """#63 r4: on 2/26 the measure's PNGs are current, from 2/27 (Asia/Taipei) they are stale without a rebuild;
    an export that does not say which version it shows (made before this rule), a switched-off poster and a PNG that
    export/index.json does not list are never offered either."""
    web = make_web(tmp_path)
    real = json.loads((web / "slides" / "slides.json").read_text(encoding="utf-8"))
    until = next(s["until"] for s in real["slides"] if s["id"] == "ebola-drc-zh")
    _export(web, real)
    assert VAL.stale_exports(web, until) == []
    nxt = (__import__("datetime").date.fromisoformat(until) + __import__("datetime").timedelta(days=1)).isoformat()
    stale = dict(VAL.stale_exports(web, nxt))
    assert sorted(stale) == ["ebola-drc-en-landscape.png", "ebola-drc-en-portrait.png",
                             "ebola-drc-zh-landscape.png", "ebola-drc-zh-portrait.png"]
    assert all(f"expired on {until}" in w for w in stale.values())
    idx = json.loads((web / "slides" / "export" / "index.json").read_text(encoding="utf-8"))
    for r in idx["slides"]:
        r.pop("sha256")
    (web / "slides" / "export" / "index.json").write_text(json.dumps(idx), encoding="utf-8")
    shutil.copy(PNG, web / "slides" / "export" / "orphan-portrait.png")
    stale = dict(VAL.stale_exports(web, "2027-01-10"))
    assert "made before #63 r4" in stale["report-zh-portrait.png"]
    assert stale["orphan-portrait.png"] == "not listed in export/index.json"


def test_stale_export_check_from_the_command_line(tmp_path):
    """#63 r4: python -m pipeline.validate web warns about stale exports (slides.yml still validates and re-renders),
    --exports fails, --prune-exports deletes them and then passes."""
    import os
    import subprocess
    import sys
    web = make_web(tmp_path)
    p = web / "slides" / "slides.json"
    real = json.loads(p.read_text(encoding="utf-8"))
    _export(web, real)
    _renew(real)
    p.write_text(json.dumps(real, ensure_ascii=False), encoding="utf-8")
    env = {**os.environ, "SAFETRAVEL_NOW": "2027-01-10T12:00:00+08:00", "GITHUB_ACTIONS": ""}
    run = lambda *a: subprocess.run([sys.executable, "-m", "pipeline.validate", str(web), *a], cwd=C.ROOT, env=env,  # noqa: E731
                                    capture_output=True, text=True)
    r = run()
    assert r.returncode == 0 and "WARNING: slides/export/ebola-drc-zh-portrait.png" in r.stdout
    r = run("--exports")
    assert r.returncode == 1 and r.stdout.count("VIOLATION: slides/export/ebola-") == 4
    r = run("--prune-exports")
    assert r.returncode == 0 and r.stdout.count("pruned slides/export/ebola-") == 4, r.stdout


def test_render_hash_matches_the_page_and_exporter():
    """#63 r4: pipeline.validate slide_render_hash == web/js/slide-hash.js renderHash (slide.html, the exporter) for
    every shipped poster and a poster with escapes, non-ASCII text and "_" keys."""
    import subprocess
    if not shutil.which("node"):
        pytest.skip("node not installed")
    m = json.loads((C.ROOT / "web" / "slides" / "slides.json").read_text(encoding="utf-8"))
    odd = {"id": "x", "a": "\u0001\n\t\"\\ é 中 \u2028", "n": [1, 2, {"z": None, "_y": 1, "b": True}], "_c": "drop"}
    entries = m["slides"] + [odd]
    js = ("import { renderHash } from './web/js/slide-hash.js';"
          "const d = JSON.parse(process.argv[1]);"
          "for (const s of d.entries) console.log(await renderHash(s, d.brand));")
    r = subprocess.run(["node", "--input-type=module", "-e", js, json.dumps({"entries": entries, "brand": m.get("brand")})],
                       cwd=C.ROOT, capture_output=True, text=True, check=True)
    assert r.stdout.split() == [VAL.slide_render_hash(s, m.get("brand")) for s in entries]
