// ※ このファイルは tools/build_ui.py が web/static/app.js から作ったもの。直す時は web/ 側を直して作り直す
// 講義トラッカーの画面
// サーバー(web/server.py)から届く通知を受けて、画面を書き換える。
// 書き起こしなど外から来た文字は、必ず textContent で入れる(HTMLとして解釈しない)

const $ = (id) => document.getElementById(id);
const app = $("app");
const TIMELINE_MIN = 20;               // 「授業の流れ」に出す直近の分数

const S = {
  info: {}, deck: {}, status: null,
  spans: new Map(),                    // 発言 id → 発言
  breaks: [],                          // 一時停止 {start, end}
  summaries: new Map(),                // 区間の最初の発言 id → {label, summary, keywords, ai, aiState, error}
  lastFinishedKey: null,
  hist: new Map(),                     // 終わった区間の一覧 key → {label, start}(要点の本文は、選んだ時に取りに行く)
  viewKey: null,                       // 「これまでの要点」で選んだ区間(null = 最新を追う)
  live: null,                          // 「いまのページをAI要約」の結果
  terms: { page: null, data: null, at: 0 },
  micError: null,
  finishing: false,
  shownPage: null,
  ver: 0,                              // 発言や区間名が変わるたびに増やす(groups() の作り直しの目印)
  feedLimit: 200,                      // 書き起こし欄に出す発言の数(長い授業でも重くならないように)
};

// ---------------- 小さな道具 ----------------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const hms = (t) => (t || "").slice(11, 19);
const hm = (t) => (t || "").slice(11, 16);
// 資料の種類:"slides"(1ページ=1枚)/"sections"(レジュメを項目に分けた)/"none"(資料なし)
const noDeck = () => !!S.deck && S.deck.mode === "none";
const isSections = () => !!S.deck && S.deck.mode === "sections";
const unitLabel = (p) => (isSections() ? "項目" : "p.") + p;
const unitTitle = (p) => (isSections() && S.deck.units && S.deck.units[p - 1] ? S.deck.units[p - 1].title : "");
const label = (p) => (p == null ? (noDeck() ? "話題" : "スライド外") : unitLabel(p));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 保存できなくても動く */ } },
};

async function command(body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);       // 返事が来ないまま固まらないように
  try {
    const r = await fetch("/api/command", { method: "POST", headers: { "Content-Type": "application/json" },
                                            body: JSON.stringify(body), signal: ctl.signal });
    if (r.status === 403 || r.status === 409 || r.status >= 500) {
      showBanner("error", `操作がうまくいきませんでした(エラー ${r.status})`,
                 "画面を再読み込みすると直ることがあります(それまでの記録は、設定画面の「これまでのノート」に残っています)");
      setTimeout(updateBanner, 8000);
      return "error";
    }
    const j = await r.json();
    if (j.status) applyStatus(j.status);
    if (j.result === "busy") {
      showBanner("", "処理が混み合っています", "操作は処理中です。少し待ってください");
      setTimeout(updateBanner, 6000);
    }
    return j.result;
  } catch (e) {
    showBanner("error", "操作を送れませんでした",
               e.name === "AbortError" ? "処理が混み合っています。少し待ってから、もう一度押してください"
                                       : "画面を再読み込みしてください");
    setTimeout(updateBanner, 8000);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- 区間(同じページ・同じ話題が続いた発言のまとまり)----------------
let groupsMemo = { key: null, out: null };
function groups() {               // 発言を区間にまとめる。変わっていなければ前回の結果を使う
  const memoKey = `${S.ver}|${S.hist.size}|${noDeck()}`;
  if (groupsMemo.key === memoKey) return groupsMemo.out;
  const out = [];
  [...S.spans.values()].sort((a, b) => a.id - b.id).forEach((sp) => {
    const g = out[out.length - 1];
    const topic = sp.topic || 0;
    if (g && g.page === sp.page && g.topic === topic) g.items.push(sp);
    else out.push({ page: sp.page, topic, key: sp.id, items: [sp] });
  });
  // 名前:終わった区間はサーバーが付けた名前を使う。進行中の区間は同じ決まりで付ける
  out.forEach((g, i) => {
    const known = S.hist.get(g.key);
    if (known && known.label) { g.label = known.label; return; }
    if (noDeck()) { g.label = `話題${g.topic + 1}`; return; }
    let k = 1;
    for (let j = i - 1; j >= 0 && out[j].page === g.page; j--) k++;
    g.label = k === 1 ? label(g.page) : `${label(g.page)}(話題${k})`;
  });
  groupsMemo = { key: memoKey, out };
  return out;
}

// ---------------- 状態(ヘッダー・ツールバー・スライドの上)----------------
function currentPage() {            // スライドに表示するページ(スライド外の間は、戻る先のページ)
  const st = S.status;
  return st ? (st.page != null ? st.page : st.anchor) : null;
}

function modeOf(st) {
  if (st.saved || S.finishing) return "done";
  return st.mode;
}

function applyStatus(st) {
  // 操作の返事(HTTP)が、あとから届いた通知(WebSocket)より古いことがある。「保存済み」は戻さない
  if (S.status && S.status.saved) st = { ...st, saved: true, finished: true };
  S.status = st;
  const mode = modeOf(st);
  app.dataset.mode = mode;
  app.dataset.deck = (S.deck && S.deck.mode) || "slides";
  const replay = S.info.mode === "replay";
  const names = { live: replay ? "再生中" : "録音中", off: "スライド外", paused: "一時停止中",
                  done: st.saved ? (replay ? "再生が終わりました" : "終了しました") : "終了処理中…" };
  $("pill-label").textContent = names[mode];
  $("pill-sub").textContent = mode === "live" ? `${st.chunk_seconds}秒ごとに${noDeck() ? "文字起こし" : "判定"}`
    : mode === "off" ? (replay ? "再生は続行中" : "録音は続行中")
    : mode === "paused" ? (replay ? "再生を止めています" : "マイク停止中") : "";
  $("page-no").textContent = st.page != null ? unitLabel(st.page) : st.anchor != null ? "スライド外" : "-";
  $("page-total").textContent = st.pages;
  $("pause-label").textContent = mode === "paused" ? "再開" : "一時停止";
  $("btn-off").textContent = mode === "off" && st.anchor ? `${unitLabel(st.anchor)} に戻す` : "いまはスライド外";
  document.querySelectorAll("[data-speed]").forEach((b) =>
    b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === st.chunk_seconds)));
  const ended = mode === "done";
  ["btn-pause", "btn-off", "btn-prev", "btn-next", "btn-finish", "goto-input", "btn-split"].forEach((id) => ($(id).disabled = ended));
  $("btn-ai").textContent = noDeck() ? "いまの話題をAI要約" : "いまの区間をAI要約";
  $("goto-input").max = st.pages;
  document.querySelectorAll("[data-speed]").forEach((b) => (b.disabled = ended));
  $("mic-select").disabled = ended;
  $("btn-ai").disabled = ended || !st.ai;
  $("btn-ai").title = st.ai ? "" : (replay ? "再生中はAI要約を使いません" : "AI要約はオフです(設定画面でオンにできます)");

  $("overlay-title").textContent = mode === "off" ? "スライドに沿わない話をしています"
    : mode === "paused" ? "一時停止中" : mode === "done" ? (replay ? "再生が終わりました" : "授業を終えました") : "";
  $("overlay-sub").textContent = mode === "off" ? "ページに結びつけず「スライド外」として記録中"
    : mode === "paused" ? (replay ? "再生を止めています" : "録音も文字起こしも止まっています")
    : mode === "done" ? (S.info.notes ? "ノートを保存しました" : "再生モードでは、ノートは保存しません") : "";

  updateBanner();
  showSlide(currentPage());
  renderFilmstrip();
  renderTimeline();
}

