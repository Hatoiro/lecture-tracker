"""
講義トラッカー(Web版)
起動するとブラウザが開き、画面で授業の様子を見たり操作したりできる。

使い方:
  python app.py                                                ← ブラウザの画面で、PDF・開始ページ・区切り・マイクを選ぶ
  python app.py slides.pdf --start 12 --speed 25              ← 画面を使わず、コマンドで指定して始める
  python app.py --no-slides                                    ← 資料なしで始める(話題ごとに自動で区切る)
  python app.py --replay ../notes_lecture1_20261023_0902.md ← 過去の授業を流して画面を試す
       --pace 1.0   1発言ごとに待つ秒数(ふつう 1秒。0.2 にすると速く流れる)

その他:
  --port 8765     ブラウザで開く番号(ほかのアプリと重なったら変える)
  --no-browser    ブラウザを自動で開かない
  --save-audio    授業の録音も notes/ に .wav で保存する
  --ai            AI要約を使う(標準はオフ。APIキーが必要)
  --mode sections 資料の種類:auto(自動)/ slides(スライド)/ sections(レジュメを項目ごとに区切る)

止める時は、画面の「授業を終える」(2回押す)。ターミナルも自動で終わる。
画面を使わずに止める時は、このターミナルで Ctrl + C(最後のページも要約して、ノートを保存する)。
"""

import argparse
import sys
import threading
import time
import webbrowser
from pathlib import Path

import config


def parse_args(argv):
    p = argparse.ArgumentParser(description="講義トラッカー(Web版)")
    p.add_argument("pdf", nargs="*", help="講義資料のPDF(複数なら、渡した順に1つにまとめる)")
    p.add_argument("--start", type=int, help="開始ページ(1始まり)")
    p.add_argument("--speed", default="2", help="区切りの長さ:1=20秒 2=25秒 3=30秒、または20〜30の秒数")
    p.add_argument("--replay", help="過去の授業のノート(.md)を流す(マイクは使わず、ノートも保存しない)")
    p.add_argument("--pace", type=float, default=1.0, help="再生する時、1発言ごとに待つ秒数")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--host", default="127.0.0.1", help="ふつうは変えない(このMacの中だけで開ける)")
    p.add_argument("--no-browser", action="store_true")
    p.add_argument("--save-audio", action="store_true")
    p.add_argument("--ai", action="store_true", help="AI要約を使う(標準はオフ)")
    p.add_argument("--no-ai", action="store_true", help=argparse.SUPPRESS)   # 以前の名前(いまは標準がオフ)
    p.add_argument("--no-slides", action="store_true", help="資料なしで始める(話題ごとに自動で区切る)")
    p.add_argument("--mode", choices=["auto", "slides", "sections"], default=None,
                   help="資料の種類(ふつうは自動で見分ける)")
    return p.parse_args(argv)


def find_port(host, port):
    """使える番号を返す(指定の番号が使用中なら、次の番号を探す)。古いサーバーが残っていても、気づけるように"""
    import socket
    for p in range(port, port + 10):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sk:
            sk.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sk.bind((host, p))
                return p
            except OSError:
                continue
    sys.exit(f"ポート {port}〜{port + 9} がすべて使用中です。古い講義トラッカーを止めてください")


def build_replay(a, launcher):
    """過去のノートを流す授業を作る。戻り値: (session, 流し始める関数, info)"""
    from core import replay as R
    from core.session import Session
    from core.slides import SlideDeck

    rec = R.load_record(a.replay)
    if not rec["items"]:
        sys.exit("この記録には書き起こしが見つかりませんでした")
    if a.no_slides:
        deck, start = SlideDeck.empty(), None
        print("📄 資料なしで流します(話題ごとに自動で区切ります)")
    else:
        pdf = Path(a.pdf[0]) if a.pdf else R.find_pdf(rec["deck"], a.replay)
        if not pdf or not pdf.exists():
            sys.exit("講義資料のPDFが見つかりません(例: python app.py ../lecture1.pdf。資料なしなら --no-slides)")
        deck = SlideDeck.from_pdf(pdf, a.mode or config.DECK_MODE)
        print(f"📄 {'レジュメ' if deck.mode == 'sections' else 'スライド'}:判定の単位 {len(deck)} 個")
        start = deck.unit_of_page(a.start - 1) if a.start else (rec["start_page"] if deck.mode == "slides" else None)
    from cli import parse_speed
    sec = parse_speed(str(a.speed)) or rec.get("chunk_seconds") or config.CHUNK_SECONDS
    # 再生ではノートを保存せず、無料枠を使わないようAIもオフ
    s = Session(deck, launcher.load_embedder(), start_page=start, chunk_seconds=sec, notes_path=None, use_ai=False)
    info = {"mode": "replay", "notes": None, "source": Path(a.replay).name, "mic": None}

    def start_feeding():
        from replay import feed_text
        threading.Thread(target=lambda: (feed_text(s, rec, pace=a.pace), s.finish(wait=0)),
                         daemon=True).start()
    print(f"▶ 再生モード:{Path(a.replay).name}({len(rec['items'])}件、{a.pace}秒ごと)")
    return s, start_feeding, info


