"""Session の中身を、画面(ブラウザ)に送れる形(JSON)にする"""

from pathlib import Path



def _t(d):
    return d.isoformat(timespec="seconds") if d else None


def page_json(page):
    """ページ番号は画面では1始まりで扱う(None = スライド外)"""
    return None if page is None else page + 1


def span_json(sp):
    return {
        "id": sp["id"], "time": _t(sp["time"]), "text": sp["text"],
        "page": page_json(sp["page"]), "top1": page_json(sp["top1"]), "off": sp["off"],
        "topic": sp.get("topic", 0),
        "cos": sp["cos"], "hits": sp["hits"], "fixes": [list(f) for f in sp["fixes"]],
        "spoken": page_json(sp.get("spoken")), "reason": sp.get("reason"),
        "best": [[p + 1, score] for p, score in sp["best"]],
    }


def group_json(s, g, finished, with_summary=True):
    """区間(同じページが続いた発言のまとまり)"""
    out = {
        "key": g["key"], "page": page_json(g["page"]), "label": g.get("label") or s.label(g["page"]),
        "topic": g.get("topic", 0),
        "start": _t(g["items"][0]["time"]), "end": _t(g["items"][-1]["time"]),
        "n": len(g["items"]), "finished": finished,
        "span_ids": [x["id"] for x in g["items"]],
    }
    if with_summary:
        out["keywords"] = s.keywords(g)
        out["summary"] = s.summary(g, finished)
        out["ai"] = s.ai_result(g) if finished else None
    return out


def deck_json(deck):
    """資料の情報。mode: "slides"(1ページ=1単位)/"sections"(レジュメの項目)/"none"(資料なし)"""
    out = {"name": deck.name, "pages": len(deck), "mode": deck.mode, "pdf_pages": deck.pdf_pages}
    if len(deck.paths) > 1:                       # 複数のPDFをまとめた時:PDFごとの範囲
        out["files"] = deck.files()
    if deck.mode == "sections":
        out["units"] = [{"page": u["page"] + 1, "rect": u["rect"], "title": u["title"]} for u in deck.units]
    return out


def break_json(b):
    return {"start": _t(b["start"]), "end": _t(b["end"])}


def status_json(s):
    """いまの状態(画面の上の帯に出すもの)"""
    if s.paused.is_set():
        mode = "paused"
    elif s.confirmed is None and s.spans and s.has_deck:
        mode = "off"
    else:
        mode = "live"
    return {
        "mode": mode,
        "page": page_json(s.confirmed), "anchor": page_json(s.anchor),
        "pages": len(s.deck), "deck_mode": s.deck.mode, "topic": s.topic, "chunk_seconds": s.chunk_seconds,
        "ai": bool(s.ai), "n_spans": len(s.spans), "finished": s.shutting_down,
        "saved": s.done.is_set(),
    }


def state_json(s, recent=300):
    """画面を開いた時(または開き直した時)に、全体を一度に送る"""
    with s.lock:                      # 鍵を持つのは、材料を集める間だけ(重い計算は鍵の外でする)
        groups = s.get_groups()
        out = {
            "status": status_json(s),
            "deck": deck_json(s.deck),
            "spans": [span_json(x) for x in (s.spans[-recent:] if recent else [])],
            "breaks": [break_json(b) for b in s.breaks],
        }
    n = len(groups)
    # 要点は「終わった区間」の、直近3つだけ(進行中の区間は、画面が使わないので計算しない)
    out["groups"] = [group_json(s, g, i < n - 1, with_summary=(i < n - 1 and i >= n - 4))
                     for i, g in enumerate(groups)]
    return out


def event_json(s, event, d):
    """Session のイベントを、画面に送るメッセージにする"""
    msg = {"type": event}
    if event == "span":
        msg["span"] = span_json(d["span"])
        dec = d["decision"]
        msg["decision"] = {"cos_max": round(dec.cos_max, 3), "hits": dec.hits,
                           "short": dec.short, "switched": dec.switched}
    elif event == "switched":
        msg.update(page=page_json(d["page"]), how=d["how"], reason=d.get("reason"),
                   ai_pending=d["ai_pending"])
        if d["finished"] is not None:
            with s.lock:
                msg["finished"] = group_json(s, d["finished"], True)
        # 切り替えで発言の所属がさかのぼって変わることがあるので、直近の発言も送り直す
        with s.lock:
            msg["recent"] = [span_json(x) for x in s.spans[-6:]]
    elif event in ("ai_done", "ai_failed"):
        g = d["group"]
        msg.update(key=g["key"], page=page_json(g["page"]), label=g.get("label") or s.label(g["page"]),
                   mode=d["mode"])
        if event == "ai_done":
            msg["data"] = d["data"]
        else:
            msg["error"] = d["error"]
    elif event in ("paused", "resumed"):
        msg["break"] = break_json(d["break"])
    elif event == "speed":
        msg["seconds"] = d["seconds"]
    elif event == "finishing":
        msg["waiting"] = d["waiting"]
        if d["finished"] is not None:
            with s.lock:
                msg["finished"] = group_json(s, d["finished"], True)
    elif event == "finished":
        msg["notes"] = d["notes"]
    elif event == "slow":
        msg.update(asr=d["asr"], judge=d["judge"], chunk=d["chunk"])
    elif event == "mic_error":
        from core.audio import MIC_HELP_STEPS
        msg.update(error=d["error"], first=d["first"], help=MIC_HELP_STEPS, title=d.get("title"))
    msg["status"] = status_json(s)
    return msg
