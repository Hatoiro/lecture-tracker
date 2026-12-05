// 留学生向け拡張の入口。いつも読み込まれるのはこのファイルだけで、設定画面に「翻訳」の欄を足す
// 翻訳が「オフ」なら、授業中は何もしない(翻訳の部品 hub.js などは読み込まない)
import { MODES, intlConfig } from "./config.js";
import { prefs } from "./store.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const MOCK = LOCAL && new URLSearchParams(location.search).get("mock") != null;   // 試験用(手元のサーバーの時だけ)

let LT = null;
let engines = null;           // 読み込んだエンジンの部品(必要になった時だけ読み込む)
const inst = {};              // モードごとのエンジン(1つずつ)
let started = false;

export const currentMode = () => { const m = prefs.get("mode", "off"); return MODES[m] ? m : "off"; };

async function loadEngines() { if (!engines) engines = await import("./engines.js"); return engines; }
async function engineFor(mode) {
  const E = await loadEngines();
  if (!inst[mode]) inst[mode] = E.makeEngine(mode, { getKey: () => LT.key, mock: MOCK });
  return inst[mode];
}
// 用語集の英訳に使うもの(「用語集だけ」の時は、使える端末内の翻訳)
async function termEngineFor(mode) {
  if (mode === "glossary") {
    const b = await engineFor("builtin");
    const st = await b.status();
    return st === "unavailable" || st === "unsupported" ? engineFor("opus") : b;
  }
  return mode === "off" ? null : engineFor(mode);
}

export async function init(backend) {
  LT = backend;
  // 「このブラウザから全部消す」で、翻訳用のデータベースも消す
  const wipe = LT.wipeAll.bind(LT);
  LT.wipeAll = async () => { await wipe(); await store.deleteAll(); };
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("./intl.css", import.meta.url).href;
  document.head.append(css);
  // 留学生向けの入口(?for=intl):翻訳がオフなら「標準」にして始める(使えない環境では、refresh が軽量モデルに切り替える)
  const entry = new URLSearchParams(location.search).get("for") === "intl";
  if (entry && currentMode() === "off") { prefs.set("mode", "builtin"); prefs.set("used", "1"); }
  buildSetupBox(entry);
  // 一度も翻訳を使っていなければ、翻訳用のデータベースは作らない(開かない)
  if (prefs.get("used")) {
    hookNotes();
    storeRow();
    import("./notes.js").then((m) => m.pruneBilingual()).catch(() => {});
  }
  LT.onChange(() => { if (LT.session && !started) { started = true; begin().catch((e) => console.warn("翻訳を始められませんでした", e)); } });
}

