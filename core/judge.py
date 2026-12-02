"""いま先生がどのページを説明しているかの判定(録音・画面とは切り離した純粋な処理)"""

from collections import Counter, deque
from dataclasses import dataclass

import numpy as np

import config
from core.spoken import find_spoken_page


def is_near(page, base):
    """page が base(今のページ)の1つ前〜AHEAD_PAGES先に入っているか"""
    return base is None or base - 1 <= page <= base + config.AHEAD_PAGES


def adjust_scores(scores, base):
    """今のページ周辺に加点したスコアを返す(base が未確定なら何もしない)"""
    adjusted = np.array(scores, dtype=float).copy()
    if base is None:
        return adjusted
    n = len(adjusted)
    adjusted[base] += config.BONUS_CURRENT
    for p in range(base + 1, min(base + config.AHEAD_PAGES + 1, n)):
        adjusted[p] += config.BONUS_AHEAD
    if base - 1 >= 0:
        adjusted[base - 1] += config.BONUS_BEHIND
    return adjusted


@dataclass
class Decision:
    """1回の発言についての判定結果"""
    top1: int              # 加点後の1位のページ
    best: list             # 加点後の上位 TOP_K ページ
    scores: np.ndarray     # 加点後のスコア(表示用)
    cos_max: float         # 加点前の類似度の最高値
    hits: int              # スライドの用語が何種類出たか
    short: bool            # 短すぎて判定に使わなかったか
    off_span: bool         # 「スライドと関係の薄い話」だったか
    switched: bool         # この発言でページ(またはスライド外)が切り替わったか
    confirmed: object      # 判定後の確定ページ(None = スライド外)
    spoken: object = None  # 先生が口にしたスライド番号で切り替えた/確かめたページ
    reason: object = None  # 切り替えた理由 "votes"(類似度)/"spoken"(番号)/"rescue"(迷子から復帰)/"off"


