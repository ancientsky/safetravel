"""High-risk fact checks for machine translations (#53): numbers, months and polarity of the Chinese source that
must survive in the English. Used by import_translations.py (routine imports) and gemini.py (pipeline translations);
an item with a note is not published until the English is fixed or a person accepts it (import_translations.py
--accept)."""
from __future__ import annotations

import html
import re
import unicodedata

_RX: dict[tuple[str, int], re.Pattern] = {}


def _rx(pattern: str, flags: int = 0) -> re.Pattern:
    """Compiled pattern, cached here: the place and pair rules use more patterns than re's own cache holds."""
    k = (pattern, flags)
    if k not in _RX:
        _RX[k] = re.compile(pattern, flags)
    return _RX[k]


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
    return re.sub(r"(?<!\d)((?:19|20)(\d{2}))\s*([-–‒—~～至到])\s*(\d{2})(?!\d)(?!\s*(?:月|日|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b))",
                  lambda m: f"{m.group(1)}{m.group(3)}{m.group(1)[:2]}{m.group(4)}", s)


_CN_D = {"零": 0, "〇": 0, "一": 1, "二": 2, "兩": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_U = {"十": 10, "百": 100, "千": 1000}
_CN = "零〇一二兩三四五六七八九十百千萬億"
# what a Chinese numeral counts when it is a quantity (三十例, 兩千人, 五歲, 三個月, 十二月); 第 + numeral + these is an
# ordinal (第二級, 第三波)
_CN_COUNTER = r"例|人|名|位|國|個|天|日|週|周|星期|月|年|歲|倍|劑|小時|分鐘|成|家|件|株|隻|頭|次|波|級|批|座|所|處|%"
_CN_ORD = r"級|波|例|名|期|類|劑|季|週|周|天|次|起|位|個|批|階段|型"


# what may stand right before a one-character numeral that counts (累計三例, 另有一名, 新增兩例); any other Chinese
# character before it makes it part of a name (九州, 四川, 薩克其萬省)
_CN_LEAD = (r"(?:約|近|逾|達|超過|將近|累計|共|計|有|僅|已|新增|增加|減少|為|和|及|與|、|每|前|後|首|另|再|至|到|這|該|其中|"
            r"包括|含|報告|通報|發現|出現|確診|死亡|造成|導致|致|逾|超|餘|近|約|多|少|增|減|剩|僅|只|共計|合計|總計|分別|各)$")


def _cn_int(s: str) -> int | None:
    """一萬兩千三百 → 12300, 三十 → 30, 十二 → 12, 兩千 → 2000, 二〇二五 → 2025; None when it is not a number."""
    if all(ch in _CN_D for ch in s):
        return int("".join(str(_CN_D[ch]) for ch in s)) if len(s) > 1 or s in _CN_D else None
    total = section = num = 0
    for ch in s:
        if ch in _CN_D:
            num = _CN_D[ch]
        elif ch in _CN_U:
            section += (num or 1) * _CN_U[ch]
            num = 0
        elif ch == "萬":
            total += ((section + num) or 1) * 10_000
            section = num = 0
        elif ch == "億":
            total = ((total + section + num) or 1) * 100_000_000
            section = num = 0
    return total + section + num


def _cn_numerals(zh: str) -> str:
    """Chinese numerals that count something → digits (#53): 三十例 → 30例, 兩千人 → 2000人, 第二級 → 第2級, 五歲 → 5歲,
    十二月 → 12月, 1萬兩千 → 1萬2000. Left alone: idioms and names (百日咳, 一起 "together", 萬國), vague amounts
    (數十例 "dozens", 上百 "hundreds", 十分 "very"), fractions (四分之一)."""
    zh = re.sub(r"(?<=\d)\s+(?=[萬億千百])", "", zh)  # 10 萬名 → 10萬名 (a magnitude of the digits, not 萬 alone)
    keep = {}

    def hold(m):
        k = f"\uE000{len(keep)}\uE001"
        keep[k] = m.group(0)
        return k
    zh = re.sub(r"百日咳|萬國|一起(?!事件|案|病例)|一般|一同|一致|一旦|一律|一再|一切|一帶|數[十百千萬]+|幾[十百千萬]+|上[百千萬]|"
                r"成千上萬|千萬(?=[不別要])|十分|萬一|二次(?=傳播|傳染|感染|污染|汙染)|[一二三四五六七八九十]分之", hold, zh)

    def conv(m):
        n = _cn_int(m.group(2))
        return m.group(0) if n is None else f"{m.group(1) or ''}{n}"
    zh = re.sub(rf"(第)([{_CN}]+)(?=\s*(?:{_CN_ORD}))", conv, zh)
    zh = re.sub(rf"(?<![\d.第{_CN}])()([{_CN}]+)(?=\s*(?:{_CN_COUNTER}))",
                lambda m: m.group(0) if (re.fullmatch(r"[萬千百]", m.group(2)) and not re.search(r"(?:約|近|逾|達|超過|將近)$", zh[:m.start()]))
                or (len(m.group(2)) == 1 and re.search(r"[\u4e00-\u9fff]$", zh[:m.start()]) and not re.search(_CN_LEAD, zh[:m.start()])
                    and not re.match(r"\s*(?:成(?![人員長功立本果效年都])|級(?:應急|響應|警戒|疫情|緊急|公共))", zh[m.end():]))
                else conv(m), zh)  # 萬 / 九 inside a name (薩克其萬省, 九州) is not a number
    zh = re.sub(r"(?<=\d[萬億])()([零〇一二兩三四五六七八九十百千]+)", conv, zh)  # 1萬兩千例 → 1萬2000例 (then 12000)
    for k, v in keep.items():
        zh = zh.replace(k, v)
    return zh


def _zh_numbers(zh: str) -> str:
    """CDC digest Chinese → plain digits: 2,746 → 2746, 8萬4,369 → 84369, 1.6萬 → 16000, 18萬1千 → 181000,
    1千萬 → 10000000, 5成 → 50%, 2至3成 → 20%至30%, 9/28 → 9月28日, 2025/3/1 → 2025年3月1日, 5-7月 → 5月-7月,
    去(2025)年 → 去年 ("last year"), 114年 → 2025年 (ROC year), 2021-24年 → 2021-2024年; clade numbers such as
    2.3.4.4b are left out; 1.5億 → 150000000 (the English says "150 million"); Chinese numerals before a counter
    (三十例 → 30例, 兩千人 → 2000人, 第二級 → 第2級, 一萬兩千 → 12000) and full-width digits (NFKC) count as digits."""
    zh = re.sub(r"(?<=\d)\s+(?=,\d{3}(?!\d))", "", unicodedata.normalize("NFKC", zh))  # CDC's typo 101 ,214
    zh = _LEAD0.sub("", _THOUS.sub("", _cn_numerals(zh)))
    zh = re.sub(r"(?<![\d.])\d+(?:\.\d+){2,}[a-z]?", "", zh)
    zh = re.sub(r"([今去前])\s*\(\s*(?:\d{4}|1[01]\d)\s*\)\s*年", r"\1年", zh)
    zh = re.sub(r"(?<=\d)\s+(?=[\u4e00-\u9fff%])|(?<=[\u4e00-\u9fff])\s+(?=\d)", "", zh)
    # 10 萬 → 10萬; digits split by a space join (1 000), but not a code's digit and the next number (cVDPV2 1件,
    # H1N2 1C譜系: #53 round 5)
    zh = re.sub(r"(?<=\d)\s+(?=[萬億千百])|(?<=[萬億])\s+(?=\d)", "", zh)
    zh = re.sub(r"(?<![\dA-Za-z])(\d+)\s+(?=\d)", r"\1", zh)
    # a ROC year (114年 → 2025年), but not a span of years (近100年來, 逾100年, 100年間: #53 round 5)
    zh = re.sub(r"(?<![\d.])(?<![^趨接]近)(?<!^近)(?<!逾)(?<!約)(?<!超過)(?<!長達)(1[01]\d)(?=年)(?!年(?:來|間|內|以上|以下|之久|歷史))",
                lambda m: str(int(m.group(1)) + 1911), zh)
    # 前3月 / 近3月 "the previous / past three months" is a span, not March (今年前3月 "January to March" stays a month)
    zh = re.sub(r"(?<!年前)(?<!年近)(?<=[前近])(\d{1,2})\s*月(?![\d份]|\s*\d{1,2}\s*日)", r"\1個月", zh)
    zh = re.sub(r"(?<=過去)(\d{1,2})\s*月(?![\d份])", r"\1個月", zh)
    zh = re.sub(r"(?<![\d.])(\d+)\s*(歲|年|個|天|小時)半", lambda m: f"{m.group(1)}.5{m.group(2)}", zh)  # 4歲半 → 4.5歲
    zh = _years(zh)
    # 40餘萬 / 2.5餘萬 / 3千多 → 40萬餘 / 2.5萬餘 / 3千多: the magnitude belongs to the digits, 餘 / 多 is a qualifier
    zh = re.sub(r"(\d+(?:\.\d+)?)\s*([餘多])\s*([萬億千百](?!日咳))", r"\1\3\2", zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)百萬", lambda m: str(int(round(float(m.group(1)) * 1_000_000))), zh)  # 8百萬 → 8000000
    zh = re.sub(r"(\d+(?:\.\d+)?)億(?:(\d+(?:\.\d+)?)萬)?", lambda m: str(int(round(float(m.group(1)) * 1e8 + float(m.group(2) or 0) * 1e4))), zh)
    zh = re.sub(r"(\d+)(?=\s*[-~～至到]\s*\d+成)", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+)成", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)千萬", lambda m: str(int(round(float(m.group(1)) * 10_000_000))), zh)
    zh = re.sub(r"(\d+)千(\d)百", lambda m: str(int(m.group(1)) * 1000 + int(m.group(2)) * 100), zh)  # 5千8百 → 5800
    zh = re.sub(r"(\d+)萬(\d)千", lambda m: str(int(m.group(1)) * 10000 + int(m.group(2)) * 1000), zh)
    def shared(m):  # 2.4-2.8萬 / 4至8千 / 3.6及3.4萬: one magnitude for both numbers; not 137~3千 (137 to 3,000)
        a, b = float(m.group(1)), float(m.group(3))
        ok = a <= b if m.group(2) in "-~～至到" else b / 10 <= a <= b * 10
        return m.group(1) + m.group(4) if ok else m.group(1)
    zh = re.sub(r"(\d+(?:\.\d+)?)(?=\s*([-~～至到及和與、])\s*(\d+(?:\.\d+)?)([萬千百]))", shared, zh)

    def mag(m):
        return str(int(round(float(m.group(1)) * _UNIT[m.group(2)] + (int(m.group(3)) if m.group(3) else 0))))
    zh = re.sub(r"(\d+(?:\.\d+)?)([萬千百])(?!日咳)(\d{1,4}(?!\d))?", mag, zh)  # 9/27百日咳 is not 2700
    zh = re.sub(r"(?<=\d)\s*([-–‒—~～])\s*/(?=\d)", r"\1", zh)  # CDC's range 2025/3/28-/6/4
    zh = re.sub(r"(\d{4})/(\d{1,2})/(\d{1,2})", r"\1年\2月\3日", zh)
    zh = re.sub(r"(?<!\d)(\d{1,2})\s*[-~～至到]\s*(?=\d{1,2}月)", r"\1月-", zh)

    def md(m):
        mo, d = int(m.group(1)), int(m.group(2))
        before, after = zh[max(0, m.start() - 3):m.start()], zh[m.end():m.end() + 4]
        if re.search(r"(?:約|近|逾|僅|超過|占|佔)\s*$", before) or re.match(r"\s*(?:病例(?!數)|個案|患者|人口)", after):
            return m.group(0)  # 約1/3住院: a fraction, not January 3 (7/24為首位, 6/8的累計: dates)
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            return m.group(0)
        return (" " if re.search(r"[A-Za-z]$", before) else "") + f"{mo}月{d}日"  # WHO1/27: not a code like EV71
    return re.sub(r"(?<![\d/.])(\d{1,2})/(\d{1,2})(?![\d/])", md, zh)


_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_ABBR = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10,
         "nov": 11, "dec": 12}


def _en_numbers(en: str) -> str:
    """English side: 2,746 → 2746, 1.2 million → 1200000, a million → 1000000, twenty-two → 22, 2021–24 → 2021–2024,
    Oct → October, 11/16 and 2026/11/16 → November 16."""
    en = re.sub(r"(\d)\s*(?:½|1⁄2)", r"\1.5", en)  # 4½ (NFKC would make it 41⁄2)
    en = re.sub(rf"\b(\d+|{'|'.join(_WORDS[1:21])})[- ]and[- ]a[- ]half\b",
                lambda m: f"{m.group(1) if m.group(1).isdigit() else _WORDS.index(m.group(1).lower())}.5", en, flags=re.I)  # four-and-a-half
    en = _LEAD0.sub("", _THOUS.sub("", unicodedata.normalize("NFKC", en)))
    en = re.sub(r"\b(?:a|one)\s+(million|billion|thousand|hundred)\b", r"1 \1", en, flags=re.I)
    en = re.sub(r"(\d+(?:\.\d+)?)\s*(million|billion)",
                lambda m: str(int(round(float(m.group(1)) * (1e6 if m.group(2) == "million" else 1e9)))), en)
    en = re.sub(rf"\b({'|'.join(_TENS)})(?:[- ]({'|'.join(_WORDS[1:10])}))?\b",
                lambda m: str(20 + 10 * _TENS.index(m.group(1).lower()) + (_WORDS.index(m.group(2).lower()) if m.group(2) else 0)),
                en, flags=re.I)
    en = re.sub(r"\b(phase|grade|level|stage|type|category|class)\s+(IV|V?I{1,3}|V)\b",
                lambda m: f"{m.group(1)} {['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'].index(m.group(2)) + 1}", en, flags=re.I)  # Phase III
    en = re.sub(rf"\b({'|'.join(_WORDS[1:21])})(?=\s+(?:hundred|thousand|million|billion)\b)",
                lambda m: str(_WORDS.index(m.group(1).lower())), en, flags=re.I)
    en = re.sub(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(hundred|thousand)\b(?:\s+(?:and\s+)?(\d{1,3})(?![\d.]))?",
                lambda m: str(int(round(float(m.group(1)) * (100 if m.group(2).lower() == "hundred" else 1000))) + int(m.group(3) or 0)),
                en, flags=re.I)
    en = re.sub(r"\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?", lambda m: _MONTHS[_ABBR[m.group(1).lower()] - 1], en)
    en = _years(en)

    def md(m):
        mo, d = int(m.group(2)), int(m.group(3))
        if not 1 <= mo <= 12 and 1 <= d <= 12 and mo <= 31 and not m.group(1):
            mo, d = d, mo  # 19/12: day first
        return f"{m.group(1) or ''}{_MONTHS[mo - 1]} {d}" if 1 <= mo <= 12 and 1 <= d <= 31 else m.group(0)
    return re.sub(r"(?<![\d/.])(\d{4}/)?(\d{1,2})/(\d{1,2})(?![\d/])", md, en)


