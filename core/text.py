"""文を区切る・整える・文の良し悪しを点数にする(モデルを使わない純粋な処理)"""

import re

import numpy as np

import config

# 文の終わりとみなす場所:句点のほか、句点が付かなかった「〜ます」「〜ですね」なども
# ※ 直後に「、」が続く場合は文の途中なので切らない(「〜ですね、いわば…です。」を1文にする)
SENT_END = (r"(?<=[。！？!?])"
            r"|(?<=ですね)(?![、,。！？!?])|(?<=ますね)(?![、,。！？!?])"
            r"|(?<=ました)(?![、,。！？!?])|(?<=でした)(?![、,。！？!?])"
            r"|(?<=ます)(?![ねよがけしかの、,。！？!?])|(?<=です)(?![ねよがけしかの、,。！？!?])")


def split_sentences(text):
    """文字起こし1回分を文に区切る(長すぎる文は読点や長さで区切る)"""
    out = []
    for part in re.split(SENT_END, text):
        part = part.strip()
        if not part:
            continue
        buf = ""
        for piece in re.split(r"(?<=[、,])", part):
            # 読点もなく長すぎる部分は、長さで機械的に切る
            while len(piece) > config.MAX_SENT_LEN:
                out.append(piece[:config.MAX_SENT_LEN])
                piece = piece[config.MAX_SENT_LEN:]
            if buf and len(buf) + len(piece) > config.MAX_SENT_LEN:
                out.append(buf)
                buf = ""
            buf += piece
        if buf:
            out.append(buf)
    cleaned = [s.strip().lstrip("、,").strip() for s in out]
    return [s for s in cleaned if len(s) >= config.MIN_SENT_LEN]


# Whisper が無音・雑音の部分で作りがちな「同じ言葉の繰り返し」と、決まり文句の幻覚
REPEAT_RE = re.compile(r"(.{2,12}?)\1{2,}")             # 同じかたまりが3回以上続く(「国版の国版の国版の」)
HALLUCINATIONS = ("ご視聴ありがとうございました", "チャンネル登録", "大学の講義を教えてください",
                  "最後までご視聴", "字幕視聴ありがとう")


def clean_transcript(text):
    """文字起こしの、明らかな繰り返し・決まり文句の幻覚を取り除く(中身の言い換えはしない)"""
    text = REPEAT_RE.sub(r"\1", text)
    out = []
    for part in re.split(r"(?<=[。！？!?])", text):
        p = part.strip()
        if not p or any(h in p for h in HALLUCINATIONS):
            continue
        if out and p == out[-1]:                          # 同じ文が続いたら1つに
            continue
        out.append(p)
    return "".join(out)


def tidy(s):
    """表示用に整える:先頭の「、」を除き、「、」で終わる(途中で切れた)文は「…」にする"""
    s = s.strip().lstrip("、,").strip()
    return s[:-1] + "…" if s.endswith(("、", ",")) else s


# ---- 文の良し悪しの目安(足したり引いたりする点数) ----
CUE_WORDS = ("と呼", "といい", "と言い", "とは", "定められ", "決められ", "必要",
             "重要", "大事", "ポイント", "つまり", "要するに", "結論", "原則",
             "なぜなら", "意味", "定義", "ことになって", "になっています")
                                                       # 定義・結論・理由の言い回し
FILLER_WORDS = ("皆さん", "どうですか", "ですよね", "思いますか", "いかがで",
                "嬉しい", "お話しした", "先ほど", "繰り返し", "申し上げ", "幸いです")
FILLER_START = re.compile(r"^(えー+|ええと|あの+|まあ|はい|さて|それでは|では|次に|ここまで)")
INCOMPLETE_END = re.compile(r"[、,がはをにでとてのもへやか]$")   # 文が途中で終わっている
FRAGMENT_START = re.compile(r"^[をにがとてのもへ、,]")           # 文の途中から始まっている


def sentence_adjust(s):
    a = 0.0
    if any(w in s for w in CUE_WORDS):
        a += 0.15
    if any(w in s for w in FILLER_WORDS):
        a -= 0.25
    if FILLER_START.match(s):
        a -= 0.15
    if INCOMPLETE_END.search(s):
        a -= 0.2
    if FRAGMENT_START.match(s):
        a -= 0.2
    if len(s) < 15:
        a -= 0.2
    return a


def minmax(x):
    x = np.asarray(x, dtype=float)
    r = x.max() - x.min()
    return (x - x.min()) / r if r > 1e-9 else np.zeros_like(x)
