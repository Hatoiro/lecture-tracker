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
    $("su-model-go").textContent = st === "loading" ? "準備中…" :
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
  const renderKey = () => {
    keyRow.hidden = !LT.key;
    keyText.textContent = "Gemini APIキー:このブラウザに保存済み";
  };
  keyDel.onclick = async () => {
    await fetch("/api/setup/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "" }) });
    $("su-ai").checked = false;
    $("su-ai").dispatchEvent(new Event("change"));
    renderKey();
  };
  $("su-key-save").addEventListener("click", () => setTimeout(renderKey, 300));
  $("su-ai").addEventListener("change", () => {
    // キーを消した後でも、入力欄が出るように(app.js は最初に読んだ「キーあり」を覚えているため)
    const box = $("su-key");
    if ($("su-ai").checked && !LT.key) box.hidden = false;
  });
  renderKey();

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

  // ---- 授業中:ノートを保存・閉じる前の確認 ----
  $("btn-save-notes").onclick = async () => {
    const r = await LT.notesNow();
    if (r) downloadText(r[0], r[1]);
  };
  window.addEventListener("beforeunload", (e) => {
    if (LT.session && !LT.session.done) { e.preventDefault(); e.returnValue = ""; }
  });
}