def number_notes(zh, en) -> list[str]:
    """Months and numbers of the Chinese that do not reappear in the English (travelmed.fact_notes after normalising
    CDC's Chinese number and date forms); a small number written as a word ("3例" → "three cases") is fine.
    Each note blocks the item (risk_notes) until the English is fixed or a person accepts it."""
    from pipeline.travelmed import fact_notes
    zh, en = str(zh or ""), str(en or "")
    # a rate's denominator (每10萬人 / 每百萬人口 → "per 100,000" / "per million") is not a count the English must repeat
    zh = re.sub(r"每\s*(?:[十百千萬]+|10+|1,000(?:,000)?|10,000|100,000|\d+萬)\s*(?:人口|人|名)?", "每", zh)
    for m in re.finditer(r"(\d+)\s*(?:歲|岁)半", zh):  # 1歲半 written as "18 months"
        mo = int(m.group(1)) * 12 + 6
        if re.search(rf"\b{mo}[- ]months?\b", en):
            zh = zh.replace(m.group(0), f"{mo}個月")
    low = en.lower()
    out = []
    for n in fact_notes(_zh_numbers(zh), _en_numbers(en)):
        m = re.fullmatch(r"number (\d+) not in the English", n)
        k = int(m.group(1)) if m else -1
        alt = "|".join(x for x in ((f"{_WORDS[k]}|{_ORD[k]}") if 0 <= k <= 20 else "", _WORD_EXTRA.get(k, "")) if x)
        if alt and re.search(rf"\b({alt})(?:-?fold)?\b", low):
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
     r"\bnegative\b|\bexclud|(?<![\d.,])0(?!\d|[.,]\d)",  # 東南亞區0例 → "South-East Asia Region 0"
     r"\b(?:no|zero)\s+(?:(?:new|further|more|additional|confirmed|local|locally acquired|reported|human|imported|"
     r"related|associated|other)\s+)*(?:cases?|deaths?|infections?|transmission)\b|"
     r"\bnot\s+(?:(?:been|yet|be|was|were)\s+)*(?:confirmed|detected|reported|found)\b|\bunconfirmed\b|\bruled out\b",
     r"[無未沒非零否毋勿不]|排除|陰性|0例"),
    # a negated event without a count (#53 round 5): 未出現症狀 → "developed symptoms", 尚未發現人傳人 → "has been
    # found"; and an English "did not / has not / never" where the Chinese has no negation at all
    ("not / never (未, 沒有)",
     r"(?:未曾|尚未|並未|從未|(?<![來知明滿])未|沒有)(?:再)?(?:出現|發現|出國|旅遊|旅行|接種|檢出|發生|傳出|觀察到|發病|證實|前往|接觸)",
     r"\b(?:no|not|none|zero|without|nil|never|neither|nor|absence|free|yet)\b|n't\b|\bun[a-z]+|\bruled out\b|"
     r"\bnegative\b|\bexclud|\bfailed to\b|\bwithheld\b",
     r"\b(?:did|does|do|has|have|had|was|were|is|are) not\b|\bnever\b|\b(?:didn|hasn|haven|hadn|wasn|weren|doesn|don|isn|aren)'t\b",
     r"[無未沒非否毋勿不免零]|排除|陰性|0例|待|調查中|釐清"),
    ("lifted (解除)", r"解除|撤銷|撤除",
     r"\b(?:lift|remov|end|cancel|withdr|rescind|downgrad|revok|discontinu|terminat|clos|over\b|no longer|releas|"
     r"complet|discharg|finish|exit)",
     r"\b(?:lifted|rescinded|withdrawn|revoked)\b", r"解除|撤|取消|調降|降|結束|終止|停止|不再|移除|下架|回收|召回"),
]
_UP_ZH, _DOWN_ZH = r"增加|上升|升高|攀升|增長|激增|竄升|升溫|回升|增為|倍增", r"減少|下降|降低|減緩|趨緩|下滑|減為|回落|降為"
_UP_EN = r"\b(?:increas\w*|ris(?:e|es|ing|en)|rose|higher|grow\w*|grew|surg\w*|climb\w*|jump\w*|upward|spik\w*|up)\b"
_DOWN_EN = (r"\b(?:decreas\w*|declin\w*|fall\w*|fell|drop\w*|lower\w*|reduc\w*|fewer|subsid\w*|downward|"
            r"eas(?:e|ed|ing)|slow\w*|down)\b")


# opposites without a number (#53 round 5). Each pair: Chinese names of A and B; Chinese and English for A and B that
# list a reversal (strict), and the broader wording that clears one ("_any": a text that says B in any way is not
# listed for saying A). Listed only when one text says A and not B and the other says B and not A, so a paraphrase or
# a mixed sentence passes. "inner" names the side whose phrases contain the other side's words ("not required" holds
# "required"): the other side is looked for after those phrases are taken out.
_NOT_OUT_ZH = r"(?:不|無法|未能|不能|尚未|未)(?:完全)?排除"
_NOT_OUT_EN = (r"\b(?:not|cannot|can't|unable to|could not|couldn't|has not|have not|yet to)\b[^.;]{0,25}?"
               r"(?:rul(?:ed|e|es|ing) out|exclud\w*)|\bnot (?:be(?:en)? )?(?:ruled out|excluded)\b")
_ANCHOR_EN = (r"(?:(?:their|your|the|his|her|its)\s+)?(?:arriv\w*|entr(?:y|ies)|enter\w*|return\w*|depart\w*|travel\w*|"
              r"trip|exposure|(?:symptom )?onset|boarding|leaving|vaccination)\b")
_TRIP_ZH = r"(?:入境|出發|抵達|返國|回國|登機|出國|旅遊|旅行|暴露|接觸|發病|前往|離境)(?:之)?"
_PAIRS = [
    dict(a="required (須)", b="not required (無須)", inner="b",
         za=r"必須|務必|須(?!知)|需要|需(?!求)|應(?![變用該是對為付])",
         zb=r"無須|無需|毋須|毋需|不須|不需要?|不必|不用|免除|豁免|免隔離|免檢疫|免檢測",
         zb_any=r"無須|無需|毋須|毋需|不須|不需要?|不必|不用|免除|豁免|免隔離|免檢疫|免檢測|取消|放寬|停止|解除",
         ea=r"\b(?:must|required?|requires|has to|have to|mandatory|compulsory|obligatory)\b",
         ea_any=r"\b(?:must|required?|requires|need\w*|has to|have to|mandatory|compulsory|obligatory|should)\b",
         eb=r"\b(?:(?:do|does|did|will|would) not|don't|doesn't|didn't|won't|no longer)\s+(?:need\w*|ha(?:ve|s) to|requir\w*)\b|"
            r"\b(?:not|no longer) (?:be )?(?:required|necessary|mandatory|compulsory|needed)\b|\bno need\b|\bneed not\b|"
            r"\bneedn't\b|\bexempt\w*|\bwaive\w*|\bwithout (?:the )?need\b|\bno (?:\w+ )?(?:is |are )?required\b"),
    dict(a="allowed (允許)", b="prohibited (禁止)", inner="b",
         za=r"允許|准許|開放(?!性)|可(?:自由)?(?:入境|進入|前往|攜帶)|得以|免簽",
         zb=r"禁止|不得|不准|嚴禁|不允許|不開放|暫停(?:入境|開放)|拒絕入境|不可(?:入境|進入|攜帶)",
         zb_any=r"禁|不得|不准|不允許|不開放|暫停|拒絕|不可|無法|駁回|移除|限制|管制|不予",
         ea=r"\b(?:allow\w*|permit\w*|may (?:enter|bring|travel|visit)|can (?:enter|bring|travel|visit)|open(?:s|ed)? to|visa-free)\b",
         eb=r"\b(?:prohibit\w*|ban(?:s|ned|ning)?|forbid\w*|forbade|not (?:be )?(?:allowed|permitted)|barred|refus\w* entry|"
            r"denied entry)\b",
         eb_any=r"\b(?:prohibit\w*|ban(?:s|ned|ning)?|forbid\w*|forbade|not (?:be )?(?:allowed|permitted)|barred|refus\w*|"
                r"denied|may not|must not|cannot|can't|suspend\w*|restrict\w*|reject\w*|remov\w*|halt\w*|clos\w*)\b"),
    dict(a="ruled out (排除)", b="confirmed (確診)", inner="a",
         za=r"(?<![不法能未全])排除(?!名單|在外|於外)|未(?:經)?(?:確診|證實)|未確認感染|(?:無|尚無|沒有|並無)確診|非確診|陰性",
         zb=r"(?<![未非經無])(?:確診|證實)|確定(?:病例|個案|感染)|確認感染|陽性",
         ea=r"\brul(?:ed|es|ing) out\b|\bexclud\w*|\bnot (?:been |yet )*confirmed\b|\bunconfirmed\b|\bnegative\b|"
            r"\bno confirmed\b",
         eb=r"\bconfirm\w*|\bpositive\b", e_not=_NOT_OUT_EN),  # "not ruled out" is the next pair's
    dict(a="not ruled out (不排除)", b="ruled out", inner="a",
         za=_NOT_OUT_ZH, zb=r"(?<![不法能未全])排除(?!名單|在外|於外)",
         ea=_NOT_OUT_EN, ea_any=_NOT_OUT_EN + r"|\bpossib\w*|\bmay\b|\bmight\b|\bcould\b",
         eb=r"\brul(?:ed|e|es|ing) out\b|\bexclud\w*"),
    dict(a="still (仍)", b="no longer (不再/已無)", inner="",
         za=r"仍|依然|依舊|尚有|還有", zb=r"不再|已無|已不",
         zb_any=r"不再|已無|已不|取消|放寬|不強制|解除|停止|結束|終止",
         ea=r"\bstill\b|\bremains?\b|\bpersist\w*", eb=r"\bno longer\b|\bnot any ?more\b|\bceased?\b"),
    dict(a="higher (高於)", b="lower (低於)", inner="",
         za=r"高於", zb=r"低於",
         za_any=r"高於|多於|大於|超過|超出|增|上升|升高", zb_any=r"低於|少於|小於|不及|不到|減|下降|降低",
         ea=r"\bhigher than\b|\babove\b", eb=r"\blower than\b|\bbelow\b",
         ea_any=r"\bhigher\b|\babove\b|\bexceed\w*|\bgreater\b|\bmore\b|\bover\b|\bup\b|\bincreas\w*|\bris(?:e|es|ing|en)\b|\brose\b",
         eb_any=r"\blower\b|\bbelow\b|\bless\b|\bfewer\b|\bunder\b|\bdown\b|\bdecreas\w*|\bdeclin\w*|\bsmaller\b|\bdrop\w*|\bfell\b"),
    dict(a="before (…前)", b="after (…後)", inner="",
         za=_TRIP_ZH + r"前", zb=_TRIP_ZH + r"後",
         ea=r"\b(?:before|prior to|ahead of)\s+" + _ANCHOR_EN + r"|\bpre-(?:travel|departure|exposure)\b|\bin advance\b",
         eb=r"\b(?:after|following|upon|on)\s+" + _ANCHOR_EN + r"|\bpost-(?:travel|exposure|arrival)\b|"
            r"\bwithin \d+ \w+ of (?:arrival|entry|return)\b"),
]
# a time limit (#53 round 5): 至12月31日為止 "until" read as "from", 自12月1日起 "from" read as "until" (截至 / 至…截止
# "as of" is neither); the Chinese "from" side is read broadly (自 / 從 / 起) when it decides that nothing is wrong
_UNTIL_ZH = r"(?<!截)至[^。；;，,]{0,20}?為止|有效期(?:限)?至|效期至|到期|屆滿"
_FROM_ZH = r"(?:自|從)[^。；;，,]{0,15}?起|起(?:實施|生效|適用|執行|開始|恢復|調整)"
_FROM_ZH_ANY = r"自|從|起"
_UNTIL_EN = r"\b(?:until|till|expir\w*|up to and including)\b"
_FROM_EN = r"\b(?:from|since|starting|beginning|effective|with effect)\b"