// ---------------- 設定画面 ----------------
function buildSetupBox(entry = false) {
  const form = $("su-form");
  if (!form) return;
  const box = el("fieldset", "step tr-step");
  box.id = "tr-box";
  const lg = el("legend", null, "留学生向け:翻訳");
  const beta = el("span", "tr-beta", "β 試験中");
  beta.title = "試験中の機能です。実際の授業での訳の正しさ・遅れを確かめているところです";
  lg.append(beta, el("span", "muted legend-sub", "For international students — 日本語の講義に英訳と対訳用語集を付けます"));
  const betaNote = el("p", "muted tr-beta-note",
    "試験中(β)の機能です。訳は機械翻訳なので、誤りを含みます。書き起こしの日本語と見比べながら使ってください。 / Beta: machine translation may contain errors. Please compare it with the Japanese transcript.");
  const modes = el("div", "tr-modes");
  modes.setAttribute("role", "radiogroup");
  modes.setAttribute("aria-label", "翻訳の設定");
  for (const [k, m] of Object.entries(MODES)) {
    const lab = el("label", "tr-mode");
    lab.dataset.mode = k;
    const r = el("input");
    r.type = "radio"; r.name = "tr-mode"; r.value = k;
    r.checked = currentMode() === k;
    r.onchange = () => { prefs.set("mode", k); if (k !== "off") prefs.set("used", "1"); refresh(); };
    const t = el("span", "tr-mode-text");
    t.append(el("span", "tr-mode-name", m.label), el("span", "muted tr-mode-en", ` ${m.en}`), el("span", "muted tr-mode-note", m.note));
    lab.append(r, t);
    modes.append(lab);
  }
  const row = el("div", "row tr-actions");
  const prep = el("button", "btn", "翻訳を準備する"); prep.type = "button"; prep.id = "tr-prep";
  const gl = el("button", "btn", "用語集を確認する"); gl.type = "button"; gl.id = "tr-gl";
  row.append(prep, gl);
  const bar = el("div", "bar"); bar.id = "tr-bar"; bar.hidden = true; bar.append(el("span"));
  const note = el("p", "muted"); note.id = "tr-note";
  note.setAttribute("aria-live", "polite");
  box.append(lg, betaNote, modes, row, bar, note);
  if (entry) {
    const hello = el("div", "tr-welcome");
    hello.lang = "en";
    hello.append(el("strong", null, "Welcome, international students!"),
      el("span", null, " Translation is on: you will see English under the Japanese transcript, and English for the technical terms on the slides. Before class, press “翻訳を準備する” (Prepare translation), add your slides (PDF), and press “用語集を確認する” (Check glossary)."));
    box.insertBefore(hello, betaNote);
  }
  // 講義資料の欄のすぐ後(マイクの前)に置く
  const pdf = $("su-pdf-list") && $("su-pdf-list").closest("fieldset");
  if (pdf) pdf.after(box); else form.prepend(box);
  if (entry) setTimeout(() => box.scrollIntoView({ block: "start", behavior: "smooth" }), 600);

  prep.onclick = () => prepare(true);
  gl.onclick = () => reviewGlossary();
  // 既存の「準備する」(文字起こし)・「授業を始める」・「デモを見る」を押した時にも、内蔵の翻訳を準備する
  // (内蔵の翻訳のダウンロードは、ボタンを押した流れの中でしか始められないため)
  for (const id of ["su-model-go", "su-go", "su-demo"]) {
    const b = $(id);
    if (b) b.addEventListener("click", () => { if (["builtin", "glossary", "gemini"].includes(currentMode())) prepare(false, true); });
  }
  refresh();
  setInterval(() => { if (!LT.session) refreshGemini(); }, 1500);   // キーを保存・削除した時に合わせる
}

function setNote(t) { const n = $("tr-note"); if (n) n.textContent = t; }
function setBar(p) {
  const b = $("tr-bar");
  if (!b) return;
  b.hidden = p == null;
  if (p != null) b.firstChild.style.width = `${Math.round(p * 100)}%`;
}

function refreshGemini() {
  const lab = document.querySelector('.tr-mode[data-mode="gemini"]');
  if (!lab) return;
  const r = lab.querySelector("input");
  const has = !!LT.key;
  r.disabled = !has;
  lab.classList.toggle("off", !has);
  lab.querySelector(".tr-mode-note").textContent = has ? MODES.gemini.note : "使う時は、下の「詳細設定・AI要約オプション」で Gemini のAPIキーを保存してください。" + MODES.gemini.note;
  if (!has && currentMode() === "gemini") { prefs.set("mode", "off"); refresh(); }
}

async function refresh() {
  const mode = currentMode();
  document.querySelectorAll('#tr-box input[name="tr-mode"]').forEach((r) => { r.checked = r.value === mode; });
  document.querySelectorAll("#tr-box .tr-mode").forEach((l) => l.classList.toggle("on", l.dataset.mode === mode));
  $("tr-prep").hidden = !["builtin", "opus", "glossary"].includes(mode);
  $("tr-gl").hidden = mode === "off";
  refreshGemini();
  if (mode === "off") { setNote("オフの時は、いまの講義トラッカーとまったく同じに動きます。"); return; }
  // 内蔵の翻訳が使えるか
  const E = await loadEngines();
  const st = await (MOCK ? Promise.resolve("available") : new E.BuiltinEngine().status());
  const bl = document.querySelector('.tr-mode[data-mode="builtin"]');
  const bad = st === "unsupported" || st === "unavailable";
  bl.querySelector("input").disabled = bad;
  bl.classList.toggle("off", bad);
  bl.querySelector(".tr-mode-note").textContent = bad
    ? (st === "unsupported" ? "このブラウザにはありません(Chrome 138 以降・Edge 148 以降のパソコン版で使えます)。代わりに「軽量モデル」を選んでください" : "この環境では日本語→英語の翻訳が使えません。代わりに「軽量モデル」を選んでください")
    : MODES.builtin.note + (st === "available" ? "(準備済み)" : "(初回だけ言語のデータをダウンロード)");
  if (bad && mode === "builtin") { prefs.set("mode", "opus"); return refresh(); }
  const ready = await engineReady(mode);
  setNote(mode === "gemini" ? "授業中、書き起こしの文字が Google に送られます。うまくいかない時は、使えれば内蔵の翻訳で代わりに訳します。"
    : ready ? "準備できています。資料を選んだら「用語集を確認する」で、授業の前に用語の訳を確かめられます。"
    : "授業の前に「翻訳を準備する」を押してください(初回だけダウンロード。授業中のダウンロードを避けるため)。");
}

