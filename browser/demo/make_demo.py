"""デモ用の架空の講義(スライド6枚と、話した内容の書き起こし)を作る。
内容はこのツールの説明のために作ったもので、実在の授業のものではない。
    python browser/demo/make_demo.py   → sample.pdf と script.json ができる"""
import json
from pathlib import Path

import pymupdf

HERE = Path(__file__).resolve().parent
W, H = 960, 540
NAVY = (0.05, 0.08, 0.35)
FONT = pymupdf.Font(ordering=1)          # 日本語のフォント(必要な文字だけ埋め込む)

SLIDES = [
    ("需要と供給", ["ミクロ経済学入門 第1回(デモ用の架空の講義)", "", "今日のテーマ", "・需要曲線と供給曲線", "・市場均衡", "・価格弾力性と余剰"], None),
    ("需要曲線", ["価格が上がると、需要量は減る", "・右下がりの曲線になる", "・所得効果と代替効果に分けて考える", "・価格以外の要因(所得・好み)が変わると", "  曲線そのものが移動する"], "demand"),
    ("供給曲線", ["価格が上がると、供給量は増える", "・右上がりの曲線になる", "・限界費用が供給曲線の形を決める", "・技術進歩で費用が下がると、", "  曲線は右へ移動する"], "supply"),
    ("市場均衡", ["需要と供給が一致する点", "・均衡価格と均衡数量が決まる", "・超過需要 → 価格が上がる", "・超過供給 → 価格が下がる", "・ワルラスの価格調整"], "both"),
    ("価格弾力性", ["価格が1%変わった時の、需要量の変化率", "・弾力性が大きい:ぜいたく品、代わりのある財", "・弾力性が小さい:必需品(米・電気など)", "・売上 = 価格 × 数量 への影響が変わる"], None),
    ("余剰と効率性", ["消費者余剰:払ってもよい額 − 実際の価格", "生産者余剰:受け取る価格 − 限界費用", "・均衡で、総余剰が最大になる", "・課税や価格規制は、死荷重を生む"], "surplus"),
]


def text(page, pos, s, size, color=(0, 0, 0)):
    tw = pymupdf.TextWriter(page.rect, color=color)
    tw.append(pos, s, font=FONT, fontsize=size)
    tw.write_text(page)


def chart(page, kind):
    x0, y0, x1, y1 = 600, 150, 900, 470
    page.draw_line((x0, y1), (x1, y1), color=(0, 0, 0), width=1.5)      # 横軸
    page.draw_line((x0, y1), (x0, y0), color=(0, 0, 0), width=1.5)      # 縦軸
    text(page, (x1 - 40, y1 + 22), "数量", 14)
    text(page, (x0 - 10, y0 - 10), "価格", 14)
    blue, red = (0.1, 0.3, 0.8), (0.8, 0.15, 0.15)
    if kind in ("demand", "both", "surplus"):
        page.draw_line((x0 + 20, y0 + 20), (x1 - 20, y1 - 20), color=blue, width=3)
        text(page, (x1 - 70, y1 - 30), "需要", 16, blue)
    if kind in ("supply", "both", "surplus"):
        page.draw_line((x0 + 20, y1 - 20), (x1 - 20, y0 + 20), color=red, width=3)
        text(page, (x1 - 70, y0 + 50), "供給", 16, red)
    if kind in ("both", "surplus"):
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        page.draw_circle((cx, cy), 6, color=(0, 0, 0), fill=(0, 0, 0))
        text(page, (cx + 10, cy - 10), "均衡", 14)
        page.draw_line((x0, cy), (cx, cy), color=(0.4, 0.4, 0.4), width=1, dashes="[4] 0")
    if kind == "surplus":
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        page.draw_polyline([(x0, y0 + 20), (cx, cy), (x0, cy)], color=None, fill=(0.6, 0.75, 1), fill_opacity=0.5, closePath=True)
        page.draw_polyline([(x0, cy), (cx, cy), (x0, y1 - 20)], color=None, fill=(1, 0.7, 0.7), fill_opacity=0.5, closePath=True)


def make_pdf():
    doc = pymupdf.open()
    for i, (title, lines, kind) in enumerate(SLIDES):
        page = doc.new_page(width=W, height=H)
        page.draw_rect(pymupdf.Rect(0, 0, W, 90), color=None, fill=NAVY)
        text(page, (48, 60), title, 36, (1, 1, 1))
        y = 150
        for ln in lines:
            text(page, (60, y), ln, 22 if not ln.startswith("・") else 20)
            y += 44
        text(page, (W - 60, H - 20), str(i + 1), 14, (0.4, 0.4, 0.4))
        if kind:
            chart(page, kind)
    doc.subset_fonts()
    doc.save(HERE / "sample.pdf", garbage=4, deflate=True)


# 話した内容(先生の口調の、架空の書き起こし)
SCRIPT = [
    "はい、それでは始めます。今日はミクロ経済学の一番の基本、需要と供給について話します。",
    "今日のテーマは、需要曲線と供給曲線、それから市場均衡、最後に価格弾力性と余剰の話までいければと思います。",
    "では、2枚目のスライドに進んでください。需要曲線です。",
    "価格が上がると需要量は減る。なので需要曲線は右下がりの曲線になります。",
    "これを所得効果と代替効果に分けて考えると、なぜ右下がりになるのかがよく分かります。",
    "注意してほしいのは、所得や好みといった価格以外の要因が変わると、曲線そのものが移動するということです。",
    "次に供給曲線です。こちらは価格が上がると供給量が増えるので、右上がりの曲線になります。",
    "供給曲線の形を決めているのは限界費用です。技術進歩で費用が下がると、供給曲線は右へ移動します。",
    "ちょっと話がそれますが、来週の小テストは今日の範囲から出しますので、ノートをよく見直しておいてください。",
    "出席カードは授業の最後に回収します。名前を書き忘れないようにしてください。",
    "はい、戻ります。需要と供給が一致する点、これが市場均衡で、均衡価格と均衡数量が決まります。",
    "もし価格が均衡より低いと超過需要が生まれて、価格が上がっていく。逆に高いと超過供給で価格が下がる。",
    "この価格の調整のことを、ワルラスの価格調整と呼んだりします。",
    "次は価格弾力性です。価格が1パーセント変わったときに、需要量が何パーセント変わるか、という変化率のことです。",
    "ぜいたく品や代わりのある財は弾力性が大きく、米や電気のような必需品は弾力性が小さい。",
    "弾力性によって、価格を上げたときに売上、つまり価格かける数量がどう変わるかが違ってきます。",
    "最後に余剰です。消費者余剰は、払ってもよいと思っていた額と実際の価格の差のことです。",
    "生産者余剰は、受け取る価格と限界費用の差。そして均衡のところで総余剰が最大になります。",
    "課税や価格規制をすると、取引が減って死荷重が生まれる。これが市場への介入のコストです。",
    "はい、今日はここまでです。来週は消費者の選択、効用の話に入ります。お疲れさまでした。",
]


if __name__ == "__main__":
    make_pdf()
    (HERE / "script.json").write_text(json.dumps(SCRIPT, ensure_ascii=False, indent=1), encoding="utf-8")
    print("sample.pdf と script.json を作りました")
