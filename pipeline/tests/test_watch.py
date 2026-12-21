import json
from datetime import date, timedelta

from pipeline import watch as W
from pipeline import validate as VAL


def test_build_irkutsk(tmp_path):
    (tmp_path / "airports.json").write_text((W.C.web_data() / "airports.json").read_text(encoding="utf-8"), encoding="utf-8")
    doc = W.build(tmp_path)
    s = next(x for x in doc["sets"] if x["id"] == "irkutsk")
    assert s["hub"]["iata"] == "IKT" and s["hub"]["country"] == "RU"
    assert s["totals"] == {"destinations": 51, "monthly": 1568, "countries": 7}
    by = {r["iata"]: r for r in s["routes"]}
    assert by["UBN"]["lat"] == 47.6469 and by["UBN"]["country"] == "MN"  # coordinate override (not in airports.json)
    assert by["OVB"]["city_zh"] == "新西伯利亞" and s["routes"][0]["iata"] == "OVB"  # busiest first
    assert [r["monthly"] for r in s["routes"]] == sorted((r["monthly"] for r in s["routes"]), reverse=True)
    v = VAL.V()
    VAL.check_watch(v, json.loads((tmp_path / "watch.json").read_text(encoding="utf-8")))
    assert v.errors == []


def test_route_without_coordinates_is_dropped(tmp_path):
    wdir = tmp_path / "watch"
    wdir.mkdir()
    (wdir / "x.csv").write_text("Country,City_Airport,IATA,Monthly_Flights\nRussia,Nowhere,ZZZ,3\nRussia,Irkutsk,IKT,5\n", encoding="utf-8")
    (wdir / "x.json").write_text(json.dumps({"id": "x", "hub": "IKT", "routes": "x.csv", "coords": {"IKT": [52.27, 104.39]},
                                             "countries": {"Russia": "RU"}}), encoding="utf-8")
    doc = W.build(tmp_path, wdir)
    assert [r["iata"] for r in doc["sets"][0]["routes"]] == ["IKT"]


def test_build_kinshasa_aliases_notes_and_idle_routes(tmp_path):
    (tmp_path / "airports.json").write_text((W.C.web_data() / "airports.json").read_text(encoding="utf-8"), encoding="utf-8")
    s = next(x for x in W.build(tmp_path)["sets"] if x["id"] == "kinshasa")
    by = {r["iata"]: r for r in s["routes"]}
    assert s["hub"]["iata"] == "FIH" and s["hub"]["country"] == "CD"
    assert s["totals"] == {"destinations": 17, "monthly": 345, "countries": 16}  # City/Code/Flights_Per_Month columns
    assert by["NBO"]["note_zh"] and by["NBO"]["note_en"] and "note_zh" not in by["ADD"]
    assert by["ABJ"]["country"] == "CI"  # "Côte d’Ivoire" with a typographic apostrophe
    assert by["NBJ"]["lat"] == -9.05  # coordinate override: not in airports.json
    assert by["CMN"]["monthly"] == 0 and s["routes"][-1]["monthly"] == 0  # idle routes kept, listed last


def test_outbreak_source_and_review_date_are_carried(tmp_path):
    """The outbreak's own source (not the route list) and a review date travel into watch.json (#51)."""
    (tmp_path / "airports.json").write_text((W.C.web_data() / "airports.json").read_text(encoding="utf-8"), encoding="utf-8")
    doc = W.build(tmp_path)
    by = {s["id"]: s for s in doc["sets"]}
    ikt = by["irkutsk"]
    assert ikt["outbreak_url"] == "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON620"
    assert ikt["outbreak_as_of"] == "2026-10-10" and ikt["review_by"] == "2027-01-31"
    assert "DON620" in ikt["outbreak_source_zh"] and "DON620" in ikt["outbreak_source_en"]
    assert "鼠疫疫情" not in ikt["reason_zh"] and "undetermined" in ikt["reason_en"]  # WHO: pneumonia of undetermined etiology
    for s in doc["sets"]:
        assert s["review_by"], f"{s['id']}: every watch needs a review_by date"
    v = VAL.V()
    VAL.check_watch(v, doc)
    assert v.errors == []