async function engineReady(mode) {
  if (mode === "gemini") return !!LT.key;
  const e = await termEngineFor(mode);
  if (!e) return true;
  if (e.ready) return true;
  return (await e.status()) === "available";
}

// 翻訳の準備(初回のダウンロード)。quiet:既存のボタンから呼ばれた時は、画面の文を変えすぎない
async function prepare(loud, quiet = false) {
  const mode = currentMode();
  if (mode === "off") return;
  const targets = [];
  if (mode === "builtin" || mode === "glossary" || mode === "gemini") {
    const b = await engineFor("builtin");
    if (MOCK || !["unsupported", "unavailable"].includes(await b.status())) targets.push(["内蔵の翻訳", b]);
  }
  if (mode === "opus" || (mode === "glossary" && !targets.length)) { if (!quiet) targets.push(["軽量モデル", await engineFor("opus")]); }
  for (const [name, e] of targets) {
    if (e.ready) continue;
    try {
      if (!quiet) setNote(`${name}を準備しています…`);
      await e.prepare((p) => { setBar(p); if (!quiet) setNote(`${name}をダウンロードしています…${Math.round(p * 100)}%`); });
      setBar(null);
      if (loud) setNote(`${name}の準備ができました。`);
    } catch (err) {
      setBar(null);
      if (loud || !quiet) setNote(`${name}を準備できませんでした:${err.message || err}`);
    }
  }
  if (loud) refresh();
}

// 選ばれている資料(チェックした順)と、資料の種類
function selectedPdfIds() {
  return [...document.querySelectorAll("#su-pdf-list .pdf-item")]
    .map((l) => [Number(l.querySelector(".order")?.textContent || 0), l.dataset.path])
    .filter(([n]) => n > 0).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}
function deckKind() { const b = document.querySelector('#su-kind-box [aria-pressed="true"]'); return b ? b.dataset.kind : "auto"; }

async function reviewGlossary() {
  const mode = currentMode();
  const ids = selectedPdfIds();
  const gl = $("tr-gl");
  // 内蔵の翻訳のダウンロードは、このボタンを押した流れの中で始める
  const termEngine = await termEngineFor(mode);
  const prepP = termEngine && !termEngine.ready && termEngine.id !== "gemini" ? termEngine.prepare((p) => setBar(p)) : null;
  if (prepP) prepP.catch(() => {});
  gl.disabled = true;
  try {
    const [{ SlideDeck }, { Glossary }, { openGlossary }] = await Promise.all([import("../engine/slides.js"), import("./glossary.js"), import("./drawer.js")]);
    let deck;
    if (ids.length) {
      setNote("資料を読み込んでいます…");
      deck = SlideDeck.fromPdfs(await Promise.all(ids.map((id) => LT.parse(id))), deckKind());
    } else deck = SlideDeck.empty();
    const g = await Glossary.forDeck(deck);
    if (deck.length) {
      if (prepP) {
        setNote("用語を訳す準備をしています…");
        await prepP;
        setBar(null);
      }
      setNote("資料から用語を抜き出して、英訳しています…");
      const c = await g.build(deck, termEngine, (p) => setBar(p));
      setBar(null);
      setNote(`用語集:${c.n} 語` + (c.check ? `(要確認 ${c.check} 語。訳が日本語のまま・空のものです)` : "") + "。直した訳は、このブラウザに保存されます。");
    } else {
      setNote("資料が選ばれていないので、自分の用語集だけを表示します。資料にチェックを入れると、資料から用語を抜き出します。");
    }
    openGlossary(g, () => { const c = g.counts(); if (deck.length) setNote(`用語集:${c.n} 語` + (c.check ? `(要確認 ${c.check})` : "") + "。授業中も「用語集」ボタンで直せます。"); });
  } catch (e) {
    setBar(null);
    setNote(`用語集を作れませんでした:${e.message || e}`);
  } finally { gl.disabled = false; }
}

