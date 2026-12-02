"""区間(ページ)の内容を文字で表示するための整形(ターミナル表示とノート保存で共通)"""


def format_ai(d):
    """AI要約を、表示用の行のリストにする"""
    if "raw" in d:
        return ["【AI要約】", str(d["raw"])]
    title = str(d.get("title") or "").strip()
    lines = ["【AI要約】" + title]
    lines += [f"・{p}" for p in (d.get("points") or [])]
    extra = d.get("extra") or []
    if extra:
        lines.append("【補足(スライドにない内容)】")
        lines += [f"・{e}" for e in extra]
    fixes = [f for f in (d.get("fixes") or []) if isinstance(f, dict)]
    if fixes:
        lines.append("【聞き間違いの訂正案】" + "、".join(
            f"{f.get('wrong')}→{f.get('right')}" for f in fixes))
    return lines


def format_group(session, g, finished):
    """区間1つ分を、ターミナルに出す文字のかたまりにする"""
    lines = [f"■ {session.group_title(g)}{'' if finished else '  ※進行中'}"]
    kw = session.keywords(g)
    if kw:
        lines.append("【キーワード】" + " / ".join(kw))
    ai = session.ai_result(g) if finished else None
    if ai:
        lines += format_ai(ai)
    else:
        lines.append("【要点(抜き出し)】")
        lines += [f"・{s}" for s in session.summary(g, finished)] or ["・(まだ十分な発言がありません)"]
    lines += ["【書き起こし】", session.group_text(g)]
    return "\n".join(lines)


def break_text(b):
    start = b["start"].strftime("%H:%M:%S")
    return f"{start}〜" + (b["end"].strftime("%H:%M:%S") if b["end"] else "(中断中)")
