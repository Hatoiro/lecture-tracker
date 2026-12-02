"""再生モードの部品:過去のノート・記録を読み込み、当時の判定と今回の判定を比べる"""

import json
import re
from datetime import datetime, timedelta
from pathlib import Path

import config

HEAD_RE = re.compile(r"^## (?:p\.(\d+)|項目(\d+)|スライド外|未確定|話題\d+)")
LINE_RE = re.compile(r"^- \[(\d\d):(\d\d):(\d\d)\] (.+)$")
BREAK_RE = re.compile(r"^- ⏸ 中断 (\d\d):(\d\d):(\d\d)〜(?:(\d\d):(\d\d):(\d\d))?")
DECK_RE = re.compile(r"^# 講義ノート:(.+)$")


def load_record(path):
    """ノート(.md)か記録(.json)から、発言を順番に取り出す。
    戻り値: {"deck": 資料名 or パス, "items": [{"time", "text", "page"}], "chunk_seconds",
            "start_page", "breaks": 一時停止, "actions": 手動の操作}
    page は当時の判定(0始まり、None = スライド外/未確定)"""
    path = Path(path)
    if path.suffix.lower() == ".json":
        d = json.loads(path.read_text(encoding="utf-8"))
        items = [{"time": datetime.fromisoformat(s["time"]), "text": s["text"], "page": s["page"]}
                 for s in d["spans"]]
        start = d.get("start_page", items[0]["page"] if items else None)
        dt = lambda x: datetime.fromisoformat(x) if x else None
        breaks = [{"start": dt(b["start"]), "end": dt(b["end"])} for b in d.get("breaks", [])]
        actions = [{**a, "time": dt(a["time"])} for a in d.get("actions", [])]
        return {"deck": d.get("deck"), "items": items, "chunk_seconds": d.get("chunk_seconds"),
                "start_page": start, "breaks": breaks, "actions": actions}

    deck, page, items, breaks = None, None, [], []
    day = _date_from_name(path.name)
    at = lambda h, mi, se: day.replace(hour=int(h), minute=int(mi), second=int(se))
    for line in path.read_text(encoding="utf-8").splitlines():
        if deck is None and (m := DECK_RE.match(line)):
            deck = m.group(1).strip()
        elif m := HEAD_RE.match(line):
            num = m.group(1) or m.group(2)
            page = int(num) - 1 if num else None
        elif m := LINE_RE.match(line):
            h, mi, se = map(int, m.group(1, 2, 3))
            t = day.replace(hour=h, minute=mi, second=se)
            if items and t < items[-1]["time"]:      # 日付をまたいだ授業
                t += timedelta(days=1)
            items.append({"time": t, "text": m.group(4), "page": page})
        elif m := BREAK_RE.match(line):
            end = at(*m.group(4, 5, 6)) if m.group(4) else None
            breaks.append({"start": at(*m.group(1, 2, 3)), "end": end})
    start = items[0]["page"] if items else None     # ノートの最初の見出しのページ
    return {"deck": deck, "items": items, "chunk_seconds": None, "start_page": start,
            "breaks": breaks, "actions": []}   # .md には手動の操作の記録がない


def _date_from_name(name):
    m = re.search(r"(\d{8})_(\d{4})", name)
    if m:
        return datetime.strptime(m.group(1), "%Y%m%d")
    return datetime(2000, 1, 1)


def find_pdf(deck, near):
    """ノートに書かれた資料名から、PDFの場所を探す(ノートと同じフォルダ → 1つ上 → 2つ上)"""
    if not deck:
        return None
    p = Path(deck)
    if p.is_absolute() and p.exists():
        return p
    near = Path(near).resolve().parent
    for base in (near, near.parent, near.parent.parent, Path.cwd(), Path.cwd().parent):
        if (base / p.name).exists():
            return base / p.name
    return None


def apply_overrides(pairs):
    """["OFF_COS=0.5", "WINDOW=4"] を config に反映する(型は今の値に合わせる)。戻り値: 変えた項目"""
    changed = {}
    for pair in pairs:
        if "=" not in pair:
            raise ValueError(f"「名前=値」の形で指定してください:{pair}")
        key, value = (x.strip() for x in pair.split("=", 1))
        if not hasattr(config, key) or not key.isupper():
            raise ValueError(f"config.py に {key} という設定はありません")
        old = getattr(config, key)
        if isinstance(old, bool):
            new = value.lower() in ("1", "true", "yes", "on")
        elif isinstance(old, int):
            new = int(value)
        elif isinstance(old, float):
            new = float(value)
        elif old is None:
            new = None if value.lower() == "none" else (int(value) if value.isdigit() else value)
        else:
            new = type(old)(value)
        setattr(config, key, new)
        changed[key] = (old, new)
    return changed


