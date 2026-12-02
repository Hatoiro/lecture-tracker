"""
講義トラッカーを起動する(「はじめる.command」「はじめる.bat」から呼ばれる)

1. 初回だけ、このフォルダの中に専用の Python 環境(.venv)を作り、必要なものを入れる(数分〜十数分)
2. requirements.txt が変わっていたら、足りないものを入れ直す
3. 講義トラッカー(app.py)を起動して、ブラウザで画面を開く

このファイルは Python の標準の機能だけで動く(先に何かを入れる必要はない)。
"""

import hashlib
import os
import subprocess
import sys
import venv
from pathlib import Path

HERE = Path(__file__).resolve().parent
MIN_PY = (3, 10)


def say(msg=""):
    print(msg, flush=True)


def pause_and_exit(code):
    if sys.stdin and sys.stdin.isatty():
        try:
            input("\nEnter キーを押すと閉じます…")
        except EOFError:
            pass
    sys.exit(code)


def env_dir():
    """使う環境:これまで使ってきた venv/ があればそれを、なければ .venv/ を作って使う"""
    old = HERE / "venv"
    return old if (old / ("Scripts" if os.name == "nt" else "bin")).exists() else HERE / ".venv"


def env_python(d):
    return d / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def main():
    if sys.version_info < MIN_PY:
        say(f"Python {MIN_PY[0]}.{MIN_PY[1]} 以上が必要です(いまは {sys.version.split()[0]})。")
        say("https://www.python.org/downloads/ から新しい Python を入れてください。")
        pause_and_exit(1)

    d = env_dir()
    py = env_python(d)
    if not py.exists():
        say("🛠  初回の準備:このフォルダの中に専用の環境を作ります…")
        venv.create(d, with_pip=True)

    req = HERE / "requirements.txt"
    stamp = d / ".requirements.sha256"
    digest = hashlib.sha256(req.read_bytes()).hexdigest()
    if not stamp.exists() or stamp.read_text().strip() != digest:
        say("📦 必要なものを入れています(初回は数分〜十数分。インターネットが必要です)…")
        try:
            subprocess.check_call([str(py), "-m", "pip", "install", "--upgrade", "pip"])
            subprocess.check_call([str(py), "-m", "pip", "install", "-r", str(req)])
        except subprocess.CalledProcessError:
            say("\n⚠️  入れるのに失敗しました。インターネットにつながっているか確認して、もう一度起動してください。")
            say("   何度も失敗する時は、上に出ているエラーの文を開発者に送ってください。")
            pause_and_exit(1)
        stamp.write_text(digest)
        say("✅ 準備ができました\n")

    os.chdir(HERE)
    env = dict(os.environ, PYTHONUTF8="1")
    try:
        code = subprocess.call([str(py), "app.py", *sys.argv[1:]], env=env)
    except KeyboardInterrupt:
        code = 0
    if code not in (0, 130, -2):
        pause_and_exit(code)
    sys.exit(0)


if __name__ == "__main__":
    main()