function renderSub() {                       // ヘッダーの小さい行(マイク名・開始時刻)
  const first = S.first;
  $("course-sub").textContent = (S.info.mode === "replay" ? `再生:${S.info.source} · ` : (S.info.mic ? `マイク:${S.info.mic} · ` : "")) +
                                (first ? `${first.time.slice(5, 10).replace("-", "/")} ${hm(first.time)}〜` : "開始待ち");
}

// ---------------- マイクの切り替え ----------------
async function loadMics() {
  if (!S.info.can_mic) { $("mic-box").hidden = true; return; }
  $("mic-box").hidden = false;
  const sel = $("mic-select");
  try {
    const j = await (await fetch("/api/mics")).json();
    sel.textContent = "";
    (j.devices || []).forEach((d) => {
      const o = new Option(`${d.name}${d.default ? "(標準)" : ""}`, String(d.index));
      o.dataset.name = d.name;
      sel.append(o);
    });
    if (j.current != null) sel.value = String(j.current);
    // 前回選んだマイクがあれば、開いた時に自動でそれにする
    const saved = store.get("lt-mic", "");
    if (!S.micRestored && saved) {
      S.micRestored = true;
      const o = [...sel.options].find((x) => x.dataset.name === saved);
      if (o && o.value !== String(j.current)) { sel.value = o.value; setMic(Number(o.value), true); }
    }
  } catch (e) { /* 取れなくても、他の機能は動かす */ }
}
async function setMic(index, quiet) {
  try {
    const r = await fetch("/api/command", { method: "POST", headers: { "Content-Type": "application/json" },
                                            body: JSON.stringify({ action: "mic", device: index }) });
    const j = await r.json();
    if (j.result !== "ok") throw new Error(j.error || "切り替えられませんでした");
    S.info.mic = j.mic; S.micError = null; renderSub();
    store.set("lt-mic", j.mic);
    if (!quiet) {
      showBanner("info", "マイクを切り替えました", `${j.mic}(いま録音中の区切りが終わると、このマイクになります)`);
      setTimeout(updateBanner, 3500);
    }
  } catch (e) {
    showBanner("error", "マイクを切り替えられませんでした", e.message);
    setTimeout(updateBanner, 5000);
    loadMics();
  }
}
$("mic-select").onchange = (e) => setMic(Number(e.target.value), false);
window.addEventListener("focus", () => { if (S.info.can_mic && !S.status?.saved) loadMics(); });

function showBanner(kind, title, sub, btn, action) {
  const b = $("banner");
  b.hidden = false;
  b.className = "banner " + (kind || "");
  $("banner-title").textContent = title;
  $("banner-sub").textContent = sub || "";
  const bb = $("banner-btn");
  bb.hidden = !btn;
  if (btn) { bb.textContent = btn; bb.onclick = action; }
}

function updateBanner() {
  const st = S.status;
  if (!st) return;
  const mode = modeOf(st);
  if (mode === "done") {
    const replay = S.info.mode === "replay";
    showBanner("info", st.saved ? (replay ? "再生が終わりました" : "授業を終えました") : "終了処理中です",
               st.saved ? (S.info.notes ? `ノートを保存しました:${S.info.notes}\nこのタブは閉じて大丈夫です。` : "再生モードでは、ノートは保存しません")
                        : "最後のページを要約して、ノートを保存しています");
  } else if (S.micError) {
    showBanner("error", S.micError.title || "マイクを開けませんでした",
               (S.micError.title ? S.micError.error + "\n" : "") + S.micError.help.map((h, i) => `${i + 1}. ${h}`).join("\n") +
               "\n右上の「設定」の「マイク」で、別のマイクにも切り替えられます(直るまで自動で再試行します)");
  } else if (mode === "paused") {
    showBanner("paused", "一時停止中", "休憩・質疑・雑談など。この間の音声は記録されません。", "再開",
               () => command({ action: "resume" }));
  } else if (mode === "off") {
    showBanner("", "スライドから離れた話です", "類似度が低く、スライドの用語も出ていません。要約はスライドに結びつけません。",
               st.anchor ? `${unitLabel(st.anchor)} に戻す` : null, () => command({ action: "page", page: st.anchor }));
  } else {
    $("banner").hidden = true;
  }
}

// ---------------- スライド ----------------
function imageWidth(box) {
  const w = Math.max(320, Math.round(box.clientWidth * (window.devicePixelRatio || 1)));
  return Math.min(2000, Math.ceil(w / 160) * 160);
}

function showSlide(page) {
  const img = $("slide-img");
  if (page == null || noDeck()) {
    img.removeAttribute("src"); delete img.dataset.key; $("slide-empty").hidden = false; $("hl-layer").textContent = ""; $("unit-layer").textContent = "";
    return;
  }
  $("slide-empty").hidden = true;
  const width = imageWidth($("slide"));
  const key = `${page}@${width}`;
  if (img.dataset.key !== key) {
    $("unit-layer").textContent = "";        // 枠は、新しいページの画像が出てから描く(古い画像に重ならないように)
    img.dataset.key = key;
    LT.pageImage(page, width).then((u) => { if (u && img.dataset.key === key) img.src = u; });
    img.alt = isSections() ? `レジュメ ${unitLabel(page)}:${unitTitle(page)}` : `スライド p.${page}`;
  } else {
    drawUnit(page);
  }
  if (S.shownPage !== page) {
    S.shownPage = page;
    loadTerms(page, true);
  }
}

async function loadTerms(page, force) {
  if (page == null) return;
  const now = Date.now();
  if (!force && S.terms.page === page && now - S.terms.at < 3000) return;   // 3秒に1回まで
  S.terms.at = now;
  try {
    const data = await (await fetch(`/api/pages/${page}/terms`)).json();
    if (currentPage() !== page) return;
    S.terms = { page, data, at: now };
    renderTerms();
  } catch (e) { /* 用語が取れなくても、ほかは動く */ }
}

function renderTerms() {
  const d = S.terms.data;
  const chips = $("chips");
  const layer = $("hl-layer");
  chips.textContent = "";
  layer.textContent = "";
  if (!d || !d.terms.length) {
    chips.append(el("span", "muted", isSections() ? "この項目には用語が見つかりませんでした" : "このページには用語が見つかりませんでした"));
    $("kw-count").textContent = "";
    return;
  }
  let on = 0;
  d.terms.forEach((t) => {
    const chip = el("span", "chip" + (t.spoken ? " on" : ""), t.term);
    chips.append(chip);
    if (window.LTX) window.LTX.chip(chip, t);
    if (t.spoken) on++;
    t.rects.forEach(([x0, y0, x1, y1]) => {
      const r = el("span");
      Object.assign(r.style, { left: x0 * 100 + "%", top: y0 * 100 + "%",
                               width: (x1 - x0) * 100 + "%", height: (y1 - y0) * 100 + "%" });
      layer.append(r);
      if (window.LTX) window.LTX.mark(r, t);
    });
  });
  $("kw-count").textContent = `話に出た ${on} / ${d.terms.length}`;
  fitLayer();
}

