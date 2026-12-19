"""High-risk fact checks for machine translations (#53): numbers, months and polarity of the Chinese source that
must survive in the English. Used by import_translations.py (routine imports) and gemini.py (pipeline translations);
an item with a note is not published until the English is fixed or a person accepts it (import_translations.py
--accept)."""
from __future__ import annotations

import re

# ---- numbers and months of the Chinese that should reappear in the English (epidemic digests, travel warnings)
_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
          "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
_ORD = ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
        "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth",
        "nineteenth", "twentieth"]
_WORD_EXTRA = {1: "a|an|single|once|the|another|last", 2: "twice|double|both|pair", 3: "triple", 10: "decade",
               12: "dozen", 50: "half", 100: "hundred|century"}
_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"]
_THOUS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_LEAD0 = re.compile(r"(?<![\d.])0+(?=\d)")
_UNIT = {"萬": 10000, "千": 1000, "百": 100}


def _years(s: str) -> str:
    """2021-24 → 2021-2024 (both languages, so a shortened year range compares equal)."""
    return re.sub(r"(?<!\d)((?:19|20)(\d{2}))\s*([-–~～至到])\s*(\d{2})(?!\d)",
                  lambda m: f"{m.group(1)}{m.group(3)}{m.group(1)[:2]}{m.group(4)}", s)


def _zh_numbers(zh: str) -> str:
    """CDC digest Chinese → plain digits: 2,746 → 2746, 8萬4,369 → 84369, 1.6萬 → 16000, 18萬1千 → 181000,
    1千萬 → 10000000, 5成 → 50%, 2至3成 → 20%至30%, 9/28 → 9月28日, 2025/3/1 → 2025年3月1日, 5-7月 → 5月-7月,
    去(2025)年 → 去年 ("last year"), 114年 → 2025年 (ROC year), 2021-24年 → 2021-2024年; clade numbers such as
    2.3.4.4b are left out; 億 amounts are left out (the English says "billion")."""
    zh = _LEAD0.sub("", _THOUS.sub("", zh))
    zh = re.sub(r"(?<![\d.])\d+(?:\.\d+){2,}[a-z]?", "", zh)
    zh = re.sub(r"([今去前])\s*\(\s*(?:\d{4}|1[01]\d)\s*\)\s*年", r"\1年", zh)
    zh = re.sub(r"(?<=\d)\s+(?=[\u4e00-\u9fff%])|(?<=[\u4e00-\u9fff])\s+(?=\d)", "", zh)
    zh = re.sub(r"(?<=\d)\s+(?=[萬億千百\d])|(?<=[萬億])\s+(?=\d)", "", zh)
    zh = re.sub(r"(?<![\d.])(1[01]\d)(?=年)", lambda m: str(int(m.group(1)) + 1911), zh)
    zh = _years(zh)
    zh = re.sub(r"\d+(?:\.\d+)?億", "", zh)
    zh = re.sub(r"(\d+)(?=\s*[-~～至到]\s*\d+成)", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+)成", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)千萬", lambda m: str(int(round(float(m.group(1)) * 10_000_000))), zh)
    zh = re.sub(r"(\d+)萬(\d)千", lambda m: str(int(m.group(1)) * 10000 + int(m.group(2)) * 1000), zh)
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


_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_ABBR = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10,
         "nov": 11, "dec": 12}


def _en_numbers(en: str) -> str:
    """English side: 2,746 → 2746, 1.2 million → 1200000, a million → 1000000, twenty-two → 22, 2021–24 → 2021–2024,
    Oct → October, 11/16 and 2026/11/16 → November 16."""
    en = _LEAD0.sub("", _THOUS.sub("", en))
    en = re.sub(r"\b(?:a|one)\s+(million|billion)\b", r"1 \1", en, flags=re.I)
    en = re.sub(r"(\d+(?:\.\d+)?)\s*(million|billion)",
                lambda m: str(int(round(float(m.group(1)) * (1e6 if m.group(2) == "million" else 1e9)))), en)
    en = re.sub(rf"\b({'|'.join(_TENS)})(?:[- ]({'|'.join(_WORDS[1:10])}))?\b",
                lambda m: str(20 + 10 * _TENS.index(m.group(1).lower()) + (_WORDS.index(m.group(2).lower()) if m.group(2) else 0)),
                en, flags=re.I)
    en = re.sub(r"\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?", lambda m: _MONTHS[_ABBR[m.group(1).lower()] - 1], en)
    en = _years(en)

    def md(m):
        mo, d = int(m.group(2)), int(m.group(3))
        return f"{m.group(1) or ''}{_MONTHS[mo - 1]} {d}" if 1 <= mo <= 12 and 1 <= d <= 31 else m.group(0)
    return re.sub(r"(?<![\d/.])(\d{4}/)?(\d{1,2})/(\d{1,2})(?![\d/])", md, en)


def number_notes(zh, en) -> list[str]:
    """Months and numbers of the Chinese that do not reappear in the English (travelmed.fact_notes after normalising
    CDC's Chinese number and date forms); a small number written as a word ("3例" → "three cases") is fine.
    Each note blocks the item (risk_notes) until the English is fixed or a person accepts it."""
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


