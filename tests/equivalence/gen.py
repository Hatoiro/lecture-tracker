"""確認用の授業(架空)を作る。資料の文字も発言も、ここで作った架空のもの"""
import json, random

TOPICS = [
    ("需要曲線", "価格が上がると需要量が減る関係を表す右下がりの曲線。所得効果と代替効果に分けて考える。"),
    ("供給曲線", "価格が上がると供給量が増える関係。限界費用曲線が供給曲線の形を決める。"),
    ("市場均衡", "需要と供給が一致する価格で取引が行われる。超過需要があれば価格は上昇する。"),
    ("価格弾力性", "価格が1パーセント変化した時の需要量の変化率。必需品は弾力性が小さい。"),
    ("消費者余剰", "支払ってもよい金額と実際の価格の差の合計。需要曲線の下側の面積で表す。"),
    ("生産者余剰", "受け取った価格と限界費用の差の合計。供給曲線の上側の面積。"),
    ("外部性", "取引の当事者以外に及ぶ影響。公害は負の外部性でピグー税で是正する。"),
    ("公共財", "非競合性と非排除性を持つ財。フリーライダー問題のため市場では過少供給になる。"),
    ("独占", "売り手が一社だけの市場。限界収入と限界費用が等しい量を選び、死荷重が生じる。"),
    ("寡占とゲーム理論", "少数の企業が互いの行動を読み合う。囚人のジレンマとナッシュ均衡で分析する。"),
    ("情報の非対称性", "売り手と買い手の情報の差。逆選択とモラルハザードが起きる。シグナリングで対処。"),
    ("国内総生産", "一定期間に国内で生み出された付加価値の合計。名目と実質を区別する。"),
]
CHAT = ["えーと、今日は出席を取りますので、カードを前に回してください。",
        "来週はレポートの締め切りがありますので注意してください、はい。",
        "ちょっと休憩しましょうか、みなさんお疲れ様です。",
        "質問がある人は手を挙げてください。では次に進みましょうか。"]


def case(seed, pages_per_topic, out):
    random.seed(seed)
    pages = []
    for t, body in TOPICS:
        for k in range(pages_per_topic):
            pages.append(f"{t}({k + 1}) {body} 例題{k + 1}:{t}を図で確認する。")
    utts, order, p = [], [], 0
    while p < len(pages):
        order.append(p)
        if random.random() < 0.1 and p > 6:
            order.append(p - 6)
        p += 1 if random.random() < 0.7 else (2 if random.random() < 0.7 else 4)
    for p in order:
        t = pages[p]
        for _ in range(random.randint(1, 5)):
            a = random.randint(0, max(0, len(t) - 30))
            utts.append(random.choice(["はい、", "つまり", "次に、", ""]) + t[a:a + random.randint(20, 60)] +
                        random.choice(["ということになります。", "ですね。", "。"]))
        if random.random() < 0.2:
            utts += random.sample(CHAT, 2)
        if random.random() < 0.15:
            utts.append(f"では、{random.randint(1, len(pages))}枚目のスライドに戻ります。")
    json.dump({"texts": pages, "mode": "slides", "units": [{"page": i, "rect": None, "title": ""} for i in range(len(pages))],
               "pdf_pages": len(pages), "utts": utts}, open(out, "w"), ensure_ascii=False)
    print(out, len(pages), "pages", len(utts), "utts")


case(1, 1, "small.json")
case(2, 2, "medium.json")
case(3, 3, "big.json")