function drawUnit(page) {
  // レジュメ:いま説明している項目の範囲を、ページの画像の上に枠で示す
  const layer = $("unit-layer");
  layer.textContent = "";
  const u = isSections() && S.deck.units ? S.deck.units[page - 1] : null;
  if (!u || !u.rect) return;
  const [x0, y0, x1, y1] = u.rect, pad = 0.01;
  const r = el("span");
  Object.assign(r.style, { left: (x0 - pad) * 100 + "%", top: (y0 - pad) * 100 + "%",
                           width: (x1 - x0 + 2 * pad) * 100 + "%", height: (y1 - y0 + 2 * pad) * 100 + "%" });
  layer.append(r);
}

function fitLayer() {
  // 画像は枠の中で縦横比を保って表示されるので、ハイライトの層を画像の範囲に合わせる
  const img = $("slide-img"), box = $("slide");
  if (!img.naturalWidth) return;
  const bw = box.clientWidth, bh = box.clientHeight;
  const scale = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
  [$("hl-layer"), $("unit-layer")].forEach((layer) =>
    Object.assign(layer.style, { left: (bw - w) / 2 + "px", top: (bh - h) / 2 + "px",
                                 width: w + "px", height: h + "px", right: "auto", bottom: "auto" }));
}
// 資料なし:キーワード欄には、いまの話題で多く出てきた言葉を出す
async function loadTopicTerms(force) {
  const now = Date.now();
  if (!force && now - (S.topicAt || 0) < 3000) return;    // 3秒に1回まで
  S.topicAt = now;
  try {
    const d = await (await fetch("/api/topic")).json();
    const chips = $("chips");
    chips.textContent = "";
    (d.keywords || []).forEach((t) => chips.append(el("span", "chip on", t)));
    if (!(d.keywords || []).length) chips.append(el("span", "muted", "話が進むと、よく出てくる言葉が表示されます"));
    $("kw-count").textContent = d.label ? `${d.label}でよく出た言葉` : "";
  } catch (e) { /* 取れなくても、ほかは動く */ }
}

$("slide-img").addEventListener("load", () => {
  const img = $("slide-img");               // 枠の縦横比を、資料の縦横比(4:3 や 16:9)に合わせる
  if (img.naturalWidth) $("slide").style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
  fitLayer();
  if (S.status && currentPage() != null) drawUnit(currentPage());
});

// ---------------- 授業の流れ ----------------
function renderTimeline() {
  const tl = $("timeline");
  tl.textContent = "";
  const gs = groups();
  if (!gs.length) { tl.append(el("div", "timeline-empty", "まだ発言がありません")); return; }
  const last = gs[gs.length - 1].items.slice(-1)[0].time;
  const limit = new Date(new Date(last).getTime() - TIMELINE_MIN * 60000);
  const recent = gs.filter((g) => new Date(g.items.slice(-1)[0].time) >= limit);
  const total = recent.reduce((a, g) => a + g.items.length, 0);
  recent.forEach((g, i) => {
    const isNow = i === recent.length - 1;
    const wide = g.items.length / total >= 0.07 || isNow;     // 細すぎる区間は文字を出さない
    const short = noDeck() ? g.label : g.page == null ? "外" : unitLabel(g.page);
    const seg = el("div", "seg" + (g.page == null && !noDeck() ? " off" : "") + (isNow ? " now" : ""),
                   wide ? short : "");
    seg.style.flex = `${g.items.length} 1 0`;
    seg.title = `${g.label}(${hm(g.items[0].time)}〜${hm(g.items.slice(-1)[0].time)}・発言${g.items.length}件)`;
    if (isNow && modeOf(S.status || {}) === "paused") seg.textContent = "中断";
    tl.append(seg);
  });
  // 入りきらない文字は「p.」のように途中で切れて読みにくいので、出さない(カーソルを乗せると見える)
  tl.querySelectorAll(".seg").forEach((seg) => { if (seg.scrollWidth > seg.clientWidth + 1) seg.textContent = ""; });
}

// ---------------- ページ一覧 ----------------
function renderFilmstrip() {
  const st = S.status;
  const fs = $("filmstrip");
  if (!st || noDeck()) return;
  const cur = currentPage() || 1;
  const from = Math.max(1, Math.min(cur - 4, st.pages - 8));
  const to = Math.min(st.pages, from + 8);
  const key = `${from}-${to}-${st.page}`;
  if (fs.dataset.key === key) return;
  fs.dataset.key = key;
  fs.textContent = "";
  for (let p = from; p <= to; p++) {
    const b = el("button", "thumb" + (p === st.page ? " now" : "") + (p < cur ? " done" : ""));
    b.type = "button";
    b.setAttribute("aria-label", p === st.page ? `${unitLabel(p)}(いま)` : `${unitLabel(p)} に修正する`);
    if (isSections()) {                       // レジュメ:同じページの画像が並ぶので、項目の見出しを出す
      b.classList.add("text");
      b.title = unitTitle(p);
      b.append(el("span", null, unitLabel(p)), el("span", "ttl", unitTitle(p)));
    } else {
      const img = el("img");
      img.loading = "lazy";
      img.alt = "";
      LT.pageImage(p, 240).then((u) => { if (u) img.src = u; });
      b.append(img, el("span", null, "p." + p));
    }
    b.onclick = () => command({ action: "page", page: p });
    fs.append(b);
  }
  const now = fs.querySelector(".now");
  if (now) fs.scrollLeft = now.offsetLeft - fs.offsetLeft - (fs.clientWidth - now.clientWidth) / 2;   // 画面全体は動かさない
}

// ---------------- これまでの要点(昔のページの要点を見る)----------------
function summaryKeys() { return [...S.hist.keys()].sort((a, b) => a - b); }   // 古い順
function shownKey() {                       // いま要点欄に出している区間
  if (S.viewKey != null) return S.viewKey;
  return S.lastFinishedKey;
}
async function viewSummary(key) {           // key=null で「最新」に戻る
  S.viewKey = key;
  const it = key != null && S.summaries.get(key);
  renderSummary();
  renderFeedMarks();
  if (key == null || (it && it.loaded)) return;
  try {                                      // まだ本文を持っていない区間は、サーバーから取ってくる
    const g = await (await fetch(`/api/groups/${key}`)).json();
    if (g.error) throw new Error(g.error);
    rememberGroup(g);
    const got = S.summaries.get(key);
    if (!g.ai && !(got.aiState === "wait")) got.aiState = "none";
  } catch (e) {
    const got = S.summaries.get(key) || { label: (S.hist.get(key) || {}).label || "", summary: [] };
    got.loaded = true; got.error = "この区間の要点を読み込めませんでした";
    S.summaries.set(key, got);
  }
  if (S.viewKey === key) renderSummary();
}
function renderHistory() {
  const keys = summaryKeys();
  $("hist").hidden = keys.length < 2 && S.viewKey == null;
  if ($("hist").hidden) return;
  const sel = $("hist-select");
  sel.textContent = "";
  [...keys].reverse().forEach((k) => {         // 新しい順(書き起こしと同じ)
    const h = S.hist.get(k);
    sel.append(new Option(`${h.label}  ${hm(h.start)}〜`, String(k)));
  });
  const cur = S.live && S.viewKey == null ? null : shownKey();
  const showing = cur != null && keys.includes(cur);
  if (!showing) sel.append(new Option("進行中のAI要約", ""));
  sel.value = showing ? String(cur) : "";
  const i = showing ? keys.indexOf(cur) : keys.length;
  $("hist-prev").disabled = i <= 0;
  $("hist-next").disabled = !showing || i >= keys.length - 1;
  $("hist-latest").hidden = S.viewKey == null;
}
$("hist-select").onchange = (e) => viewSummary(e.target.value === "" ? null : Number(e.target.value));
$("hist-prev").onclick = () => {
  const keys = summaryKeys(), cur = S.live && S.viewKey == null ? null : shownKey();
  const i = cur == null ? keys.length : keys.indexOf(cur);
  if (i > 0) viewSummary(keys[i - 1]);
};
$("hist-next").onclick = () => {
  const keys = summaryKeys(), i = keys.indexOf(shownKey());
  if (i >= 0 && i < keys.length - 1) viewSummary(keys[i + 1]);
};
$("hist-latest").onclick = () => viewSummary(null);

