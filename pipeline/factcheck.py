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


# ---- units: a number that survives with another unit ("21天" → "21 weeks", "5成" → "5") is still wrong (#53)
_UNITS = [
    # name, Chinese unit right after the number, English that must follow the number (within a few words)
    ("days", r"(?:天|日(?=內|以內|以上|期間))", r"days?|-day|nights?"),
    ("weeks", r"(?:週|周|星期)(?!年)", r"weeks?|-week|wk"),
    ("months", r"個月", r"months?|-month|mo\b"),
    ("years (duration or age)", r"(?:年(?:內|間|來|以上|以下|後|前)|歲)", r"years?|-year|yrs?|-yr|aged|age|-old"),
    ("hours", r"小時", r"hours?|-hour|hrs?|h\b"),
    ("minutes", r"分鐘", r"minutes?|-minute|mins?"),
    ("percent", r"%", r"%|per ?cent"),
    ("per thousand / per 100,000", r"(?:‰)", r"‰|per (?:1,?000|thousand)"),
    ("times / -fold", r"倍", r"times|-?fold|x\b|×|twice|double|triple|quadruple"),
    ("doses", r"劑", r"doses?|-dose|shots?|injections?"),
    ("kilometres", r"(?:公里|km)", r"km|kilomet"),
    ("metres", r"(?:公尺|米)(?![\u4e00-\u9fff]{0,0}酒)", r"m\b|metres?|meters?"),
    ("kilograms", r"(?:公斤|kg)", r"kg|kilogram"),
    ("milligrams", r"(?:毫克|mg)", r"mg|milligram"),
    ("millilitres", r"(?:毫升|ml|mL)", r"ml|millilit"),
]
_NUM = r"(?<![\d.])(\d+(?:\.\d+)?)"


def _num_alts(n: str) -> str:
    """Regex for a number as digits or (up to 20) as a word / ordinal; 1 also as "a" / "an" / "single"."""
    alts = [rf"(?<![\d.]){re.escape(n)}(?!\d|\.\d)"]
    if re.fullmatch(r"\d+", n) and int(n) <= 20:
        alts.append(rf"\b(?:{_WORDS[int(n)]}|{_ORD[int(n)]})\b")
        if int(n) == 1:  # 前1週 / 近1個月 → the previous week, the past month
            alts.append(r"\b(?:a|an|one|single|per|the|this|that|past|last|previous|next|each|every)\b")
        if int(n) == 2:
            alts.append(r"\b(?:twice|double|fortnight)\b")
    return "|".join(alts)


def unit_notes(zh, en) -> list[str]:
    """Durations, ages, ratios and measures of the Chinese (number + unit: 14天, 4週, 6個月, 5歲, 48.3%, 3倍, 2劑, 5公里,
    500毫克) that the English does not give with the same unit: the number (as digits or a word) must be followed
    within a few words by the unit, or for ages preceded by "aged" / "age". A range (4至6週 → 4 to 6 weeks) is fine;
    a number missing altogether is number_notes' job, and the 日 of a date (3月5日) or a week number (第42週) is not a
    duration."""
    z, e = _zh_numbers(str(zh or "")), _en_numbers(str(en or ""))
    out = []
    for name, zu, eu in _UNITS:
        for m in re.finditer(r"(?<![月第\d.])" + _NUM + r"\s*(?:[-~～至到]\s*\d+(?:\.\d+)?\s*)?" + zu, z):
            n = m.group(1)
            if re.search(r"第\d+\s*[-~～至到]\s*$", z[:m.start()]):
                continue  # 第2-5週: week numbers
            if name.startswith("years") and len(n) == 4:
                continue  # 自2022年來: a calendar year
            num = _num_alts(n)
            if not re.search(num, e, re.I):
                continue
            if name.startswith("times") and re.search(eu, e, re.I):
                continue  # 增加2倍 is read as "doubled" or "tripled": only a missing "times" wording is listed
            after = rf"(?:{num})[^.;:\d]{{0,3}}?(?:\s*(?:-|–|to|and|or)\s*\d+(?:\.\d+)?)?[\s-]*(?:[a-z]+[\s-]+){{0,2}}?(?:{eu})"
            ok = re.search(after, e, re.I) or re.search(rf"\b(?:{eu})\s*(?:no\.?\s*)?(?:(?:\d+|and|or|to)[\s,–-]*)*?(?:{num})", e, re.I)  # week 28
            if not ok and name.startswith("years"):
                ok = re.search(rf"\b(?:aged?|ages|age group|older than|under|over)\b[^.;]{{0,30}}?(?:{num})"
                               rf"(?!\s*-?(?:months?|weeks?|days?|hours?)\b)|(?:{num})(?!\s*-?(?:months?|weeks?|days?|hours?)\b)"
                               rf"[^.;]{{0,30}}?\b(?:age|ages|aged|years?|olds?|group|over|older|adults?|children)\b", e, re.I)
            if not ok:
                note = f"{n} {name} in the Chinese, not with that unit in the English"
                if note not in out:
                    out.append(note)
    return out


