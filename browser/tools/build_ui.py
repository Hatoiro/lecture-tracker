"""ブラウザ版の画面(browser/app.js・index.html・app.css)を、Python 版の画面(web/)から作る。
Python 版の画面を直したら、このファイルを実行すると、ブラウザ版にも反映される:
    python browser/tools/build_ui.py
(置き換える場所が見つからない時は、止まって知らせる)"""

from pathlib import Path

HERE = Path(__file__).resolve().parent.parent      # browser/
WEB = HERE.parent / "web"


def sub(s, a, b, name):
    if a not in s:
        raise SystemExit(f"[{name}] 置き換える場所が見つかりません:\n{a[:200]}")
    return s.replace(a, b)


def build_js():
    s = (WEB / "static" / "app.js").read_text(encoding="utf-8")
    n = "app.js"
    s = "// ※ このファイルは tools/build_ui.py が web/static/app.js から作ったもの。直す時は web/ 側を直して作り直す\n" + s
    # スライドの画像:サーバーの URL ではなく、ブラウザの中で描いた画像を使う
    s = sub(s, '''    img.removeAttribute("src"); $("slide-empty").hidden = false;''',
               '''    img.removeAttribute("src"); delete img.dataset.key; $("slide-empty").hidden = false;''', n)
    s = sub(s, '''  const src = `/api/pages/${page}/image?width=${imageWidth($("slide"))}`;
  if (img.getAttribute("src") !== src) {
    $("unit-layer").textContent = "";        // 枠は、新しいページの画像が出てから描く(古い画像に重ならないように)
    img.src = src;''', '''  const width = imageWidth($("slide"));
  const key = `${page}@${width}`;
  if (img.dataset.key !== key) {
    $("unit-layer").textContent = "";        // 枠は、新しいページの画像が出てから描く(古い画像に重ならないように)
    img.dataset.key = key;
    LT.pageImage(page, width).then((u) => { if (u && img.dataset.key === key) img.src = u; });''', n)
    s = sub(s, '''      img.src = `/api/pages/${p}/image?width=240`;''',
               '''      LT.pageImage(p, 240).then((u) => { if (u) img.src = u; });''', n)
    # 通知:WebSocket ではなく、ブラウザの中の窓口
    s = sub(s, '''  const ws = new WebSocket(`ws://${location.host}/ws`);''', '''  const ws = LT.socket();''', n)
    # ターミナル・サーバー向けの案内を、ブラウザ版の言い方に
    s = sub(s, '"ターミナルにエラーが出ていないか確認してください。画面を再読み込み(Cmd + Shift + R)すると直ることがあります"',
               '"画面を再読み込みすると直ることがあります(それまでの記録は、設定画面の「これまでのノート」に残っています)"', n)
    s = sub(s, '"操作は処理中です。少し待っても変わらない時は、ターミナルの表示を確認してください"', '"操作は処理中です。少し待ってください"', n)
    s = sub(s, '''e.name === "AbortError" ? "サーバーから返事がありません。ターミナルの表示を確認してください"
                                       : "サーバーが止まっていないか、ターミナルを確認してください"''',
               '''e.name === "AbortError" ? "処理が混み合っています。少し待ってから、もう一度押してください"
                                       : "画面を再読み込みしてください"''', n)
    s = sub(s, '"サーバーが忙しいようです"', '"処理が混み合っています"', n)
    s = sub(s, '`ノートを保存しました:${S.info.notes}\\nターミナルも自動で終わります。このタブは閉じて大丈夫です。`',
               '`ノートを保存しました:${S.info.notes}\\nこのタブは閉じて大丈夫です。`', n)
    s = sub(s, '''showBanner("error", "サーバーが止まっています", "ターミナルで app.py が動いているか確認してください");''',
               '''showBanner("error", "授業のデータに接続できません", "画面を再読み込みしてください");''', n)
    s = sub(s, '"サーバーの返事を待っています…(モデルの準備中かもしれません。ターミナルを見てください)"', '"準備しています…"', n)
    s = sub(s, '"サーバーの返事を待っています…(ターミナルを確認してください)"', '"準備しています…"', n)
    s = sub(s, '''`${m.chunk}秒ぶんの音声に ${m.asr}秒かかっています。この間の音声は録れません。` +
                 "ほかのアプリを閉じるか、config.py の FASTER_MODEL を \\"small\\" にしてください(精度は下がります)"''',
               '''`${m.chunk}秒ぶんの音声に ${m.asr}秒かかっています。録音は続けていますが、文字になるのが遅れます。` +
                 "ほかのアプリやタブを閉じるか、次の授業から、設定画面で軽いモデル(標準・軽量)を選んでください"''', n)
    s = sub(s, "`文字起こし:${st.engine}。音声は、このパソコンの中だけで文字にします(外へは送りません)。`",
               "`文字起こし:${st.engine}。音声は、このブラウザの中だけで文字にします(外へは送りません)。`", n)
    s = sub(s, '(slides フォルダに保存)', '(このブラウザの中に保存)', n)
    # マイクの一覧を、ブラウザ版の部品(extra.js)からも作り直せるようにする(マイクを許可した直後など)
    s = sub(s, "async function suSetMic(index) {", "window.LT_suMics = () => suMics();\nasync function suSetMic(index) {", n)
    s = sub(s, "function suFillPdfs(list, pick) {", "window.LT_suFillPdfs = (list) => suFillPdfs(list);\nfunction suFillPdfs(list, pick) {", n)
    s = sub(s, '画面の「マイク」欄で、別のマイクにも切り替えられます', '右上の「設定」の「マイク」で、別のマイクにも切り替えられます', n)
    s = sub(s, '''function suUpdateGo() {
  $("su-go").disabled = !SU.ready;''', '''function suUpdateGo() {
  // 「授業で使う時の注意」を確認するまで、始められない(確認の状態は extra.js が持つ)
  $("su-go").disabled = !SU.ready || !(window.LT_consent && window.LT_consent());''', n)
    s = sub(s, '"APIキーが未設定です"', '"AI要約はオフです(設定画面でオンにできます)"', n)
    # 留学生向け拡張(browser/intl/)の差し込み口。翻訳がオンの時だけ window.LTX があり、オフなら何も起きない
    s = sub(s, '''      line.append(meta, el("div", "line-text", sp.text));
      feed.append(line);''', '''      line.append(meta, el("div", "line-text", sp.text));
      if (window.LTX) window.LTX.line(line, sp);
      feed.append(line);''', n)
    s = sub(s, '''    chips.append(el("span", "chip" + (t.spoken ? " on" : ""), t.term));''',
               '''    const chip = el("span", "chip" + (t.spoken ? " on" : ""), t.term);
    chips.append(chip);
    if (window.LTX) window.LTX.chip(chip, t);''', n)
    s = sub(s, '''                               width: (x1 - x0) * 100 + "%", height: (y1 - y0) * 100 + "%" });
      layer.append(r);''', '''                               width: (x1 - x0) * 100 + "%", height: (y1 - y0) * 100 + "%" });
      layer.append(r);
      if (window.LTX) window.LTX.mark(r, t);''', n)
    # 要点(要約)欄:翻訳がオンなら、表示の切り替え(両方/日本語/訳)に合わせて要点にも訳を付ける
    s = sub(s, '''  if (item.error) body.append(el("div", "fixes", item.error));
}''', '''  if (item.error) body.append(el("div", "fixes", item.error));
  if (window.LTX && window.LTX.summary) window.LTX.summary(body, item);
}''', n)
    return s