// ---------------- 授業が始まった時 ----------------
async function begin() {
  const mode = currentMode();
  if (mode === "off") return;
  prefs.set("used", "1");
  const [{ startHub }, { Glossary }] = await Promise.all([import("./hub.js"), import("./glossary.js")]);
  const deck = LT.session.deck;
  const glossary = await Glossary.forDeck(deck);
  const engine = mode === "glossary" ? null : await engineFor(mode);
  let fallback = null;
  if (mode === "gemini") {
    const b = await engineFor("builtin");
    if (MOCK || (await b.status()) === "available") fallback = b;
  }
  startHub(LT, { mode, engine, fallback, glossary });
  // 用語集がまだなら、授業を始めてから作る(できるまでは、自分の用語集の語だけを表示)
  if (deck.length) {
    const te = await termEngineFor(mode);
    glossary.build(deck, te).catch((e) => console.warn("用語集を作れませんでした", e));
  }
}

// ---------------- このブラウザに保存しているもの:用語集・対訳ノート ----------------
async function storeRow() {
  const anchor = $("su-store-pdfs");
  if (!anchor) return;
  const row = el("div", "note-item tr-store");
  anchor.after(row);
  const draw = async () => {
    const [gl, deck, bi] = await Promise.all(["glossary", "deckTerms", "bilingual"].map((s) => store.all(s).catch(() => [])));
    row.textContent = "";
    row.append(el("span", "name", `留学生向け:自分の用語集 ${gl.length} 語・資料ごとの自動訳 ${deck.length} 個・対訳ノート ${bi.length} 個`));
    const rm = el("button", "btn btn-small", "用語集を削除");
    rm.type = "button";
    rm.title = "自分の用語集(手で直した訳)と、資料ごとの自動訳を消します。対訳ノートは消しません";
    let armed = null;
    rm.onclick = async () => {
      if (!armed) { rm.textContent = "もう一度押すと削除"; armed = setTimeout(() => { rm.textContent = "用語集を削除"; armed = null; }, 3000); return; }
      clearTimeout(armed); armed = null;
      for (const r of gl) await store.del("glossary", r.key).catch(() => {});
      for (const r of deck) await store.del("deckTerms", r.deckId).catch(() => {});
      draw();
    };
    row.append(rm);
  };
  draw();
}

// ---------------- これまでのノート:対訳ノートの取り出し ----------------
function hookNotes() {
  const box = $("su-notes");
  if (!box) return;
  let busy = false;
  const add = async () => {
    if (busy) return;
    busy = true;
    try {
      const recs = new Map((await store.all("bilingual").catch(() => [])).map((r) => [r.noteId, r]));
      if (!recs.size) return;
      const { recordToMd } = await import("./notes.js");
      const { downloadText } = await import("../engine/backend.js");
      box.querySelectorAll(".note-item").forEach((row) => {
        if (row.querySelector(".tr-note-dl")) return;
        const name = row.querySelector(".name")?.textContent;
        const rec = recs.get(name);
        if (!rec) return;
        const b = el("button", "btn btn-small tr-note-dl", "対訳ノート");
        b.type = "button";
        b.title = "日本語と英訳を並べたノート(.md)";
        b.onclick = () => downloadText(rec.name, recordToMd(rec));
        const dl = [...row.querySelectorAll("button")].find((x) => x.textContent === "ダウンロード");
        if (dl) dl.after(b); else row.append(b);
      });
    } finally { busy = false; }
  };
  new MutationObserver(() => add()).observe(box, { childList: true });
  add();
}

export { intlConfig };