# ---- contact details must survive verbatim: web addresses, e-mail, phone and hotline numbers (#53)
_URL = re.compile(r"(?:https?://|www\.)[A-Za-z0-9][A-Za-z0-9.-]*(?:/[A-Za-z0-9_./?=&%#+~-]*)?", re.I)
_MAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
_PHONE = re.compile(r"\+\d{1,3}[\s-]?(?:\(\d{1,4}\)[\s-]?)?\d{1,4}[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)"
                    r"|(?<![\d/.-])0\d{1,3}[\s-]\d{3,4}[\s-]?\d{3,4}(?![\d/])|(?<!\d)0800[\s-]?\d{3}[\s-]?\d{3}(?!\d)"
                    r"|(?<=撥打|致電|專線|熱線|電話)\s*[:：]?\s*\d{3,5}(?!\d)|(?<![\d/.-])\d{3,5}(?=\s*(?:專線|熱線|免付費))")


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s)


def contact_notes(zh, en) -> list[str]:
    """Web addresses, e-mail addresses and phone / hotline numbers of the Chinese that do not reappear verbatim in
    the English (phone numbers compared digit for digit, so 0800-001-922 may be written 0800 001 922)."""
    zh, en = str(zh or ""), str(en or "")
    out = []
    low = en.lower()
    for u in dict.fromkeys(x.rstrip(".,/") for x in _URL.findall(zh)):
        if u.lower().split("://")[-1] not in low:
            out.append(f"web address {u} not in the English")
    for m in dict.fromkeys(_MAIL.findall(zh)):
        if m.lower() not in low:
            out.append(f"e-mail {m} not in the English")
    en_digits = {_digits(x) for x in _PHONE.findall(en)} | set(re.findall(r"\d{3,}", en))
    for ph in dict.fromkeys(x.strip() for x in _PHONE.findall(zh)):
        d = _digits(ph)
        if len(d) < 3:
            continue
        if d not in en_digits and d not in _digits(en):
            out.append(f"phone / hotline number {ph} not in the English")
    return out


# ---- obligation and prohibition: 必須 / 應 / 須 ↔ must / should / required, 不得 / 禁止 / 勿 ↔ must not / prohibited
_MUST_NOT_ZH = r"禁止|不得|嚴禁|切勿|請勿|勿(?!論)|不可(?!能|或缺)|不能|不准|不宜|避免|暫停|停止|只能|僅能|僅限"
_MUST_NOT_EN = (r"\b(?:prohibit\w*|ban(?:s|ned|ning)?|forbid\w*|bar(?:s|red)?|must not|mustn't|may not|cannot|can't|"
                r"should not|shouldn't|not (?:be )?(?:allowed|permitted)|do not|don't|never|avoid\w*|refrain\w*|"
                r"not to|no (?:\w+ )?(?:entry|travel|visits?)|suspen\w*|halt\w*|stop\w*|restrict\w*|against|prevent\w*|curb\w*|"
                r"contain\w*|limit\w*|reduc\w*|protect\w*|minimi[sz]\w*|clos\w*|cancel\w*)\b")
