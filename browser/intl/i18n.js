// 画面の表示言語(日本語 / English)。地球儀の印から切り替える
// 仕組み:画面の日本語の文字(ボタン・説明・知らせ)を、対応表(i18n-en.js)で英語に置き換える。
//  - 書き起こし・要点・スライド・資料名・ノート名など、利用者の中身は置き換えない(EXCLUDE)
//  - 文字はすべて textContent / 属性として入れる(HTML としては入れない)
//  - 日本語に戻す時は、置き換える前の文字に戻す(ページの再読み込みは不要。授業中でも切り替えられる)
//  - 日本語の時は、画面を見張る処理(MutationObserver)も動かさない
const KEY = "lt-ui-lang";               // lt- で始めると、既存の「全部消す」で一緒に消える
const LANGS = [["ja", "日本語"], ["en", "English"]];
const JA = /[ぁ-んァ-ヶ一-龥々]/u;
const ATTRS = ["title", "aria-label", "placeholder", "alt", "aria-valuetext"];
// 置き換えない場所(利用者の中身)
const EXCLUDE = [
  ".line-text", ".tr-en", ".tr-terms", ".tr-sum-tr", ".tr-sum-ja", ".tr-chip-en", ".tr-mark", ".tr-gloss",
  ".summary-text", ".chip", "#slide", ".hl-layer", ".tr-gl-term", ".tr-gl-en", ".tr-gl-where",
  "#sum-body li", "#sum-body .sum-title", "#sum-body > p:not(.muted)", ".feed-group .ttl",
  "#su-pdf-list .name", ".note-item .name",
  "script", "style", "textarea", "[data-no-i18n]",
].join(",");

let dict = null;                         // 対応表(英語の時だけ読み込む)
let observer = null;
const originals = new Map();             // 置き換えた文字ノード → 元の文字
const attrOriginals = new Map();         // 要素 → { 属性名: 元の値 }

export const uiLang = () => { try { const v = localStorage.getItem(KEY); return LANGS.some(([k]) => k === v) ? v : "ja"; } catch (e) { return "ja"; } };
function setPref(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* 保存できなくても、このタブでは切り替わる */ } }

// ---- 文字の置き換え ----
const MAX_LEN = 400;                     // 画面の文はこれより短い。長い文字(スライドの本文など)は調べない(重くしないため)
function translate(s) {
  if (!s || s.length > MAX_LEN || !JA.test(s)) return null;
  const lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
  const core = s.trim();
  const one = (t) => {
    if (dict.EN.has(t)) return dict.EN.get(t);
    for (const [re, f] of dict.PATTERNS) {
      const m = t.match(re);
      if (m) { const v = f(m, T); if (v != null) return v; }
    }
    return null;
  };
  // T:部分を訳す(訳せなければそのまま)。パターンの中で使う
  function T(t) { if (t == null) return ""; const v = one(String(t).trim()); return v == null ? t : v; }
  let out = one(core);
  if (out == null && core.includes("\n")) {                   // 複数行:行ごと
    const lines = core.split("\n").map((l) => (one(l.trim()) ?? l));
    if (lines.some((l, i) => l !== core.split("\n")[i])) out = lines.join("\n");
  }
  if (out == null && /。./u.test(core)) {                     // 複数の文:文ごと(全部訳せた時だけ)
    const parts = core.split(/(?<=。)/u).map((p) => p.trim()).filter(Boolean);
    const tr = parts.map((p) => one(p));
    if (tr.every((x) => x != null)) out = tr.join(" ");
  }
  return out == null ? null : lead + out + trail;
}

const excluded = (node) => {
  const el = node.nodeType === 1 ? node : node.parentElement;
  return !el || !!el.closest(EXCLUDE);
};