# ---------------- 当時と今回の比較 ----------------
def _label(p):
    return "スライド外" if p is None else f"p.{p + 1}"


def _segments(pages):
    """[0,0,None,1] → [(0, 2), (None, 1), (1, 1)](ページ, 続いた発言数)"""
    segs = []
    for p in pages:
        if segs and segs[-1][0] == p:
            segs[-1][1] += 1
        else:
            segs.append([p, 1])
    return [tuple(s) for s in segs]


def compare(before, after):
    """before:当時のページ列、after:今回のページ列(同じ長さ)。結果の数字をまとめる"""
    n = len(before)
    same = sum(a == b for a, b in zip(before, after))
    both_on = [(a, b) for a, b in zip(before, after) if a is not None and b is not None]
    return {
        "n": n,
        "same": same,
        "rate": same / n if n else 0.0,
        "same_on": sum(a == b for a, b in both_on),
        "n_on": len(both_on),
        "off_before": sum(a is None for a in before),
        "off_after": sum(b is None for b in after),
        "seg_before": _segments(before),
        "seg_after": _segments(after),
    }


def report_lines(c, title, changed=None, extra=()):
    """比較結果を、人が読める行にする"""
    lines = [f"# 再生モードの結果:{title}", ""]
    if changed:
        lines.append("変えた設定:" + "、".join(f"{k} {o} → {n}" for k, (o, n) in changed.items()))
        lines.append("")
    pct = lambda a, b: f"{(a / b * 100):.0f}%" if b else "-"
    lines += [
        f"- 発言 {c['n']}件のうち、当時と同じページ:{c['same']}件({pct(c['same'], c['n'])})",
        f"- 当時も今回もどれかのページに付いた発言のうち、同じページ:"
        f"{c['same_on']}/{c['n_on']}件({pct(c['same_on'], c['n_on'])})",
        f"- スライド外(または未確定)の発言:当時 {c['off_before']}件 → 今回 {c['off_after']}件",
        f"- ページの切り替わり:当時 {len(c['seg_before']) - 1}回 → 今回 {len(c['seg_after']) - 1}回",
        *extra,
        "",
        "※ 比べる相手は「当時の判定(手動の修正も含む)」で、正解とは限りません。",
        "",
        "## 流れの比較(ページ×続いた発言数)",
        "- 当時:" + " → ".join(f"{_label(p)}×{k}" for p, k in c["seg_before"]),
        "- 今回:" + " → ".join(f"{_label(p)}×{k}" for p, k in c["seg_after"]),
    ]
    return lines


def diff_lines(items, after, limit=40):
    """当時と判定が違った発言の一覧(多すぎる場合は先頭から limit 件)"""
    rows = [(it, b) for it, b in zip(items, after) if it["page"] != b]
    lines = [f"## 判定が違った発言({len(rows)}件)"]
    for it, b in rows[:limit]:
        text = it["text"] if len(it["text"]) <= 60 else it["text"][:60] + "…"
        lines.append(f"- [{it['time'].strftime('%H:%M:%S')}] 当時 {_label(it['page'])} → "
                     f"今回 {_label(b)}:{text}")
    if len(rows) > limit:
        lines.append(f"- …ほか {len(rows) - limit}件")
    return lines


def timeline_events(rec, with_manual=False):
    """発言の間に起きたこと(一時停止・再開、手動の操作)を時刻順に並べる
    戻り値: [(時刻, 種類, 中身)]。種類: "pause" / "resume" / "page" / "off" / "speed" """
    ev = []
    for b in rec.get("breaks", []):
        ev.append((b["start"], "pause", None))
        if b["end"]:
            ev.append((b["end"], "resume", None))
    if with_manual:
        for a in rec.get("actions", []):
            ev.append((a["time"], a["type"], a.get("page", a.get("seconds"))))
    order = {"pause": 0, "resume": 1, "page": 2, "off": 2, "speed": 2}
    return sorted(ev, key=lambda e: (e[0], order[e[1]]))
