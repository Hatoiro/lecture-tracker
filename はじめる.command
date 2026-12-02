#!/bin/bash
# Mac 用:このファイルをダブルクリックすると、講義トラッカーが起動してブラウザが開く
# (初回だけ、必要なものを自動で入れるので数分〜十数分かかる)
cd "$(dirname "$0")" || exit 1

PY=""
for c in python3.12 python3.11 python3.13 python3.10 python3; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
    PY="$c"; break
  fi
done

if [ -z "$PY" ]; then
  echo "Python 3.10 以上が見つかりません。"
  echo "https://www.python.org/downloads/ から Python を入れてから、もう一度このファイルを開いてください。"
  read -r -p "Enter キーで閉じます…" _
  exit 1
fi

"$PY" start.py "$@"
