// ブラウザ版だけの画面の部品:文字起こしのモデル、APIキーの削除、これまでのノート、ノートの保存
import { ASR_MODELS } from "./engine/models.js";
import { downloadText } from "./engine/backend.js";
import * as db from "./engine/store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export async function init(LT, problems) {
  // ---- 使えない環境の知らせ ----
  if (problems.length) {
    const p = el("p", "su-error", "このブラウザでは使えません:\n" + problems.join("\n") +
                 "\nパソコンの Chrome か Edge の最新版で開いてください。");
    $("su-form").before(p);
  }

  // ---- 文字起こしのモデル ----
  const env = await LT.env();
  const sel = $("su-model");
  for (const [key, m] of Object.entries(ASR_MODELS)) {
    const o = new Option(`${m.label}・初回のダウンロード ${m.size}`, key);
    if (m.needGpu && !env.webgpu) { o.disabled = true; o.textContent += "(このブラウザでは使えません)"; }
    sel.append(o);
  }
  sel.value = LT.defaultModel();
  const note = () => {
    const m = ASR_MODELS[sel.value];
    const gpu = env.webgpu ? "このブラウザでは GPU(WebGPU)が使えます。" : "このブラウザでは GPU(WebGPU)が使えないため、CPU で動かします(遅め)。";
    $("su-model-note").textContent = `${gpu}${m.needGpu ? "高精度は、専門用語の多い授業向け。" : ""}` +
      "モデルは初回だけインターネットからダウンロードされ、このブラウザに保存されます。授業中のダウンロードを避けるため、事前に準備してください。";
  };
  sel.onchange = () => { note(); render(); };
  note();
  $("su-model-go").onclick = () => {
    LT.loadModels(sel.value);
    if (!LT.micLabeled) allowMic();               // ついでにマイクの許可ももらう(押した時なら、ブラウザが聞いてくれる)
  };

  // ---- マイク:許可がないと、ブラウザはマイクの名前と一覧を教えてくれない ----
  const micBtn = el("button", "btn btn-small", "マイクを許可して、一覧から選ぶ");
  micBtn.type = "button";
  micBtn.hidden = true;
  $("su-mic").after(micBtn);
  async function allowMic() {
    micBtn.disabled = true;
    const ok = await LT.allowMic();
    micBtn.disabled = false;
    if (window.LT_suMics) await window.LT_suMics();
    renderMic();
    if (!ok) $("su-mic-note").textContent = "マイクが許可されませんでした。アドレス欄の左の印を押して、マイクを「許可」にしてください。";
  }
  function renderMic() {
    micBtn.hidden = !!LT.micLabeled;
    if (!LT.micLabeled && !$("su-mic-note").textContent) {
      $("su-mic-note").textContent = "まだマイクの名前が分かりません。「マイクを許可して、一覧から選ぶ」を押してください(授業を始める時にも聞かれます)。";
    }
  }
  micBtn.onclick = allowMic;
  setTimeout(renderMic, 800);
  // 以前に許可していれば、聞かずに一覧を出せる
  try {
    const st = await navigator.permissions.query({ name: "microphone" });
    if (st.state === "granted") { await LT.refreshMics(); if (window.LT_suMics) await window.LT_suMics(); }
  } catch (e) { /* 調べられないブラウザもある */ }
  setTimeout(renderMic, 800);

  function render() {
    const st = LT.state;
    $("su-model-go").disabled = st === "loading" || st === "starting" || st === "started";
    $("su-model-go").textContent = st === "loading" ? "準備中…" : LT.busyElsewhere ? "このタブで使う" :
      (st === "ready" && LT.modelKey === sel.value) ? "準備できています" :
      (st === "ready" ? "このモデルに切り替える" : "準備する");
    if (st === "ready" && LT.modelKey === sel.value) $("su-model-go").disabled = true;
    sel.disabled = st === "loading" || st === "starting" || st === "started";
    $("su-bar").hidden = !(st === "loading" && LT.progress != null);
    $("su-bar-fill").style.width = `${Math.round((LT.progress || 0) * 100)}%`;
  }
  LT.onChange(render);
  render();
  LT.autoload();

  // ---- APIキー:保存済みなら、削除できるようにする ----
  const keyRow = el("div", "row key-row");
  const keyText = el("span", "muted", "");
  const keyDel = el("button", "btn btn-small", "保存したキーを削除");
  keyDel.type = "button";
  keyRow.append(keyText, keyDel);
  $("su-key").after(keyRow);
  // キーを「このブラウザに保存する」か、「このタブを閉じたら消す」か(共用のパソコン向け)
  const remember = el("label", "check muted remember-key");
  const rememberBox = el("input");
  rememberBox.type = "checkbox";
  // 標準は「このタブを閉じたら消す」。同じアドレス(hatoiro.github.io)の別のページからも、このブラウザに
  // 保存したものは読めてしまうため、キーを長く置いておかない方を標準にする。
  // 以前に「保存する」を選んだ人と、すでにキーを保存してある人は、そのまま
  rememberBox.checked = (() => {
    try { const v = localStorage.getItem("lt-remember-key"); return v === "1" || (v == null && !!localStorage.getItem("lt-gemini-key")); } catch (e) { return false; }
  })();
  remember.append(rememberBox, el("span", null, "このブラウザに保存して、次からも使う(自分専用のパソコンの時だけ。チェックしないと、このタブを閉じた時に消えます)"));
  $("su-key-input").closest(".row").after(remember);
  LT.rememberKey = rememberBox.checked;
  rememberBox.onchange = () => {
    LT.rememberKey = rememberBox.checked;
    try { localStorage.setItem("lt-remember-key", rememberBox.checked ? "1" : "0"); } catch (e) { /* 覚えられなくても動く */ }
  };
  const renderKey = () => {
    keyRow.hidden = !LT.key;
    let saved = false;
    try { saved = !!localStorage.getItem("lt-gemini-key"); } catch (e) { /* 使えない */ }
    keyText.textContent = saved ? "Gemini APIキー:このブラウザに保存済み" : "Gemini APIキー:このタブを閉じるまで使います(保存していません)";
  };
  keyDel.onclick = async () => {
    await fetch("/api/setup/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "" }) });
    $("su-ai").checked = false;
    $("su-ai").dispatchEvent(new Event("change"));
    renderKey();
  };
  $("su-key-save").addEventListener("click", () => setTimeout(renderKey, 300));
  $("su-ai").addEventListener("change", () => {
    // 次に開いた時のために、選んだ状態を覚えておく
    try { localStorage.setItem("lt-ai", $("su-ai").checked ? "1" : "0"); } catch (e) { /* 覚えられなくても動く */ }
    // キーを消した後でも、入力欄が出るように(app.js は最初に読んだ「キーあり」を覚えているため)
    const box = $("su-key");
    if ($("su-ai").checked && !LT.key) box.hidden = false;
  });
  renderKey();

  // 「詳細設定」を閉じたままでも、AI要約のオン・オフが分かるように、見出しの横に出す
  const aiState = el("span", "adv-state");
  $("su-advanced").querySelector("summary").append(aiState);
  const renderAiState = () => { aiState.textContent = $("su-ai").checked ? "AI要約:オン" : "AI要約:オフ"; aiState.classList.toggle("on", $("su-ai").checked); };
  $("su-ai").addEventListener("change", renderAiState);
  $("su-key-save").addEventListener("click", () => setTimeout(renderAiState, 300));
  keyDel.addEventListener("click", () => setTimeout(renderAiState, 300));
  // app.js は前回の状態を、知らせずにチェック欄へ入れるので、設定画面の間は定期的に合わせる
  const aiTimer = setInterval(() => { if (LT.session) clearInterval(aiTimer); else renderAiState(); }, 800);

  // ---- これまでのノート ----
  async function renderNotes() {
    const box = $("su-notes");
    const items = (await db.all("notes").catch(() => [])).sort((a, b) => b.updated - a.updated);
    box.textContent = "";
    if (!items.length) { box.append(el("p", "muted", "まだありません")); return; }
    for (const n of items) {
      const row = el("div", "note-item");
      const d = new Date(n.updated);
      row.append(el("span", "name", n.name),
                 el("span", "muted when", `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}${n.final ? "" : "(途中まで)"}`));
      const dl = el("button", "btn btn-small", "ダウンロード");
      dl.type = "button";
      dl.onclick = () => downloadText(n.name, n.md);
      const rm = el("button", "btn btn-small", "削除");
      rm.type = "button";
      let armed = null;
      rm.onclick = async () => {                 // 押し間違い防止:2回押すと削除
        if (!armed) { rm.textContent = "もう一度押すと削除"; armed = setTimeout(() => { rm.textContent = "削除"; armed = null; }, 3000); return; }
        clearTimeout(armed);
        await db.del("notes", n.id);
        renderNotes();
      };
      row.append(dl, rm);
      box.append(row);
    }
  }
  renderNotes();

  // ---- 保存しているもの(大きさ)と、資料の削除 ----
  const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)}GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1e3))}KB`);
  async function renderStore() {
    const pdfs = (await db.all("pdfs").catch(() => [])).sort((a, b) => b.added - a.added);
    const notes = await db.all("notes").catch(() => []);
    const pdfBytes = pdfs.reduce((a, p) => a + p.data.byteLength, 0);
    const noteBytes = notes.reduce((a, n) => a + new Blob([n.md]).size, 0);
    let modelBytes = 0;
    try {
      const est = await navigator.storage.estimate();
      modelBytes = Math.max(0, (est.usage || 0) - pdfBytes - noteBytes);
    } catch (e) { /* 調べられないブラウザもある */ }
    $("su-store-sum").textContent =
      `文字起こしのモデル 約${mb(modelBytes)}・資料 ${pdfs.length}個(${mb(pdfBytes)})・ノート ${notes.length}個(${mb(noteBytes)})。` +
      "どれもパソコンの保存領域(ディスク)に置かれていて、メモリは使いません。メモリを使うのは、授業中に読み込んだモデルだけです。";
    const box = $("su-store-pdfs");
    box.textContent = "";
    for (const p of pdfs) {
      const row = el("div", "note-item");
      row.append(el("span", "name", p.name), el("span", "muted when", mb(p.data.byteLength)));
      const rm = el("button", "btn btn-small", "削除");
      rm.type = "button";
      let armed = null;
      rm.onclick = async () => {
        if (!armed) { rm.textContent = "もう一度押すと削除"; armed = setTimeout(() => { rm.textContent = "削除"; armed = null; }, 3000); return; }
        clearTimeout(armed);
        await LT.removePdf(p.id);
        try { const st = await (await fetch("/api/setup")).json(); if (window.LT_suFillPdfs) window.LT_suFillPdfs(st.pdfs); } catch (e) { /* そのまま */ }
        renderStore();
      };
      row.append(rm);
      box.append(row);
    }
  }
  renderStore();
  $("su-file").addEventListener("change", () => setTimeout(renderStore, 3000));

  // 共用のパソコンで使い終わった時:このブラウザから全部消す
  const wipe = el("div", "wipe-box");
  const wipeBtn = el("button", "btn btn-small", "このブラウザから全部消す");
  wipeBtn.type = "button";
  wipe.append(el("p", "muted", "資料・ノート・APIキー・設定・ダウンロードしたモデルを、このブラウザから消します。共用のパソコンで使い終わった時に。"), wipeBtn);
  $("su-store-pdfs").after(wipe);
  let wipeArmed = null;
  wipeBtn.onclick = async () => {
    if (!wipeArmed) {
      wipeBtn.textContent = "もう一度押すと、全部消します(元に戻せません)";
      wipeArmed = setTimeout(() => { wipeBtn.textContent = "このブラウザから全部消す"; wipeArmed = null; }, 4000);
      return;
    }
    clearTimeout(wipeArmed);
    wipeBtn.disabled = true;
    try {
      await LT.wipeAll();
      location.reload();
    } catch (e) {
      wipeBtn.disabled = false;
      wipeBtn.textContent = "このブラウザから全部消す";
      alertBox(e.message);
    }
  };

  // ---- 授業中:ノートを保存・閉じる前の確認 ----
  $("btn-save-notes").onclick = async () => {
    const r = await LT.notesNow();
    if (r) downloadText(r[0], r[1]);
  };
  LT.finishedHooks.push(showSummary);

  // ---- 授業で使う時の注意(確認は1回だけ。このブラウザに覚える)----
  const consent = $("su-consent");
  const ok = (() => { try { return localStorage.getItem("lt-consent") === "1"; } catch (e) { return false; } })();
  consent.checked = ok;
  if (ok) consent.closest(".consent").classList.add("done");
  window.LT_consent = () => consent.checked;
  consent.onchange = () => {
    try { localStorage.setItem("lt-consent", consent.checked ? "1" : "0"); } catch (e) { /* 覚えられなくても動く */ }
    $("su-go").disabled = !(LT.state === "ready") || !consent.checked;
  };
  $("su-go").disabled = !(LT.state === "ready") || !consent.checked;

  // ---- デモ ----
  $("su-demo").onclick = async () => {
    $("su-demo").disabled = true;
    const r = await fetch("/api/setup/demo", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const j = await r.json();
    if (j.result !== "ok") { $("su-demo").disabled = false; alertBox(j.error || "デモを始められませんでした"); }
  };
  initSettings(LT);
  window.addEventListener("beforeunload", (e) => {
    if (LT.session && !LT.session.done) { e.preventDefault(); e.returnValue = ""; }
  });
}

function alertBox(text) {
  const p = $("su-error");
  p.textContent = text;
  p.hidden = false;
}

// ---- 授業の終わり:要点だけのまとめを出し、保存の仕方を選んでもらう ----
function showSummary(text, name) {
  const dlg = el("dialog", "summary-dialog");
  dlg.setAttribute("aria-labelledby", "sumd-title");
  const h = el("h2", null, "授業のまとめ(各ページの要点)");
  h.id = "sumd-title";
  const box = el("div", "summary-text", text);
  box.tabIndex = 0;
  const note = el("p", "muted", window.LT && window.LT.demo
    ? "デモはここまでです。実際に使う時は、ページを再読み込みして、設定画面から始めてください。"
    : "書き起こしを含む全文のノートは、設定画面の「これまでのノート」にあります。");
  const row = el("div", "row summary-actions");
  const bTxt = el("button", "btn btn-primary", "テキストで保存(.txt)");
  const bImg = el("button", "btn", "画像で保存(スクショ)");
  const bNo = el("button", "btn", "何もしない");
  for (const b of [bTxt, bImg, bNo]) b.type = "button";
  bTxt.onclick = () => downloadText(`${name}.txt`, text, "text/plain");
  bImg.onclick = async () => {
    const blob = await textImage(text);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name}.png`;
    document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  bNo.onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());
  row.append(bTxt, bImg, bNo);
  dlg.append(h, box, note, row);
  document.body.append(dlg);
  dlg.showModal();
  bTxt.focus();
}

