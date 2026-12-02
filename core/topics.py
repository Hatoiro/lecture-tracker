"""話題の自動区切り(資料がない授業や、1枚のスライド・レジュメで長く話す授業のため)

発言(1回の録音分)ごとの「意味のベクトル」を、いまの話題の中心と比べて、
似ている度がはっきり下がったところを、新しい話題の始まりとみなす。

・「はっきり下がった」の基準は、授業ごとに変える(これまでの似ている度の平均・ばらつきから決める)。
  先生や科目によって、話の似かたの水準が違うため
・1回だけ下がっても区切らない(たまたまの脱線・質問)。2回続けて下がったら区切る。
  「次に」「続いて」「2つ目は」など、話題を変える言い方があれば1回で区切る
・短すぎる話題は作らない(TOPIC_MIN_SEC)。長すぎる話題は区切る(TOPIC_MAX_SEC)
"""

import math
import re
from collections import Counter, deque

import numpy as np

import config
from core.text import REPEAT_RE

# 話題を変える時の言い方(発言の書き出し付近に出てきたら、区切りやすくする)
CUE_RE = re.compile(r"次に|次は|続いて|ここから(?:は|が)|本題|[0-9０-９一二三四五六七八九]つ目|最後に|話を(?:変え|戻)"
                    r"|第[0-9０-９一二三四五六七八九十]+[章節]|では(?:、)?(?:次|今日)|それでは(?:、)?(?:次|今日)")


def has_cue(text, head=30):
    return bool(CUE_RE.search(text[:head]))


class TopicSegmenter:
    def __init__(self):
        self.vecs = []                     # いまの話題の発言のベクトル
        self.sims = deque(maxlen=300)      # これまでの「似ている度」(授業ごとの基準を作る材料)
        self.pending = None                # 似ている度が下がった直前の発言 (ベクトル, 時刻)
        self.start = None                  # いまの話題が始まった時刻

    def reset(self, vecs=(), start=None):
        """新しい話題を始める(ページが切り替わった時、手動で区切った時など)"""
        self.vecs = [v for v in vecs if v is not None]
        self.pending = None
        self.start = start

    def threshold(self):
        if len(self.sims) < config.TOPIC_WARMUP:
            return config.TOPIC_SIM
        x = np.array(self.sims)
        return float(x.mean() - config.TOPIC_Z * x.std())

    def feed(self, vec, text, t):
        """発言1つを受け取る。戻り値:新しい話題を何件前の発言から始めるか
        0 = 区切らない / 1 = この発言から / 2 = 1つ前の発言から"""
        if self.start is None:
            self.start = t
        if not self.vecs:
            self.vecs.append(vec)
            return 0
        recent = np.mean(self.vecs[-config.TOPIC_RECENT:], axis=0)
        center = recent / (np.linalg.norm(recent) + 1e-9)
        sim = float(np.dot(vec, center))
        thr = self.threshold()
        self.sims.append(sim)
        low = sim < thr
        age = lambda when: (when - self.start).total_seconds()

        cut = 0
        if age(t) >= config.TOPIC_MAX_SEC:
            cut = 1                                         # 長すぎる話題は区切る
        elif low and has_cue(text) and age(t) >= config.TOPIC_MIN_SEC:
            cut = 1                                         # 「次に〜」で話が変わった
        elif low and self.pending is not None and age(self.pending[1]) >= config.TOPIC_MIN_SEC:
            cut = 2                                         # 2回続けて似ていない:1つ前から新しい話題
        if cut:
            if cut == 2:
                self.reset([self.pending[0], vec], self.pending[1])
            else:
                self.reset([vec], t)
            return cut
        if low:
            if self.pending is not None:                    # 下がったままだが、まだ短い:中心に入れていく
                self.vecs.append(self.pending[0])
            self.pending = (vec, t)
        else:
            if self.pending is not None:                    # 1回だけの脱線だった
                self.vecs.append(self.pending[0])
                self.pending = None
            self.vecs.append(vec)
        return 0


# ---------------- 話の中から、話題のキーワードを選ぶ ----------------
TERM_RE = re.compile(r"[一-龥々]{2,}|[ァ-ヶー]{3,}|[A-Za-z][A-Za-z0-9]{2,}")
STOP = set("""
皆さん 今日 本日 先生 大学 授業 講義 説明 問題 場合 自分 必要 部分 最初 最後 意味 内容 質問 今回 前回 次回
時間 資料 関係 一番 非常 本当 全部 結構 普通 最近 前提 可能 具体的 基本的 実際 時代 世界 日本 人間 一緒
スライド ページ レジュメ オッケー ポイント パターン イメージ ケース レベル テーマ 話題 方法 状態 結果 理由
感じ 程度 大体 確認 皆様 自体 言葉 名前 理解 説明 状況 部分 一方 他方 以上 以下 前後 左右 今後 現在 将来
""".split())


def usable(t):
    """キーワードに使える言葉か(よくある言葉・数字入り・長すぎ・繰り返し・小文字だけの英語は除く)"""
    if t in STOP or len(t) > 16 or any(c.isdigit() for c in t) or REPEAT_RE.search(t):
        return False
    if t.isascii() and not any(c.isupper() for c in t):   # 英語は略語・固有名詞(NPV, VaR など)だけ
        return False
    return True


def transcript_keywords(text, others=(), limit=None):
    """text(話題1つ分の書き起こし)に特有の言葉を、多い順に返す
    others:ほかの話題の書き起こし(どの話題にも出てくる言葉は下げる)"""
    limit = limit or config.KEYWORDS
    tf = Counter(t for t in TERM_RE.findall(text) if usable(t))
    if not tf:
        return []
    docs = [set(TERM_RE.findall(o)) for o in others]
    n = len(docs) + 1
    score = {t: c * math.log((n + 1) / (sum(t in d for d in docs) + 1)) * (1 + 0.1 * min(len(t), 6))
             for t, c in tf.items() if c >= 2 or len(t) >= 5}
    picked = []
    for t in sorted(score, key=score.get, reverse=True):
        if score[t] <= 0:
            break
        if any(t in p or p in t for p in picked):          # 長い言葉と重なる短い言葉は省く
            continue
        picked.append(t)
        if len(picked) >= limit:
            break
    return picked