def test_outbreak_fields_optional_and_checked(tmp_path):
    wdir = tmp_path / "watch"
    wdir.mkdir()
    (wdir / "x.csv").write_text("Country,City_Airport,IATA,Monthly_Flights\nRussia,Irkutsk,IKT,5\n", encoding="utf-8")
    spec = {"id": "x", "hub": "IKT", "routes": "x.csv", "coords": {"IKT": [52.27, 104.39]}, "countries": {"Russia": "RU"},
            "outbreak_url": "http://insecure.example/", "review_by": "31/01/2027"}
    (wdir / "x.json").write_text(json.dumps(spec), encoding="utf-8")
    s = W.build(tmp_path, wdir)["sets"][0]
    assert "outbreak_url" not in s and s["review_by"] == "" and s["outbreak_as_of"] == "" and s["outbreak_source_zh"] == ""
    v = VAL.V()
    VAL.check_watch(v, json.loads((tmp_path / "watch.json").read_text(encoding="utf-8")))
    assert v.errors == []
    s.update(outbreak_url="http://x", review_by="2027-1-31")
    v = VAL.V()
    VAL.check_watch(v, {"sets": [s]})
    assert any("outbreak_url" in e for e in v.errors) and any("review_by" in e for e in v.errors)


def test_validate_warns_when_review_by_passed():
    """#51: a set past its review_by (Asia/Taipei) or without one is reported, never an error."""
    doc = json.loads((W.C.web_data() / "watch.json").read_text(encoding="utf-8"))
    s = doc["sets"][0]
    rb = s["review_by"]
    v = VAL.V()
    VAL.check_watch(v, {"sets": [s]}, today=rb)  # the review day itself: still current
    assert v.errors == [] and not any("review_by" in w for w in v.warnings)
    v = VAL.V()
    day_after = (date.fromisoformat(rb) + timedelta(days=1)).isoformat()
    VAL.check_watch(v, {"sets": [s]}, today=day_after)
    assert v.errors == [] and any("review_by" in w and "has passed" in w for w in v.warnings), v.warnings
    v = VAL.V()
    VAL.check_watch(v, {"sets": [{**s, "review_by": ""}]}, today=rb)
    assert v.errors == [] and any("no review_by" in w for w in v.warnings), v.warnings


def test_confirmation_owner_reviewer_are_carried_and_irkutsk_is_not_current(tmp_path):
    """#51: status / owner / reviewer travel into watch.json. Irkutsk (WHO DON620: one death, pneumonia of undetermined
    etiology, no plague found, no ongoing transmission) was never a confirmed outbreak and is over: it is kept as a
    "historical" record (an archive the page opens on request only), and its text still says it was unconfirmed."""
    (tmp_path / "airports.json").write_text((W.C.web_data() / "airports.json").read_text(encoding="utf-8"), encoding="utf-8")
    by = {s["id"]: s for s in W.build(tmp_path)["sets"]}
    assert by["irkutsk"]["status"] == "historical" and by["kinshasa"]["status"] == "confirmed"
    assert "未確認" in by["irkutsk"]["reason_zh"] and "疑似鼠疫" not in by["irkutsk"]["reason_zh"]
    assert "no ongoing transmission" in by["irkutsk"]["reason_en"] and "no travel or trade restrictions" in by["irkutsk"]["reason_en"]
    for s in by.values():  # carried exactly as the maintainer wrote them in data/manual/watch/<id>.json, never invented
        src = json.loads((W.C.ROOT / "data" / "manual" / "watch" / f"{s['id']}.json").read_text(encoding="utf-8"))
        for k in ("owner_zh", "owner_en", "reviewed_by", "reviewed_on"):
            assert s[k] == src.get(k, ""), (s["id"], k)
    v = VAL.V()
    VAL.check_watch(v, {"sets": list(by.values())})  # a review dated today passes while the test clock replays an older day
    assert v.errors == []
    blank = {**by["kinshasa"], "owner_zh": "", "owner_en": "", "reviewed_by": "", "reviewed_on": ""}
    v = VAL.V()
    VAL.check_watch(v, {"sets": [blank]}, today="2026-12-19")
    assert v.errors == []
    assert any("kinshasa" in w and "not reviewed" in w for w in v.warnings), v.warnings
    assert any("no owner" in w for w in v.warnings)


