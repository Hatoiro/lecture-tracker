"""
再生モード:授業なしで、過去の授業をもう一度流して試す

使い方:
  python replay.py ../notes_lecture1_20261023_0902.md          ← これまでのノート(.md)を流す
  python replay.py 録音.wav --pdf ../lecture1.pdf --start 12   ← 録音ファイルから文字起こしし直す

よく使うオプション:
  --set OFF_COS=0.5 --set WINDOW=4   設定を一時的に変えて試す(config.py は書き換えない)
  --show                             授業中と同じように、発言を1つずつ表示する
  --pace 0.5                         1発言ごとに0.5秒待つ(流れを目で追う用)
  --pdf 資料.pdf / --start 12        資料・開始ページを指定(ふつうはノートから自動で決まる)
  --no-slides                        資料なしとして流す(話題の自動区切りを試す)
  --mode sections                    資料の種類を指定(auto / slides / sections)
  --compare ノート.md                録音ファイルを流すときに、比べる相手のノート
  --with-manual                      当時の手動の操作も再現する(以前の .json 記録を流す時だけ)
  --ai                               AI要約も使う(無料枠を使うので、ふだんは使わない)

結果:当時の判定との比較を、このターミナルに表示する(ファイルは作らない)。
"""

import argparse
import contextlib
import io
import sys
import time
from datetime import datetime
from pathlib import Path

import config
from core import replay as R
from core.session import Session, page_label
from core.slides import SlideDeck

AUDIO_EXT = {".wav", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".mp4", ".mov"}


def parse_args(argv):
    p = argparse.ArgumentParser(description="過去の授業をもう一度流して試す")
    p.add_argument("source", help="ノート(.md)・録音ファイル(.wav など)・以前の記録(.json)")
    p.add_argument("--pdf", help="講義資料のPDF(ふつうはノートから自動で探す)")
    p.add_argument("--start", type=int, help="開始ページ(1始まり)")
    p.add_argument("--no-slides", action="store_true", help="資料なしとして流す(話題の自動区切りを試す)")
    p.add_argument("--mode", choices=["auto", "slides", "sections"], default=None, help="資料の種類")
    p.add_argument("--set", action="append", default=[], metavar="名前=値",
                   help="config.py の設定を一時的に変える(何回でも指定できる)")
    p.add_argument("--show", action="store_true", help="発言を1つずつ表示する")
    p.add_argument("--pace", type=float, default=0.0, help="1発言ごとに待つ秒数")
    p.add_argument("--compare", help="録音ファイルを流すときに、比べる相手のノート(.md)")
    p.add_argument("--speed", type=int, help="録音ファイルを区切る秒数(20〜30)")
    p.add_argument("--ai", action="store_true", help="AI要約も使う")
    p.add_argument("--with-manual", action="store_true",
                   help="当時の手動の操作(ページ修正・スライド外)も再現する")
    return p.parse_args(argv)


def make_session(deck, embedder, start, use_ai, chunk_seconds=None, show=False):
    """再生用の Session(ノートは保存しない)"""
    s = Session(deck, embedder, start_page=start, notes_path=None, use_ai=use_ai,
                chunk_seconds=chunk_seconds or config.CHUNK_SECONDS)
    if show:
        from cli import TerminalView
        s.subscribe(TerminalView(s))
    return s


def feed_text(s, rec, pace=0.0, with_manual=False, progress=None):
    """記録・ノートの発言を、文字起こし済みとして s(Session)へ順番に流す
    一時停止・再開は記録どおりに再現する。手動の操作(ページ修正・スライド外)は with_manual のときだけ。
    pace > 0 のとき(画面で流れを見る時)は、画面から一時停止されている間は流すのを待つ"""
    items = rec["items"]
    clock = {"t": items[0]["time"] if items else datetime.now()}
    s.now = lambda: clock["t"]                  # ノートの時刻をそのまま使う
    events = R.timeline_events(rec, with_manual)
    for i, it in enumerate(items, 1):
        while events and events[0][0] <= it["time"]:
            t, kind, value = events.pop(0)
            clock["t"] = t
            if kind in ("pause", "resume"):
                s.set_pause(kind == "pause")
            elif kind == "page":
                s.set_page(value)
            elif kind == "off":
                s.set_off()
            elif kind == "speed":
                s.set_speed(value)
        while pace and s.paused.is_set() and not s.shutting_down:
            time.sleep(0.2)                     # 画面から一時停止された:再開まで待つ
        if s.shutting_down:
            break
        clock["t"] = it["time"]
        s.handle_transcript(it["text"])
        if pace:
            time.sleep(pace)
        if progress and (i % 25 == 0 or i == len(items)):
            progress(f"  … {i}/{len(items)} 件({s.label(s.confirmed)})")
    return s


def run_text(rec, deck, embedder, start, use_ai=False, show=False, pace=0.0,
             progress=print, with_manual=False):
    """ノート・記録の発言を流す"""
    s = make_session(deck, embedder, start, use_ai, rec.get("chunk_seconds"), show)
    s.start()
    feed_text(s, rec, pace, with_manual, None if show else progress)
    s.finish(wait=60 if use_ai else 0)
    return s


