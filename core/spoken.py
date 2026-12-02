"""先生が口にしたスライドの番号を聞き取る
例:「34枚目のスライドに進んでください」「今17枚目のスライド」→ そのページへ切り替える合図
  「以前9枚目のスライドでご紹介した」「18枚目以降」→ 過去・先のページに触れているだけなので使わない"""

import re

import config

KANJI_DIGIT = {"〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
               "六": 6, "七": 7, "八": 8, "九": 9}
NUM = r"[0-9０-９]{1,3}|[〇零一二三四五六七八九十百]{1,6}"

# 「N枚目(の)スライド」「スライド(の)N枚目」「Nページ目(の)スライド」「N枚目」
PATTERNS = [
    re.compile(rf"(?P<n>{NUM})\s*(?:枚目|ページ目?)\s*の?\s*スライド"),
    re.compile(rf"スライド\s*の?\s*(?P<n>{NUM})\s*(?:枚目|ページ目?)"),
    re.compile(r"スライド\s*(?P<n>[0-9０-９]{1,3})\s*番"),        # 「スライドの一番下」は数えない
    re.compile(rf"(?P<n>{NUM})\s*枚目"),
]

# 切り替えの合図になる言い方(直後):「に進んで」「に戻ります」「を見て」「へ」…
AFTER_SWITCH = re.compile(r"^\s*(?:の?スライド)?\s*(?:に|へ|を|では|です|になります|ですね|で、)")
# 切り替えの合図になる言い方(直前):「今」「この」「さて」「早速」「では」…
BEFORE_SWITCH = re.compile(r"(?:今|いま|この|さて|早速|では|それでは|次は|じゃあ)\s*$")
# 過去・先のページに触れているだけの言い方
BEFORE_REJECT = re.compile(r"(?:以前は?|先程の?|先ほどの?|前回の?|前の|さっきの?|昨年の?)\s*$")
NOW_BEFORE = re.compile(r"(?:今|いま|この)\s*$")
AFTER_FAR = re.compile(r"^\s*(?:の?スライド)?\s*(?:以降|以前|以外|まで)")   # 範囲を言っているだけ
AFTER_REJECT = re.compile(r"^\s*(?:の?スライド)?\s*(?:以降|以前|以外|で(?:ご)?紹介|でお話|で説明|でやっ|の\d|の[一二三四五六七八九]番|まで)")


def to_int(s):
    """「34」「３４」「三十四」「百二」を数にする。読めなければ None"""
    s = s.translate(str.maketrans("０１２３４５６７８９", "0123456789"))
    if s.isdigit():
        return int(s)
    total, cur = 0, 0
    for ch in s:
        if ch in KANJI_DIGIT:
            cur = KANJI_DIGIT[ch]
        elif ch == "十":
            total += (cur or 1) * 10
            cur = 0
        elif ch == "百":
            total += (cur or 1) * 100
            cur = 0
        else:
            return None
    return total + cur


def find_spoken_page(text, n_pages):
    """発言の中で「このページに切り替える」と読める最後のスライド番号(0始まり)。なければ None"""
    found = None
    taken = []
    for pat in PATTERNS:
        for m in pat.finditer(text):
            if any(a <= m.start() < b for a, b in taken):   # 同じ箇所を2つの書き方で数えない
                continue
            taken.append((m.start(), m.end()))
            num = to_int(m.group("n"))
            if num is None:
                continue
            page = num - 1 + config.SLIDE_NUMBER_OFFSET
            if not 0 <= page < n_pages:
                continue
            before, after = text[max(0, m.start() - 8):m.start()], text[m.end():m.end() + 10]
            if BEFORE_REJECT.search(before) or AFTER_FAR.match(after):
                continue
            # 「今」「この」が前にあれば、いま映っているスライドの話(「この23枚目のスライドでやっている」)
            if NOW_BEFORE.search(before):
                pass
            elif AFTER_REJECT.match(after):
                continue
            if BEFORE_SWITCH.search(before) or AFTER_SWITCH.match(after):
                if found is None or m.start() > found[0]:
                    found = (m.start(), page)
    return found[1] if found else None