def _pair_flips(zh: str, other: str, other_zh: bool) -> list[str]:
    def has(pat, s, minus=None):
        return bool(_rx(pat, re.I).search(_rx(minus, re.I).sub(" ", s) if minus else s))
    out = []
    text = other
    for p in _PAIRS:
        other = text
        za, zb = p["za"], p["zb"]
        za_any, zb_any = p.get("za_any", za), p.get("zb_any", zb)
        if other_zh:
            oa, ob, oa_any, ob_any = za, zb, za_any, zb_any
        else:
            oa, ob = p["ea"], p["eb"]
            oa_any, ob_any = p.get("ea_any", oa), p.get("eb_any", ob)
            if p.get("e_not"):
                other = _rx(p["e_not"], re.I).sub(" ", other)
        mz_a, mz_b = (zb_any if p["inner"] == "b" else None), (za_any if p["inner"] == "a" else None)
        mo_a, mo_b = (ob_any if p["inner"] == "b" else None), (oa_any if p["inner"] == "a" else None)
        if has(za, zh, mz_a) and not has(zb_any, zh, mz_b) and has(ob, other, mo_b) and not has(oa_any, other, mo_a):
            out.append(f"{p['a']} in the Chinese, {p['b']} in the translation")
        elif has(zb, zh, mz_b) and not has(za_any, zh, mz_a) and has(oa, other, mo_a) and not has(ob_any, other, mo_b):
            out.append(f"{p['b']} in the Chinese, {p['a']} in the translation")
    other = text
    f = lambda pat, s: bool(_rx(pat, re.I).search(s))
    if other_zh:
        ou, of_, of_any = f(_UNTIL_ZH, other), f(_FROM_ZH, other), f(_FROM_ZH_ANY, other)
    else:
        ou, of_ = f(_UNTIL_EN, other), f(_FROM_EN, other)
        of_any = of_
    if f(_UNTIL_ZH, zh) and not f(_FROM_ZH_ANY, zh) and of_ and not ou:
        out.append("until (至…為止) in the Chinese, from in the translation")
    elif f(_FROM_ZH, zh) and not f(_UNTIL_ZH, zh) and ou and not of_any:
        out.append("from (自…起) in the Chinese, until in the translation")
    return out


_PURPOSE_ZH = (r"(?:以|藉以|以期|用以|旨在|為了|以便|有助於?|可以|可(?!能)|(?<!可)能夠|(?<!可)能|協助|致力於?|盡量|儘量|將可|藉此)"
               r"(?:有效|大幅|進一步|持續)?(?:" + _UP_ZH + "|" + _DOWN_ZH + ")")


def _flips(zh: str, other: str, other_zh: bool) -> list[str]:
    """Reversals only (陰性 ↔ positive, 增加 ↔ decrease) between the Chinese and a text that may leave things out
    (a one-line summary): `other` is English, or Chinese when other_zh."""
    out = []
    if other_zh:
        neg, pos, up, down = r"陰性", r"陽性", _UP_ZH, _DOWN_ZH
    else:
        neg, pos, up, down = r"\bnegative\b", r"\bpositive\b", _UP_EN, _DOWN_EN
    f = lambda pat, s: bool(_rx(pat, re.I).search(s))
    if f("陰性", zh) and not f("陽性", zh) and f(pos, other) and not f(neg, other):
        out.append("陰性 (negative) in the Chinese, positive in the translation")
    if f("陽性", zh) and not f("陰性", zh) and f(neg, other) and not f(pos, other):
        out.append("陽性 (positive) in the Chinese, negative in the translation")
    # a purpose or an ability is not a reported trend: 以減少蜱蟲數量 "to reduce ticks", 疫苗可降低重症 "vaccines can
    # lower severe illness" (#53 round 5); 病例數減少 / 轉為下降 still count
    zt = re.sub(_PURPOSE_ZH, " ", zh)
    ot = re.sub(_PURPOSE_ZH, " ", other) if other_zh else other
    zu, zd, ou, od = f(_UP_ZH, zt), f(_DOWN_ZH, zt), f(up, ot), f(down, ot)
    if zu and not zd and od and not ou:
        out.append("increase (增加/上升) in the Chinese, decrease in the translation")
    if zd and not zu and ou and not od:
        out.append("decrease (減少/下降) in the Chinese, increase in the translation")
    return out + _pair_flips(zh, other, other_zh)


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
    # a double negation (並非無 / 不無 "not without": some possibility) read as a plain "no" (#53 round 5)
    if re.search(r"(?:並非|不是|並不是|並不)(?:無|沒有)|不無|未必不|非不", zh) and \
            re.search(r"\b(?:no (?:possibility|chance|risk|evidence)|impossible|not possible|no way)\b", en, re.I) and \
            not re.search(r"\bnot\s+(?:impossible|without|that there is no)\b|\bcannot be ruled out\b", en, re.I):
        out.append("double negation (並非無 / 不無) in the Chinese, a plain no in the English")
    return out + [n for n in _flips(zh, en, False) if n not in out]


# ---- units: a number that survives with another unit ("21天" → "21 weeks", "5成" → "5") is still wrong (#53)
_UNITS = [
    # name, Chinese unit right after the number, English that must follow the number (within a few words)
    ("days", r"(?:天(?![然花氣空主堂使線津候])|日(?=內|以內|以上|期間))", r"days?|-day|nights?"),  # 天花: smallpox
    ("weeks", r"(?:週|周|星期)(?!年|期)", r"weeks?|-week|wk"),
    ("months", r"個月", r"months?|-month|mo\b"),
    ("years (duration or age)", r"(?:年(?:內|間|來|以上|以下|後|前)|歲|年)", r"years?|-year|yrs?|-yr|aged|age|-old|decades?"),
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
        # (a code's digits are not a quantity: ACAM2000天花疫苗, BoDV-1天然宿主)
        for m in re.finditer(r"(?<![月第\d.A-Za-z])(?<![A-Za-z]-)" + _NUM + r"\s*(?:[-~～至到]\s*\d+(?:\.\d+)?\s*)?" + zu, z):
            n = m.group(1)
            if re.search(r"第\d+\s*[-~～至到]\s*$", z[:m.start()]):
                continue  # 第2-5週: week numbers
            if name.startswith("years") and len(n) == 4:
                continue  # 自2022年來: a calendar year
            if name.startswith("years") and m.group(0).endswith("年") and (len(n) > 2 or re.match(r"[月度級代初底中份]", z[m.end():])):
                continue  # 效期為10年 is a duration; 2025年3月 a date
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
    f = lambda pat, s: bool(_rx(pat, re.I).search(s))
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
    "United States": r"United States|U\.?S\.?A?\b", "Cabo Verde": r"Cabo Verde|Cape Verde", "The Gambia": r"Gambia",
    "Republic of the Congo": r"(?:Republic of (?:the )?)?Congo(?:-Brazzaville)?", "United Kingdom": r"United Kingdom|U\.?K\.?\b|Britain|England",
    "China": r"China|Chinese mainland|mainland", "Democratic Republic of the Congo": r"Democratic Republic of (?:the )?Congo|DRC|DR Congo",
    "South Korea": r"Korea", "Republic of Korea": r"Korea", "Russia": r"Russia(?:n Federation)?", "Russian Federation": r"Russia(?:n Federation)?",
    "Viet Nam": r"Vi[eệ]t ?Nam", "Vietnam": r"Vi[eệ]t ?Nam", "Lao PDR": r"Lao(?:s| PDR)?", "Laos": r"Lao(?:s| PDR)?",
    "Hong Kong": r"Hong Kong|HK", "Macao": r"Maca[ou]", "Macau": r"Maca[ou]", "Taiwan": r"Taiwan",
    "United Arab Emirates": r"United Arab Emirates|UAE", "Côte d'Ivoire": r"C[ôo]te d.Ivoire|Ivory Coast",
    "Türkiye": r"T[üu]rk(?:iye|ey)", "Turkey": r"T[üu]rk(?:iye|ey)", "Czechia": r"Czech(?:ia| Republic)?",
}
# CJK radical forms that NFKC leaves alone but CDC's text sometimes uses for the full character (剛果⺠主共和國)
_RADICALS = str.maketrans("⺠⻑⻄⻘⻝⻩⻣⻤⻨⻢⻋⻆", "民長西青食黃骨鬼麥馬車角")


def _zh_clean(text: str) -> str:
    """NFKC, radical forms → characters, and disease names taken out (日本腦炎 and 德國麻疹 name no country)."""
    from . import common as C
    t = unicodedata.normalize("NFKC", str(text or "")).translate(_RADICALS)
    if "d" not in _places_cache:
        names = [C.nfkc(str(k)) for k in (C.load_json(C.manual_dir() / "diseases.json", {}) or {}) if not str(k).startswith("_")]
        names += ["日本腦炎", "日本血吸蟲", "德國麻疹", "西班牙流感", "香港腳", "中東呼吸症候群", "西尼羅", "巴西紫斑", "剛果出血熱",
                  "克里米亞-剛果", "裂谷熱", "拉薩熱", "馬堡", "伊波拉", "茲卡", "立百", "漢他", "屈公", "奧羅普切", "委內瑞拉馬腦炎"]
        _places_cache["d"] = re.compile("|".join(sorted({re.escape(n) for n in names if len(n) >= 2}, key=len, reverse=True)))
    t = _places_cache["d"].sub(lambda m: "　" * len(m.group(0)), t)
    t = re.sub(r"沿海地|新墨西哥|海地區|南美洲|中美洲", lambda m: "　" * len(m.group(0)), t)
    # CDC's descriptions currently drop the character 尼 (泊爾, 茅利塔亞, 印2024年): put it back in country names
    if "n" not in _places_cache:
        known = {zh for zh, _r in _countries()}
        back = {zh.replace("尼", ""): zh for zh in known if "尼" in zh and len(zh.replace("尼", "")) >= 3}
        back = {k: v for k, v in back.items() if k not in known}
        back["泊爾"] = "尼泊爾"
        _places_cache["n"] = (re.compile("|".join(sorted(map(re.escape, back), key=len, reverse=True))), back)
    rx, back = _places_cache["n"]
    t = rx.sub(lambda m: back[m.group(0)], t)
    return re.sub(r"(?<![列影蓋封烙複手刻腳鋼套翻排承])印(?=[\d/、,，(（]|共|今|近|日惹|峇里|於|疫情|衛生|政府|雅加達|爪哇|蘇門|婆羅|"
                  r"[東西南北中]部|報告|累計|該國|截至|迄今|自|單週|新增)",
                  "印尼", t)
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


# what else a count can belong to (#53 round 5): a part of a country, a disease, a year
_DIRECTIONS = [("東北部", r"north-?east\w*"), ("西北部", r"north-?west\w*"), ("東南部", r"south-?east\w*"),
               ("西南部", r"south-?west\w*"), ("北部", r"\bnorth(?:ern)?\b"), ("南部", r"\bsouth(?:ern)?\b"),
               ("東部", r"\beast(?:ern)?\b"), ("西部", r"\bwest(?:ern)?\b"), ("中部", r"\bcentral\b|\bcent(?:re|er)\b|\bmiddle\b")]


def _subjects() -> list[tuple[str, str]]:
    """_places() plus the parts of a country (北部 → north) and CDC's disease names (data/manual/diseases.json:
    德國麻疹 → Rubella), longest Chinese name first."""
    if "s" in _places_cache:
        return _places_cache["s"]
    from . import common as C
    out = list(_places()) + _DIRECTIONS
    for zh, en in (C.load_json(C.manual_dir() / "diseases.json", {}) or {}).items():
        zh, en = C.nfkc(str(zh)), str(en or "")
        if len(zh) < 2 or not en or zh.startswith("_"):
            continue
        words = [w.strip() for w in re.split(r"[/(),;]", en) if len(w.strip()) >= 4]
        out.append((zh, "|".join(re.escape(w) for w in words) or re.escape(en)))
    out.sort(key=lambda p: -len(p[0]))
    _places_cache["s"] = out
    return out


def _zh_places(text: str, names=None) -> list[tuple[int, int, str, str]]:
    """Non-overlapping place mentions [(start, end, zh, en regex)] in `text`, longest names first (`names`: another
    list of (Chinese, English regex), e.g. _subjects())."""
    taken = [False] * len(text)
    out = []
    for zh, rx in (names if names is not None else _places()):
        i = text.find(zh)
        while i >= 0:
            j = i + len(zh)
            if not any(taken[i:j]):
                for k in range(i, j):
                    taken[k] = True
                out.append((i, j, zh, rx))
            i = text.find(zh, j)
    return sorted(out)


def _kind(name: str) -> str:
    """What a subject of attribution_notes is: "year", "direction", "disease" or "place"."""
    if re.fullmatch(r"\d{4}年", name):
        return "year"
    if name in dict(_DIRECTIONS):
        return "direction"
    if "k" not in _places_cache:
        _places_cache["k"] = {zh for zh, _rx_ in _places()}
    return "place" if name in _places_cache["k"] else "disease"


def attribution_notes(zh, en) -> list[str]:
    """A count tied to one place in the Chinese (the nearest place before it in the same clause: 義大利(29例)) that the
    English puts beside another place of the same text and not beside its own (Italy (61), Bulgaria (29)). Only
    numbers that occur once in each text and are not years are compared, so a paraphrase passes."""
    z, e = _zh_numbers(str(zh or "")), _en_numbers(str(en or ""))
    pl = _zh_places(z, _subjects())
    taken = {i for p in pl for i in range(p[0], p[1])}
    pl = sorted(pl + [(m.start(), m.end(), m.group(1) + "年", rf"\b{m.group(1)}\b")  # 2024年120例 → "120 cases in 2024"
                      for m in re.finditer(r"(?<!\d)((?:19|20)\d{2})年(?!\d{1,2}月)", z) if m.start() not in taken])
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
            if _rx(own[3], re.I).search(seg):
                continue
            # (only a subject of the same kind: a place for a place, a year for a year, a disease for a disease)
            others = [p[2] for p in pl if p[2] != own[2] and _kind(p[2]) == _kind(own[2]) and _rx(p[3], re.I).search(seg)
                      and not _rx(p[3]).search(own[3])]
            if others:
                out.append(f"{n} is about {own[2]} in the Chinese, about {others[0]} in the English")
    return out


# ---- counts paired with the wrong place, year or disease in a summary or overview (#53 round 6): 泰國45例、越南120例
# → "Thailand 120 cases, Vietnam 45" keeps every number and every place, but swaps the pairs
_REL_YEARS = [("今年", r"\bthis year\b|\bso far this year\b|\bof this year\b"),
              ("去年", r"\blast year\b|\ba year ago\b"),  # ("the year before" may be 前年: said after 去年)
              ("前年", r"\btwo years (?:ago|earlier)\b|\bthe year before last\b")]
