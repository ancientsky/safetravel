"""THE reader of every time in the published data (#46 r7): a real moment written as
YYYY-MM-DDTHH:MM[:SS[.fraction]] followed by Z or ±HH:MM, or nothing.

A damaged time must never be read as some other, real moment: a download record dated 02-30 that a lenient parser rolls
over to 03-02, or 24:00 read as the next day, could land on "a moment ago" and vouch for data nobody downloaded.
Refused: a month outside 01–12, a day that month does not have (02-29 outside a leap year), an hour above 23, a minute
or second above 59, an offset outside −12:00 … +14:00 or written −00:00, the year 0000, anything that is not a string or
has other characters (a space, a trailing newline, full-width digits).

The same rule is web/js/util.js isoTime() and iso_time() in scripts/mirror/safetravel-sync.sh;
tests/fixtures/iso-times.json holds the cases all three must agree on.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

_ISO = re.compile(r"\A([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,9}))?)?"
                  r"(?:Z|([+-])([0-9]{2}):([0-9]{2}))\Z")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def parse(v) -> datetime | None:
    """Aware datetime of a real time in the format above, else None."""
    m = _ISO.match(v) if isinstance(v, str) else None
    if not m:
        return None
    y, mo, d, h, mi = (int(m.group(i)) for i in range(1, 6))
    s = int(m.group(6) or 0)
    off = 0
    if m.group(8):
        oh, om = int(m.group(9)), int(m.group(10))
        off = (-1 if m.group(8) == "-" else 1) * (oh * 60 + om)
        if om > 59 or off > 14 * 60 or off < -12 * 60 or (off == 0 and m.group(8) == "-"):
            return None
    if h > 23 or mi > 59 or s > 59:
        return None
    try:
        return datetime(y, mo, d, h, mi, s, int((m.group(7) or "")[:6].ljust(6, "0")), timezone(timedelta(minutes=off)))
    except ValueError:  # the year 0000, month 00 or 13, a day the month does not have
        return None


def ms(v) -> int | None:
    """Milliseconds since the epoch (fraction cut to ms, as util.js isoTime), else None."""
    t = parse(v)
    return None if t is None else (t.replace(microsecond=t.microsecond // 1000 * 1000) - _EPOCH) // timedelta(milliseconds=1)


def valid(v) -> bool:
    return parse(v) is not None
