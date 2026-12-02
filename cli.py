"""
講義トラッカー(ターミナル版)
v8.4 と同じ使い方・同じ表示。中身は core/ の部品を使う。

使い方:
    python cli.py 講義資料.pdf [開始ページ] [スピード 1〜3 or 20〜30秒]
    python cli.py --devices      ← マイクの一覧を表示
    --save-audio をつけると、授業の録音も notes/ に .wav で保存する(再生モードで使える)

授業中の操作(入力して Enter):
    Enter だけ … 直近2ページの振り返り      ai  … いまのページをAI要約
    数字      … そのページに修正           off … スライド外にする
    p         … 一時停止/再開(r でも再開) s2 / s28 … 区切りの長さを変える
    Ctrl + C  … 終了(最後のページも要約して保存)
"""

import sys
from datetime import datetime
from pathlib import Path

import config
from core import ai as ai_mod
from core.format import format_ai, format_group
from core.session import Session, page_label

LINE = "=" * 50

SPEED_QUESTION = ("⏱  今日の授業のスピードは?(区切りの長さが決まります)\n"
                  "     1 = 速い(スライドがどんどん進む)→ 20秒ごと\n"
                  "     2 = ふつう → 25秒ごと\n"
                  "     3 = ゆっくり(1枚に時間をかける)→ 30秒ごと\n"
                  "     ※ 20〜30の数字で秒数を直接指定もできます\n"
                  "   番号を入力(そのまま Enter = 2): ")


def parse_speed(text):
    """「1」「2」「3」(速い/ふつう/ゆっくり)または「20〜30」(秒)を、区切りの秒数にする。分からなければ None"""
    t = text.strip()
    if t in config.SPEED_PRESETS:
        return config.SPEED_PRESETS[t]
    if t.isdigit() and config.CHUNK_MIN <= int(t) <= config.CHUNK_MAX:
        return int(t)
    return None


def mic_help(error):
    from core.audio import MIC_HELP_STEPS
    steps = "\n".join(f"   {i}. {s}" for i, s in enumerate(MIC_HELP_STEPS, 1))
    return (f"⚠️  マイクを開けませんでした:{error}\n"
            "   次を確認してください(上から順に):\n"
            f"{steps}\n"
            "   (直るまで5秒ごとに自動で再試行します)")


class TerminalView:
    """Session からのイベントを、ターミナルの文字にして表示する"""

    def __init__(self, session):
        self.s = session

    def block(self, g):
        with self.s.lock:
            return format_group(self.s, g, finished=True)

    def finished_text(self, finished, ai_pending):
        if finished is None:
            return None
        if ai_pending:
            return (f"⏳ {page_label(finished['page'])} をAIで要約中…"
                    "(録音は続いています。できあがったら表示します)")
        return self.block(finished)

    def __call__(self, event, d):
        s = self.s
        if event == "silence":
            print("…(無音)")

        elif event == "span" and config.SHOW_LIVE_TEXT:
            span, dec = d["span"], d["decision"]
            now = span["time"].strftime("%H:%M:%S")
            candidates = "  ".join(f"p.{p + 1}({score:.2f})" for p, score in span["best"])
            fixnote = ("\n          ✏️ 用語補正: "
                       + "、".join(f"{a}→{b}" for a, b in span["fixes"])) if span["fixes"] else ""
            judge = ("🔢 先生が言ったスライド番号で判定  " if span.get("spoken") is not None
                     else "📎 スライドと関係の薄い話  " if span["off"] else "")
            print(f"[{now}] 🗣 {span['text']}{fixnote}\n"
                  f"          候補: {candidates}  📍 確定: {page_label(dec.confirmed)}\n"
                  f"          {judge}(類似度最高 {dec.cos_max:.2f} / スライドの用語 {dec.hits}個)\n")

        elif event == "switched":
            body = self.finished_text(d["finished"], d["ai_pending"])
            print(LINE)
            if d["how"] == "spoken":
                print(f"🗣  先生がスライドの番号を言ったので {page_label(d['page'])} に切り替えました。"
                      "終わった区間の内容:\n")
                if body:
                    print(body)
            elif d["how"] == "auto":
                if d["page"] is None:
                    print("🧭 スライドに沿わない話に入りました(スライド外)。直前のページの内容:\n")
                elif d.get("reason") == "rescue":
                    print(f"🧭 しばらく判定が定まらなかったので、近いページの中から {page_label(d['page'])} に"
                          "切り替えました。違えば 数字+Enter で直せます。終わった区間の内容:\n")
                else:
                    print(f"✅ ページが {page_label(d['page'])} に切り替わりました。終わった区間の内容:\n")
                if body:
                    print(body)
            else:
                print("✋ 手動で「スライド外」に切り替えました。" if d["page"] is None
                      else f"✋ 手動で {page_label(d['page'])} に切り替えました。")
                if body:
                    print("終わったページの内容:\n")
                    print(body)
            print(LINE + "\n")

        elif event == "ai_done":
            g = d["group"]
            title = (f"🤖 {page_label(g['page'])} のAI要約ができました" if d["mode"] == "finished"
                     else f"🤖 いまのページ({page_label(g['page'])}・進行中)のAI要約")
            print(LINE)
            print(title)
            print(f"■ {s.group_title(g)}")
            print("\n".join(format_ai(d["data"])))
            print(LINE + "\n")

        elif event == "ai_failed":
            g = d["group"]
            print(f"⚠️  {page_label(g['page'])} のAI要約に失敗しました:{d['error']}")
            if d["mode"] == "finished":
                print("   → AIなしの要点を表示します\n")
                print(self.block(g) + "\n")

        elif event == "paused":
            print("⏸ 一時停止しました(マイクも止めています)。"
                  f"再開: p+Enter(いまのページは {page_label(s.confirmed)} のまま)\n")

        elif event == "resumed":
            b = d["break"]
            mins = (b["end"] - b["start"]).total_seconds() / 60
            print(f"▶ 再開しました(約{mins:.0f}分の中断)。"
                  f"{page_label(s.confirmed)} から続けます。違えば 数字+Enter で直せます\n")

        elif event == "speed":
            print(f"⏱  {d['seconds']}秒ごとに区切ります(次の録音から)\n")

        elif event == "mic_error" and d["first"]:
            print(mic_help(d["error"]) + "\n")