# English adjectives that name a country beside its noun (Thai cases, Vietnamese patients): pairing only
_DEMONYM = {"Thailand": "Thai", "Vi[eệ]t ?Nam": "Vietnamese", "Lao(?:s| PDR)?": "Lao(?:tian)?", "Cambodia": "Cambodian",
            "Malaysia": "Malaysian", "Indonesia": "Indonesian", "Philippines": "Philippine|Filipino", "Singapore": "Singaporean",
            "India": "Indian", "Japan": "Japanese(?! [Ee]nceph)", "Canada": "Canadian", "Mexico": "Mexican", "Brazil": "Brazilian",
            "France": "French(?! Guiana| Polynesia)", "Germany": "German(?! measles)", "Italy": "Italian", "Spain": "Spanish(?! flu)",
            "Australia": "Australian", "Myanmar": "Burmese", "Bangladesh": "Bangladeshi", "Pakistan": "Pakistani",
            "Nepal": "Nepali|Nepalese", "Sri Lanka": "Sri Lankan", "Peru": "Peruvian", "Colombia": "Colombian",
            "Argentina": "Argentine|Argentinian", "Chile": "Chilean", "Egypt": "Egyptian", "Nigeria": "Nigerian", "Kenya": "Kenyan",
            "Uganda": "Ugandan", "Ethiopia": "Ethiopian", "Russia(?:n Federation)?": "Russian", "Ukraine": "Ukrainian",
            "Poland": "Polish", "Romania": "Romanian", "Saudi Arabia": "Saudi"}
# one-character country names a Chinese summary may use right before a number (美45例): pairing only
_ZH_SHORT = {"美": "美國", "英": "英國", "法": "法國", "德": "德國", "日": "日本", "韓": "南韓", "泰": "泰國", "越": "越南",
             "菲": "菲律賓", "星": "新加坡", "馬": "馬來西亞", "港": "香港", "加": "加拿大", "俄": "俄羅斯", "寮": "寮國",
             "柬": "柬埔寨", "緬": "緬甸"}
_PAIR_SEP = r"\s*(?:[、/及和與,，]|以及)\s*"


def _pair_subjects() -> list[tuple[str, str]]:
    """_subjects() plus relative years (今年 / 去年 / 前年 → this year / last year), longest Chinese name first."""
    if "ps" not in _places_cache:
        _places_cache["ps"] = sorted(list(_subjects()) + _REL_YEARS, key=lambda p: -len(p[0]))
    return _places_cache["ps"]


def _pair_kind(name: str) -> str:
    return "year" if name in dict(_REL_YEARS) else _kind(name)


def _pair_text(text: str, zh: bool) -> str:
    """Normalised text (numbers as digits, codes out) without its dates, a date's year included (2025/12/24-2026/1/30,
    24 December 2025, May 2024): the day of a month is no count, and a date's year is no period a count belongs to."""
    t = _norm(text, zh)
    # a number that names a type, level or week is no count anyone owns (type 2 / 第2型 / 2型 / Level 3 / week 36)
    t = re.sub(r"第\s*\d+\s*[型級波劑週周期類]|(?<![\d.])\d+\s*[型級]" if zh else
               r"\b(?:(?:sero|geno|sub)?types?|levels?|phases?|grades?|stages?|categor(?:y|ies)|class|waves?|weeks?|"
               r"doses?|lineages?|clades?|groups?|No\.?)\s+\d+\b", " ", t, flags=0 if zh else re.I)
    if zh:
        y, d = r"(?:(?:19|20)\d{2}\s*年)?", r"\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?"  # (3月120例: March, then 120)
        t = re.sub(rf"{y}{d}(?:\s*[-–‒—~～至到]\s*{y}(?:\d{{1,2}}\s*月)?(?:\s*\d{{1,2}}(?!\d|\.\d)\s*日?(?![例人名件起國]))?)?",
                   " ", t)
        return re.sub(r"(?<![\d.])\d{1,2}\s*日(?!內|以內|以上|前|後|間|期間|起|齡)", " ", t)
    day, to = r"(?:[12]?\d|3[01])(?:st|nd|rd|th)?(?!\d|\.\d)", r"\s*(?:–|-|‒|—|~|to|and|until|through)\s*"
    span = r"\s*(?:–|-|‒|—|~|to|until|through)\s*"
    d = rf"(?:{day}\s+(?:of\s+)?(?:{_MON_RX})|(?:{_MON_RX})(?:\s+{day}(?:{span}{day}(?!\s+(?:{_MON_RX})))?)?)"
    t = re.sub(rf"\b{d}(?:,?\s+(?:19|20)\d{{2}})?\b", "\0", t)
    t = re.sub(rf"(?<![\d.]){day}{to}(?=\0)", "", t)  # 3–9 September, between 5 and 12 December
    return t.replace("\0", " ")


def _year_bound(t: str, a: int, b: int) -> bool:
    """Whether the year at t[a:b] bounds a span (自2024年, 2024年起, 至2025年, 2024年以來 / since 2024, from 2024)."""
    return bool(re.search(r"(?:自|從|至|到|截至|迄|迄今|起|since|from|between|until|till|through|to|by|before|after)\s*$",
                          t[max(0, a - 8):a], re.I)
                or re.match(r"\s*(?:年)?\s*(?:起|以來|迄今|至|到|後|前|[-–~～]|onwards?)", t[b:b + 8], re.I))


def _zh_pairs(text: str) -> list[tuple[str, dict[str, tuple[str, str]]]]:
    """[(number, {kind: (Chinese subject, English regex)})] for every number of a Chinese text, in order. A number
    belongs to the nearest place (year, disease, part of a country) of each kind written before it in the same clause
    with at most a few words between (泰國今年累計45例: 泰國 and 今年); not when the subject is one of a list
    (泰國及越南共165例, 德國、丹麥…30%) or the words between share it out (各, 共, 分別, 等). A count of deaths, severe
    cases or people in hospital with no place of its own belongs to the place of the count right before it in the same
    sentence (越南120例,其中3例死亡), not after a list of places (泰國45例、越南120例,其中…) or a total (共3例死亡)."""
    t = _pair_text(text, True)
    names = _pair_subjects()
    pl = _zh_places(t, names)
    taken = {i for p in pl for i in range(p[0], p[1])}
    known = {zh: rx for zh, rx in names}
    for m in re.finditer(r"(?:^|(?<=[、,，;；:：\s/及和與]))([%s])(?=\s*[\d(（:：])" % "".join(_ZH_SHORT), t):
        full = _ZH_SHORT[m.group(1)]
        if m.start(1) not in taken and full in known:  # 美45例 (a one-character name only right before its number)
            pl.append((m.start(1), m.end(1), full, known[full]))
    pl += [(m.start(), m.end(), m.group(1) + "年", rf"\b{m.group(1)}\b")
           for m in re.finditer(r"(?<!\d)((?:19|20)\d{2})年", t) if m.start() not in taken]
    pl.sort()
    kinds = [_pair_kind(p[2]) for p in pl]

    def listed(i):  # a subject joined to another of its kind by 、 / 及 / 和 with nothing else between
        k = kinds[i]
        prev = next((j for j in range(i - 1, -1, -1) if kinds[j] == k), None)
        nxt = next((j for j in range(i + 1, len(pl)) if kinds[j] == k), None)
        return (prev is not None and re.fullmatch(_PAIR_SEP, t[pl[prev][1]:pl[i][0]])) or \
               (nxt is not None and re.fullmatch(_PAIR_SEP, t[pl[i][1]:pl[nxt][0]]))
    out = []
    for cm in re.finditer(r"[^。；;，,\n]+", t):
        a, b = cm.start(), cm.end()
        idx = [i for i, p in enumerate(pl) if a <= p[0] < b]
        for m in re.finditer(_NUM, t[a:b]):
            pos = a + m.start()
            own = {}
            for k in set(kinds[i] for i in idx):
                before = [i for i in idx if kinds[i] == k and pl[i][1] <= pos]
                if not before:
                    continue
                i = before[-1]
                gap = t[pl[i][1]:pos]
                for j in idx:  # other subjects between do not part a count from its place (泰國今年45例)
                    if pl[i][1] <= pl[j][0] and pl[j][1] <= pos:
                        gap = gap.replace(pl[j][2], "", 1)
                if listed(i) or not re.fullmatch(r"\s*[(（:：]?\s*[\u4e00-\u9fff]{0,6}?\s*", gap) \
                        or re.search(r"各|共|合計|總計|分別|等|均|皆|都", gap) or re.match(r"[省州市縣邦區]", gap):
                    continue
                if k == "year" and (sum(kinds[j] == "year" for j in idx) > 1 or _year_bound(t, pl[i][0], pl[i][1])):
                    continue  # a span of years (2024年至2026年, 自2024年起, 1975年以來): the count is the span's
                own[k] = (pl[i][2], pl[i][3])
            out.append((pos, _canon(m.group(1)), own))
    for sm in re.finditer(r"[^。；;\n]+", t):  # a death / severe / hospitalised count without a place takes its clause's
        prev = None  # (越南累計120例,其中3例死亡 / 越南120例及3例死亡: the 3 is Vietnam's)
        for e in [e for e in out if sm.start() <= e[0] < sm.end()]:
            pos, n, own = e
            if prev and "place" not in own and _zh_outcome(t, pos, n) and "place" in prev[2] and not _YEAR.fullmatch(prev[1]):
                between = t[prev[0] + len(prev[1]):pos]
                owner = max((p[0] for p in pl if p[2] == prev[2]["place"][0] and sm.start() <= p[0] < prev[0]), default=None)
                if owner is not None and not any(prev[0] < p[0] < pos and _pair_kind(p[2]) == "place" for p in pl) \
                        and not re.search(r"各|共|合計|總計|總|分別|均|皆|都|全|累計共|另", between) \
                        and not re.search(r"[、及和與]\s*$", t[sm.start():owner]):  # 泰國45例、越南120例,其中3例: whose?
                    own["place"] = prev[2]["place"]
            prev = e
    return [(n, own) for _pos, n, own in out]


def _zh_outcome(t: str, pos: int, n: str) -> bool:
    """Whether the number at t[pos:] counts deaths, severe cases or people in hospital (3例死亡, 死亡3例, 重症2名)."""
    return bool(re.match(r"\s*(?:例|人|名|位)?\s*(?:死亡(?!率)|病逝|死(?!亡率)|重症|住院)", t[pos + len(n):])
                or re.search(r"(?:死亡|重症|住院)(?:病例|個案|人數|數)?\s*[:：]?\s*$", t[max(0, pos - 8):pos]))


def _en_outcome(sent: str, a: int, b: int) -> bool:
    """The same for an English sentence (3 deaths, 2 died, 4 hospitalised, 2 severe cases, death toll of 3)."""
    return bool(re.match(r"\s*(?:[a-z-]+\s+){0,2}?(?:deaths?|died|dead|fatal\w*|hospitali[sz]\w*|severe|ICU)\b",
                         sent[b:], re.I)
                or re.search(r"(?:deaths?|death toll(?: of)?|fatalities|hospitali[sz]ations?)\s*[:=]?\s*$", sent[:a], re.I))


# an opening phrase that names where / when / what the clause after its comma is about (In Vietnam, 45 cases ...)
_EN_LEAD = re.compile(r"\s*(?:(?:and|but|while|whereas|meanwhile|elsewhere)\s+)?"
                      r"(?:in|within|across|throughout|for|as for|during)\s", re.I)


def _en_pairs(text: str, subjects: list[tuple[str, str]]) -> list[tuple[str, dict[str, tuple[str, str]]]]:
    """The same for an English text, with the subjects of its Chinese source: a number belongs to the one subject of
    each kind named in its part of the sentence (split at commas, semicolons, "and", "while", "but", "compared with").
    An opening phrase (In Vietnam, 45 cases were reported) gives its subject to the part after its comma when that part
    names none of that kind. A sentence that lists subjects of a kind together (Thailand and Vietnam reported 45 and
    120) or says "respectively" pairs nothing of that kind. A death / severe / hospitalised count with no place in its
    part takes the place of the count right before it (Vietnam: 120 cases, 3 deaths), unless it is a total."""
    t = _pair_text(text, False)
    out = []
    for sent in re.split(r"(?<=[.;!?])\s+|\n", t):
        resp = bool(re.search(r"\brespective(?:ly)?\b", sent, re.I))
        found = []  # (start, end, kind, zh, rx)
        for zh, rx in subjects:
            k = _pair_kind(zh)
            alt = rx
            if k == "place":
                dem = next((d for r_, d in _DEMONYM.items() if r_ == rx or rx.startswith(r_ + "|")), None)
                alt = rf"(?:{rx}){'|' + dem if dem else ''}"
            for m in _rx(rf"\b(?:{alt})\b" if k == "place" else alt, re.I).finditer(sent):
                if k == "place" and not m.group(0)[:1].isupper():
                    continue  # a place is written with a capital (US, not "us"; Viet Nam / Vietnam)
                found.append((m.start(), m.end(), k, zh, rx))
        found.sort()
        lists = set()
        for x, y in zip(found, found[1:]):
            if x[2] == y[2] and x[4] != y[4] and re.fullmatch(r"\s*(?:,|and|&|/|or|as well as|plus)(?:\s*(?:and|or))?\s*",
                                                           sent[x[1]:y[0]], re.I):
                lists.add(x[2])
        segs = [(m.start(), m.end()) for m in re.finditer(
            r"(?:(?!,\s|;|\s(?:and|while|whereas|but|compared (?:with|to)|versus|vs\.?|against)\s).)+", sent, re.I)]
        prev = None
        for m in re.finditer(_NUM, sent):
            seg = next(((a, b) for a, b in segs if a <= m.start() < b), None)
            own = {}
            if seg and not resp:
                for k in {f[2] for f in found} - lists:
                    inseg = [f for f in found if f[2] == k and seg[0] <= f[0] < seg[1]]
                    if k == "year" and (len({f[4] for f in inseg}) > 1 or any(_year_bound(sent, f[0], f[1]) for f in inseg)):
                        continue  # a span of years in the sentence (since 2024, 2024-2026, from 2024 to 2025)
                    rxs = {f[4]: f[3] for f in inseg}
                    if len(rxs) == 1:
                        rx, zh = next(iter(rxs.items()))
                        own[k] = (zh, rx)
            lead = segs[segs.index(seg) - 1] if seg and not resp and segs.index(seg) else None
            if lead and re.fullmatch(r",\s*", sent[lead[1]:seg[0]]) and _EN_LEAD.match(sent[lead[0]:lead[1]]):
                # "In Vietnam, 45 cases were reported": an opening phrase gives its subject to the clause it opens
                inl = [f for f in found if lead[0] <= f[0] < lead[1]]
                rest = sent[lead[0]:lead[1]]
                for f in sorted(inl, reverse=True):
                    rest = rest[:f[0] - lead[0]] + " " + rest[f[1] - lead[0]:]
                if not re.search(_NUM, rest):
                    for k in {f[2] for f in inl} - lists - set(own):
                        if any(f[2] == k and seg[0] <= f[0] < seg[1] for f in found):
                            continue  # the clause names its own subjects of that kind (a list or a span of years)
                        if k == "year" and any(_year_bound(sent, f[0], f[1]) for f in inl if f[2] == k):
                            continue
                        rxs = {f[4]: f[3] for f in inl if f[2] == k}
                        if len(rxs) == 1:
                            rx, zh = next(iter(rxs.items()))
                            own[k] = (zh, rx)
            if prev and not resp and "place" not in own and "place" in prev[1] and not _YEAR.fullmatch(prev[2]) \
                    and _en_outcome(sent, m.start(), m.end()) \
                    and not any(prev[0] < f[0] < m.start() for f in found if f[2] == "place") \
                    and not re.search(r"\b(?:total|overall|in all|combined|altogether|together|worldwide|globally|each)\b",
                                      sent[prev[0]:m.end() + 30], re.I):
                own["place"] = prev[1]["place"]  # Vietnam: 120 cases, 3 deaths / Vietnam reported 120 cases and 3 deaths
            prev = (m.end(), own, m.group(1))
            out.append((_canon(m.group(1)), own))
    return out