// まとめの文字を、読みやすい画像(PNG)に描く
async function textImage(text) {
  const W = 1080, pad = 64, size = 30, lh = Math.round(size * 1.6);
  const font = (bold, px = size) => `${bold ? "700" : "400"} ${px}px "Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Meiryo",sans-serif`;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  const lines = [];
  const raw = text.split("\n");
  raw.forEach((line, i) => {
    const title = i === 0, head = line.startsWith("■");
    const px = title ? 40 : size;
    ctx.font = font(title || head, px);
    if (!line) { lines.push({ t: "", px, bold: false, gap: true }); return; }
    let cur = "";
    for (const ch of line) {                     // 幅に合わせて折り返す
      // 句読点・閉じかっこは行頭に来ないように(少しはみ出しても前の行に付ける)
      if (ctx.measureText(cur + ch).width > W - pad * 2 && cur && !"、。,.)」』】!?！？ー".includes(ch)) { lines.push({ t: cur, px, bold: title || head }); cur = (head ? "" : "  ") + ch; }
      else cur += ch;
    }
    lines.push({ t: cur, px, bold: title || head, head });
  });
  const H = pad * 2 + lines.reduce((a, l) => a + (l.gap ? lh * 0.6 : Math.round(l.px * 1.6)), 0);
  c.width = W; c.height = Math.min(H, 30000);
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, c.height);
  let y = pad;
  for (const l of lines) {
    if (l.gap) { y += lh * 0.6; continue; }
    const h = Math.round(l.px * 1.6);
    ctx.font = font(l.bold, l.px);
    ctx.fillStyle = l.head ? "#8c5306" : "#1e1a15";
    ctx.textBaseline = "middle";
    ctx.fillText(l.t, pad, y + h / 2);
    y += h;
  }
  return new Promise((r) => c.toBlob(r, "image/png"));
}

