"""ページ別ノート(.md)の保存"""

from pathlib import Path

from core.format import break_text, format_ai


def md_lines(session, final=False):
    deck_name = session.deck.name or "(資料なし)"
    lines = [f"# 講義ノート:{deck_name}", ""]
    spans = session.spans
    # 一時停止の記録を、時刻の順に書き起こしの間へ差し込む(直前の発言のすぐ後ろ)
    after = {}
    for b in session.breaks:
        prev = [s for s in spans if s["time"] <= b["start"]]
        text = f"- ⏸ 中断 {break_text(b)}"
        if prev:
            after.setdefault(prev[-1]["id"], []).append(text)
        else:
            lines += [text, ""]
    groups = session.get_groups()
    for i, g in enumerate(groups):
        finished = final or i < len(groups) - 1
        lines.append(f"## {session.group_title(g)}{'' if finished else '  ※進行中'}")
        if finished:
            kw = session.keywords(g)
            if kw:
                lines.append("**キーワード**:" + " / ".join(kw))
                lines.append("")
            ai = session.ai_result(g)
            if ai:
                lines += [("- " + l[1:]) if l.startswith("・") else f"**{l}**"
                          for l in format_ai(ai)]
            else:
                lines.append("**要点(抜き出し)**")
                lines += [f"- {s}" for s in session.summary(g, True)]
            lines.append("")
            lines.append("**書き起こし**")
        for s in g["items"]:
            lines.append(f"- [{s['time'].strftime('%H:%M:%S')}] {s['text']}")
            lines += after.get(s["id"], [])
        lines.append("")
    return lines


def write(session, final=False):
    """ノート(.md)をまるごと書き直す。※ session.lock を持った状態で呼ぶこと"""
    path = Path(session.notes_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(md_lines(session, final)), encoding="utf-8")