def run_audio(path, deck, embedder, start, transcriber, use_ai=False, show=False,
              chunk_seconds=None, progress=print):
    """録音ファイルを、マイクの代わりに区切りながら流す(文字起こしからやり直す)"""
    from core.audio import AudioFile
    from core.listener import Listener
    src = AudioFile(path) if not isinstance(path, AudioFile) else path
    s = make_session(deck, embedder, start, use_ai, chunk_seconds, show)
    base = datetime.now().replace(microsecond=0)
    from datetime import timedelta
    s.now = lambda: base + timedelta(seconds=src.pos / config.SAMPLE_RATE)
    total = src.seconds
    if progress and not show:
        s.subscribe(lambda e, d: e == "span" and progress(
            f"  … {src.pos / config.SAMPLE_RATE / 60:.1f}/{total / 60:.1f} 分({s.label(s.confirmed)})"))
    s.start()
    Listener(s, src.record, transcriber, sleep=lambda x: None).run()
    s.finish(wait=60 if use_ai else 0)
    return s


def main(argv=None, embedder=None, transcriber=None):
    a = parse_args(sys.argv[1:] if argv is None else argv)
    changed = R.apply_overrides(a.set)
    source = Path(a.source)
    if not source.exists():
        sys.exit(f"ファイルが見つかりません:{source}")
    is_audio = source.suffix.lower() in AUDIO_EXT

    # 比べる相手(当時の判定)
    rec = None
    if not is_audio:
        rec = R.load_record(source)
        if not rec["items"]:
            sys.exit("このファイルには書き起こしが見つかりませんでした")
    elif a.compare:
        rec = R.load_record(a.compare)

    if a.no_slides:
        pdf, deck, start = None, SlideDeck.empty(), None
    else:
        pdf = Path(a.pdf) if a.pdf else R.find_pdf(rec and rec["deck"], a.compare or source)
        if not pdf or not pdf.exists():
            sys.exit("講義資料のPDFが見つかりません。--pdf 資料.pdf で指定してください(資料なしなら --no-slides)")
        deck = SlideDeck.from_pdf(pdf, a.mode or config.DECK_MODE)
        start = deck.unit_of_page(a.start - 1) if a.start else None
        if start is None and rec and deck.mode == "slides":
            start = rec["start_page"]

    print("講義トラッカー 再生モード")
    if pdf is None:
        print("📄 資料なし(話題ごとに自動で区切ります)")
    else:
        kind = f"レジュメ({deck.pdf_pages}ページ → 項目 {len(deck)} 個)" if deck.mode == "sections" else f"スライド {len(deck)} 枚"
        print(f"📄 資料: {pdf.name}・{kind} / 📍 開始: {deck.label(start) if start is not None else '自動判定'}")
    if changed:
        print("🔧 変えた設定: " + "、".join(f"{k} {o} → {n}" for k, (o, n) in changed.items()))
    if embedder is None:
        print("🧠 ベクトル化モデルを読み込み中…")
        from core.embed import Embedder
        embedder = Embedder()
    use_ai = a.ai

    if is_audio:
        if transcriber is None:
            print("🎙  文字起こしモデルを読み込み中…")
            from core.audio import Transcriber
            transcriber = Transcriber()
        print(f"▶ 録音ファイルを再生します:{source.name}")
        s = run_audio(source, deck, embedder, start, transcriber, use_ai, a.show,
                      a.speed or (rec and rec.get("chunk_seconds")))
    else:
        print(f"▶ {len(rec['items'])}件の発言を流します:{source.name}")
        n_manual = len([x for x in rec["actions"] if x["type"] in ("page", "off")])
        if n_manual:
            print(f"✋ 当時の手動の操作: {n_manual}回"
                  + (" → 再現します" if a.with_manual else "(再現しない。再現するなら --with-manual)"))
        if rec["breaks"]:
            print(f"⏸ 中断: {len(rec['breaks'])}回(記録どおりに再現します)")
        s = run_text(rec, deck, embedder, start, use_ai, a.show, a.pace,
                     with_manual=a.with_manual)

    after = [x["page"] for x in s.spans]
    lines = [f"# 再生モードの結果:{source.name}", ""]
    if rec and len(rec["items"]) == len(after) and deck.mode == "slides":
        before = [it["page"] for it in rec["items"]]
        c = R.compare(before, after)
        spoken = [x for x in s.spans if x.get("spoken") is not None]
        extra = [f"- 先生が言ったスライド番号を使った判定:{len(spoken)}回"
                 + (("(" + "、".join(f"{x['time'].strftime('%H:%M')} p.{x['spoken'] + 1}"
                                     for x in spoken[:12]) + ("…" if len(spoken) > 12 else "") + ")")
                    if spoken else ""),
                 f"- 迷子から復帰した判定:{sum(x.get('reason') == 'rescue' for x in s.spans)}回"]
        lines = (R.report_lines(c, source.name, changed, extra) + [""]
                 + R.diff_lines(rec["items"], after))
    else:
        if rec:
            lines.append("※ 録音から文字起こしし直したため、発言の区切りが当時と違い、1件ずつの比較はできません。")
        segs = R._segments(after)
        lines.append("- 今回:" + " → ".join(f"{R._label(p)}×{k}" for p, k in segs))
    lines += ["", f"## 区間の一覧({len(s.get_groups())}個。ページの切り替わり・話題の変わり目で区切ったもの)"]
    for g in s.get_groups():
        a_t, b_t = g["items"][0]["time"], g["items"][-1]["time"]
        kw = " / ".join(s.keywords(g)[:5])
        lines.append(f"- {g['label']}  {a_t:%H:%M}〜{b_t:%H:%M}(発言{len(g['items'])}件)  {kw}")
    print("\n" + "\n".join(lines))
    return s, lines


if __name__ == "__main__":
    main()