// ---------------- 要点 ----------------
function renderSummary() {
  const body = $("sum-body"), badge = $("sum-badge");
  body.textContent = "";
  badge.className = "badge";
  let item = null, title = "要点";
  renderHistory();
  if (S.viewKey != null) {
    const h = S.hist.get(S.viewKey) || {};
    item = S.summaries.get(S.viewKey);
    title = `${(item && item.label) || h.label || ""} の要点`;
    if (!item || !item.loaded) {              // 取りに行っている間
      $("sum-title").textContent = title;
      badge.textContent = "";
      body.append(el("p", "muted", "読み込み中…"));
      return;
    }
  } else if (S.live) {
    title = `${S.live.label}(進行中)のAI要約`;
    item = { ai: S.live.data, aiState: S.live.data ? "done" : "wait" };
  } else if (S.lastFinishedKey != null && S.summaries.has(S.lastFinishedKey)) {
    item = S.summaries.get(S.lastFinishedKey);
    title = `${item.label} の要点`;
  }
  $("sum-title").textContent = title;
  if (!item) {
    body.append(el("p", "muted", "ページが切り替わると、終わったページの要点がここに出ます"));
    badge.textContent = "";
    return;
  }
  const states = { wait: ["AI要約中…", "wait"], done: ["AI要約 完了", "done"], fail: ["AI要約に失敗", "fail"],
                   none: ["AIなしの要点", ""] };
  const [txt, cls] = states[item.aiState || "none"];
  badge.textContent = txt;
  if (cls) badge.classList.add(cls);

  const d = item.ai;
  if (d && !d.raw) {
    if (d.title) body.append(el("div", "sum-title", d.title));
    const ul = el("ul");
    (d.points || []).forEach((p) => ul.append(el("li", null, p)));
    body.append(ul);
    if ((d.extra || []).length) {
      body.append(el("div", "sum-sub", "補足(スライドにない内容)"));
      const ul2 = el("ul");
      d.extra.forEach((p) => ul2.append(el("li", null, p)));
      body.append(ul2);
    }
    const fixes = (d.fixes || []).filter((f) => f && f.wrong);
    if (fixes.length) body.append(el("div", "fixes", "聞き間違いの訂正案:" + fixes.map((f) => `${f.wrong}→${f.right}`).join("、")));
  } else if (d && d.raw) {
    body.append(el("p", null, d.raw));
  } else if (item.summary && item.summary.length) {
    const ul = el("ul");
    item.summary.forEach((p) => ul.append(el("li", null, p)));
    body.append(ul);
  } else if (!S.live) {
    body.append(el("p", "muted", "(十分な発言がありませんでした)"));
  }
  if (item.error) body.append(el("div", "fixes", item.error));
  if (window.LTX && window.LTX.summary) window.LTX.summary(body, item);
}

// ---------------- 書き起こし ----------------
let newCount = 0;
function renderFeed(fresh, keepScroll) {   // keepScroll:下に足すだけなので、読んでいる位置を動かさない
  const feed = $("feed");
  const reading = feed.scrollTop > 8;            // 下へスクロールして過去を読んでいる途中
  const before = feed.scrollHeight;
  feed.textContent = "";
  const gs = groups();
  $("topic-now").textContent = gs.length ? `いま:${gs[gs.length - 1].label}` : "";
  if (!gs.length) { feed.append(el("div", "feed-empty", "発言が届くと、ここに表示されます")); return; }

  // 一時停止の印を、直前の発言のうしろに置く
  const breaksAfter = new Map();
  const ordered = gs.flatMap((g) => g.items);   // groups() で並べ替え済み
  S.breaks.forEach((b) => {
    const prev = ordered.filter((sp) => sp.time <= b.start).pop();
    const k = prev ? prev.id : 0;
    if (!breaksAfter.has(k)) breaksAfter.set(k, []);
    breaksAfter.get(k).push(b);
  });
  const breakRow = (b) => el("div", "feed-break", `⏸ 中断 ${hms(b.start)}〜${b.end ? hms(b.end) : "(中断中)"}`);

  // 長い授業でも重くならないよう、新しい方から S.feedLimit 件だけ描く(古い分は「さらに表示」で出す)
  if (reading && fresh) S.feedLimit += fresh;    // 読んでいる途中は、見ている行を押し出さない
  let shown = 0;
  const rest = ordered.length - S.feedLimit;
  for (const [gi, g] of [...gs].reverse().entries()) {
    if (shown >= S.feedLimit) break;
    const isNow = gi === 0;
    const end = isNow ? "進行中" : hm(g.items.slice(-1)[0].time);
    const gh = el("div", "feed-group" + (isNow ? " now" : "") + (g.page == null && !noDeck() ? " off" : "") +
                  (S.hist.has(g.key) ? " link" : "") + (S.viewKey === g.key ? " picked" : ""),
                  `${g.label}(${hm(g.items[0].time)}〜 ${end})`);
    if (g.page != null && unitTitle(g.page)) gh.append(el("span", "ttl", unitTitle(g.page)));
    if (S.hist.has(g.key)) {                    // 終わった区間は、押すとその要点を右上に出す
      gh.tabIndex = 0; gh.setAttribute("role", "button"); gh.dataset.key = g.key;
      const open = () => { viewSummary(g.key); $("right").scrollTo({ top: 0, behavior: "smooth" }); };
      gh.onclick = open;
      gh.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
    }
    feed.append(gh);
    for (const sp of [...g.items].reverse()) {
      if (shown >= S.feedLimit) break;
      shown++;
      (breaksAfter.get(sp.id) || []).forEach((b) => feed.append(breakRow(b)));
      const line = el("div", "line" + (isNow ? "" : " old"));
      const meta = el("div", "line-meta");
      meta.append(el("span", "time", hms(sp.time)));
      if (!noDeck()) meta.append(el("span", null, `類似度 ${sp.cos.toFixed(2)} · 用語 ${sp.hits}`));
      if (sp.reason === "spoken") meta.append(el("span", "why", `先生が「${sp.spoken}枚目」と言ったので切り替え`));
      else if (sp.reason === "rescue") meta.append(el("span", "why", "迷子から復帰"));
      else if (sp.off) meta.append(el("span", null, "スライドと関係の薄い話"));
      if (sp.fixes.length) meta.append(el("span", null, "用語補正:" + sp.fixes.map((f) => `${f[0]}→${f[1]}`).join("、")));
      line.append(meta, el("div", "line-text", sp.text));
      if (window.LTX) window.LTX.line(line, sp);
      feed.append(line);
    }
  }
  if (rest > 0) {
    const more = el("button", "btn btn-small feed-more", `さらに前の書き起こしを表示(残り ${rest} 件)`);
    more.type = "button";
    more.onclick = () => { S.feedLimit += 200; renderFeed(0, true); };
    feed.append(more);
  } else {
    (breaksAfter.get(0) || []).forEach((b) => feed.append(breakRow(b)));
  }

  if (reading && !keepScroll) {
    feed.scrollTop += feed.scrollHeight - before;    // 読んでいる場所がずれないように
    if (fresh) { newCount += fresh; $("new-count").textContent = newCount; $("new-pill").hidden = false; }
  }
}
function renderFeedMarks() {                 // 選んでいる区間の見出しに印をつける(書き起こしの位置は動かさない)
  document.querySelectorAll(".feed-group.link").forEach((g) =>
    g.classList.toggle("picked", S.viewKey != null && String(S.viewKey) === g.dataset.key));
}
$("feed").addEventListener("scroll", () => {
  if ($("feed").scrollTop <= 8) {
    newCount = 0; $("new-pill").hidden = true;
    if (S.feedLimit > 200) { S.feedLimit = 200; renderFeed(); }   // いちばん上に戻ったら、描く数を元に戻す
  }
});
$("new-pill").onclick = () => { $("feed").scrollTo({ top: 0, behavior: "smooth" }); };