def test_unknown_status_is_exported_as_unconfirmed(tmp_path):
    wdir = tmp_path / "watch"
    wdir.mkdir()
    (wdir / "x.csv").write_text("Country,City_Airport,IATA,Monthly_Flights\nRussia,Irkutsk,IKT,5\n", encoding="utf-8")
    (wdir / "x.json").write_text(json.dumps({"id": "x", "hub": "IKT", "routes": "x.csv", "coords": {"IKT": [52.27, 104.39]},
                                             "status": "rumour", "reviewed_on": "2026/12/01"}), encoding="utf-8")
    s = W.build(tmp_path, wdir)["sets"][0]
    assert s["status"] == "unconfirmed" and s["reviewed_on"] == ""


def test_validate_review_fields():
    """#51: reviewer and review day go together, are not in the future nor after review_by; status is an enum; a
    confirmed outbreak needs its public-health source."""
    base = json.loads((W.C.web_data() / "watch.json").read_text(encoding="utf-8"))["sets"][1]
    ok = {**base, "status": "confirmed", "reviewed_by": "A Reviewer", "reviewed_on": "2026-12-01", "review_by": "2027-01-31",
          "owner_zh": "單位", "owner_en": "Unit", "outbreak_url": "https://www.who.int/x"}
    v = VAL.V()
    VAL.check_watch(v, {"sets": [ok]}, today="2026-12-19")
    assert v.errors == [] and v.warnings == [], (v.errors, v.warnings)
    bad = [({"status": "maybe"}, "status"), ({"reviewed_on": "2026-12-20"}, "in the future"),
           ({"reviewed_on": "2027-02-01", "review_by": "2027-01-31"}, "after review_by"),
           ({"reviewed_by": ""}, "reviewed_by"), ({"reviewed_on": ""}, "reviewed_on"),
           ({"reviewed_on": "2026-12-1"}, "reviewed_on")]
    for patch, word in bad:
        v = VAL.V()
        VAL.check_watch(v, {"sets": [{**ok, **patch}]}, today="2026-12-19")
        assert any(word in e for e in v.errors), (patch, v.errors)
    no_url = {k: x for k, x in ok.items() if k != "outbreak_url"}
    v = VAL.V()
    VAL.check_watch(v, {"sets": [no_url]}, today="2026-12-19")
    assert any("outbreak_url" in e for e in v.errors)
    v = VAL.V()
    VAL.check_watch(v, {"sets": [{k: x for k, x in ok.items() if k != "status"}]}, today="2026-12-19")
    assert v.errors == [] and any("no status" in w for w in v.warnings)


def test_weekly_figures_are_converted_and_a_missing_frequency_stays_unknown(tmp_path):
    """A source that states weekly frequencies: monthly = weekly x 30 / 7, rounded half up. A route with no figure at
    all is kept with monthly None (not stated), which is not 0 (listed, no scheduled flights): it sorts last, is not
    in the monthly total and is counted in totals.monthly_unknown."""
    wdir = tmp_path / "watch"
    wdir.mkdir()
    (wdir / "x.csv").write_text("City,Code,Country,Flights_Per_Week,Flights_Per_Month,City_zh\n"
                                "A,AAA,Russia,14,,甲\nB,BBB,Russia,1,,乙\nC,CCC,Russia,,,丙\nD,DDD,Russia,,0,丁\n"
                                "E,EEE,Russia,3,20,戊\nF,FFF,Russia,6,,己\n", encoding="utf-8")
    (wdir / "x.json").write_text(json.dumps({"id": "x", "hub": "IKT", "routes": "x.csv", "countries": {"Russia": "RU"},
                                             "coords": {k: [52.0, 104.0] for k in ("IKT", "AAA", "BBB", "CCC", "DDD", "EEE", "FFF")}}),
                                 encoding="utf-8")
    s = W.build(tmp_path, wdir)["sets"][0]
    by = {r["iata"]: r["monthly"] for r in s["routes"]}
    assert by == {"AAA": 60, "BBB": 4, "CCC": None, "DDD": 0, "EEE": 20, "FFF": 26}  # a stated monthly figure wins
    assert [r["iata"] for r in s["routes"]] == ["AAA", "FFF", "EEE", "BBB", "DDD", "CCC"]  # unknown last, after idle
    assert s["totals"] == {"destinations": 6, "monthly": 110, "countries": 1, "monthly_unknown": 1}
    v = VAL.V()
    VAL.check_watch(v, {"sets": [{**s, "title_zh": "t", "title_en": "t", "reason_zh": "r", "reason_en": "r", "source_zh": "s",
                                  "source_en": "s", "hub_zh": "h", "hub_en": "h"}]}, today="2026-12-21")
    assert v.errors == [], v.errors
    for patch in ({"monthly": 110}, {"monthly": 110, "monthly_unknown": 2}, {"monthly": 111, "monthly_unknown": 1}):
        v = VAL.V()
        VAL.check_watch(v, {"sets": [{**s, "totals": {"destinations": 6, "countries": 1, **patch}}]}, today="2026-12-21")
        assert any("totals do not match" in e for e in v.errors), (patch, v.errors)
    v = VAL.V()
    neg = {**s, "routes": [{**s["routes"][0], "monthly": -1}, *s["routes"][1:]]}
    VAL.check_watch(v, {"sets": [neg]}, today="2026-12-21")
    assert any("negative" in e for e in v.errors)