// ---- 授業中の「設定」:めったに変えないもの(マイク)と、始めた時の設定をここにまとめる ----
// (区切りの長さはヘッダーの中央、キー操作は下のステータスバーにある)
// 授業中によく使う操作(一時停止・ページ修正・スライド外・区切る・終える)は、画面に出したままにする
function initSettings(LT) {
  const btn = el("button", "btn", "設定");
  btn.type = "button";
  btn.id = "btn-settings";
  btn.setAttribute("aria-haspopup", "dialog");
  $("btn-pause").before(btn);

  const dlg = el("dialog", "drawer");
  dlg.setAttribute("aria-labelledby", "drawer-title");
  const head = el("div", "drawer-head");
  const h = el("h2", null, "授業の設定");
  h.id = "drawer-title";
  const close = el("button", "btn btn-small", "閉じる");
  close.type = "button";
  close.onclick = () => dlg.close();
  head.append(h, close);

  const sec = (title) => { const s = el("section", "drawer-sec"); s.append(el("h3", null, title)); dlg.append(s); return s; };
  dlg.append(head);

  // 録音(授業の途中でも変えられる):もとの部品をそのまま移すので、動きは今までと同じ
  const rec = sec("録音");
  const micRow = el("div", "drawer-row");
  micRow.append(el("span", "drawer-label", "マイク"), $("mic-select"));
  rec.append(micRow, el("p", "muted", "マイクは次の録音から切り替わります。"));
  $("mic-box").classList.add("moved");             // 部品は設定へ移した(箱は app.js が使うので残す)

  // 始めた時の設定(見るだけ)
  const info = sec("この授業");
  const infoBox = el("dl", "drawer-dl");
  info.append(infoBox);


  function renderInfo() {
    const s = LT.session;
    infoBox.textContent = "";
    if (!s) return;
    const row = (k, v) => { infoBox.append(el("dt", null, k), el("dd", null, v)); };
    const deck = s.deck;
    const kind = { slides: "スライド", sections: "レジュメ(項目ごと)", none: "資料なし(話題ごとに区切る)" }[deck.mode] || deck.mode;
    if (deck.fileNames.length > 1) {
      row("資料", deck.files().map((f) => `${f.name}(${deck.label(f.start - 1)}〜${deck.label(f.end - 1)})`).join("\n"));
    } else row("資料", deck.name || "なし");
    row("資料の種類", kind);
    row("文字起こし", LT.models ? LT.models.label : (LT.info.engine || "-"));
    row("AI要約", s.ai ? "オン(Gemini。スライドと書き起こしの文字だけを送る)" : "オフ(外部には何も送らない)");
    row("始めた時刻", `${s.started_at.getHours()}:${String(s.started_at.getMinutes()).padStart(2, "0")}`);
    row("ノート", "このブラウザに自動で保存中(上の「ノートを保存」でも取り出せる)");
  }

  btn.onclick = () => { renderInfo(); dlg.showModal(); };
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });   // 外側を押すと閉じる
  document.body.append(dlg);
}
