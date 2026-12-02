# 講義トラッカー(ブラウザ版)

URL を開くだけで使える版です(インストール・ターミナル不要)。
文字起こし(Whisper)・ページの判定・ノート作りは、すべてブラウザの中で動き、**音声は外へ送りません**。

## 使い方

1. Chrome か Edge(パソコン)で、公開したページを開く
2. 「文字起こしのモデル」を選んで「準備する」(初回だけダウンロード。2回目からは不要)
   - 高精度(Whisper large-v3-turbo・約1.6GB):GPU(WebGPU)が使えるブラウザ向け。専門用語の多い授業はこれ
   - 標準(Whisper small・約400MB)/軽量(Whisper base・約200MB):GPU が使えない時
3. 資料(PDF)を追加してチェック(なくても始められる。複数ならチェックした順にまとめる)
4. 「授業を始める」→ マイクの使用を「許可」
5. 終わったら「授業を終える」を2回押す → 各ページの要点だけのまとめが出る。「テキストで保存」「画像で保存」「何もしない」から選ぶ。書き起こしを含む全文のノート(.md)は、設定画面の「これまでのノート」から取り出せる

- AI要約は標準でオフ。使う時だけ「AI要約」にチェックを入れ、自分の Gemini APIキーを貼る(このブラウザにだけ保存。「保存したキーを削除」で消せる)
- 資料・ノート・キーは、このブラウザの中にだけ保存される(ほかの人・ほかのパソコンからは見えない)
- 授業中でも、上の「ノートを保存」で、いまのノート(.md)を取り出せる
- 授業中はタブを閉じない(閉じようとすると確認が出る)。画面が消えないようにしている(対応ブラウザのみ)

## 仕組み

| 部品 | ファイル | 中身 |
|---|---|---|
| 画面 | `index.html`・`app.js`・`app.css` | Python 版の `web/` から `tools/build_ui.py` で作る(同じ画面) |
| サーバー役 | `engine/backend.js` | Python 版の `web/server.py`・`launcher.py` の代わり。画面の `/api/…` をブラウザの中で受ける |
| 判定・ノート | `engine/session.js`・`judge.js`・`slides.js`・`topics.js`・`spoken.js`・`summary.js`・`text.js`・`notes.js` | Python 版の `core/` を移植。同じ発言・同じベクトルなら、ページ・話題・ノートが Python 版と完全に一致することを確認済み |
| 文字起こし・ベクトル化 | `engine/worker.js`・`models.js` | transformers.js(ONNX Runtime Web)。WebGPU があれば GPU、なければ CPU |
| PDF | `engine/pdfdeck.js` | pdf.js |
| マイク | `engine/mic.js` | 録音を止めずに続け、16kHz にしてためる(文字起こし中の音声も失わない) |
| AI要約 | `engine/ai.js` | Gemini API へブラウザから直接送る(任意) |
| 部品のコピー | `vendor/` | transformers.js 3.8.1・pdf.js 4.10.38(それぞれのライセンスは各フォルダ) |

## 手元で試す

ブラウザは `file://` では動かないので、簡単なサーバーで開く:`python3 -m http.server 8000`(このフォルダで)→ http://localhost:8000
URL の最後に `?mock=1` を付けると、モデルとマイクを使わない「模擬」で画面の動きを確かめられる。

## 公開(GitHub Pages)

このリポジトリを GitHub に置き、Settings → Pages → Source を「GitHub Actions」にすると、
`.github/workflows/pages.yml` が `browser/` を公開する。

## 動作確認(2026年12月・MacBook Pro / Chrome 系ブラウザ / WebGPU)

- 高精度モデル:初回のダウンロード 約1.6GB(文章のベクトル化のモデルを含む)。2回目からはブラウザに保存されたものを使う
- 日本語の音声(約7秒)を正しく文字にできた。25秒ぶんの音声の処理は約3.5秒(授業の進みに十分追いつく)
- 実際の授業での専門用語の正答率・ページ判定の正答率は、これから測る