class PageJudge:
    """
    confirmed:いま確定しているページ(0始まり)。None = スライド外/未確定
    anchor   :最後に確定したページ(スライド外の間も、戻ってくる先の目安として残す)
    home     :先生が遠くのページへ「寄り道」した時の、元のページ(戻ってくる先)
    """

    def __init__(self, deck, start_page=None):
        self.deck = deck
        self.confirmed = start_page
        self.anchor = start_page
        self.off_streak = 0
        self.history = deque(maxlen=config.WINDOW)   # 直近の「1位のページ」
        self.recent = deque(maxlen=max(config.RESCUE_WINDOW, 1))   # 直近の加点後スコア
        self.miss = 0            # 今のページが上位 TOP_K に入らなかった回数(続けて)
        self.home = None
        self.detour_left = 0     # 寄り道の記憶を残す残りの発言数

    # ---- 近いページか(寄り道中は、元のページの近くも「近い」とみなす)----
    def _in_detour(self):
        return self.home is not None and self.detour_left > 0

    def _near(self, page):
        if is_near(page, self.anchor):
            return True
        return self._in_detour() and is_near(page, self.home)

    def _scores(self, raw):
        scores = adjust_scores(raw, self.anchor)
        if self._in_detour():                    # 元のページへ戻るのも優遇する
            scores = np.maximum(scores, adjust_scores(raw, self.home))
        return scores

    def _move(self, page):
        """ページを確定する(元のページの近くへ戻ったら、寄り道の記憶は消す)"""
        if self._in_detour() and abs(page - self.home) <= config.AHEAD_PAGES + 1:
            self.home, self.detour_left = None, 0
        self.confirmed = self.anchor = page
        self.miss = 0

    def judge(self, text, raw):
        """発言の文字と、各スライドとの類似度(加点前)から、ページを判定する"""
        if self.detour_left > 0:
            self.detour_left -= 1
        scores = self._scores(raw)
        best = [int(i) for i in np.argsort(scores)[::-1][:config.TOP_K]]
        top1 = best[0]

        # スライドに沿った話か:類似度が低く、スライドの用語も出てこなければ「スライド外」
        cos_max = float(np.max(raw))
        hits = self.deck.term_hits(text, self.anchor, int(np.argmax(raw)))
        short = len(text) < config.MIN_JUDGE_CHARS
        off_span = (config.OFF_SLIDE_DETECT and not getattr(self.deck, "sparse", False) and not short
                    and cos_max < config.OFF_COS and hits == 0)

        switched, reason = False, None
        spoken = None
        if config.SPOKEN_PAGE:
            # 先生が言う番号は「PDFのページ」。レジュメを項目に分けた時は、そのページの最初の項目へ
            n_pages = getattr(self.deck, "pdf_pages", len(self.deck))
            spoken = find_spoken_page(text, n_pages)
            if spoken is not None and hasattr(self.deck, "unit_of_page"):
                spoken = self.deck.unit_of_page(spoken, near=self.anchor)
        if spoken is not None:
            # 「34枚目のスライドに進んでください」:類似度より先生の言葉を優先して、すぐ確定する
            off_span = False
            self.off_streak = 0
            self.history.clear()
            self.history.append(spoken)
            if spoken != self.confirmed:
                far = self.anchor is not None and not self._near(spoken)
                if far and not self._in_detour():
                    # 遠くのページへの寄り道(「7枚目のスライドに戻ります」)。元のページを覚えておく
                    self.home, self.detour_left = self.anchor, config.DETOUR_SPANS
                self._move(spoken)
                switched, reason = True, "spoken"
            self.miss = 0
        elif short:
            pass                                 # 短すぎる発言は、判定に使わない
        elif off_span:
            self.off_streak += 1
            if self.confirmed is not None and self.off_streak >= config.OFF_STREAK:
                self.confirmed = None            # スライド外に切り替え
                self.history.clear()
                switched, reason = True, "off"
        else:
            self.off_streak = 0
            self.recent.append(scores)
            # 安定判定:近いページは MIN_WINS 回、遠いページは WINDOW 回すべて1位で確定
            self.history.append(top1)
            page, wins = Counter(self.history).most_common(1)[0]
            need = config.MIN_WINS if self._near(page) else config.WINDOW
            if wins >= need and page != self.confirmed:
                self._move(page)
                switched, reason = True, "votes"
            elif config.RESCUE and self.confirmed is not None:
                switched = self._rescue(best)
                reason = "rescue" if switched else None

        return Decision(top1, best, scores, cos_max, hits, short, off_span,
                        switched, self.confirmed, spoken, reason)

    def _rescue(self, best):
        """迷子からの復帰:今のページが何回も続けて上位に入らないのに、1位がばらばらで
        どのページも確定できない時は、直近のスコアの合計がいちばん高い「近いページ」へ移る"""
        self.miss = 0 if self.confirmed in best else self.miss + 1
        if self.miss < config.RESCUE_AFTER or len(self.recent) < config.RESCUE_WINDOW:
            return False
        total = np.sum(list(self.recent)[-config.RESCUE_WINDOW:], axis=0)
        bases = [self.anchor] + ([self.home] if self._in_detour() else [])
        cands = {p for b in bases
                 for p in range(max(0, b - 1), min(len(total), b + config.RESCUE_AHEAD + 1))}
        page = max(cands, key=lambda p: total[p])
        if page == self.confirmed:
            return False
        self._move(page)
        self.history.clear()
        return True

    # ---- 手動の操作 ----
    def set_page(self, page):
        self.confirmed = self.anchor = page
        self.off_streak = 0
        self.history.clear()
        self.miss = 0
        self.home, self.detour_left = None, 0

    def set_off(self):
        self.confirmed = None
        self.history.clear()

    def reset(self):
        """中断をまたいだ判定は持ち越さない"""
        self.history.clear()
        self.recent.clear()
        self.off_streak = 0
        self.miss = 0