def main(argv=None):
    a = parse_args(sys.argv[1:] if argv is None else argv)
    try:
        import uvicorn
        from web.server import create_app
    except ImportError:
        sys.exit("Web版には fastapi と uvicorn が必要です:pip install -r requirements.txt")
    try:
        import websockets  # noqa: F401  (これが無いと、画面へ通知を送れない)
    except ImportError:
        sys.exit("画面へ通知を送るための websockets がありません:pip install websockets")
    from web.launcher import Launcher

    print("講義トラッカー(Web版)")
    L = Launcher(a)
    box = {"server": None, "session": None, "info": {}}

    def on_finished():
        """画面の「授業を終える」で保存まで済んだら、このターミナルのサーバーも止める"""
        time.sleep(1.5)                              # 画面に「終了しました」が届いてから
        print("\n🛑 授業を終了しました。サーバーを止めます")
        if box["server"]:
            box["server"].should_exit = True

    start_source = None
    if a.replay:                                     # 過去の授業を流す
        s, start_source, info = build_replay(a, L)
        info["auto_exit"] = True
        app = create_app(s, info, on_finished=on_finished)
    elif a.pdf or a.no_slides:                       # コマンドでPDF(または資料なし)を指定した
        from cli import parse_speed
        pdf = None if a.no_slides else [Path(x) for x in a.pdf]
        for x in pdf or []:
            if not x.exists():
                sys.exit(f"講義資料のPDFが見つかりません:{x}")
        L.preload()
        if L.state == "error":
            sys.exit(f"モデルを読み込めませんでした:{L.error}")
        sec = parse_speed(str(a.speed)) or config.CHUNK_SECONDS
        s, start_source, info = L.build_live(pdf, a.start - 1 if a.start and pdf and len(pdf) == 1 else None, sec,
                                             (a.ai or config.AI_DEFAULT) and not a.no_ai, a.save_audio, a.mode)
        info["auto_exit"] = True
        app = create_app(s, info, mic=L.mic_ctl, on_finished=on_finished)
    else:                                            # 画面で設定する(PDF・開始ページ・区切り・マイク)
        s, info = None, {}
        app = create_app(None, {}, launcher=L, on_finished=on_finished)
        threading.Thread(target=L.preload, daemon=True).start()

    if s is not None:
        L.session = s
        s.start()
        start_source()
    port = find_port(a.host, a.port)
    if port != a.port:
        print(f"⚠️  ポート {a.port} は、別のプログラムが使っています。前回の講義トラッカーが残っているかもしれません"
              "(古いターミナルの窓を Ctrl + C で止めると解消します)。今回は {0} 番で開きます".format(port))
    url = f"http://{a.host}:{port}"
    if s is not None:
        print(f"✅ 準備できました。🌐 画面: {url}  (止める時は Ctrl + C)")
        print(f"📝 ノート保存先: {info['notes']}" if info.get("notes") else "📝 再生モードなので、ノートは保存しません")
    else:
        print(f"🌐 画面: {url}  (ブラウザで授業の設定をします。止める時は Ctrl + C)")
    if not a.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()

    try:
        box["server"] = uvicorn.Server(uvicorn.Config(app, host=a.host, port=port, log_level="warning",
                                                       timeout_graceful_shutdown=3))
        try:
            box["server"].run()
        except KeyboardInterrupt:                    # Ctrl + C で止めた時(エラーの表示を出さない)
            pass
    finally:
        sess = L.session
        if sess is not None and sess.spans and not sess.shutting_down:
            print("\n⏳ 終了します(最後のページを要約して保存中…)")
            sess.finish()
        wav = getattr(sess, "wav", None) if sess is not None else None
        if wav:
            wav.close()
        notes = sess.notes_path if sess is not None else None
        if notes:
            print(f"終了しました。ノートは {notes} に保存されています。")
        elif sess is not None:
            print("再生を終了しました(再生モードではノートを保存しません)。")
        else:
            print("終了しました(授業は始めませんでした)。")


if __name__ == "__main__":
    main()