def build_html():
    s = (WEB / "index.html").read_text(encoding="utf-8")
    n = "index.html"
    s = sub(s, '<title>講義トラッカー</title>\n<link rel="stylesheet" href="/static/app.css">',
            '<title>講義トラッカー</title>\n<meta name="description" content="授業の音声から、いま説明しているスライドのページを追う。ブラウザの中だけで動く">\n'
            # 通信先を限る(CSP):自分のファイル・モデルの置き場所(Hugging Face)・AI要約(Gemini)だけ。
            # 音声やノートを、ほかの場所へ送る道をふさぐ。WebAssembly(文字起こし)のために wasm-unsafe-eval だけ許す
            '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'wasm-unsafe-eval\'; '
            'worker-src \'self\'; connect-src \'self\' https://huggingface.co https://*.huggingface.co https://*.hf.co '
            'https://generativelanguage.googleapis.com; img-src \'self\' blob: data:; style-src \'self\'; font-src \'self\' data:; '
            'media-src \'self\' blob:; object-src \'none\'; base-uri \'none\'; form-action \'none\'">\n'
            '<meta name="referrer" content="no-referrer">\n'
            '<link rel="icon" href="icon.svg" type="image/svg+xml">\n<link rel="stylesheet" href="app.css">\n<link rel="stylesheet" href="extra.css">', n)
    s = sub(s, '<script src="/static/app.js"></script>', '<script type="module" src="main.js"></script>', n)
    s = sub(s, '\n        · <a href="/debug">確認用の画面</a>', '', n)
    # 録音の保存(.wav)は、ブラウザ版では使わない
    s = sub(s, '<label class="check muted"><input type="checkbox" id="su-wav">',
               '<label class="check muted" hidden><input type="checkbox" id="su-wav">', n)
    s = sub(s, '<p class="muted" id="su-engine">音声は、このパソコンの中だけで文字にします(外へは送りません)。</p>',
               '<p class="muted" id="su-engine">音声は、このブラウザの中だけで文字にします(外へは送りません)。</p>', n)
    s = sub(s, '<p class="muted" id="su-key-note">このパソコンの lecture-tracker フォルダの .env にだけ保存します(あなた以外は読めない権限)。画面には表示しません。</p>',
               '<p class="muted" id="su-key-note">キーはこのブラウザの中にだけ置き、Google(Gemini)以外には送りません。画面には表示しません。標準では、このタブを閉じると消えます。'
               '<a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener">Google AI Studio</a> で無料で作れます。</p>', n)
    # デモ(録音しない):カードの上に、控えめな1行で
    s = sub(s, '    <div class="setup-card">', '''    <section class="demo-box" aria-labelledby="su-demo-title">
      <div class="demo-text">
        <h2 id="su-demo-title">まずはデモで試す</h2>
        <p class="muted">録音はしません。架空の講義のスライドと書き起こしを流して、ページの追跡・要点・授業のまとめまでを1分ほどで見せます。モデルのダウンロードも不要です。</p>
      </div>
      <button type="button" class="btn btn-primary" id="su-demo">デモを見る</button>
    </section>

    <div class="setup-card">''', n)
    # 授業で使う時の注意(確認のチェック)は、「授業を始める」の直前に
    s = sub(s, '      <p class="su-error" id="su-error" role="alert" hidden></p>', '''      <div class="consent">
        <p><strong>授業で使う時の注意</strong></p>
        <ul>
          <li>このツールは、ノートテイクなど人による支援の代わりではなく、補助です。判定や文字起こしには誤りがあります。</li>
          <li>音声は外へ送らず、このブラウザの中だけで処理します。</li>
        </ul>
        <label class="check"><input type="checkbox" id="su-consent"><span>確認しました(次からは聞きません)</span></label>
      </div>
      <p class="su-error" id="su-error" role="alert" hidden></p>''', n)
    # 文字起こしのモデル(ブラウザ版だけ):必須の手順の最初(①)
    s = sub(s, '    <form id="su-form" class="setup-form" autocomplete="off" novalidate>\n',
            '''    <form id="su-form" class="setup-form" autocomplete="off" novalidate>
      <fieldset id="su-model-box" class="step">
        <legend>文字起こしのモデル<span class="muted legend-sub">このブラウザの中で動かします(音声は外へ送りません)</span></legend>
        <div class="row">
          <select id="su-model" aria-label="文字起こしのモデル"></select>
          <button type="button" class="btn" id="su-model-go">準備する</button>
        </div>
        <div class="bar" id="su-bar" hidden><span id="su-bar-fill"></span></div>
        <p class="muted" id="su-model-note"></p>
      </fieldset>
''', n)
    # カードの下:これまでのノート・保存しているもの。いちばん下に「大学・支援部署の方へ」(開閉式)
    s = sub(s, '    </div><!-- /setup-card -->', '''    </div><!-- /setup-card -->

    <section class="notes-box" aria-labelledby="su-notes-title">
      <h2 id="su-notes-title">これまでのノート<span class="muted legend-sub">新しい3つだけ残し、古いものは自動で削除します</span></h2>
      <div id="su-notes"><p class="muted">まだありません</p></div>
    </section>

    <details class="notes-box store-box">
      <summary><h2 id="su-store-title">このブラウザに保存しているもの</h2></summary>
      <p class="muted" id="su-store-sum"></p>
      <div id="su-store-pdfs"></div>
    </details>

    <footer class="setup-foot">
      <details class="org-box">
        <summary>大学・支援部署の方へ</summary>
        <p>講義を聞き取りにくい学生の、授業中の補助を目的としたツールです。音声は学外に送らず、インストールも不要です。
          学内での試用・導入のご相談を受け付けています。</p>
        <ul class="org-links">
          <li><a href="https://github.com/Hatoiro/lecture-tracker/blob/main/docs/%E5%B0%8E%E5%85%A5%E3%82%AC%E3%82%A4%E3%83%89.md" target="_blank" rel="noopener">導入ガイド(データの流れ・AI要約の扱い・提供の形)</a></li>
          <li><a href="https://hatoiro.github.io/" target="_blank" rel="noopener">開発者のサイト(お問い合わせ)</a></li>
          <li><a href="https://github.com/Hatoiro/lecture-tracker" target="_blank" rel="noopener">ソースコード(GitHub)</a></li>
        </ul>
      </details>
      <p class="muted foot">講義トラッカー(ブラウザ版)。資料・ノート・APIキーは、このブラウザの中にだけ保存されます。
        AI要約をオンにした時だけ、スライドの文字と書き起こしの文字が Google(Gemini)に送られます。</p>
    </footer>''', n)
    # 授業中:いつでもノートを取り出せるボタン
    s = sub(s, '      <button type="button" class="btn btn-danger" id="btn-finish">授業を終える</button>',
               '      <button type="button" class="btn" id="btn-save-notes" title="いまのノートを .md でダウンロード">ノートを保存</button>\n'
               '      <button type="button" class="btn btn-danger" id="btn-finish">授業を終える</button>', n)
    return s


def build_css():
    return ("/* ※ このファイルは tools/build_ui.py が web/static/app.css から作ったもの */\n"
            + (WEB / "static" / "app.css").read_text(encoding="utf-8"))


if __name__ == "__main__":
    (HERE / "app.js").write_text(build_js(), encoding="utf-8")
    (HERE / "index.html").write_text(build_html(), encoding="utf-8")
    (HERE / "app.css").write_text(build_css(), encoding="utf-8")
    print("browser/app.js・index.html・app.css を作りました")