# what the Chinese must say for the English to state a strict obligation ("must", "mandatory"); 建議 / 呼籲 (advise,
# urge) are not enough
_MUST_ZH = r"必須|務必|一律|強制|規定|須(?!知)|(?<![反因供適相效對感回答響順呼理])應(?![變用該是對為付])|需(?!求)|要求|得(?=以|於)"
_MUST_EN = (r"\b(?:must|should|shall|required?|requir\w*|need\w*|have to|has to|mandatory|obligat\w*|compulsor\w*|"
            r"ensur\w*|necessar\w*|advis\w*|recommend\w*|urg\w*|ask\w*|call\w* (?:on|for)|encourag\w*|remind\w*|"
            r"expected to|please|instruct\w*|order\w*|remain\w*|stay\w*|continu\w*|keep|vigilan\w*|alert|caution\w*|"
            r"careful\w*|attention|watch\w*|take care|beware|monitor\w*|seek|get|take)\b")
_MUST_ZH_CORE = r"必須|務必|一律|強制|須(?!知)|(?<![反因供適相效對感回答響順呼理])應(?![變用該是對為付]|注意事項)"
# an instruction written as an imperative ("Cook poultry thoroughly", "If ..., see a doctor") carries the obligation
_IMPERATIVE = (r"(?:^|[.;:!?]\s*|,\s*|\bthen\s+|\band\s+)(?:wash|cook|see|seek|apply|use|get|take|avoid|wear|keep|drink|eat|"
               r"check|bring|carry|consult|tell|report|follow|make|stay|go|visit|contact|call|ask|do|have|be|cover|clean|"
               r"boil|peel|wait|spray|store|prepare|isolate|rest|return|remember|plan|choose|protect|obtain|receive|"
               r"book|read|leave|inform|notify|register|confirm|pay|allow|dispose|discard|replace|reapply|change|"
               r"sleep|put|install|close|cut|throw|start|finish|complete|bathe|shower|limit|reduce|refrain)\b")
_MUST_NOT_EN_STRICT = r"\b(?:prohibited|banned|forbidden|must not|mustn't|not (?:be )?(?:allowed|permitted))\b"
_MUST_EN_STRICT = r"\b(?:must|mandatory|compulsory|required to|obligatory|shall)\b"


def obligation_notes(zh, en) -> list[str]:
    """Obligation (必須, 應, 須, 務必, 強制, 規定) and prohibition (禁止, 不得, 嚴禁, 勿, 不可, 避免) wording of the Chinese
    that the English drops, and a strict "must" / "prohibited" the English adds that the Chinese does not say."""
    zh, en = str(zh or ""), str(en or "")
    f = lambda pat, s: bool(re.search(pat, s, re.I))
    out = []
    if f(_MUST_NOT_ZH, zh) and not f(_MUST_NOT_EN, en):
        out.append("prohibition (禁止/不得/勿/避免) in the Chinese, not in the English")
    elif f(_MUST_NOT_EN_STRICT, en) and not f(_MUST_NOT_ZH + r"|[無未非不禁]", zh):
        out.append("prohibition (must not / prohibited) in the English, not in the Chinese")
    if f(_MUST_ZH_CORE, zh) and not f(_MUST_EN + "|" + _MUST_NOT_EN + "|" + _IMPERATIVE, en):
        out.append("obligation (必須/應/須) in the Chinese, not in the English")
    elif f(_MUST_EN_STRICT, en) and not f(_MUST_ZH + "|" + _MUST_NOT_ZH, zh):
        out.append("obligation (must / mandatory) in the English, not in the Chinese")
    return out