def recap(s):
    with s.lock:
        all_groups = s.get_groups()
        groups = all_groups[-config.RECAP_PAGES:]
        n = len(all_groups)
        blocks = [format_group(s, g, (n - len(groups) + i) < n - 1)   # 最後の区間だけ「進行中」
                  for i, g in enumerate(groups)]
    if not blocks:
        print("💤 まだ書き起こしがありません\n")
        return
    print("\n" + "-" * 50)
    print(f"🔁 直近{len(blocks)}ページの振り返り\n")
    print("\n\n".join(blocks))
    print("-" * 50 + "\n")


def handle_command(s, cmd):
    """入力された1行を処理する"""
    cmd = cmd.strip().lower()
    if len(cmd) >= 2 and cmd[0] == "s" and cmd[1:].strip().isdigit():
        sec = parse_speed(cmd[1:])
        if sec is None or not s.set_speed(sec):
            print(f"⚠️  1・2・3、または{config.CHUNK_MIN}〜{config.CHUNK_MAX}の秒数で指定してください(例: s2 / s28)\n")
    elif cmd == "p":
        s.set_pause(not s.paused.is_set())
    elif cmd == "r":
        if s.set_pause(False) == "same":
            print("▶ いまは録音中です(一時停止: p+Enter)\n")
    elif cmd in ("off", "0"):
        if s.set_off() == "same":
            print("📍 すでにスライド外です\n")
    elif cmd.isdigit():
        page = int(cmd) - 1
        result = s.set_page(page)
        if result == "invalid":
            print(f"⚠️  p.{page + 1} はありません(1〜{len(s.deck)})\n")
        elif result == "same":
            print(f"📍 すでに {page_label(page)} です\n")
    elif cmd == "ai":
        result = s.request_live_ai()
        print({"ok": "⏳ いまのページをAIで要約中…\n",
               "unavailable": "⚠️  AI要約が使えません(APIキーが未設定、または AI_SUMMARY = False)\n",
               "too_short": "💤 まだAI要約できるだけの書き起こしがありません\n"}[result])
    else:
        recap(s)


