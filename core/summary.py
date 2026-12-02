"""AIを使わない要点の抜き出し(発言の中から、重要そうな文を選ぶだけ。文章は作らない)"""

import numpy as np

import config
from core.text import minmax, sentence_adjust, split_sentences, tidy


def extract_summary(texts, page, deck, embedder):
    """スライドの言葉との一致・話の中心性・文の良し悪しで点数をつけ、
    似た文が重ならないように上位を選ぶ。texts:発言(1回の録音分)のリスト"""
    # 発言ごとに区切る:発言をまたいで1文にしない
    sents = [x for t in texts for x in split_sentences(t)]
    if len(sents) <= config.SUMMARY_SENTENCES:
        return [tidy(s) for s in sents]

    vecs = embedder.encode(sents)
    center = vecs.mean(axis=0)
    center = center / (np.linalg.norm(center) + 1e-9)

    if page is not None and deck.bigrams:
        overlap = minmax([deck.overlap(s, page) for s in sents])
        to_slide = minmax(vecs @ deck.vecs[page])
    else:
        overlap = to_slide = np.zeros(len(sents))
    to_center = minmax(vecs @ center)

    score = (0.45 * overlap + 0.15 * to_slide + 0.20 * to_center
             + np.array([sentence_adjust(s) for s in sents]))

    # 似た文を重ねて選ばない(MMR)
    picked, cand = [], list(range(len(sents)))
    while cand and len(picked) < config.SUMMARY_SENTENCES:
        def value(i):
            red = max((float(vecs[i] @ vecs[j]) for j in picked), default=0.0)
            return score[i] - config.REDUNDANCY * red
        best = max(cand, key=value)
        picked.append(best)
        cand.remove(best)
    return [tidy(sents[i]) for i in sorted(picked)]   # 話した順に戻す