// ---------------- 通知の受け取り ----------------
function putSpan(sp) { S.spans.set(sp.id, sp); S.ver++; }

function rememberGroup(g) {
  const prev = S.summaries.get(g.key) || {};
  S.hist.set(g.key, { label: g.label, start: g.start });
  S.ver++;
  S.summaries.set(g.key, { ...prev, loaded: true, label: g.label, page: g.page, summary: g.summary,
                           keywords: g.keywords, ai: g.ai || prev.ai || null,
                           aiState: g.ai ? "done" : prev.aiState || (S.status && S.status.ai ? "wait" : "none") });
}

function onMessage(m) {
  switch (m.type) {
    case "hello": {
      S.got = true;
      S.info = m.info || {};
      S.deck = m.deck || {};
      app.dataset.deck = S.deck.mode || "slides";
      S.spans = new Map();
      S.ver++;
      m.spans.forEach(putSpan);
      S.breaks = m.breaks || [];
      (m.groups || []).filter((g) => g.finished).forEach((g) => S.hist.set(g.key, { label: g.label, start: g.start }));
      S.ver++;
      const fin = (m.groups || []).filter((g) => g.finished && "summary" in g);
      fin.forEach((g) => { rememberGroup(g); if (!g.ai) S.summaries.get(g.key).aiState = "none"; });
      if (fin.length) S.lastFinishedKey = fin[fin.length - 1].key;
      $("course").textContent = noDeck() ? "資料なしの授業" : (S.deck.name || "講義トラッカー").replace(/\.pdf$/i, "");
      S.first = m.spans[0] || null;
      renderSub();
      loadMics();
      if (m.status) applyStatus(m.status);
      renderFeed();
      renderSummary();
      if (noDeck()) loadTopicTerms(true);
      return;
    }
    case "span":
      putSpan(m.span);
      if (!S.first) { S.first = m.span; renderSub(); }    // 最初の発言で、ヘッダーの「開始待ち」を開始時刻にする
      if (S.micError) { S.micError = null; }
      if (m.status) applyStatus(m.status);
      renderFeed(1);
      if (noDeck()) loadTopicTerms();
      else if (m.span.page != null && m.span.page === currentPage()) loadTerms(m.span.page);
      return;
    case "switched":
      (m.recent || []).forEach(putSpan);
      if (m.finished) {
        rememberGroup(m.finished);
        S.summaries.get(m.finished.key).aiState = m.ai_pending ? "wait" : "none";
        S.lastFinishedKey = m.finished.key;
        S.live = null;
      }
      if (m.status) applyStatus(m.status);
      renderFeed();
      renderSummary();
      if (noDeck()) loadTopicTerms(true);
      return;
    case "ai_done":
    case "ai_failed":
      if (m.mode === "live") {
        S.live = m.type === "ai_done" ? { label: m.label, data: m.data } : null;
        if (m.type === "ai_failed") showBanner("error", "AI要約に失敗しました", m.error);
      } else {
        const it = S.summaries.get(m.key) || { label: m.label, summary: [] };
        it.ai = m.type === "ai_done" ? m.data : null;
        it.aiState = m.type === "ai_done" ? "done" : "fail";
        it.error = m.type === "ai_failed" ? m.error + "(AIなしの要点を表示しています)" : null;
        S.summaries.set(m.key, it);
        if (S.lastFinishedKey == null) S.lastFinishedKey = m.key;
      }
      renderSummary();
      if (m.status) applyStatus(m.status);
      return;
    case "paused":
      S.breaks.push(m.break);
      break;
    case "resumed": {
      const b = S.breaks.find((x) => x.start === m.break.start);
      if (b) b.end = m.break.end; else S.breaks.push(m.break);
      break;
    }
    case "mic_error":
      if (m.first) S.micError = m;
      break;
    case "slow":                             // このパソコンでは文字起こしが追いついていない
      showBanner("error", "文字起こしが追いついていません",
                 `${m.chunk}秒ぶんの音声に ${m.asr}秒かかっています。録音は続けていますが、文字になるのが遅れます。` +
                 "ほかのアプリやタブを閉じるか、次の授業から、設定画面で軽いモデル(標準・軽量)を選んでください");
      setTimeout(updateBanner, 15000);
      return;
    case "finishing":
      S.finishing = true;
      if (m.finished) { rememberGroup(m.finished); S.summaries.get(m.finished.key).aiState = m.waiting ? "wait" : "none";
                        S.lastFinishedKey = m.finished.key; renderSummary(); }
      break;
    case "finished":
      S.finishing = true;
      if (m.notes) S.info.notes = m.notes;
      break;
  }
  if (m.status) applyStatus(m.status);
  renderFeed();
}

// ---------------- 操作 ----------------
$("btn-pause").onclick = () => command({ action: "toggle_pause" });
$("btn-off").onclick = () => {
  const st = S.status;
  if (st && st.mode === "off" && st.anchor) command({ action: "page", page: st.anchor });
  else command({ action: "off" });
};
const step = (d) => {
  const st = S.status;
  if (!st) return;
  const base = st.page != null ? st.page : st.anchor || 1;
  command({ action: "page", page: Math.min(st.pages, Math.max(1, base + d)) });
};
// 番号を入れてページへ移動(大きく飛ぶ時用)。Enter でも移動できる。G キーで入力欄へ
$("goto-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = $("goto-input");
  const n = Number(inp.value);
  const max = S.status ? S.status.pages : 0;
  if (!Number.isInteger(n) || n < 1 || n > max) {
    inp.classList.add("bad");
    showBanner("error", "そのページはありません", `1〜${max} の番号を入れてください`);
    setTimeout(() => { inp.classList.remove("bad"); updateBanner(); }, 2500);
    return;
  }
  const r = await command({ action: "page", page: n });
  if (r === "ok" || r === "same") { inp.value = ""; inp.blur(); }
});
$("btn-prev").onclick = () => step(-1);
$("btn-next").onclick = () => step(1);
document.querySelectorAll("[data-speed]").forEach((b) =>
  (b.onclick = () => command({ action: "speed", seconds: Number(b.dataset.speed) })));
