"""High-risk fact checks for machine translations (#53): numbers, months and polarity of the Chinese source that
must survive in the English. Used by import_translations.py (routine imports) and gemini.py (pipeline translations);
an item with a note is not published until the English is fixed or a person accepts it (import_translations.py
--accept)."""
from __future__ import annotations

import re
import unicodedata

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
    zh = re.sub(r"(?<=\d)\s+(?=[萬億千百\d])|(?<=[萬億])\s+(?=\d)", "", zh)
    zh = re.sub(r"(?<![\d.])(1[01]\d)(?=年)", lambda m: str(int(m.group(1)) + 1911), zh)
    zh = re.sub(r"(?<![\d.])(\d+)\s*(歲|年|個|天|小時)半", lambda m: f"{m.group(1)}.5{m.group(2)}", zh)  # 4歲半 → 4.5歲
    zh = _years(zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)億(?:(\d+(?:\.\d+)?)萬)?", lambda m: str(int(round(float(m.group(1)) * 1e8 + float(m.group(2) or 0) * 1e4))), zh)
    zh = re.sub(r"(\d+)(?=\s*[-~～至到]\s*\d+成)", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+)成", lambda m: f"{int(m.group(1)) * 10}%", zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)千萬", lambda m: str(int(round(float(m.group(1)) * 10_000_000))), zh)
    zh = re.sub(r"(\d+)千(\d)百", lambda m: str(int(m.group(1)) * 1000 + int(m.group(2)) * 100), zh)  # 5千8百 → 5800
    zh = re.sub(r"(\d+)萬(\d)千", lambda m: str(int(m.group(1)) * 10000 + int(m.group(2)) * 1000), zh)
    zh = re.sub(r"(\d+(?:\.\d+)?)(?=\s*[-~～至到]\s*\d+(?:\.\d+)?([萬千百]))", r"\1\2", zh)  # 2.4-2.8萬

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
    ("weeks", r"(?:週|周|星期)(?!年|期)", r"weeks?|-week|wk"),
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
_GE_ZH_POST = r"^\s*(?:[例人名位家起件天日週周個月年歲倍%]|萬|千)?\s*(?:以上|餘|多(?=[例人名位家起件萬千]|$))"
_LE_ZH_POST = r"^\s*(?:[例人名位家起件天日週周個月年歲倍%]|萬|千)?\s*(?:以下|未滿)"
_GE_EN_PRE = (r"(?:\bover|\bmore than|\babove|\bexceed(?:ing|ed|s)?|\bat least|\bupwards of|\bin excess of|\bno fewer than|"
              r"\bno less than|\bgreater than|\bhigher than|\bbeyond|\btop(?:ped|ping)?|≥|>)\s*$")
_LE_EN_PRE = (r"(?:\bnearly|\balmost|\bclose to|\bup to|\bat most|\bfewer than|\bless than|\bunder|\bbelow|\bno more than|"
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
    durations / ratios (unit_notes), contact details (contact_notes), obligation and prohibition (obligation_notes)
    and area / number attribution (attribution_notes)."""
    zh, en = str(zh or ""), str(en or "")
    return list(dict.fromkeys(number_notes(zh, en) + translation_number_notes(zh, en) + polarity_notes(zh, en) + unit_notes(zh, en)
                              + contact_notes(zh, en) + obligation_notes(zh, en) + attribution_notes(zh, en)))


def summary_notes(zh, summary, lang: str) -> list[str]:
    """A summary may leave facts out, but must not reverse or change them (lang "en" or "zh"): reversals (陰性 ↔
    positive, increase ↔ decrease), and every number it gives must be one of CDC's, with the same decimal, qualifier
    and noun (number_change_notes); a death count against CDC's "no deaths" too."""
    zh, summary = str(zh or ""), str(summary or "")
    return list(dict.fromkeys(_flips(zh, summary, lang == "zh") + [
        n for n in number_change_notes(zh, summary, lang == "zh", rounding=True) if not n.startswith("decimal ")]))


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