def pairing_notes(src, text, text_zh: bool = False) -> list[str]:
    """A count that the summary / overview `text` gives to another place, year, disease or part of a country than its
    Chinese source does (泰國45例、越南120例 → "Thailand 120 cases, Vietnam 45", 越南45例 for Thailand's 45). Checked
    only where the source is clear: every mention of that number in the source belongs to a subject of that kind
    (泰國45例, or 泰國45例 and 寮國45例: either may have it), and the text names another subject of the source (of the
    same kind) beside it. Every mention in the text is judged on its own (#53 round 8): stating the right pair once
    does not let a later "Vietnam's 45 cases" through. A mention with no subject beside it ("Of these 45 cases"), a
    text that leaves things out, rounds (about 1,200), reorders the places with their own numbers or shares one count
    out over a list passes."""
    src, text = str(src or ""), str(text or "")
    sp = _zh_pairs(src)
    subjects = list({zh: rx for _n, own in sp for zh, rx in own.values()}.items())
    if not subjects:
        return []
    names_src = {rx for _zh, rx in subjects}
    tp = _zh_pairs(text) if text_zh else _en_pairs(text, subjects)
    out = []
    for n, own in tp:  # each mention, not each distinct number
        if _YEAR.fullmatch(n) or float(n) < 2:
            continue
        occ = [o for m, o in sp if m == n]
        for k, (zh, rx) in own.items():
            if not occ or any(k not in o for o in occ):
                continue  # a number of the source without a subject of that kind: nothing to compare
            src_own = {o[k][1]: o[k][0] for o in occ}
            if rx in src_own or rx not in names_src:
                continue
            right = "、".join(src_own.values())
            if k == "year" and any((r in dict(_REL_YEARS)) != (zh in dict(_REL_YEARS)) for r in src_own.values()):
                continue  # 今年 against 2025: the same year written two ways (the notice's year is not known here)
            note = f"{n} belongs to {right} in the Chinese source, to {zh} in the {'summary' if text_zh else 'English'}"
            if note not in out:
                out.append(note)
    return out


# ---- countries dropped or added (#53 round 5): 泰國及越南報告病例 → "Thailand reported cases", or another notice's
# translation that names another country
def _countries() -> list[tuple[str, str]]:
    """[(Chinese, English regex)] of countries and territories only (countries.json, country_names.json and CDC's
    short forms), longest Chinese name first."""
    if "c" in _places_cache:
        return _places_cache["c"]
    import json
    from . import common as C
    pairs: dict[str, str] = {}
    try:
        geo = json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        geo = {}
    for src in (geo, C.load_json(C.manual_dir() / "country_names.json", {}) or {}):
        for k, v in src.items():
            if not k.startswith("_") and isinstance(v, dict) and v.get("zh") and v.get("en"):
                pairs[C.nfkc(v["zh"])] = v["en"]
    pairs.update({"美國": "United States", "中國": "China", "中國大陸": "China", "英國": "United Kingdom", "南韓": "South Korea",
                  "韓國": "South Korea", "香港": "Hong Kong", "澳門": "Macao", "剛果民主共和國": "Democratic Republic of the Congo",
                  "澳大利亞": "Australia", "法屬圭亞那": "French Guiana", "留尼旺": "Réunion", "DRC": "Democratic Republic of the Congo",
                  "剛果民主共和": "Democratic Republic of the Congo", "俄國": "Russia", "安吉拉": "Anguilla",
                  "新喀里多尼": "New Caledonia", "瓦利斯和富圖那": "Wallis and Futuna", "波士尼亞": "Bosnia and Herzegovina",
                  "波赫": "Bosnia and Herzegovina", "剛果": "Republic of the Congo"})
    out = []
    for zh, en in pairs.items():
        if len(zh) < 2 or en == "Taiwan":  # "Taiwan CDC" for 疾管署 is not an added place
            continue
        rx = _PLACE_ALIASES.get(en) or re.escape(en)
        word = re.split(r"[,(]", en)[0].strip()
        if word != en and len(word) >= 4:
            rx += "|" + re.escape(word)
        out.append((zh, rf"\b(?:{rx})\b"))
    out.sort(key=lambda p: -len(p[0]))
    _places_cache["c"] = out
    return out


_SHORT = 80  # characters: a headline, an area name, one sentence
# English names that hold a country's name but are not that country (New Jersey, Papua New Guinea is its own entry)
# and disease names that hold one (Crimean-Congo haemorrhagic fever, Guinea worm)
_NOT_COUNTRY_EN = re.compile(r"\bNew (?:Jersey|Mexico)\b|\bGeorgia (?:State|state)\b|\bstate of Georgia\b"
                             r"|\bCrimean[\s‐-]+Congo\b|\bGuinea[\s-]+worms?\b")


_PARENT_ZH = {"法國": "法屬", "英國": "英屬|英國海外", "美國": "美屬", "荷蘭": "荷屬"}


def _zh_has(name: str, z: str, rx: str) -> bool:
    """Whether the Chinese names a country: its name, the name without 尼 (CDC's descriptions currently drop that
    character: 泊爾 for 尼泊爾, 茅利塔亞), or its English name written in the Chinese (日(Niger))."""
    if name in z:
        return True
    if name in _PARENT_ZH and re.search(_PARENT_ZH[name], z):
        return True  # Mayotte (France) for 法屬馬約特島
    short = name.replace("尼", "")
    return (short != name and len(short) >= 2 and short in z) or bool(_rx(rx, re.I).search(z))


def place_notes(zh, en) -> list[str]:
    """Countries dropped or swapped. Listed: (1) a translation about other countries altogether (the Chinese and the
    English each name countries and none in common: another notice's translation); (2) a country dropped from a list
    of countries in the Chinese (泰國及越南報告病例 → "Thailand reported cases", 中國/菲律賓/法屬圭亞那 → two of
    three). Not listed: a country the English names by a city or a state (美國紐約市 → "New York City"), or by its
    adjective (墨西哥多個州 → "Several Mexican states"), or a country the English adds (CDC's Chinese sometimes
    misspells one: 新加玻, 祕魯, and its descriptions currently drop the character 尼: 泊爾 for 尼泊爾)."""
    zh, en = str(zh or ""), str(en or "")
    if not zh.strip() or not en.strip():
        return []
    cs = _countries()
    rxs = dict(cs)
    z = _zh_clean(zh)
    e = _NOT_COUNTRY_EN.sub(" ", en)
    places = sorted(_zh_places(z, cs))
    in_zh = list(dict.fromkeys(p[2] for p in places))
    spans = [(m.start(), m.end(), name) for name, rx in cs for m in _rx(rx).finditer(e)]
    spans = [sp for sp in spans if not any(a2 <= sp[0] and sp[1] <= b2 and (b2 - a2) > (sp[1] - sp[0]) for a2, b2, _ in spans)]

    def named(n):  # the English names this Chinese country, or its adjective (Mexican, Ukrainian, Philippine)
        stem = re.sub(r"\\b|\(\?:|\)|\|.*", "", rxs[n])[:5]
        return _rx(rxs[n], re.I).search(e) or (len(stem) >= 4 and _rx(rf"\b{re.escape(stem)}", re.I).search(e))
    dropped = [n for n in in_zh if not named(n)]
    added = []
    for a, b, name in spans:
        same = {n for a2, b2, n in spans if (a2, b2) == (a, b)}
        if not same & set(in_zh) and not any(_zh_has(n, z, rxs[n]) for n in same) and e[a:b] not in added:
            added.append(e[a:b])
    if in_zh and spans and added and len(dropped) == len(in_zh):
        return [f"place {n} in the Chinese, not in the English" for n in dropped] + \
               [f"place {n} in the English, not in the Chinese" for n in added]
    # a list of countries in the Chinese (A、B及C, A/B/C) that the English gives in part
    listed = {p[2] for i, p in enumerate(places) for q in places[i + 1:i + 2]
              if re.fullmatch(r"\s*[、/及和與,，]\s*", z[p[1]:q[0]])}
    listed |= {q[2] for i, p in enumerate(places) for q in places[i + 1:i + 2]
               if re.fullmatch(r"\s*[、/及和與,，]\s*", z[p[1]:q[0]])}
    if len(listed) >= 2 and any(named(n) for n in listed):
        return [f"place {n} in the Chinese, not in the English" for n in dropped if n in listed]
    return []


def added_place_notes(src, text, text_zh: bool = False) -> list[str]:
    """A summary or overview about other countries than its Chinese source (place_notes (1))."""
    src, text = str(src or ""), str(text or "")
    if not text_zh:
        return [n.replace("not in the Chinese", "not in the Chinese source") for n in place_notes(src, text)
                if "in the English, not" in n]
    cs = _countries()
    rxs = dict(cs)
    z, t = _zh_clean(src), _zh_clean(text)
    in_src = {p[2] for p in _zh_places(z, cs)}
    in_t = {p[2] for p in _zh_places(t, cs)}
    if in_src and in_t and not {rxs[n] for n in in_src} & {rxs[n] for n in in_t}:  # 南韓 / 韓國: the same country
        return [f"place {n} in the summary, not in the Chinese source" for n in sorted(in_t) if not _zh_has(n, z, rxs[n])]
    return []


# ---- CDC level words and MOFA colours (#53 round 5): 第二級警示 → "Level 2 Watch"
_LEVEL_EN = {"watch": 1, "alert": 2, "warning": 3}
_LEVEL_ZH = {"注意": 1, "警示": 2, "警告": 3}
_COLOUR_ZH = {"灰色": "grey", "黃色": "yellow", "橙色": "orange", "紅色": "red"}
_COLOUR_EN = r"\b(gr[ae]y|yellow|orange|red)\b"


def level_notes(zh, en) -> list[str]:
    """A CDC travel notice level whose English name does not match its number or the Chinese (Level 2 is "Alert"),
    and a MOFA travel-warning colour (灰色 / 黃色 / 橙色 / 紅色) that the English changes."""
    z, e = _zh_numbers(str(zh or "")), str(en or "")
    out = []
    zl = {int(m.group(1)) for m in re.finditer(r"第\s*([1-3])\s*級", z)}
    zl |= {_LEVEL_ZH[m.group(1)] for m in re.finditer(r"級\s*[:：(（「]?\s*(注意|警示|警告)", z)}
    # (Taiwan CDC's own levels only: the Chinese names them, the English capitalises them; 啟動三級警戒 → "a Level 3
    # alert" is another country's alert)
    cdc = bool(re.search(r"旅遊疫情建議|第\s*[1-3]\s*級\s*[:：(（「]?\s*(?:注意|警示|警告)", z))
    for m in (re.finditer(r"\b(?:Level|L)\s*([1-3])\s*[:(–—-]?\s*(Watch|Alert|Warning)\b", e) if cdc else ()):
        n, w = int(m.group(1)), m.group(2).lower()
        if _LEVEL_EN[w] != n:
            out.append(f"Level {n} is called {[k for k, v in _LEVEL_EN.items() if v == n][0].title()}, the English says {m.group(2)}")
    if zl:
        for m in re.finditer(r"\b(Watch|Alert|Warning)\b(?=\s*(?:level|\(Level|$|[.,;]))", e):
            if _LEVEL_EN[m.group(1).lower()] not in zl:
                out.append(f"level {m.group(1)} in the English, level {'/'.join(map(str, sorted(zl)))} in the Chinese")
    zc = {v for k, v in _COLOUR_ZH.items() if k in z}
    ec = {m.group(1).lower().replace("gray", "grey") for m in re.finditer(_COLOUR_EN, e, re.I)}
    if zc and ec and not zc & ec:
        out.append(f"warning colour {'/'.join(sorted(zc))} in the Chinese, {'/'.join(sorted(ec))} in the English")
    return list(dict.fromkeys(out))