def test_build_urumqi(tmp_path):
    """Urumqi (WHO DON638, MERS): the report's 18 operating direct international / Hong Kong destinations with the
    frequency it states, plus the mainland transfer points for Taiwan (the cross-strait scheduled points and Xi'an),
    for which the report gives no frequency. Nothing is invented: who reviewed it and when stay as the maintainer
    wrote them."""
    (tmp_path / "airports.json").write_text((W.C.web_data() / "airports.json").read_text(encoding="utf-8"), encoding="utf-8")
    s = next(x for x in W.build(tmp_path)["sets"] if x["id"] == "urumqi")
    by = {r["iata"]: r for r in s["routes"]}
    assert s["hub"] == {"iata": "URC", "country": "CN", "lat": 43.9071, "lon": 87.4742}
    assert s["totals"] == {"destinations": 36, "monthly": 342, "countries": 15, "monthly_unknown": 18}
    known = {k: r["monthly"] for k, r in by.items() if r["monthly"] is not None}
    assert known == {"ALA": 60, "NQZ": 30, "TAS": 30, "SVO": 30, "FRU": 26, "DYU": 21, "HKG": 21, "TBS": 21, "ASB": 17, "GYD": 17,
                     "CIT": 13, "ISB": 13, "EVN": 13, "IST": 9, "FRA": 9, "SCO": 4, "OSS": 4, "KBL": 4}
    mainland = {k for k, r in by.items() if r["monthly"] is None}
    assert mainland == {"PEK", "PKX", "PVG", "SHA", "XMN", "CTU", "TFU", "SZX", "CAN", "NKG", "CKG", "HGH", "FOC", "TAO", "WUH",
                        "NGB", "CGO", "XIY"}
    assert all(by[k]["country"] == "CN" for k in mainland) and by["HKG"]["country"] == "HK" and by["NQZ"]["country"] == "KZ"
    assert by["NQZ"]["lat"] == 51.0222 and by["TAO"]["lon"] == 120.0883  # overrides: NQZ not in airports.json, TAO moved
    assert not {"TPE", "KHH", "DXB", "RUH", "IKA", "ICN", "MFM"} & set(by)  # no direct flight / unconfirmed / via a stop
    assert s["routes"][0]["iata"] == "ALA" and all(r["monthly"] is None for r in s["routes"][18:])
    assert s["status"] == "confirmed" and s["outbreak_url"].endswith("/2026-DON638") and s["outbreak_as_of"] == "2026-12-20"
    assert "source_url" not in s and "MERS" in s["reason_zh"] and "MERS" in s["reason_en"]
    src = json.loads((W.C.ROOT / "data" / "manual" / "watch" / "urumqi.json").read_text(encoding="utf-8"))
    assert (s["reviewed_by"], s["reviewed_on"]) == (src["reviewed_by"], src["reviewed_on"])
    v = VAL.V()
    VAL.check_watch(v, {"sets": [s]})
    assert v.errors == [], v.errors