$("btn-ai").onclick = async () => {
  const r = await command({ action: "ai" });
  if (r === "ok") {
    const gs = groups();
    S.viewKey = null; S.live = { label: gs.length ? gs[gs.length - 1].label : label(S.status.page), data: null };
    renderSummary(); renderFeedMarks();
  }
  else if (r === "too_short") showBanner("", "まだAI要約できるだけの書き起こしがありません", "もう少し待ってから押してください");
};
$("btn-split").onclick = async () => {
  const r = await command({ action: "split" });
  if (r === "ok") { showBanner("info", "ここで区切りました", "次の発言から、新しい話題として記録します"); setTimeout(updateBanner, 2500); }
  else if (r === "same") { showBanner("", "すでに区切ってあります", "次の発言が届くと、新しい話題が始まります"); setTimeout(updateBanner, 2500); }
};
let finishArmed = null;
$("btn-finish").onclick = () => {            // 押し間違い防止:2回押すと終了
  const b = $("btn-finish");
  if (!finishArmed) {
    b.textContent = "もう一度押すと終了";
    finishArmed = setTimeout(() => { b.textContent = "授業を終える"; finishArmed = null; }, 3000);
    return;
  }
  clearTimeout(finishArmed); finishArmed = null;
  b.textContent = "授業を終える";
  S.finishing = true;
  command({ action: "finish" });
};

// ---------------- 真ん中のバー(スライドと右側の大きさを変える)----------------
// iPad の Split View のように、バーを左右にドラッグする。左端まで寄せるとスライドを隠す。
// 次に開いた時も同じ大きさにする
const SPLIT = { min: 0.22, max: 0.75, collapseAt: 0.15, value: 0.55, collapsed: false };
const divider = $("divider");

function applySplit(save) {
  app.style.setProperty("--left", (SPLIT.value * 100).toFixed(1) + "%");
  if (SPLIT.collapsed) app.dataset.collapsed = ""; else delete app.dataset.collapsed;
  const now = SPLIT.collapsed ? 0 : Math.round(SPLIT.value * 100);
  divider.setAttribute("aria-valuenow", String(now));
  divider.setAttribute("aria-valuetext", SPLIT.collapsed ? "スライドを隠しています" : `スライドの幅 ${now}%`);
  if (save) { store.set("lt-split", SPLIT.value); store.set("lt-collapsed", SPLIT.collapsed ? "1" : ""); }
  fitLayer();
}
function refreshSlideImage() {
  requestAnimationFrame(() => { if (S.status) showSlide(currentPage()); fitLayer(); });
}
function splitFromX(clientX) {
  const box = document.querySelector(".body");
  const r = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const left = r.left + parseFloat(cs.paddingLeft), width = r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const f = (clientX - left) / width;
  if (f < SPLIT.collapseAt) { SPLIT.collapsed = true; }
  else { SPLIT.collapsed = false; SPLIT.value = Math.min(SPLIT.max, Math.max(SPLIT.min, f)); }
  applySplit(false);
}
divider.addEventListener("pointerdown", (e) => {
  divider.setPointerCapture(e.pointerId);
  divider.classList.add("dragging");
  app.classList.add("dragging");
  e.preventDefault();
});
divider.addEventListener("pointermove", (e) => {
  if (divider.hasPointerCapture(e.pointerId)) splitFromX(e.clientX);
});
const endDrag = (e) => {
  if (!divider.classList.contains("dragging")) return;
  divider.classList.remove("dragging");
  app.classList.remove("dragging");
  applySplit(true);
  refreshSlideImage();
};
divider.addEventListener("pointerup", endDrag);
divider.addEventListener("pointercancel", endDrag);
divider.addEventListener("dblclick", () => {        // ダブルクリック:隠す ⇔ 元に戻す
  SPLIT.collapsed = !SPLIT.collapsed;
  applySplit(true); refreshSlideImage();
});
divider.addEventListener("keydown", (e) => {        // キーボードでも動かせる
  const d = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key];
  if (d) {
    if (SPLIT.collapsed && d > 0) SPLIT.collapsed = false;
    else if (!SPLIT.collapsed && d < 0 && SPLIT.value <= SPLIT.min) SPLIT.collapsed = true;
    else if (!SPLIT.collapsed) SPLIT.value = Math.min(SPLIT.max, Math.max(SPLIT.min, SPLIT.value + d));
  } else if (e.key === "Home") SPLIT.collapsed = true;
  else if (e.key === "End") { SPLIT.collapsed = false; SPLIT.value = SPLIT.max; }
  else if (e.key === "Enter" || e.key === " ") SPLIT.collapsed = !SPLIT.collapsed;
  else return;
  e.preventDefault();
  e.stopPropagation();                               // ← → でページが変わらないように
  applySplit(true); refreshSlideImage();
});
SPLIT.value = Math.min(SPLIT.max, Math.max(SPLIT.min, Number(store.get("lt-split", 0.55)) || 0.55));
SPLIT.collapsed = store.get("lt-collapsed", "") === "1";
applySplit(false);

// ---- 右側の上下の境目:「要点・キーワード」と「ライブ書き起こし」の高さの配分。ドラッグ・矢印キーで変える ----
// ダブルクリックで元の配分(上 40%)に戻す。次に開いた時も同じ配分にする
const VSPLIT = { min: 0.15, max: 0.8, base: 0.4, value: 0.4 };
const hdivider = $("hdivider");
function applyVSplit(save) {
  $("right").style.setProperty("--top", (VSPLIT.value * 100).toFixed(1) + "%");
  const now = Math.round(VSPLIT.value * 100);
  hdivider.setAttribute("aria-valuenow", String(now));
  hdivider.setAttribute("aria-valuetext", `要点とキーワードの高さ ${now}%`);
  if (save) store.set("lt-vsplit", VSPLIT.value);
}
function vsplitFromY(clientY) {
  const side = $("side"), feed = $("feed-card");
  const top = side.getBoundingClientRect().top, bottom = feed.getBoundingClientRect().bottom;
  const f = (clientY - top) / Math.max(1, bottom - top);
  VSPLIT.value = Math.min(VSPLIT.max, Math.max(VSPLIT.min, f));
  applyVSplit(false);
}
hdivider.addEventListener("pointerdown", (e) => {
  hdivider.setPointerCapture(e.pointerId);
  hdivider.classList.add("dragging");
  app.classList.add("vdragging");
  e.preventDefault();
});
hdivider.addEventListener("pointermove", (e) => {
  if (hdivider.hasPointerCapture(e.pointerId)) vsplitFromY(e.clientY);
});
const endVDrag = () => {
  if (!hdivider.classList.contains("dragging")) return;
  hdivider.classList.remove("dragging");
  app.classList.remove("vdragging");
  applyVSplit(true);
};
hdivider.addEventListener("pointerup", endVDrag);
hdivider.addEventListener("pointercancel", endVDrag);
hdivider.addEventListener("dblclick", () => { VSPLIT.value = VSPLIT.base; applyVSplit(true); });
hdivider.addEventListener("keydown", (e) => {
  const d = { ArrowUp: -0.05, ArrowDown: 0.05 }[e.key];
  if (d) VSPLIT.value = Math.min(VSPLIT.max, Math.max(VSPLIT.min, VSPLIT.value + d));
  else if (e.key === "Home") VSPLIT.value = VSPLIT.min;
  else if (e.key === "End") VSPLIT.value = VSPLIT.max;
  else if (e.key === "Enter" || e.key === " ") VSPLIT.value = VSPLIT.base;
  else return;
  e.preventDefault();
  e.stopPropagation();
  applyVSplit(true);
});
VSPLIT.value = Math.min(VSPLIT.max, Math.max(VSPLIT.min, Number(store.get("lt-vsplit", VSPLIT.base)) || VSPLIT.base));
applyVSplit(false);