// 画面から外れた文字の「元の文字」は捨てる(書き起こしの一覧は何度も作り直すので、英語のまま長い授業を続けると、
// 外れた部品を覚え続けてメモリが増えていくため)
let sinceSweep = 0;
function sweep() {
  if (++sinceSweep < 2000) return;
  sinceSweep = 0;
  for (const n of originals.keys()) if (n !== "title" && !n.isConnected) originals.delete(n);
  for (const e of attrOriginals.keys()) if (!e.isConnected) attrOriginals.delete(e);
}
function doText(node) {
  if (excluded(node)) return;
  const v = translate(node.data);
  if (v == null || v === node.data) return;
  originals.set(node, node.data);
  node.data = v;
  sweep();
}
function doAttrs(el) {
  if (el.closest(EXCLUDE)) return;
  for (const a of ATTRS) {
    const cur = el.getAttribute(a);
    if (!cur || !JA.test(cur)) continue;
    const v = translate(cur);
    if (v == null) continue;
    const o = attrOriginals.get(el) || {};
    o[a] = cur;
    attrOriginals.set(el, o);
    el.setAttribute(a, v);
    sweep();
  }
}
function walk(root) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1) return;
  doAttrs(root);
  const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let n;
  while ((n = it.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
}
function applyTitle() {
  const v = translate(document.title);
  if (v != null) { if (!originals.has("title")) originals.set("title", document.title); document.title = v; }
}

function startEnglish() {
  document.documentElement.lang = "en";
  walk(document.body);
  applyTitle();
  observer = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "characterData") doText(m.target);
      else if (m.type === "attributes") { if (m.target.nodeType === 1) doAttrs(m.target); }
      else m.addedNodes.forEach(walk);
    }
    applyTitle();
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  const t = document.querySelector("title");
  if (t) observer.observe(t, { childList: true, characterData: true, subtree: true });
}

function backToJapanese() {
  if (observer) { observer.disconnect(); observer = null; }
  for (const [node, text] of originals) {
    if (node === "title") document.title = text;
    else if (node.isConnected) node.data = text;
  }
  for (const [el, attrs] of attrOriginals) if (el.isConnected) for (const [a, v] of Object.entries(attrs)) el.setAttribute(a, v);
  originals.clear(); attrOriginals.clear();
  document.documentElement.lang = "ja";
}

export async function setUiLang(v) {
  if (!LANGS.some(([k]) => k === v)) return;
  setPref(v);
  document.querySelectorAll(".ui-lang select").forEach((s) => { s.value = v; });
  if (v === "en") {
    if (!dict) dict = await import("./i18n-en.js");
    if (!observer) startEnglish();
  } else backToJapanese();
}

// ---- 地球儀の印(設定画面の上と、授業中の上のバー) ----
function globe() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "16"); svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true"); svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2"); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
  const c = document.createElementNS(ns, "circle"); c.setAttribute("cx", "12"); c.setAttribute("cy", "12"); c.setAttribute("r", "9");
  const p1 = document.createElementNS(ns, "path"); p1.setAttribute("d", "M3 12h18");
  const p2 = document.createElementNS(ns, "path"); p2.setAttribute("d", "M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18");
  svg.append(c, p1, p2);
  return svg;
}
function picker() {
  const lab = document.createElement("label");
  lab.className = "ui-lang";
  lab.dataset.noI18n = "";                // この部品自体は置き換えない(言語名はそれぞれの言語で書く)
  lab.title = "表示言語 / Display language";
  const sel = document.createElement("select");
  sel.setAttribute("aria-label", "表示言語 / Display language");
  for (const [k, name] of LANGS) sel.append(new Option(name, k));
  sel.value = uiLang();
  sel.onchange = () => setUiLang(sel.value);
  lab.append(globe(), sel);
  return lab;
}

export async function init() {
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("./i18n.css", import.meta.url).href;
  document.head.append(css);
  // 留学生向けの入口(?for=intl)や ?ui=en で開いた時は、まだ選んでいなければ英語にする
  const q = new URLSearchParams(location.search);
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* 無視 */ }
  const want = q.get("ui");
  if (want && LANGS.some(([k]) => k === want)) setPref(want);
  else if (!saved && q.get("for") === "intl") setPref("en");
  const brand = document.querySelector(".setup-brand");
  if (brand) brand.append(picker());
  const actions = document.querySelector(".header-actions");
  if (actions) actions.prepend(picker());
  if (uiLang() === "en") await setUiLang("en");
}