def main():
    args = sys.argv[1:]
    save_audio = "--save-audio" in args           # 授業の録音も保存する(再生モードで使える)
    args = [a for a in args if a != "--save-audio"]
    if args and args[0] == "--devices":
        from core.audio import Microphone
        print("使えるマイクの一覧(番号: 名前):")
        lines = [f"  {m['index']}: {m['name']}({m['rate']}Hz)" + ("  ← Macの標準" if m["default"] else "")
                 for m in Microphone().list_inputs()]
        print("\n".join(lines) or "  (見つかりません)")
        print("\n使いたい番号を、config.py の INPUT_DEVICE = 番号 に入れてください。")
        return
    if not args:
        print("使い方: python cli.py 講義資料.pdf [開始ページ] [スピード 1〜3 or 20〜30秒]")
        print("        python cli.py --devices   ← マイクの一覧を表示")
        sys.exit(1)

    from core.audio import Microphone, Transcriber
    from core.embed import Embedder
    from core.listener import Listener
    from core.slides import SlideDeck

    print("講義トラッカー v9(ターミナル版)")
    pdf = Path(args[0])
    deck = SlideDeck.from_pdf(pdf, "slides")      # ターミナル版はスライド(1ページ=1枚)だけ
    print(f"📄 スライド {len(deck)} 枚を読み込みました")
    print("🧠 ベクトル化モデルを読み込み中…")
    embedder = Embedder()

    mic = None
    try:
        mic = Microphone()
        info = mic.info()
        print(f"🎤 マイク: {info['name']}({info['rate']}Hz)")
    except Exception as e:
        print(mic_help(e))

    start = args[1] if len(args) >= 2 else input(
        "📍 何ページから始まりますか?(わからなければそのまま Enter): ").strip()
    start_page = None
    if start.isdigit() and 1 <= int(start) <= len(deck):
        start_page = int(start) - 1
        print(f"📍 {page_label(start_page)} から開始します")
    else:
        print("📍 開始ページなしで自動判定します")

    speed = args[2] if len(args) >= 3 else input(SPEED_QUESTION)
    sec = parse_speed(speed) or (25 if not speed.strip() else None)
    if sec is None:
        print(f"⚠️  「{speed.strip()}」は分からないので、ふつう(25秒)にします")
        sec = 25
    print(f"⏱  {sec}秒ごとに区切ります")

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    notes_path = config.NOTES_DIR / f"notes_{pdf.stem}_{stamp}.md"
    s = Session(deck, embedder, start_page=start_page, chunk_seconds=sec, notes_path=notes_path, use_ai=config.AI_DEFAULT)
    s.subscribe(TerminalView(s))

    if s.ai:
        print(f"☁️  AI要約: ON({ai_mod.provider_label()} に、ページごとのスライドの文字と"
              "書き起こしの文字を送ります。音声は送りません)")
    elif config.AI_SUMMARY and config.AI_DEFAULT:
        print("☁️  AI要約: OFF(APIキーが未設定です)→ AIなしの要点を使います")
    else:
        print("☁️  AI要約: OFF(設定でオフ)→ AIなしの要点を使います")

    print("🎙  文字起こしモデルを読み込み中…")
    transcriber = Transcriber()
    holder = {"mic": mic}

    def record(seconds):              # マイクが最初に開けなくても、あとで直れば使えるように
        if holder["mic"] is None:
            holder["mic"] = Microphone()
        return holder["mic"].record(seconds)

    wav = None
    if save_audio:
        from core.audio import WavWriter
        wav = WavWriter(notes_path.with_suffix(".wav"))

    s.start()
    Listener(s, record, transcriber, on_audio=wav).start()

    print(f"🎙  録音開始({s.chunk_seconds}秒ごとに推定)")
    print(f"📝 ノート保存先: {notes_path}")
    if wav:
        print(f"💾 録音も保存します: {wav.path}(一時停止中の音声は保存しません)")
    print("👉 振り返り: Enter / いまのページをAI要約: ai+Enter / "
          "ページ修正: 数字+Enter / スライド外にする: off+Enter\n"
          "   一時停止(休憩・雑談): p+Enter / 再開: もう一度 p+Enter(r+Enter でも可)\n"
          "   区切りの長さを変える: s1(20秒)・s2(25秒)・s3(30秒)・s28(28秒)+Enter / 終了: Ctrl + C\n")

    try:
        while True:
            handle_command(s, input())
    except (KeyboardInterrupt, EOFError):
        if s.spans:
            s.finish(on_wait=lambda: print(
                f"\n⏳ 最後のページをAIで要約しています…(最大{config.FINISH_AI_WAIT}秒)"))
        if wav:
            wav.close()
        print(f"\n終了しました。ノートは {notes_path} に保存されています。")
        if wav:
            print(f"録音は {wav.path} です。再生モードで試すには: python replay.py {wav.path} --compare "
                  f"{notes_path}")


if __name__ == "__main__":
    main()