let resizeTimer = null;
window.addEventListener("resize", () => {
  fitLayer();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => S.status && showSlide(currentPage()), 300);
});

// キー操作(文字を入力している時は使わない)
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select, .divider") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest(".feed") && e.key.startsWith("Arrow")) return;      // 書き起こしを矢印キーでスクロールできるように
  if (e.key === "p" || e.key === "P") { $("btn-pause").click(); e.preventDefault(); }
  else if (e.key === "s" || e.key === "S") { $("btn-split").click(); e.preventDefault(); }
  else if (noDeck()) return;                                              // 資料なし:ページの操作はない
  else if (e.key === "o" || e.key === "O") { $("btn-off").click(); e.preventDefault(); }
  else if (e.key === "g" || e.key === "G") { $("goto-input").focus(); e.preventDefault(); }
  else if (e.key === "ArrowLeft") { step(-1); e.preventDefault(); }
  else if (e.key === "ArrowRight") { step(1); e.preventDefault(); }
});

// ---------------- サーバーとの接続 ----------------
// 通知(WebSocket)が使えない間は、2秒ごとに状態を取りに行って画面を更新する
let polling = null;
async function poll() {
  try {
    const st = await (await fetch("/api/state")).json();
    onMessage({ type: "hello", ...st });
  } catch (e) {
    if (S.status && S.status.saved) { clearInterval(polling); polling = null; return; }   // 終了後にサーバーが止まるのは正常
    showBanner("error", "授業のデータに接続できません", "画面を再読み込みしてください");
  }
}
function connect() {
  const ws = LT.socket();
  // 3秒たっても最初の知らせが来ない時は、状態を直接取りに行く(通知の接続が詰まっていても動く)
  setTimeout(() => {
    if (S.got) return;
    $("course-sub").textContent = "準備しています…";
    if (!polling) { poll(); polling = setInterval(poll, 2000); }
  }, 3000);
  ws.onopen = () => { clearInterval(polling); polling = null; };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    if (S.status && S.status.saved) return;      // 授業を終えた後は、つなぎ直さない
    if (!polling) { poll(); polling = setInterval(poll, 2000); }
    setTimeout(connect, 5000);
  };
}

// ---------------- はじめる画面(授業を始める前の設定)----------------
const SU = { seconds: 25, kind: "auto", guess: null, ready: false, timer: null, pages: null, micDone: false,
             files: [], order: [], restored: false };
const NONE = "__none__";
const KIND_NOTE = {
  auto: (g) => g ? `自動:この資料は「${g === "sections" ? "レジュメ(見出しごとの項目で追う)" : "スライド(1ページずつ追う)"}」と判断しました` : "資料に合わせて自動で選びます",
  slides: () => "1ページ = 1枚のスライドとして、いま説明しているページを追います",
  sections: () => "文字の多い配布資料(レジュメ)を見出しごとの項目に分けて、いま説明している項目を追います。90分で数枚しかない資料向け",
};
const SEC_NOTE = { 20: "スライドの進みが速い授業向け(細かく区切る)", 25: "ふつう",
                   30: "先生がゆっくり話す授業向け(長めに区切る)" };

async function jpost(url, body, raw) {
  const r = await fetch(url, { method: "POST", headers: raw ? {} : { "Content-Type": "application/json" },
                               body: raw || JSON.stringify(body) });
  let j = {};
  try { j = await r.json(); } catch (e) { /* 返事が読めない */ }
  return { ok: r.ok, ...j };
}

function suError(msg) {
  const e = $("su-error");
  e.hidden = !msg;
  e.textContent = msg || "";
}

function suUpdateGo() {
  // 「授業で使う時の注意」を確認するまで、始められない(確認の状態は extra.js が持つ)
  $("su-go").disabled = !SU.ready || !(window.LT_consent && window.LT_consent());
}

function suRenderStatus(st) {
  const state = st.state || "loading";
  $("su-state").dataset.state = state;
  if (st.engine) $("su-engine").textContent = `文字起こし:${st.engine}。音声は、このブラウザの中だけで文字にします(外へは送りません)。`;
  const failedStart = (st.message || "").startsWith("授業を始められませんでした");
  $("su-state-text").textContent = state === "ready" && !failedStart ? "準備できました。設定して「授業を始める」を押してください"
    : state === "error" ? `${st.message}${st.error ? `(${st.error})` : ""}`
    : state === "started" ? "授業を始めました" : (st.message || "準備中…");
  SU.ready = state === "ready";
  if (failedStart) suError(st.message);
  const busy = state === "starting";
  $("su-go").textContent = busy ? "授業の準備をしています…" : "授業を始める";
  suUpdateGo();
  if (busy) $("su-go").disabled = true;
}

function suSelected() {
  // 選ばれた資料(チェックした順)。空なら「資料なし」
  return SU.order.slice();
}

function suMarkList() {
  // チェックの状態と番号だけ更新する(一覧は作り直さない:キーボード操作の位置が飛ばないように)
  document.querySelectorAll("#su-pdf-list .pdf-item").forEach((lab) => {
    const i = SU.order.indexOf(lab.dataset.path);
    lab.classList.toggle("on", i >= 0);
    lab.querySelector("input").checked = i >= 0;
    lab.querySelector(".order").textContent = i >= 0 ? String(i + 1) : "";
  });
}

function suDrawList() {
  const box = $("su-pdf-list");
  box.textContent = "";
  SU.files.forEach((p) => {
    const lab = el("label", "pdf-item");
    lab.dataset.path = p.path;
    const cb = el("input");
    cb.type = "checkbox";
    cb.onchange = () => {
      SU.order = cb.checked ? [...SU.order, p.path] : SU.order.filter((x) => x !== p.path);
      suError("");
      suMarkList();
      suPages();
      suUpdateGo();
    };
    lab.append(cb, el("span", "name", p.name), el("span", "order"));
    box.append(lab);
  });
  if (!SU.files.length) box.append(el("p", "muted", "PDFがまだありません。「PDFを追加…」で選ぶか、資料なしで始められます"));
  suMarkList();
}

window.LT_suFillPdfs = (list) => suFillPdfs(list);
function suFillPdfs(list, pick) {
  SU.files = list;
  const known = new Set(list.map((p) => p.path));
  let order = SU.order.filter((x) => known.has(x));
  if (pick) order = [...order, ...[].concat(pick).filter((x) => known.has(x) && !order.includes(x))];
  if (!SU.restored) {                       // 前回選んだ資料(あれば)
    SU.restored = true;
    const saved = store.get("lt-su-pdf", "");
    const o = list.find((x) => x.name === saved);
    if (o && !order.length) order = [o.path];
  }
  SU.order = order;
  suDrawList();
  suPages();
  suUpdateGo();
}

