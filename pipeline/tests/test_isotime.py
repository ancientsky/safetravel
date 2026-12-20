"""#46 r7: a time that is not a real moment is never read as some other moment.

A lenient reader rolls an impossible date over (02-30 becomes 03-02, 24:00 the next day), so a damaged download time
could land on "an hour ago" and vouch for data nobody downloaded: every place without a row would then be exported as
"current, level 0". pipeline/isotime.py, web/js/util.js isoTime and the mirror script's iso_time read times by one rule;
tests/fixtures/iso-times.json holds the cases all three must agree on.
"""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from pipeline import isotime, published, validate
from pipeline.tests import test_arrivals

CASES = json.loads((Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "iso-times.json").read_text(encoding="utf-8"))["cases"]
TPE = timezone(timedelta(hours=8))

# each odd time with the moment a lenient reader (JavaScript Date.parse) would take it for
ODD = {
    "2026-02-30T11:00:00+08:00": datetime(2026, 3, 2, 11, tzinfo=TPE),
    "2026-02-29T11:00:00+08:00": datetime(2026, 3, 1, 11, tzinfo=TPE),
    "2026-04-31T09:00:00+08:00": datetime(2026, 5, 1, 9, tzinfo=TPE),
    "2026-11-31T10:00:00+08:00": datetime(2026, 12, 1, 10, tzinfo=TPE),
    "2026-12-20T24:00:00+08:00": datetime(2026, 12, 21, 0, tzinfo=TPE),
    "2026-12-31T24:00:00Z": datetime(2027, 1, 1, 8, tzinfo=TPE),
    "2026-12-21T10:00:00+23:59": datetime(2026, 12, 20, 18, 1, tzinfo=TPE),
    "2026-12-20T10:00:00-00:00": datetime(2026, 12, 20, 18, tzinfo=TPE),
    "2026-12-20T10:00:00+15:00": datetime(2026, 12, 20, 3, tzinfo=TPE),
    "2026-12-20T10:00:00+08:00\n": datetime(2026, 12, 20, 10, tzinfo=TPE),
    "２０２６-12-20T10:00:00+08:00": datetime(2026, 12, 20, 10, tzinfo=TPE),
}


def test_the_shared_cases_cover_both_sides():
    assert len(CASES) > 100
    assert sum(1 for _, want in CASES if want is not None) >= 20 and sum(1 for _, want in CASES if want is None) >= 60


@pytest.mark.parametrize("value,want", CASES, ids=[repr(c[0])[:40] for c in CASES])
def test_isotime_agrees_with_the_shared_cases(value, want):
    assert isotime.ms(value) == want
    assert isotime.valid(value) is (want is not None)
    if want is not None:
        assert isotime.parse(value).utcoffset() is not None


@pytest.mark.parametrize("odd", sorted(ODD))
def test_an_odd_download_time_never_vouches(odd):
    assert isotime.parse(odd) is None and published._record_time(odd) is None
    ref = (ODD[odd] + timedelta(hours=1)).isoformat(timespec="seconds")   # where the rolled-over time is "an hour ago"
    good_at = (ODD[odd] - timedelta(seconds=5)).isoformat(timespec="seconds")
    for rec in ({"fetched_at": odd, "ok": True, "degraded": False},
                {"fetched_at": odd, "attempted_at": odd, "ok": True, "degraded": False},
                {"fetched_at": good_at, "attempted_at": odd, "ok": True, "degraded": False},
                {"fetched_at": odd, "attempted_at": good_at, "ok": False, "degraded": True}):
        assert not published.record_vouches(rec, ref), rec
        assert not published.record_shows_download(rec), rec
        assert published.zero_state(True, rec, True, ref) == ("unknown", ""), rec     # empty list: never "none"
        assert published.zero_state(True, rec, False, ref) == ("unknown", ""), rec    # a missing level: never dated
    # the publish time itself odd: nothing can be judged against it
    fine = {"fetched_at": good_at, "attempted_at": good_at, "ok": True, "degraded": False}
    assert published.record_vouches(fine, ref)
    assert not published.record_vouches(fine, odd)
    assert published.zero_state(True, fine, True, odd) == ("unknown", "")


def test_a_real_time_still_vouches():
    gen = "2028-02-29T12:00:00+08:00"   # a leap day is a real day
    rec = {"fetched_at": "2028-02-29T11:00:00+08:00", "attempted_at": "2028-02-29T10:59:56+08:00", "ok": True, "degraded": False}
    assert published.record_vouches(rec, gen) and published.zero_state(True, rec, True, gen)[0] == "ok"
    assert published.record_vouches({**rec, "fetched_at": "2028-02-29T03:00:00Z", "attempted_at": "2028-02-29T02:59:56Z"}, gen)


@pytest.mark.parametrize("odd", ["2026-02-30T11:00:00+08:00", "2026-12-20T24:00:00+08:00", "2026-11-31T10:00:00+08:00",
                                 "2026-12-20T10:00:00+15:00", "2026-12-20T10:00:00-00:00", "2026-12-20T10:00:00+08:00\n"])
def test_validate_reports_a_time_that_is_not_real(odd):
    v = validate.V()
    v.pat("meta.json", odd, validate.TS, "sources.alerts.fetched_at")
    assert v.errors and ("not a real time" in v.errors[0] or "wrong format" in v.errors[0]), v.errors
    v = validate.V()
    v.pat("meta.json", "2026-12-20T12:56:10+08:00", validate.TS, "sources.alerts.fetched_at")
    assert not v.errors


@pytest.mark.parametrize("field,odd", [("scheduled", "2026-10-14T24:00+08:00"), ("scheduled", "2026-02-30T18:05+08:00"),
                                       ("estimated", "2026-10-14T18:60+08:00"), ("estimated", "2026-10-14T18:05+15:00")])
def test_validate_arrivals_refuses_a_flight_time_that_is_not_real(field, odd):
    doc = test_arrivals.good_doc()
    assert test_arrivals.errors_of(doc) == []
    doc["flights"][0][field] = odd
    errs = test_arrivals.errors_of(doc)
    assert errs and any(field in e for e in errs), errs
    assert validate._ts(odd) is None


def test_validate_arrivals_refuses_an_odd_snapshot_time():
    for key, odd in (("generated_at", "2026-10-14T24:00:00+08:00"), ("tdx_updated", "2026-02-30T10:00:00+08:00")):
        doc = test_arrivals.good_doc()
        doc[key] = odd
        errs = test_arrivals.errors_of(doc)
        assert errs and any(key in e for e in errs), errs