# ---- polarity: a translation that turns 陰性 into "positive", drops a 無/未 or reverses a trend says the opposite of
# CDC with every number intact. Each rule names something specific on one side and asks for a broad match on the
# other, so a paraphrase passes and only a missing or reversed meaning is listed.
_POLARITY = [
    # name, Chinese marker, English that must then appear, English marker, Chinese that must then appear
    ("negative result (陰性)", r"陰性", r"\bnegative\b|\bnot\b[^.;]{0,20}\bpositive\b|\bnot detected\b",
     r"\bnegative\b", r"陰性|未檢出|無檢出|排除"),
    ("positive result (陽性)", r"陽性", r"positiv|detect|confirm|seroprevalence",
     r"\btest(?:ed|s|ing)? positive\b|\bpositive (?:for|results?|tests?)\b", r"陽性|檢出|確診|感染|檢測到"),
    ("no / not (無, 未)",
     r"(?:無(?!症狀)|未(?![來知明滿])|沒有|尚無|並無)(?:新增|再|出現|發現|傳出|有|報告|通報)*[^,，。;；、]{0,4}?"
     r"(?:病例|個案|確診|死亡|感染|傳播)|(?<![\d.])0例",
     r"\b(?:no|not|none|zero|without|nil|never|neither|nor|absence|free)\b|n't\b|\bun[a-z]+|\bruled out\b|"
     r"\bnegative\b|\bexclud",
     r"\b(?:no|zero)\s+(?:(?:new|further|more|additional|confirmed|local|locally acquired|reported|human|imported|"
     r"related|associated|other)\s+)*(?:cases?|deaths?|infections?|transmission)\b|"
     r"\bnot\s+(?:(?:been|yet|be|was|were)\s+)*(?:confirmed|detected|reported|found)\b|\bunconfirmed\b|\bruled out\b",
     r"[無未沒非零否毋勿不]|排除|陰性|0例"),
    ("lifted (解除)", r"解除|撤銷|撤除",
     r"\b(?:lift|remov|end|cancel|withdr|rescind|downgrad|revok|discontinu|terminat|clos|over\b|no longer|releas|"
     r"complet|discharg|finish|exit)",
     r"\b(?:lifted|rescinded|withdrawn|revoked)\b", r"解除|撤|取消|調降|降|結束|終止|停止|不再|移除|下架|回收|召回"),
]
_UP_ZH, _DOWN_ZH = r"增加|上升|升高|攀升|增長|激增|竄升|升溫|回升|增為|倍增", r"減少|下降|降低|減緩|趨緩|下滑|減為|回落|降為"
_UP_EN = r"\b(?:increas\w*|ris(?:e|es|ing|en)|rose|higher|grow\w*|grew|surg\w*|climb\w*|jump\w*|upward|spik\w*|up)\b"
_DOWN_EN = (r"\b(?:decreas\w*|declin\w*|fall\w*|fell|drop\w*|lower\w*|reduc\w*|fewer|subsid\w*|downward|"
            r"eas(?:e|ed|ing)|slow\w*|down)\b")


def _flips(zh: str, other: str, other_zh: bool) -> list[str]:
    """Reversals only (陰性 ↔ positive, 增加 ↔ decrease) between the Chinese and a text that may leave things out
    (a one-line summary): `other` is English, or Chinese when other_zh."""
    out = []
    if other_zh:
        neg, pos, up, down = r"陰性", r"陽性", _UP_ZH, _DOWN_ZH
    else:
        neg, pos, up, down = r"\bnegative\b", r"\bpositive\b", _UP_EN, _DOWN_EN
    f = lambda pat, s: bool(re.search(pat, s, re.I))
    if f("陰性", zh) and not f("陽性", zh) and f(pos, other) and not f(neg, other):
        out.append("陰性 (negative) in the Chinese, positive in the translation")
    if f("陽性", zh) and not f("陰性", zh) and f(neg, other) and not f(pos, other):
        out.append("陽性 (positive) in the Chinese, negative in the translation")
    zu, zd, ou, od = f(_UP_ZH, zh), f(_DOWN_ZH, zh), f(up, other), f(down, other)
    if zu and not zd and od and not ou:
        out.append("increase (增加/上升) in the Chinese, decrease in the translation")
    if zd and not zu and ou and not od:
        out.append("decrease (減少/下降) in the Chinese, increase in the translation")
    return out


def polarity_notes(zh, en) -> list[str]:
    """Negation and direction of the Chinese that the English drops or reverses: 陰性/陽性 ↔ negative/positive,
    無/未 (no cases, not confirmed) ↔ no/not/none, 解除 ↔ lifted, 增加/上升 ↔ increase and 減少/下降 ↔ decrease."""
    zh, en = str(zh or ""), str(en or "")
    out = []
    for name, zs, eb, es, zb in _POLARITY:
        if re.search(zs, zh) and not re.search(eb, en, re.I):
            out.append(f"{name} in the Chinese, not in the English")
        elif re.search(es, en, re.I) and not re.search(zb, zh):
            out.append(f"{name} in the English, not in the Chinese")
    return out + [n for n in _flips(zh, en, False) if n not in out]


def risk_notes(zh, en) -> list[str]:
    """Everything that blocks a translation: numbers and months (number_notes) plus polarity (polarity_notes)."""
    return number_notes(zh, en) + polarity_notes(zh, en)


def summary_notes(zh, summary, lang: str) -> list[str]:
    """A summary may leave facts out, but must not reverse them: reversals only (lang "en" or "zh")."""
    return _flips(str(zh or ""), str(summary or ""), lang == "zh")
