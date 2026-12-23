"""Shared paths, constants and small helpers."""
from __future__ import annotations

import csv
import hashlib
import json
import logging
import os
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(os.environ.get("SAFETRAVEL_ROOT") or Path(__file__).resolve().parents[1])

TAIPEI = timezone(timedelta(hours=8))  # Taiwan has no DST

ALERTS_URL = "https://www.cdc.gov.tw/CountryEpidLevel/ExportCSV?type=0&fileName=TCDCTravelAlertAll.csv"
EPID_URL = "https://www.cdc.gov.tw/TravelEpidemic/ExportCSV?type=1&fileName=TCDCIntlEpid.csv"
FLIGHT_PAGE_URL = "https://www.taoyuan-airport.com/flight_timetable?lang=en"

ALERT_COLUMNS = [
    "source", "effective", "senderName", "instruction", "web", "alert_title", "severity_level",
    "alert_disease", "areaDesc", "areaDesc_EN", "circle", "ISO3166", "areaDetail", "ISO3166_2",
]
EPID_COLUMNS = [
    "sent", "source", "effective", "expires", "senderName", "headline", "description", "instruction",
    "web", "alert_title", "severity_level", "alert_disease", "areaDesc", "areaDesc_EN", "circle",
    "ISO3166", "areaDetail", "ISO3166_2",
]

LEVEL_OF = {"第一級:注意(Watch)": 1, "第二級:警示(Alert)": 2, "第三級:警告(Warning)": 3, "解除": 0}
COVID_OLD = "嚴重特殊傳染性肺炎"
GLOBAL_MIN_COUNTRIES = 150
GLOBAL_EXEMPT = {"TW", "AQ"}  # tests leave these out of synthetic country lists; apply_to_unlisted skips only TW (#62)
WINDOW_YEARS = 2
DEFAULT_MODEL = "gemini-3.5-flash"

log = logging.getLogger("safetravel")

# Generous but bounded: a runaway field in a (possibly tampered) CSV raises csv.Error instead of eating memory.
csv.field_size_limit(10_000_000)

_CDC_URL = re.compile(r"^https://([a-z0-9-]+\.)*cdc\.gov\.tw/")


def safe_cdc_url(url: str) -> str:
    """The URL if it is https on cdc.gov.tw (or a subdomain), else ''. Used for every link the site renders."""
    url = (url or "").strip()
    return url if _CDC_URL.match(url.lower()) and "\\" not in url else ""


def raw_dir() -> Path:
    return ROOT / "data" / "raw"


def manual_dir() -> Path:
    return ROOT / "data" / "manual"


def db_path() -> Path:
    override = os.environ.get("SAFETRAVEL_DB")
    return Path(override) if override else ROOT / "data" / "safetravel.db"


def web_data() -> Path:
    return ROOT / "web" / "data"


def model_name() -> str:
    return os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL


def now() -> datetime:
    """Current time in Asia/Taipei; SAFETRAVEL_NOW (ISO-8601) overrides for reproducible runs."""
    override = os.environ.get("SAFETRAVEL_NOW")
    if override:
        dt = datetime.fromisoformat(override)
        return dt.astimezone(TAIPEI) if dt.tzinfo else dt.replace(tzinfo=TAIPEI)
    return datetime.now(TAIPEI)


def iso_ts(dt: datetime | None = None) -> str:
    return (dt or now()).replace(microsecond=0).isoformat()


def today() -> date:
    return now().date()


def record_day() -> date:
    """The latest day a maintainer's dated record (reviewed_on, verified_on) may carry: the real Taipei calendar day,
    or the SAFETRAVEL_NOW day when that is later. A replay of an older day (tests, re-runs) must not turn today's
    review into "a date in the future"."""
    return max(today(), datetime.now(TAIPEI).date())


def window_start(d: date | None = None) -> date:
    d = d or today()
    try:
        return d.replace(year=d.year - WINDOW_YEARS)
    except ValueError:  # 29 Feb
        return d.replace(year=d.year - WINDOW_YEARS, day=28)


def nfkc(s: str | None) -> str:
    return unicodedata.normalize("NFKC", s or "").strip()


_ZH_PUNCT = re.compile(r"(?<=[\u3400-\u9fff\uf900-\ufaff」』）)])\s*([,;:])(?!\d)")


def zh_punct(s: str) -> str:
    """Display text after NFKC: a , ; : that follows a CJK character goes back to full width (「時，穿著」)."""
    return _ZH_PUNCT.sub(lambda m: {",": "，", ";": "；", ":": "："}[m.group(1)], s or "")


_CJK = "\u3400-\u9fff\uf900-\ufaff"
_WIDE = {",": "，", ";": "；", ":": "：", "!": "！", "?": "？"}
_WIDE_PAIR = re.compile(rf"\(([^()\n]*[{_CJK}][^()\n]*)\)")
_WIDE_AFTER = re.compile(rf"(?<=[{_CJK}」』）)》】〉%\]])([,;:!?])")
_WIDE_BEFORE = re.compile(rf"([,;:!?])(?=[{_CJK}「『（《【〈])")


def zh_width(s: str) -> str:
    """Chinese display text with the full-width punctuation NFKC took away: , ; : ! ? beside a CJK character, and
    round brackets that hold CJK text. CDC and BOCA write full width, so this is closer to their originals than the
    stored text. Only widths change, nfkc(zh_width(s)) == nfkc(s): 1,234, URLs, phone numbers and (WHO) stay."""
    s = _WIDE_PAIR.sub(r"（\1）", _WIDE_PAIR.sub(r"（\1）", s or ""))  # twice: a pair inside a pair
    return _WIDE_BEFORE.sub(lambda m: _WIDE[m.group(1)], _WIDE_AFTER.sub(lambda m: _WIDE[m.group(1)], s))


def widen(d: dict, zh: str = "zh", en: str = "en") -> None:
    """zh_width() on d[zh]; an English field that only repeats the Chinese (no translation yet) stays its equal,
    because the pages recognise a missing translation by that."""
    if d.get(zh):
        same = d.get(en) == d[zh]
        d[zh] = zh_width(d[zh])
        if same:
            d[en] = d[zh]


def sha1(*parts: str) -> str:
    h = hashlib.sha1()
    for p in parts:
        h.update(p.encode("utf-8"))
        h.update(b"\x1f")
    return h.hexdigest()


def load_json(path: Path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path: Path, obj, *, indent=None) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":")), encoding="utf-8")
    tmp.replace(path)


def split_diseases(s: str) -> list[str]:
    return [p.strip() for p in re.split(r"[,，、]", nfkc(s)) if p.strip()]


def clean_en_name(s: str) -> str:
    """'Congo,Democratic Republic of the' -> 'Democratic Republic of the Congo'."""
    s = (s or "").strip()
    m = re.fullmatch(r"([^,]+),\s*([^,]+)", s)
    if m:
        return f"{m.group(2).strip()} {m.group(1).strip()}"
    return s


def setup_logging(verbose: bool = False) -> None:
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
