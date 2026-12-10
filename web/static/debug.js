// 確認用ページ(/debug)の動き。安全設定(CSP)でページ内の script は動かないので、ファイルに分けている
const $ = (id) => document.getElementById(id);
const state = { status: null, spans: new Map() };
const label = (p) => (p == null ? "スライド外" : "p." + p);
const hhmmss = (t) => (t || "").slice(11, 19);

function setStatus(st) {
  state.status = st;
  const names = { live: "録音中", off: "スライド外", paused: "一時停止中" };
  const live = state.replay ? "再生中" : "録音中";
  const text = st.finished ? "終了" : st.mode === "live" ? live : names[st.mode];
  $("pill").textContent = text + ` · ${st.chunk_seconds}秒ごと`;
  $("pill").className = "pill " + st.mode;
  $("page").textContent = label(st.page) + ` / ${st.pages}`;
  $("pause").textContent = st.mode === "paused" ? "再開" : "一時停止";
}

function renderSpan(sp) {
  let el = document.getElementById("span-" + sp.id);
  if (!el) {
    el = document.createElement("div");
    el.className = "span";
    el.id = "span-" + sp.id;
    $("feed").prepend(el);
  }
  const why = sp.reason === "spoken" ? " · 先生が言った番号" : sp.reason === "rescue" ? " · 迷子から復帰" : "";
  el.textContent = "";
  const meta = document.createElement("div");
  meta.className = "meta";
  // 文字は textContent でだけ入れる(HTML としては入れない)
  const t = document.createElement("span"); t.textContent = hhmmss(sp.time);
  const tag = document.createElement("span"); tag.className = sp.page == null ? "tag off" : "tag"; tag.textContent = label(sp.page);
  const sc = document.createElement("span"); sc.textContent = `類似度 ${Number(sp.cos).toFixed(2)} · 用語 ${Number(sp.hits)}${why}`;
  meta.append(t, tag, sc);
  const text = document.createElement("div");
  text.textContent = sp.text;                 // 書き起こしは文字としてだけ表示する
  el.append(meta, text);
}

function log(text, warn) {
  const d = document.createElement("div");
  if (warn) d.className = "warn";
  d.textContent = new Date().toLocaleTimeString("ja-JP") + "  " + text;
  $("log").prepend(d);
}

function onMessage(m) {
  if (m.status) setStatus(m.status);
  switch (m.type) {
    case "hello":
      state.replay = m.info.mode === "replay";
      setStatus(m.status);
      $("feed").textContent = "";
      m.spans.forEach(renderSpan);
      $("info").textContent = (m.info.mode === "replay" ? `再生:${m.info.source}` : `マイク:${m.info.mic || "未接続"}`) +
                              ` · ${m.deck.name}`;
      if (!m.quiet) log("つながりました");
      break;
    case "span": renderSpan(m.span); break;
    case "switched":
      (m.recent || []).forEach(renderSpan);
      log((m.how === "manual" ? "手動で " : m.reason === "spoken" ? "先生が言った番号で " :
           m.reason === "rescue" ? "迷子から復帰して " : "") + label(m.page) + " に切り替え" +
          (m.finished ? `(終わった区間:${m.finished.label}・発言${m.finished.n}件)` : ""));
      break;
    case "ai_done": log(`AI要約ができました:${m.label}「${m.data.title || ""}」`); break;
    case "ai_failed": log(`AI要約に失敗:${m.label}:${m.error}`, true); break;
    case "paused": log("一時停止しました"); break;
    case "resumed": log("再開しました"); break;
    case "speed": log(`${m.seconds}秒ごとに区切ります`); break;
    case "mic_error": if (m.first) log("マイクを開けませんでした:" + m.error + "\n" + m.help.join("\n"), true); break;
  }
}

async function command(body) {
  const r = await fetch("/api/command", { method: "POST", headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify(body) });
  const j = await r.json();
  if (j.result !== "ok") log(`操作「${body.action}」:${j.result}`, j.result !== "same");
  if (j.status) setStatus(j.status);
}

$("pause").onclick = () => command({ action: "toggle_pause" });
$("off").onclick = () => command({ action: "off" });
$("prev").onclick = () => command({ action: "page", page: Math.max(1, (state.status.anchor || 1) - 1) });
$("next").onclick = () => command({ action: "page", page: Math.min(state.status.pages, (state.status.anchor || 0) + 1) });
$("go").onclick = () => command({ action: "page", page: Number($("goto").value) });
$("ai").onclick = () => command({ action: "ai" });
document.querySelectorAll("[data-speed]").forEach((b) => b.onclick = () => command({ action: "speed", seconds: Number(b.dataset.speed) }));

// 通知(WebSocket)が使えない間は、2秒ごとに状態を取りに行って画面を更新する
let polling = null;
async function poll() {
  try {
    const st = await (await fetch("/api/state")).json();
    onMessage({ type: "hello", ...st, quiet: true });
  } catch (e) {
    $("conn").textContent = "サーバーが止まっています(ターミナルで app.py が動いているか確認してください)";
  }
}
function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => { $("conn").textContent = ""; clearInterval(polling); polling = null; };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    $("conn").textContent = "すぐに届く通知が使えないため、2秒ごとに更新しています";
    if (!polling) { poll(); polling = setInterval(poll, 2000); }
    setTimeout(connect, 5000);
  };
}
connect();