# ---- area / number attribution: a count moved from one place to another with every number intact (#53)
_PLACE_ALIASES = {
    "United States": r"United States|U\.?S\.?A?\b|America", "United Kingdom": r"United Kingdom|U\.?K\.?\b|Britain|England",
    "China": r"China|Chinese mainland|mainland", "Democratic Republic of the Congo": r"Democratic Republic of (?:the )?Congo|DRC|DR Congo",
    "South Korea": r"Korea", "Republic of Korea": r"Korea", "Russia": r"Russia", "Russian Federation": r"Russia",
    "Viet Nam": r"Vi[eệ]t ?Nam", "Vietnam": r"Vi[eệ]t ?Nam", "Lao PDR": r"Lao", "Laos": r"Lao",
    "Hong Kong": r"Hong Kong|HK", "Macao": r"Maca[ou]", "Macau": r"Maca[ou]", "Taiwan": r"Taiwan",
    "United Arab Emirates": r"United Arab Emirates|UAE", "Côte d'Ivoire": r"C[ôo]te d.Ivoire|Ivory Coast",
    "Türkiye": r"T[üu]rk(?:iye|ey)", "Turkey": r"T[üu]rk(?:iye|ey)", "Czechia": r"Czech",
}
_places_cache: dict = {}


def _places() -> list[tuple[str, str]]:
    """[(Chinese name, English regex)], longest Chinese name first: countries.json, data/manual/country_names.json,
    CDC's sub-national area names and a few short forms CDC uses."""
    if "v" in _places_cache:
        return _places_cache["v"]
    import json
    from pathlib import Path
    from . import common as C
    pairs: dict[str, str] = {}
    try:
        geo = json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        geo = {}
    man = C.load_json(C.manual_dir() / "country_names.json", {}) or {}
    for src in (geo, man):
        for k, v in src.items():
            if not k.startswith("_") and isinstance(v, dict) and v.get("zh") and v.get("en"):
                pairs[C.nfkc(v["zh"])] = v["en"]
    areas = C.load_json(Path(__file__).with_name("area_names_en.json"), {}) or {}
    for k, v in areas.items():
        if isinstance(v, str):
            pairs[C.nfkc(k)] = v
            if k[-1] in "省市州縣" and len(k) > 2:
                pairs.setdefault(C.nfkc(k[:-1]), v)
    pairs.update({"美國": "United States", "中國": "China", "中國大陸": "China", "英國": "United Kingdom", "南韓": "South Korea",
                  "韓國": "South Korea", "香港": "Hong Kong", "澳門": "Macao", "剛果民主共和國": "Democratic Republic of the Congo"})
    out = []
    for zh, en in pairs.items():
        if len(zh) < 2:
            continue
        rx = _PLACE_ALIASES.get(en) or re.escape(en)
        word = en.split(",")[0].split("(")[0].strip()
        if word != en and len(word) >= 4:
            rx += "|" + re.escape(word)
        out.append((zh, rx))
    out.sort(key=lambda p: -len(p[0]))
    _places_cache["v"] = out
    return out


def _zh_places(text: str) -> list[tuple[int, int, str, str]]:
    """Non-overlapping place mentions [(start, end, zh, en regex)] in `text`, longest names first."""
    taken = [False] * len(text)
    out = []
    for zh, rx in _places():
        for m in re.finditer(re.escape(zh), text):
            if any(taken[m.start():m.end()]):
                continue
            for i in range(m.start(), m.end()):
                taken[i] = True
            out.append((m.start(), m.end(), zh, rx))
    return sorted(out)