function suRenderKind() {
  const sel = suSelected();
  const none = !sel.length;
  $("su-kind-box").hidden = none;
  $("su-start-box").hidden = sel.length !== 1;     // 開始ページは、資料が1つの時だけ
  document.querySelectorAll("[data-kind]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kind === SU.kind)));
  $("su-kind-note").textContent = KIND_NOTE[SU.kind](sel.length === 1 ? SU.guess : null);
  if (none) $("su-pdf-note").textContent = "資料なしで始めます。話題が変わるたびに自動で区切って、話題ごとの要点を作ります。";
  else if (sel.length > 1) $("su-pdf-note").textContent = `${sel.length} 個の資料を、チェックした順(番号の順)に1つにまとめて追います。`;
}

async function suPages() {
  const sel = suSelected();
  SU.guess = null;
  if (sel.length !== 1) { SU.pages = null; suRenderKind(); return; }
  $("su-pdf-note").textContent = "";
  try {
    const j = await (await fetch(`/api/setup/pdf?path=${encodeURIComponent(sel[0])}`)).json();
    if (j.error) throw new Error(j.error);
    SU.pages = j.pages;
    SU.guess = j.guess || null;
    $("su-start").max = j.pages;
    $("su-start-note").textContent = `全 ${j.pages} ページ。途中の回から始める時だけ入力`;
  } catch (e) {
    SU.pages = null;
    $("su-pdf-note").textContent = "このPDFは読み込めませんでした";
  }
  suRenderKind();
}

async function suMics() {
  const sel = $("su-mic");
  try {
    const j = await (await fetch("/api/setup/mics")).json();
    if (j.error) throw new Error(j.error);
    sel.textContent = "";
    (j.devices || []).forEach((d) => {
      const o = new Option(`${d.name}${d.default ? "(標準)" : ""}`, String(d.index));
      o.dataset.name = d.name;
      sel.append(o);
    });
    if (j.current != null) sel.value = String(j.current);
    $("su-mic-note").textContent = (j.devices || []).length ? "" : "使えるマイクが見つかりません。授業を始めた後も、画面で変えられます。";
    const saved = store.get("lt-mic", "");
    if (!SU.micDone && saved) {                // 前回のマイクがあれば、それにする
      SU.micDone = true;
      const o = [...sel.options].find((x) => x.dataset.name === saved);
      if (o && o.value !== String(j.current)) { sel.value = o.value; suSetMic(o.value); }
    }
  } catch (e) {
    $("su-mic-note").textContent = "マイクの一覧を取れませんでした。授業を始めると、画面に対処法が出ます。";
  }
}
window.LT_suMics = () => suMics();
async function suSetMic(index) {
  const j = await jpost("/api/setup/mic", { device: Number(index) });
  if (j.ok) { store.set("lt-mic", j.mic); $("su-mic-note").textContent = ""; }
  else { $("su-mic-note").textContent = j.error || "このマイクは使えませんでした"; suMics(); }
}

function suRenderKey(has) {
  if (has != null) SU.hasKey = has;
  // キーの入力欄は、AI要約にチェックを入れて、キーがまだない時だけ出す
  $("su-key").hidden = SU.hasKey || !$("su-ai").checked;
  $("su-ai").disabled = false;
}
$("su-ai").onchange = () => suRenderKey();

async function suPoll() {
  try {
    const st = await (await fetch("/api/setup")).json();
    if (st.started) { clearInterval(SU.timer); startDashboard(); return; }
    suRenderStatus(st);
  } catch (e) {
    $("su-state-text").textContent = "準備しています…";
  }
}

function startDashboard() {
  $("setup").hidden = true;
  $("app").hidden = false;
  fitLayer();
  connect();
}

function showSetup(st) {
  $("app").hidden = true;
  $("setup").hidden = false;
  SU.seconds = Number(store.get("lt-su-sec", st.defaults.seconds)) || st.defaults.seconds;
  SU.kind = store.get("lt-su-kind", st.defaults.deck_mode || "auto");
  if (!KIND_NOTE[SU.kind]) SU.kind = "auto";
  suSetSeconds(SU.seconds);
  $("su-ai").checked = st.defaults.ai && st.has_key;
  $("su-wav").checked = st.defaults.save_audio;
  suRenderKey(st.has_key);
  suFillPdfs(st.pdfs);
  suRenderStatus(st);
  suMics();
  SU.timer = setInterval(suPoll, 1000);
}

function suSetSeconds(n) {
  SU.seconds = n;
  document.querySelectorAll("[data-sec]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.sec) === n)));
  $("su-sec-note").textContent = SEC_NOTE[n] || "";
}

document.querySelectorAll("[data-sec]").forEach((b) => (b.onclick = () => suSetSeconds(Number(b.dataset.sec))));
document.querySelectorAll("[data-kind]").forEach((b) => (b.onclick = () => { SU.kind = b.dataset.kind; store.set("lt-su-kind", SU.kind); suRenderKind(); }));
$("su-mic").onchange = (e) => suSetMic(e.target.value);
$("su-add").onclick = () => $("su-file").click();
$("su-file").onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (!files.length) return;
  suError("");
  const added = [];
  try {
    for (const f of files) {
      $("su-pdf-note").textContent = `${f.name} を追加しています…`;
      const j = await jpost(`/api/setup/upload?name=${encodeURIComponent(f.name)}`, null, f);
      if (!j.ok) throw new Error(`${f.name}:${j.error || "追加できませんでした"}`);
      added.push(j.path);
    }
    const st = await (await fetch("/api/setup")).json();
    suFillPdfs(st.pdfs, added);
    $("su-pdf-note").textContent = `${files.length} 個を追加しました(このブラウザの中に保存)`;
  } catch (err) {
    $("su-pdf-note").textContent = "";
    suError(err.message);
    try { const st = await (await fetch("/api/setup")).json(); suFillPdfs(st.pdfs, added); } catch (e2) { /* そのまま */ }
  }
};
$("su-key-save").onclick = async () => {
  const inp = $("su-key-input");
  const j = await jpost("/api/setup/key", { key: inp.value });
  inp.value = "";                                   // 画面にキーを残さない
  if (j.ok) {
    suRenderKey(true);
    $("su-ai").checked = true;
    $("su-state-text").textContent = "APIキーを保存しました。次からは入力不要です";
  } else {
    $("su-key-note").textContent = j.error || "保存できませんでした";
  }
};
$("su-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if ($("su-go").disabled) return;
  suError("");
  const sel = suSelected();
  const body = { paths: sel, start: sel.length === 1 ? $("su-start").value : "", seconds: SU.seconds,
                 deck_mode: SU.kind, ai: $("su-ai").checked, save_audio: $("su-wav").checked };
  const n = Number(body.start);
  if (body.start !== "" && (!Number.isInteger(n) || n < 1 || (SU.pages && n > SU.pages))) {
    suError(`開始ページは 1〜${SU.pages || "最後"} の番号で入力してください`);
    return;
  }
  $("su-go").disabled = true;
  const j = await jpost("/api/setup/start", body);
  if (!j.ok) { suError(j.error || "始められませんでした"); suUpdateGo(); return; }
  const first = SU.files.find((x) => x.path === sel[0]);
  if (first) store.set("lt-su-pdf", first.name);
  store.set("lt-su-sec", String(SU.seconds));
  $("su-go").textContent = "授業の準備をしています…";
});

async function boot() {
  let st = null;
  try { st = await (await fetch("/api/setup")).json(); } catch (e) { /* 古いサーバーなら、そのままダッシュボード */ }
  if (st && st.started === false) showSetup(st);
  else startDashboard();
}
boot();