# ---- rates (#53 round 5): 每10萬人5例 is "5 per 100,000", not "5%" or "5 per 1,000"
_RATE_ZH = r"每\s*(百萬|10萬|十萬|萬|千|1000000|1,000,000|100000|100,000|10000|10,000|1000|1,000)\s*(?:人口|人|名|活產|出生)?"
_RATE_EN = (r"per\s+(?:every\s+)?(million|1,000,000|1000000|hundred thousand|100,000|100 000|100000|100k|ten thousand|10,000|"
            r"10000|thousand|1,000|1000)\b|/\s*(100,000|100000|10,000|1,000|1000)\b|(‰)")
_RATE_CANON = {"百萬": 1_000_000, "10萬": 100_000, "十萬": 100_000, "萬": 10_000, "千": 1000, "million": 1_000_000,
               "hundred thousand": 100_000, "100k": 100_000, "ten thousand": 10_000, "thousand": 1000, "‰": 1000}


def _rate(x: str) -> int:
    return _RATE_CANON.get(x) or int(re.sub(r"\D", "", x))


def rate_notes(zh, en) -> list[str]:
    """A rate's denominator of the Chinese (每10萬人, 每百萬人口, 每千人) that the English does not give."""
    zr = {_rate(m.group(1)) for m in re.finditer(_RATE_ZH, unicodedata.normalize("NFKC", str(zh or "")))}
    er = {_rate(next(g for g in m.groups() if g)) for m in re.finditer(_RATE_EN, str(en or ""), re.I)}
    return [f"rate per {d:,} in the Chinese, not in the English" for d in sorted(zr - er)]


_CJK_RUN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]{2,}")
# Chinese characters, with the radical look-alikes CDC's text sometimes uses (⾷ ⼈ ⺠); punctuation is not counted
_HAN_RUN = re.compile(r"[\u2e80-\u2fdf\u3400-\u9fff\uf900-\ufaff]+")


def leftover_chinese_notes(en) -> list[str]:
    """Chinese characters left in an English text (TRANSLATION_GUIDE: none are allowed): a place or disease name the
    translator could not put into English and kept ("recorded in the source as 喬南區", "Corsico (科爾西科市)"). The
    item is held, so the English view shows CDC's Chinese original and `pending` offers it for translation again."""
    runs = list(dict.fromkeys(_HAN_RUN.findall(html.unescape(str(en or "")))))
    return [f"Chinese left in the English ({', '.join(runs[:3])})"] if runs else []


def form_notes(zh, en) -> list[str]:
    """An English text that is empty, mostly Chinese (the Chinese copied, or left untranslated), or that still carries
    any Chinese characters (leftover_chinese_notes)."""
    zh, en = str(zh or ""), str(en or "")
    if zh.strip() and not en.strip():
        return ["the English is empty"]
    cjk = sum(len(m.group(0)) for m in _CJK_RUN.finditer(en))
    letters = len(re.findall(r"[A-Za-z\u3400-\u9fff\uf900-\ufaff]", en))
    if cjk and (cjk * 5 > letters or unicodedata.normalize("NFKC", en).strip() == unicodedata.normalize("NFKC", zh).strip()):
        return [f"the English is mostly Chinese ({_CJK_RUN.search(en).group(0)[:12]})"]
    return leftover_chinese_notes(en)


# ---- numbers beyond "is each Chinese number somewhere in the English" (#53): a number the other text adds, a decimal
# read the other way round (92.5 / 95.2), a qualifier reversed (逾 300 → up to 300), a count moved to another noun
# (2,746 cases / 16 deaths → 16 cases / 2,746 deaths), a count against a "none" (無死亡 → 1 death), an ordinal read as
# a count (第3例 → 3 cases). Both texts are first normalised (_zh_numbers / _en_numbers): full-width digits, Chinese
# numerals, 萬 / 億 / thousand / million, dates.
_TOK = re.compile(r"(?<![\d.])\d+(?:\.\d+)?(?![\d])")


def _canon(n: str) -> str:
    return (n.rstrip("0").rstrip(".") if "." in n else n.lstrip("0") or "0")


def _norm(text: str, zh: bool) -> str:
    """Normalised text with codes left out: virus and disease names (H5N1, COVID-19, EV71, A(H3N2), PM2.5), clade
    numbers (2.3.4.4b) and ordinal suffixes (21st → 21) do not count as numbers."""
    t = _zh_numbers(text) if zh else _en_numbers(text)
    t = re.sub(r"(?<![\d.])\d+(?:\.\d+){2,}[a-z]?", " ", t)
    t = re.sub(r"\b(?:Echo|EV|CVA|CVB|CA|DENV|HPV|PCV|MERS|SARS|ST)\s+\d+\b", " ", t)  # Echo 11, DENV 3: names
    t = re.sub(r"(?:(?<=[A-Za-z])|(?<=[A-Za-z]-))(?!\d+(?:\.\d+)?\s*%)\d+(?:\.\d+)?(?:[A-Za-z]+\d*)*", " ", t)  # not XFG(2.8%), CFR38.7%
    t = re.sub(r"(?<=\d)(?:st|nd|rd|th)\b", "", t)
    return t


def _tokens(norm: str) -> list[str]:
    return [_canon(x) for x in _TOK.findall(norm)]


_YEAR = re.compile(r"(?:19|20)\d{2}")


def _rounds_to(n: str, src: set[str], qual: str = "") -> bool:
    """A summary's rounded number: 逾13萬 (130000) for 130,355, 3 for 3.0, 10 for 10.2, 63% for 62.6% (at most three
    significant digits, within the rounding step and on the side its qualifier says: "more than 3000" needs a source
    number of at least 3000, "nearly 1000" one of at most 1000, a plain or "about" number the nearest rounding)."""
    try:
        v = float(n)
    except ValueError:
        return False
    if "." not in n and len(n.rstrip("0")) > 3:
        return False
    step = 10 ** (len(n) - len(n.rstrip("0"))) if "." not in n and n != "0" else 1
    for m in src:
        try:
            w = float(m)
        except ValueError:
            continue
        if w == v or not (v >= 10 or "." in m):
            continue
        if (qual == "GE" and v <= w < v + step) or (qual == "LE" and v - step < w <= v) or \
                (not qual and abs(w - v) <= step / 2):
            return True
    return False


def added_number_notes(src, text, src_zh: bool = True, text_zh: bool = False, rounding: bool = False) -> list[str]:
    """Numbers (digits, after normalising) of `text` that `src` does not contain: a translation, summary or overview
    must not bring in a number CDC did not write. Calendar years are left out (the English may write the year of
    今年), and so are 0 and 1 when the source says them in words (無 / 一). With `rounding` (summaries, overviews) a
    rounded form of a source number is accepted (_rounds_to)."""
    raw = str(src or "")
    st = set(_tokens(_norm(raw, src_zh)))
    if src_zh:
        # a bare unit is a round figure the translation may write out: 不到千例 / 千餘例 → 1000, 上百人 / 百餘例 / 近百年 → 100,
        # 百分之百 → 100%; and 增加1倍 is "up 100%" (N倍 more → N×100%)
        z = re.sub(r"百日咳|千萬", "", unicodedata.normalize("NFKC", raw))
        for ch, v in (("百", "100"), ("千", "1000"), ("萬", "10000")):
            if re.search(rf"(?<![\d〇零一二兩三四五六七八九十]){ch}(?![\d〇零一二兩三四五六七八九十])", z):
                st.add(v)
        st.update(m.group(1) for m in re.finditer(r"(?<!\d)(1[01]\d)\s*年", raw))  # 民國114年 named as "ROC year 114"
        zn = _zh_numbers(unicodedata.normalize("NFKC", raw))
        for m in re.finditer(r"(?:增加|上升|增|升高|成長)\s*(\d+(?:\.\d+)?)\s*倍", zn):
            st.add(_canon(str(round(float(m.group(1)) * 100, 1))))
        for m in re.finditer(r"(\d+)\.5\s*歲", zn):  # 1歲半 → "18 months"
            st.add(str(int(m.group(1)) * 12 + 6))
    t = _norm(str(text or ""), text_zh)
    t = re.sub(r"\bper\s+(?:1|10|100|1000|10000|100000|1000000)\b(?:\s+(?:population|people|inhabitants|persons))?", " ", t, flags=re.I)
    t = re.sub(r"每\s*(?:10|100|1000|10000|100000)\s*(?:人口|人)?", " ", t)  # a rate's denominator (per 100,000)
    t = re.sub(r"(?:^|(?<=[\s.;:。；]))[(（]\d{1,2}[)）](?=\s|[\u4e00-\u9fff])", " ", t)  # list numbering (2) …
    out = []
    for n, occ in _occ(t).items():
        if n in st or _YEAR.fullmatch(n):
            continue  # a calendar year: the text may name the year of 今年 / 去年
        if rounding and all(_rounds_to(n, st, _qual(t, a, b, text_zh)) for a, b in occ):
            continue
        if rounding and src_zh and n.isdigit() and int(n) in _sums(raw):
            continue  # a summary's total of listed counts (英國20例、奧地利/法國均為7例、荷蘭1例 → 35例)
        if n in ("0", "1"):
            continue  # "1 case", "1週" / "0 deaths" against 一例, 一週 / 無: the none / some rule judges those
        if n.isdigit() and 2 <= int(n) <= 10 and src_zh and re.search("兩|二" if n == "2" else "二三四五六七八九十"[int(n) - 2], raw):
            continue  # 兩起 / 三國 written as 2 / 3 (a small numeral the Chinese wrote in characters)
        out.append(f"number {n} in the {'summary' if text_zh else 'English'}, not in the Chinese source")
    return out


def _sums(src: str) -> set[int]:
    """Totals of two or three counts of the same kind in the Chinese (例 / 件 / 人 / 名 / 起 / 國 / 死), what a summary
    may add up; a source that lists more than 30 counts of one kind gives none (too many sums to mean anything)."""
    by: dict[str, list[int]] = {}
    for m in re.finditer(r"(?<![\d.])(\d+)\s*(例|件|人|名|起|國|死)", _zh_numbers(unicodedata.normalize("NFKC", src))):
        by.setdefault(m.group(2), []).append(int(m.group(1)))
    out: set[int] = set()
    for vs in by.values():
        if len(vs) > 30:
            continue
        for i in range(len(vs)):
            for j in range(i + 1, len(vs)):
                out.add(vs[i] + vs[j])
                for k in range(j + 1, len(vs)):
                    out.add(vs[i] + vs[j] + vs[k])
    return out


def decimal_notes(src, text, text_zh: bool = False) -> list[str]:
    """Decimals of the Chinese that do not reappear as the same decimal (92.5% → 95.2%, 1.5 → 15)."""
    tt = set(_tokens(_norm(str(text or ""), text_zh)))
    zn = _zh_numbers(unicodedata.normalize("NFKC", str(src or "")))
    tt |= {f"{m.group(1)}.5" for m in re.finditer(r"(\d+)\.5\s*歲", zn)
           if str(int(m.group(1)) * 12 + 6) in tt}  # 1歲半 written as "18 months"
    return [f"decimal {n} not in the {'summary' if text_zh else 'English'}" for n in dict.fromkeys(_tokens(_norm(str(src or ""), True)))
            if "." in n and n not in tt]


# qualifiers: "more than / at least" (GE) against "up to / nearly / fewer than" (LE)
_GE_ZH_PRE = r"(?<![不未])(?:逾|超過|超越|多於|高於|大於|至少|不少於|不低於|突破|破)\s*$"
_LE_ZH_PRE = r"(?:近|將近|接近|不到|未滿|不足|少於|低於|小於|最多|至多|不超過|未達|未超過)\s*$"
_ZH_UNIT_Q = r"(?:個月|小時|星期|分鐘|公里|公斤|[例人名位家起件天日週周個月年歲倍%]|萬|千)?"  # (6個月以上: #53 round 5)
_GE_ZH_POST = r"^\s*" + _ZH_UNIT_Q + r"\s*(?:以上|餘|多(?=[例人名位家起件萬千]|$))"
_LE_ZH_POST = r"^\s*" + _ZH_UNIT_Q + r"\s*(?:以下|未滿|以內|之內|內(?![容部陸地政閣科膜]))"  # 14天以內: within
_GE_EN_PRE = (r"(?:\bover|\bmore than|\babove|\bexceed(?:ing|ed|s)?|\bat least|\bupwards of|\bin excess of|\bno fewer than|"
              r"\bno less than|\bgreater than|\bhigher than|\bbeyond|\btop(?:ped|ping)?|≥|>)\s*$")
_LE_EN_PRE = (r"(?:\bnearly|\balmost|\bclose to|\bup to|\bat most|\bfewer than|\bless than|\bunder|\bbelow|\bno more than|\bwithin|"
              r"\bjust under|\bnot exceeding|\bshy of|≤|<)\s*$")
_GE_EN_POST = r"^\s*(?:\+|(?:\s*\w+)?\s+or (?:more|older|above|over)\b|\s*plus\b)"
_LE_EN_POST = r"^\s*(?:\w+\s+)?(?:or (?:fewer|less|younger|under|below)\b)"


def _qual(text: str, start: int, end: int, zh: bool) -> str:
    before, after = text[max(0, start - 14):start], text[end:end + 24]
    if zh:
        if re.search(_GE_ZH_PRE, before) or re.search(_GE_ZH_POST, after):
            return "GE"
        if re.search(_LE_ZH_PRE, before) or re.search(_LE_ZH_POST, after):
            return "LE"
    else:
        if re.search(_GE_EN_PRE, before, re.I) or re.search(_GE_EN_POST, after, re.I):
            return "GE"
        if re.search(_LE_EN_PRE, before, re.I) or re.search(_LE_EN_POST, after, re.I):
            return "LE"
    return ""


def _occ(norm: str) -> dict[str, list[tuple[int, int]]]:
    out: dict[str, list[tuple[int, int]]] = {}
    for m in _TOK.finditer(norm):
        out.setdefault(_canon(m.group(0)), []).append((m.start(), m.end()))
    return out