def attribution_notes(zh, en) -> list[str]:
    """A count tied to one place in the Chinese (the nearest place before it in the same clause: 義大利(29例)) that the
    English puts beside another place of the same text and not beside its own (Italy (61), Bulgaria (29)). Only
    numbers that occur once in each text and are not years are compared, so a paraphrase passes."""
    z, e = _zh_numbers(str(zh or "")), _en_numbers(str(en or ""))
    pl = _zh_places(z)
    if len({p[2] for p in pl}) < 2:
        return []
    zn = re.findall(_NUM, z)
    out = []
    for clause_m in re.finditer(r"[^。；;，,]+", z):
        clause, base = clause_m.group(0), clause_m.start()
        cpl = [p for p in pl if base <= p[0] < base + len(clause)]
        if not cpl:
            continue
        for m in re.finditer(_NUM, clause):
            n = m.group(1)
            if zn.count(n) != 1 or re.fullmatch(r"(?:19|20)\d{2}", n) or float(n) < 10:
                continue
            pos = base + m.start()
            before = [p for p in cpl if p[1] <= pos]
            if not before:
                continue
            own = before[-1]
            # only a count written right after its place (義大利(29例), 雪蘭莪州15422例), not one shared by a list
            gap = z[own[1]:pos]
            if not re.fullmatch(r"\s*[(（]?\s*[\u4e00-\u9fff]{0,6}?\s*", gap) or re.search(r"各|共|合計|總計|分別|等", gap) \
                    or re.match(r"\s*[、/及和與]", gap if gap else z[own[1]:]) or re.match(r"[省州市縣邦區]", gap) \
                    or (re.search(r"[、/及和與]\s*$", z[:own[0]]) and not re.match(r"\s*[(（]", gap)):
                continue  # a list sharing one count (德國、丹麥及荷蘭…30%), a sub-area (英屬哥倫比亞省13歲)
            segs = [s for s in re.split(r"[.;]\s|,\s|;|\s(?:and|while|whereas|but)\s", e)
                    if re.search(rf"(?<![\d.]){re.escape(n)}(?!\d|\.\d)", s)]
            if len(segs) != 1:
                continue
            seg = segs[0]
            if re.search(own[3], seg, re.I):
                continue
            others = [p[2] for p in pl if p[2] != own[2] and re.search(p[3], seg, re.I) and not re.search(p[3], own[3])]
            if others:
                out.append(f"{n} is about {own[2]} in the Chinese, about {others[0]} in the English")
    return out


def risk_notes(zh, en) -> list[str]:
    """Everything that blocks a translation: numbers and months (number_notes), polarity (polarity_notes), units /
    durations / ratios (unit_notes), contact details (contact_notes), obligation and prohibition (obligation_notes)
    and area / number attribution (attribution_notes)."""
    zh, en = str(zh or ""), str(en or "")
    return (number_notes(zh, en) + polarity_notes(zh, en) + unit_notes(zh, en) + contact_notes(zh, en)
            + obligation_notes(zh, en) + attribution_notes(zh, en))


def summary_notes(zh, summary, lang: str) -> list[str]:
    """A summary may leave facts out, but must not reverse them: reversals only (lang "en" or "zh")."""
    return _flips(str(zh or ""), str(summary or ""), lang == "zh")


def digest_checks(headline, description, t: dict | None) -> list[tuple[str, list[str]]]:
    """[(field, notes)] for a stored or proposed translation `t` of a CDC epidemic digest: headline_en and
    description_en get every rule (risk_notes), the summaries reversals only (a summary may leave facts out).
    Used by the importer, the Gemini job and the exporter, so all three judge the same way."""
    if not t:
        return []
    head, desc = str(headline or ""), str(description or "")
    src = f"{head} {desc}"
    out = []
    for field, notes in (("headline_en", risk_notes(head, t.get("headline_en"))),
                         ("description_en", risk_notes(desc or head, t.get("description_en") or t.get("headline_en"))),
                         ("summary_en", summary_notes(src, t.get("summary_en"), "en")),
                         ("summary_zh", summary_notes(src, t.get("summary_zh"), "zh"))):
        if notes:
            out.append((field, notes))
    return out