def qualifier_notes(src, text, text_zh: bool = False) -> list[str]:
    """A number "more than / at least" in one text and "up to / nearly / fewer than" in the other (逾300例 → up to 300
    cases, 至少5例 → at most 5). Only a reversal is listed; a dropped or added "about" is a paraphrase."""
    z, t = _norm(str(src or ""), True), _norm(str(text or ""), text_zh)
    zo, to = _occ(z), _occ(t)
    out = []
    for n, occ in zo.items():
        if len(occ) != 1 or len(to.get(n, [])) != 1:
            continue
        a, b = _qual(z, *occ[0], True), _qual(t, *to[n][0], text_zh)
        if a and b and a != b:
            word = {"GE": "more than / at least", "LE": "up to / fewer than / nearly"}
            out.append(f"{n}: {word[a]} in the Chinese, {word[b]} in the {'summary' if text_zh else 'English'}")
    return out


# what a count counts: deaths or cases (the noun right after the number, else the one just before it, in the same
# clause); hospitalisations, contacts, suspected or severe cases are a third kind and never compared
_DEATH_ZH = r"死亡|死|病逝|喪生|罹難"
_OTHER_ZH = r"需?住院|重症|插管|加護|密切接觸|接觸者|疑似|疑|輕症|無症狀|康復|出院"
_DEATH_EN = r"deaths?|died|dead|fatal\w*|deceased|killed|lives"
_CASE_EN = r"cases?|infections?|infected|patients?|confirmed(?!\s+(?:deaths?|fatalit\w*)\b)(?=\s+\w)"
_CASE_WORD = r"cases?|infections?|infected|patients?|confirmed"  # (_CASE_EN found the word in context)
_OTHER_EN = (r"hospitali[sz]\w*|admitted|admissions?|intensive|ICU|severe|contacts?|suspected|probable|recover\w*|"
             r"discharged|asymptomatic|mild|clusters?|outbreaks?|countries|states|provinces|districts|jurisdictions|"
             r"weeks?|days?|months?|years?")


def _noun(text: str, start: int, end: int, zh: bool) -> str:
    if zh:
        after = text[end:end + 10]
        clause = re.split(r"[，,。；;、\d]", text[end:end + 30])[0]
        if re.match(r"\s*(?:例|人|名|位)?\s*(?:新增|累計|本土|境外移入|移入|確定|疑似)?\s*(?:" + _DEATH_ZH + ")", after):
            return "death"
        d = re.search(_DEATH_ZH, clause)  # 991名幼童染疫死亡, 12例相關死亡, 771例(95例確定)死亡
        # (the lookaheads see the whole clause: 26例病例死亡 and 3例確診死亡 are deaths; 2例及死亡數1例, 4例及首例死亡,
        # 24例(無人死亡) and 59例但迄無死亡 are not)
        if d and re.match(r"\s*(?:例|人|名|位)", clause) and not any(
                x.start() < d.start() for x in re.finditer(r"病例(?!死)|(?<!未)確診(?!死)|感染(?!死)|個案|住院|重症|疑似|[及和與且或但無未沒並另(（]", clause)):
            return "death"
        if re.match(r"\s*(?:例|人|名|位)?\s*(?:" + _OTHER_ZH + ")", after):
            return ""
        if re.match(r"\s*(?:例|人|名|位)", after):
            before = text[max(0, start - 8):start]
            before = text[max(0, start - 12):start]
            if re.search(r"(?:" + _DEATH_ZH + r")(?:病例|個案)?(?:人數|數)?\s*(?:為|達|共|累計|計|增至|升至|已|則)*\s*$", before):
                return "death"
            if re.search(r"(?:" + _OTHER_ZH + r")(?:病例|人數|數|個案)?\s*(?:為|達|共|累計|計|增至|升至)?\s*$", before):
                return ""
            # a case only when the text says so (N例確定病例, N例確診, 確診N例, N例、M例死亡); a bare N例 may count anything
            if re.match(r"\s*(?:例|人)\s*[、，,及與和]\s*\d[\d.]*\s*(?:例|人|名)\s*(?:" + _DEATH_ZH + ")", text[end:end + 24]):
                return "case"
            if re.match(r"\s*(?:例|人|名|位)\s*(?:(?!死)[\u4e00-\u9fff]){0,6}?(?:確定|實驗室)?\s*(?:病例|個案|(?<!未)確診|感染)", text[end:end + 14]) or \
                    re.search(r"(?:確診|病例數?|個案數?|感染)\s*(?:為|達|共|累計|計|增至|升至|已|則|新增)*\s*$", before):
                return "case"
        return ""
    after = re.split(r"[,;:.()]", text[end:end + 40])[0]
    if re.match(r"\s*(?:%|per ?cent|percent|times|-?fold|days?|weeks?|months?|years?|hours?)\b", after, re.I):
        return ""
    if re.match(rf"\s*of\s+(?:the|whom|them|which|these|those)\b[^,;.]*?\b(?:{_DEATH_EN})\b", after, re.I):
        return "death"  # 6 of the confirmed cases died
    if re.match(r"\s*of\s+(?:whom|them|which|these|those)\b", after, re.I):  # 656 deaths (93 of them confirmed cases)
        before = re.split(r"[;.]", text[max(0, start - 60):start])[-1]
        m = None
        for m in re.finditer(rf"\b({_DEATH_EN}|{_CASE_EN}|{_OTHER_EN})\b", before, re.I):
            pass
        if m:
            w = m.group(1)
            return "death" if re.fullmatch(_DEATH_EN, w, re.I) else "case" if re.fullmatch(_CASE_WORD, w, re.I) else ""
    m = re.match(rf"\s*(?:[a-z-]+\s+){{0,3}}?\b({_DEATH_EN}|{_CASE_EN}|{_OTHER_EN})\b", after, re.I)
    if not m:
        before = re.split(r"[,;:.()]", text[max(0, start - 30):start])[-1]
        m = re.search(rf"\b({_DEATH_EN}|{_CASE_EN}|{_OTHER_EN})\b(?:\s+[a-z-]+){{0,3}}?\s*(?:of|at|to|reached|rose to|totall?ed|stood at|were|was|is|are|:)?\s*$", before, re.I)
    if not m:
        return ""
    w = m.group(1)
    return "death" if re.fullmatch(_DEATH_EN, w, re.I) else "case" if re.fullmatch(_CASE_WORD, w, re.I) else ""


def count_noun_notes(src, text, text_zh: bool = False) -> list[str]:
    """A count that is deaths in one text and cases in the other (2,746例確診,其中16例死亡 → 16 cases and 2,746 deaths).
    Only numbers that occur once in each text are compared."""
    z, t = _norm(str(src or ""), True), _norm(str(text or ""), text_zh)
    zo, to = _occ(z), _occ(t)
    out = []
    for n, occ in zo.items():
        if len(occ) != 1 or len(to.get(n, [])) != 1 or _YEAR.fullmatch(n):
            continue
        a, b = _noun(z, *occ[0], True), _noun(t, *to[n][0], text_zh)
        if a and b and a != b:
            out.append(f"{n} counts {a}s in the Chinese, {b}s in the {'summary' if text_zh else 'English'}")
    return out


_NONE_DEATH_ZH = r"(?:無|未|沒有|尚無|並無|未有|無人)(?:新增|再|出現|傳出|發生|報告|通報)*[^,，。;；、]{0,6}?(?:死亡|死)|(?<![\d.])0\s*(?:例|人)\s*死亡|死亡\s*0\s*(?:例|人)"
_SOME_DEATH_ZH = r"(?<![\d.])(?:[1-9]\d*)\s*(?:例|人|名)(?:(?![無未])[\u4e00-\u9fff]){0,4}?(?:死亡|死)|(?:死亡|死亡病例)\s*(?:[1-9]\d*)\s*(?:例|人)"
_SOME_DEATH_EN = (r"\b(?:[1-9]\d*|one|two|three|four|five|six|seven|eight|nine|ten|a|an|single)\s+(?:\w+\s+){0,2}?"
                  r"(?:deaths?|fatalit\w+)\b|\b(?:[1-9]\d*|one|two|three|four|five)\s+(?:\w+\s+){0,2}?(?:died|was killed|were killed)\b")
_NO_DEATH_EN = r"\b(?:no|zero|without|nil)\s+(?:\w+\s+){0,2}?(?:deaths?|fatalit\w+)\b|\bno(?: one|body)\s+(?:has\s+)?died\b|\bnone\s+(?:\w+\s+){0,2}?died\b|\b0\s+deaths?\b"


def none_count_notes(src, text, text_zh: bool = False) -> list[str]:
    """"No deaths" in one text, a death count in the other (無死亡病例 → 1 death; 2例死亡 → no deaths)."""
    if text_zh:
        return []
    z, e = _zh_numbers(str(src or "")), _en_numbers(str(text or ""))
    out = []
    sents = re.split(r"(?<=[.;!?])\s+", e)
    if re.search(_NONE_DEATH_ZH, z) and not re.search(_SOME_DEATH_ZH, z):
        for s_ in sents:
            if re.search(_SOME_DEATH_EN, s_, re.I) and not re.search(r"\b(?:no|not|zero|none|without|nil)\b", s_, re.I):
                out.append("no deaths in the Chinese, a death count in the English")
                break
    if re.search(_SOME_DEATH_ZH, z) and not re.search(_NONE_DEATH_ZH, z) and re.search(_NO_DEATH_EN, e, re.I):
        out.append("deaths in the Chinese, no deaths in the English")
    return out


_ORD_EN = r"\b(?:%s)\b" % "|".join(_ORD[1:21])


def ordinal_notes(src, text) -> list[str]:
    """第3例 (the third case) read as "3 cases"."""
    z, e = _zh_numbers(str(src or "")), _en_numbers(str(text or ""))
    out = []
    for m in re.finditer(r"(?<![\d.])(\d{1,2})\s*(?:例|名|起)", z):
        n = int(m.group(1))
        if not 1 < n <= 20:
            continue
        ordinal = z[max(0, m.start() - 1):m.start()] == "第"
        count_en = re.search(rf"(?<![\d.])(?:{n}|{_WORDS[n]})\s+(?:\w+\s+){{0,2}}?(?:cases|people|patients|deaths|persons|clusters|outbreaks)\b", e, re.I)
        ord_en = re.search(rf"\b(?:{_ORD[n]}|{n}(?:st|nd|rd|th)|No\.?\s*{n})\b", e, re.I)
        if ordinal and count_en and not ord_en:  # (3例 → "its third case" is the same fact: not listed)
            out.append(f"第{n} (the {_ORD[n]}) in the Chinese, a count of {n} in the English")
    return out


_MON_RX = "|".join(_MONTHS)


def _zh_dates(z: str) -> tuple[str, list[tuple[int, int]]]:
    """(text without its dates, [(month, day)]) of normalised Chinese: 12月16日, 2026年12月16日; a month alone (9月底)
    is taken out too (number_notes checks months)."""
    dates = []

    def take(m):
        mo, d = int(m.group(1)), int(m.group(2))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            dates.append((mo, d))
        return " "
    def rng(m):  # 9月7日-13, 9月28日-10月2日
        take2 = lambda mo, d: dates.append((int(mo), int(d))) if 1 <= int(mo) <= 12 and 1 <= int(d) <= 31 else None
        take2(m.group(1), m.group(2))
        take2(m.group(3) or m.group(1), m.group(4))
        return " "
    z = re.sub(r"(?<![\d.])(\d{1,2})月(\d{1,2})日?\s*[-–‒—~～至到]\s*(?:\d{4}年)?(?:(\d{1,2})月)?(\d{1,2})(?![\d.年月])日?", rng, z)
    def days(m):  # 6月7日、14 / 2月4日、6、10: more days of that month
        for d in [m.group(2)] + re.findall(r"\d+", m.group(3)):
            take2 = (int(m.group(1)), int(d))
            if 1 <= take2[0] <= 12 and 1 <= take2[1] <= 31:
                dates.append(take2)
        return " "
    z = re.sub(r"(?<![\d.])(\d{1,2})月(\d{1,2})日((?:\s*[、,，及和]\s*\d{1,2}(?![\d.例人名件起國月]))+)", days, z)
    z = re.sub(r"(?<![\d.])(\d{1,2})月(\d{1,2})日", take, z)
    z = re.sub(r"(?<![\d.個])\d{1,2}(?=\s*月)", " ", z)
    z = re.sub(r"(?<=日)(?:\s*[、,，及和]\s*\d{1,2}(?![\d.例人名件起國]))+", " ", z)  # 6月7日、14: more days of that month
    z = re.sub(r"(?<![\d.月])\d{1,2}\s*[-–‒—~～至到]\s*\d{1,2}\s*日(?!內|以內|以上|前|後|間|期間|起|齡)", " ", z)  # 20-21日
    z = re.sub(r"(?<![\d.])(?<!\d月)\d{1,2}\s*日(?!內|以內|以上|前|後|間|期間|起|齡)", " ", z)  # 16日, 同月24日 (month named before)
    return z, dates


def _en_dates(e: str) -> tuple[str, list[tuple[int, int]]]:
    dates = []

    def take(mo_name, d):
        d = int(d)
        if 1 <= d <= 31:
            dates.append((_MONTHS.index(mo_name.capitalize()) + 1, d))
        return " "
    D, TO, M = r"(\d{1,2})(?:st|nd|rd|th)?", r"\s*(?:–|-|‒|—|to|until|and)\s*", rf"({_MON_RX})"
    e = re.sub(rf"(?<![\d.]){D}\s+(?:of\s+)?{M}(?:,?\s+\d{{4}})?{TO}{D}\s+(?:of\s+)?{M}\b",
               lambda m: take(m.group(2), m.group(1)) + take(m.group(4), m.group(3)), e)
    e = re.sub(rf"\b{M}\s+{D}(?:,?\s+\d{{4}})?{TO}{M}\s+{D}\b", lambda m: take(m.group(1), m.group(2)) + take(m.group(3), m.group(4)), e)
    e = re.sub(rf"(?<![\d.])((?:\d{{1,2}}(?:st|nd|rd|th)?,\s*)+\d{{1,2}}(?:st|nd|rd|th)?,?\s+and\s+\d{{1,2}}(?:st|nd|rd|th)?)\s+{M}\b",
               lambda m: "".join(take(m.group(2), d) for d in re.findall(r"\d+", re.sub(r"(?<=\d)(?:st|nd|rd|th)", "", m.group(1)))), e)  # 4, 6 and 10 February
    e = re.sub(rf"(?<![\d.]){D}{TO}{D}\s+(?:of\s+)?{M}\b", lambda m: take(m.group(3), m.group(1)) + take(m.group(3), m.group(2)), e)
    e = re.sub(rf"\b{M}\s+{D}{TO}{D}\b(?!\s*(?:%|cases|deaths))", lambda m: take(m.group(1), m.group(2)) + take(m.group(1), m.group(3)), e)
    e = re.sub(rf"(?<![\d.])(?<![Ww]eek )(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({_MON_RX})\b", lambda m: take(m.group(2), m.group(1)), e)  # not "week 3 of January"
    e = re.sub(rf"\b({_MON_RX})\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?!\s*(?:%|cases|deaths))", lambda m: take(m.group(1), m.group(2)), e)

    def dmy(m):  # 10/10/2026: either order
        a, b = int(m.group(1)), int(m.group(2))
        for mo, d in ((a, b), (b, a)):
            if 1 <= mo <= 12 and 1 <= d <= 31:
                dates.append((mo, d))
        return " "
    e = re.sub(r"(?<![\d./])(\d{1,2})/(\d{1,2})/(?:19|20)\d{2}(?![\d/])", dmy, e)
    return e, dates


def date_notes(src, text) -> list[str]:
    """Dates (month and day) of the Chinese that the English does not give as that date (12/16 → December 19), and the
    numbers outside dates that the English has only inside a date (12/16 … 16例死亡 → "December 16", the 16 deaths
    dropped)."""
    z, e = _norm(str(src or ""), True), _norm(str(text or ""), False)
    z2, zd = _zh_dates(z)
    e2, ed = _en_dates(e)
    out = [f"date {_MONTHS[mo - 1]} {d} not in the English" for mo, d in dict.fromkeys(zd)
           if (mo, d) not in ed and re.search(rf"\b{_MONTHS[mo - 1]}\b", e)]   # month missing altogether: number_notes
    et = set(_tokens(e2))
    low = e2.lower()
    for n in dict.fromkeys(_tokens(z2)):
        if n in et or _YEAR.fullmatch(n) or n not in set(_tokens(e)):
            continue  # a number missing everywhere is number_notes' job
        if n.isdigit() and int(n) <= 20 and re.search(rf"\b(?:{_WORDS[int(n)]}|{_ORD[int(n)]}|{_WORD_EXTRA.get(int(n), '_')})(?:-?fold)?\b", low):
            continue
        out.append(f"number {n} only as part of a date in the English")
    return out


def number_change_notes(src, text, text_zh: bool = False, rounding: bool = False) -> list[str]:
    """Every number rule beyond number_notes, for a text written from the Chinese `src`: added numbers, decimals,
    qualifiers, count / noun, none / some, ordinals."""
    out = (added_number_notes(src, text, True, text_zh, rounding) + decimal_notes(src, text, text_zh) + qualifier_notes(src, text, text_zh)
           + count_noun_notes(src, text, text_zh) + none_count_notes(src, text, text_zh))
    return list(dict.fromkeys(out))


def translation_number_notes(zh, en) -> list[str]:
    """number_change_notes plus date_notes and ordinal_notes: a full translation keeps its dates, the numbers beside
    them and its ordinals."""
    return list(dict.fromkeys(number_change_notes(zh, en) + date_notes(zh, en) + ordinal_notes(zh, en)))


def risk_notes(zh, en) -> list[str]:
    """Everything that blocks a translation: numbers and months (number_notes), polarity (polarity_notes), units /
    durations / ratios (unit_notes), contact details (contact_notes), obligation and prohibition (obligation_notes),
    area / number attribution (attribution_notes), countries dropped or added (place_notes), level words and warning
    colours (level_notes), rate denominators (rate_notes) and an empty or untranslated English, or one that still
    carries Chinese characters (form_notes)."""
    zh, en = html.unescape(str(zh or "")), html.unescape(str(en or ""))  # &nbsp; / &#49; are the characters they name
    form = form_notes(zh, en)
    if form and form[0] == "the English is empty":
        return form
    return list(dict.fromkeys(form + number_notes(zh, en) + translation_number_notes(zh, en) + polarity_notes(zh, en)
                              + unit_notes(zh, en) + contact_notes(zh, en) + obligation_notes(zh, en)
                              + attribution_notes(zh, en) + pairing_notes(zh, en) + place_notes(zh, en) + level_notes(zh, en)
                              + rate_notes(zh, en)))


def summary_notes(zh, summary, lang: str) -> list[str]:
    """A summary may leave facts out, but must not reverse or change them (lang "en" or "zh"): reversals (陰性 ↔
    positive, increase ↔ decrease), and every number it gives must be one of CDC's, with the same decimal, qualifier
    and noun (number_change_notes); a death count against CDC's "no deaths" too; and every count beside the place,
    year and disease CDC gives it (pairing_notes, #53 round 6: 泰國45例、越南120例 is never "Thailand 120, Vietnam 45")."""
    zh, summary = html.unescape(str(zh or "")), html.unescape(str(summary or ""))
    left = leftover_chinese_notes(summary) if lang == "en" else []  # an English summary carries no Chinese either
    return list(dict.fromkeys(left + _flips(zh, summary, lang == "zh") + added_place_notes(zh, summary, lang == "zh") + [
        n for n in number_change_notes(zh, summary, lang == "zh", rounding=True) if not n.startswith("decimal ")]
        + pairing_notes(zh, summary, lang == "zh")))


def overview_notes(source, zh, en) -> list[str]:
    """A country's AI overview (#53): every number of the Chinese and of the English overview must come from what it
    was written from (`source`: the notices' dates, summaries and CDC text, and the notice count), with the same
    qualifier and noun, and no reversal (summary_notes). The two languages are written side by side from the same
    notices, not one from the other, so each is checked against the source and may leave different things out."""
    source, zh, en = str(source or ""), str(zh or ""), str(en or "")
    out = [f"Chinese overview: {n}" for n in summary_notes(source, zh, "zh")]
    out += [f"English overview: {n}" for n in summary_notes(source, en, "en")]
    return list(dict.fromkeys(out))


def digest_checks(headline, description, t: dict | None) -> list[tuple[str, list[str]]]:
    """[(field, notes)] for a stored or proposed translation `t` of a CDC epidemic digest: headline_en and
    description_en get every rule (risk_notes), the summaries summary_notes (a summary may leave facts out, but not
    reverse, change or re-pair them).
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


# ---- reasons in plain words for the people who review held items (#53 round 5: review --out worksheet)
_EXPLAIN = [
    # (pattern of a note, Chinese, English); {n} etc. come from the pattern's named groups
    (r"number (?P<n>[\d.]+) not in the English", "中文的數字 {n} 在英文裡找不到", "The number {n} in the Chinese is missing from the English"),
    (r"number (?P<n>[\d.]+) in the (?P<w>English|summary), not in the Chinese source",
     "譯文多了中文公告沒有的數字 {n}", "The translation has the number {n}, which the CDC notice does not"),
    (r"month (?P<n>\d+) \((?P<m>\w+)\) not in the English", "中文的 {n} 月在英文裡找不到", "Month {n} ({m}) is missing from the English"),
    (r"decimal (?P<n>[\d.]+) not in the (?:English|summary)", "小數 {n} 在譯文裡不同或缺少", "The decimal {n} is changed or missing"),
    (r"(?P<n>[\d.]+): (?P<a>.+?) in the Chinese, (?P<b>.+?) in the (?:English|summary)",
     "數字 {n} 的「超過／至少」與「最多／將近」意思相反", "For {n}, the Chinese says \"{a}\" but the translation says \"{b}\""),
    (r"(?P<n>[\d.]+) counts (?P<a>\w+)s in the Chinese, (?P<b>\w+)s in the (?:English|summary)",
     "數字 {n} 在中文與譯文中計算的對象不同（病例／死亡）", "{n} counts {a}s in the Chinese but {b}s in the translation"),
    (r"no deaths in the Chinese, a death count in the English", "中文寫無死亡，英文卻有死亡數", "The Chinese says no deaths; the English gives a death count"),
    (r"deaths in the Chinese, no deaths in the English", "中文有死亡，英文卻寫無死亡", "The Chinese reports deaths; the English says no deaths"),
    (r"date (?P<d>.+) not in the English", "日期 {d} 在英文裡不同或缺少", "The date {d} is changed or missing in the English"),
    (r"number (?P<n>[\d.]+) only as part of a date in the English", "數字 {n} 在英文裡只出現在日期中（原本的數量不見了）",
     "{n} appears in the English only inside a date (the count itself is missing)"),
    (r"第(?P<n>\d+) \(the (?P<o>\w+)\) in the Chinese, a count of \d+ in the English", "中文「第{n}」是序數，英文寫成數量",
     "\"第{n}\" means the {o}; the English makes it a count"),
    (r"(?P<n>[\d.]+) (?P<u>.+?) in the Chinese, not with that unit in the English", "中文的「{n}」單位（{u}）在英文裡不同",
     "{n} is in {u} in the Chinese, with another unit in the English"),
    (r"(?P<k>web address|e-mail|phone / hotline number) (?P<v>.+) not in the English", "聯絡資訊 {v} 在英文裡缺少或不同",
     "The {k} {v} is missing or different in the English"),
    (r"(?P<n>[\d.]+) is about (?P<a>.+?) in the Chinese, about (?P<b>.+?) in the English", "數字 {n} 在中文屬於「{a}」，英文寫成「{b}」",
     "{n} belongs to {a} in the Chinese but to {b} in the English"),
    (r"(?P<n>[\d.]+) belongs to (?P<a>.+?) in the Chinese source, to (?P<b>.+?) in the (?:summary|English)",
     "公告中數字 {n} 屬於「{a}」，摘要／譯文卻寫成「{b}」的（數字與國家、地區、年份或疾病配錯）",
     "In the CDC notice {n} belongs to {a}; the summary or translation gives it to {b} (numbers and places, years or "
     "diseases mismatched)"),
    (r"place (?P<p>.+) in the Chinese, not in the English", "中文提到的「{p}」在英文裡不見了", "{p} in the Chinese is missing from the English"),
    (r"place (?P<p>.+) in the (?:English|summary), not in the Chinese(?: source)?", "譯文提到中文公告沒有的「{p}」（可能是別則公告的譯文）",
     "The translation names {p}, which the CDC notice does not (it may be another notice's translation)"),
    (r"Level (?P<n>\d) is called (?P<a>\w+), the English says (?P<b>\w+)", "第 {n} 級應為「{a}」，英文寫成「{b}」",
     "Level {n} is \"{a}\"; the English says \"{b}\""),
    (r"level (?P<b>\w+) in the English, level (?P<n>[\d/]+) in the Chinese", "英文的等級名稱「{b}」與中文的第 {n} 級不符",
     "The English level \"{b}\" does not match level {n} in the Chinese"),
    (r"warning colour (?P<a>\S+) in the Chinese, (?P<b>\S+) in the English", "警示顏色不同：中文 {a}、英文 {b}",
     "Warning colour differs: {a} in the Chinese, {b} in the English"),
    (r"rate per (?P<d>[\d,]+) in the Chinese, not in the English", "中文的比率基準「每 {d}」在英文裡不同或缺少",
     "The rate \"per {d}\" is missing or different in the English"),
    (r"the English is empty", "英文是空的", "The English is empty"),
    (r"the English is mostly Chinese.*", "英文大部分仍是中文（未翻譯）", "The English is mostly Chinese (not translated)"),
    (r"Chinese left in the English \((?P<p>.+)\)", "英文裡留有中文「{p}」（地名或病名應寫成英文）",
     "The English still contains Chinese ({p}): the place or disease name should be in English"),
    (r"double negation .*", "中文是雙重否定（並非無／不無＝仍有可能），英文寫成單純的「沒有」",
     "The Chinese is a double negative (still possible); the English says a plain no"),
    (r"(?P<a>.+?) in the Chinese, (?P<b>.+?) in the translation", "中文為「{a}」，譯文卻是「{b}」（意思相反）",
     "The Chinese says {a}; the translation says {b} (the opposite)"),
    (r"(?P<a>.+?) in the Chinese, not in the English", "中文的「{a}」在英文裡不見了", "{a} in the Chinese is missing from the English"),
    (r"(?P<a>.+?) in the English, not in the Chinese", "英文多了中文沒有的「{a}」", "The English adds {a}, which the Chinese does not say"),
]


def explain_note(note: str) -> tuple[str, str, list[str]]:
    """(plain Chinese, plain English, fragments to show) for one note of the checks above. A note of an overview
    starts with "Chinese overview: " / "English overview: ". Unknown notes are returned as they are."""
    note = str(note or "")
    pre_zh = pre_en = ""
    m = re.match(r"(Chinese|English) overview: (.*)", note)
    if m:
        pre_zh, pre_en, note = ("中文概況：" if m.group(1) == "Chinese" else "英文概況："), f"{m.group(1)} overview: ", m.group(2)
    for pat, zh, en in _EXPLAIN:
        mm = re.fullmatch(pat, note)
        if mm:
            g = {k: v for k, v in mm.groupdict().items() if v is not None}
            frags = [v for k, v in g.items() if k in ("n", "d", "v", "p", "m")]
            frags += re.findall(r"[\u4e00-\u9fff]+", note)
            return pre_zh + zh.format(**g), pre_en + en.format(**g), list(dict.fromkeys(f for f in frags if f))
    return pre_zh + note, pre_en + note, []
