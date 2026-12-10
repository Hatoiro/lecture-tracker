// 翻訳の比べ方(M0):同じ書き起こしを、エンジンごとに「置き換えなし/あり」で訳して、速さ・用語のそろい方を比べる
import { readPdf } from "../engine/pdfdeck.js";
import { SlideDeck } from "../engine/slides.js";
import * as notesDb from "../engine/store.js";
import { LANGS, OPUS_LANGS } from "./config.js";
import { BuiltinEngine, GeminiEngine, OpusEngine, translateSpan } from "./engines.js";
import { findTerms, glossaryCandidates, isGlossaryTerm, parseNotesMd } from "./extract.js";

// ほかのサイトの中に埋め込まれて(iframe)動くことは許さない(押し間違いを誘う攻撃を防ぐ。本体の main.js と同じ)
if (window.top !== window.self) {
  document.body.textContent = "このページは、ほかのページの中では使えません。直接開いてください。";
  throw new Error("framed");
}
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const KEY_ITEM = "lt-gemini-key";
const geminiKey = () => {
  try { return (localStorage.getItem(KEY_ITEM) || sessionStorage.getItem(KEY_ITEM) || "").trim(); } catch (e) { return ""; }
};

const sources = new Map();      // value → () => Promise<{ name, spans:[{time,text}], terms:[{ja,line}] }>
let fileSource = null;
let lastResult = null;

function status(t) { $("b-status").textContent = t; }
function bar(p) {
  $("b-bar").hidden = p == null;
  if (p != null) $("b-bar-fill").style.width = `${Math.round(p * 100)}%`;
}

// ---- 書き起こしの出どころ ----
async function demoSource() {
  const base = new URL("../demo/", import.meta.url);
  const [data, script] = await Promise.all([
    fetch(new URL("sample.pdf", base)).then((r) => r.arrayBuffer()),
    fetch(new URL("script.json", base)).then((r) => r.json()),
  ]);
  const deck = SlideDeck.fromPdfs([await readPdf("sample.pdf", data)], "slides");
  return { name: "デモ(架空の講義:需要と供給)", spans: script.filter(Boolean).map((text, i) => ({ time: `#${i + 1}`, text })),
           terms: glossaryCandidates(deck).map((c) => ({ ja: c.ja, line: c.line })) };
}

function mdSource(name, md) {
  const { spans, keywords } = parseNotesMd(md);
  return { name, spans, terms: keywords.filter(isGlossaryTerm).map((ja) => ({ ja, line: "" })) };
}

async function fillSources() {
  const sel = $("b-source");
  sel.textContent = "";
  sources.clear();
  sources.set("demo", demoSource);
  sel.append(new Option("デモの書き起こし(20発言・用語はデモの資料から)", "demo"));
  try {
    const notes = (await notesDb.all("notes")).sort((a, b) => b.updated - a.updated);
    for (const n of notes) {
      const v = "note:" + n.id;
      sources.set(v, async () => mdSource(n.name, n.md));
      sel.append(new Option(`このブラウザのノート:${n.name}`, v));
    }
  } catch (e) { /* ノートが無い・読めない時はデモだけ */ }
  if (fileSource) { sources.set("file", async () => fileSource); sel.append(new Option(`選んだファイル:${fileSource.name}`, "file")); sel.value = "file"; }
  showSourceNote();
}

async function showSourceNote() {
  try {
    const s = await sources.get($("b-source").value)();
    $("b-source-note").textContent = `${s.spans.length} 発言・用語 ${s.terms.length} 語` + (s.terms.length ? `(例:${s.terms.slice(0, 6).map((t) => t.ja).join("、")})` : "(ノートにキーワードがありません。置き換え方式は試せません)");
  } catch (e) { $("b-source-note").textContent = `読み込めませんでした:${e.message}`; }
}

$("b-source").onchange = showSourceNote;
$("b-file-btn").onclick = () => $("b-file").click();
$("b-file").onchange = async () => {
  const f = $("b-file").files[0];
  if (!f) return;
  fileSource = mdSource(f.name, await f.text());
  await fillSources();
};

async function engineStatus() {
  const lang = $("b-lang").value;
  const b = await BuiltinEngine.statusFor(lang);
  $("b-builtin").disabled = false;
  $("b-builtin-st").textContent = { available: "(使えます)", downloadable: "(初回だけ言語のデータをダウンロード)", downloading: "(ダウンロード中)",
                                    unavailable: "(この環境では使えません)", unsupported: "(このブラウザにはありません。Chrome 138 以降・Edge 148 以降)" }[b] || b;
  if (b === "unavailable" || b === "unsupported") { $("b-builtin").checked = false; $("b-builtin").disabled = true; }
  const opusOk = OPUS_LANGS.includes(lang);
  $("b-opus").disabled = !opusOk;
  if (!opusOk) $("b-opus").checked = false;
  $("b-opus-st").textContent = !opusOk ? "(英語だけ)" : (await new OpusEngine().status()) === "available" ? "(ダウンロード済み)" : "";
  const hasKey = !!geminiKey();
  $("b-gemini-st").textContent = hasKey ? "" : "(キーが保存されていません。講義トラッカーの設定画面で保存すると使えます)";
  $("b-gemini").disabled = !hasKey;
}

// ---- 比べる ----
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
const p90 = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)]; };
const sec = (ms) => (ms == null ? "—" : (ms / 1000).toFixed(2) + "秒");

$("b-go").onclick = async () => {
  const want = [];
  // 内蔵の翻訳のダウンロードは「ボタンを押した流れ」の中で始める必要があるので、最初に呼ぶ
  const lang = $("b-lang").value;
  if ($("b-builtin").checked) { const e = new BuiltinEngine(lang); want.push({ name: "内蔵の翻訳", engine: e, prep: e.prepare((p) => { bar(p); status(`内蔵の翻訳を準備中…${Math.round(p * 100)}%`); }) }); }
  if ($("b-opus").checked) want.push({ name: "軽量モデル", engine: new OpusEngine() });
  if ($("b-gemini").checked) want.push({ name: "Gemini", engine: new GeminiEngine(geminiKey, lang) });
  if (!want.length) { status("比べるものを1つ以上選んでください"); return; }
  $("b-go").disabled = true; $("b-dl").disabled = true;
  const useSub = $("b-sub").checked;
  try {
    const src = await sources.get($("b-source").value)();
    const n = Math.max(3, Math.min(200, Number($("b-n").value) || 20));
    const spans = src.spans.slice(0, n);
    const env = { ua: navigator.userAgent, cores: navigator.hardwareConcurrency || null, memoryGB: navigator.deviceMemory || null,
                  webgpu: !!navigator.gpu, date: new Date().toISOString() };
    const result = { source: src.name, lang, env, spans: spans.map((s) => ({ ...s, hits: [] })), engines: [] };

    for (const w of want) {
      const r = { name: w.name, id: w.engine.id, prepareMs: null, glossary: {}, rows: [], error: null };
      result.engines.push(r);
      try {
        status(`${w.name}:準備中…`);
        const t0 = performance.now();
        await (w.prep || w.engine.prepare((p) => { bar(p); status(`${w.name}:ダウンロード中…${Math.round(p * 100)}%`); }));
        r.prepareMs = Math.round(performance.now() - t0);
        bar(null);
        // 用語集(このエンジンで、1語ずつ訳す。Gemini はまとめて1回)
        status(`${w.name}:用語を訳しています(${src.terms.length} 語)…`);
        if (w.engine.translateTerms && src.terms.length) {
          for (const [ja, en] of await w.engine.translateTerms(src.terms)) r.glossary[ja] = en;
        } else if (src.terms.length) {
          const ens = await w.engine.translateMany(src.terms.map((t) => t.ja));
          src.terms.forEach((t, i) => { r.glossary[t.ja] = ens[i]; });
        }
        const termList = Object.keys(r.glossary);
        const enOf = (ja) => r.glossary[ja] || null;
        for (let i = 0; i < spans.length; i++) {
          const text = spans[i].text;
          const hits = findTerms(text, termList);
          result.spans[i].hits = [...new Set(hits.map((h) => h.ja))];
          status(`${w.name}:${i + 1} / ${spans.length} 発言`);
          const row = { chars: [...text].length, hits: result.spans[i].hits.length };
          const a = performance.now();
          const plain = await translateSpan(w.engine, text, hits, enOf, { substituteTerms: false, context: i ? spans[i - 1].text : "" });
          row.plain = { ...plain, ms: Math.round(performance.now() - a) };
          if (useSub && hits.length && !w.engine.glossaryAware) {
            const b = performance.now();
            const sub = await translateSpan(w.engine, text, hits, enOf, { substituteTerms: true });
            row.sub = { ...sub, ms: Math.round(performance.now() - b) };
          }
          r.rows.push(row);
        }
      } catch (e) {
        r.error = String(e.message || e);
      }
    }
    lastResult = result;
    render(result);
    status("終わりました");
    $("b-dl").disabled = false;
  } catch (e) {
    status(`比べられませんでした:${e.message || e}`);
  } finally {
    bar(null);
    $("b-go").disabled = false;
  }
};

function summarize(r) {
  const ok = r.rows.filter((x) => x.plain);
  const ms = ok.map((x) => x.plain.ms);
  const chars = ok.reduce((a, x) => a + x.chars, 0), total = ms.reduce((a, x) => a + x, 0);
  const rate = (key) => {
    let hit = 0, miss = 0;
    for (const x of ok) { const v = x[key]; if (!v) continue; hit += x.hits; miss += v.missing.length; }
    return hit ? 1 - miss / hit : null;
  };
  const subMs = ok.filter((x) => x.sub).map((x) => x.sub.ms);
  return { n: ok.length, median: median(ms), p90: p90(ms), cps: total ? chars / (total / 1000) : null,
           termPlain: rate("plain"), termSub: rate("sub"), subMedian: median(subMs) };
}

function render(res) {
  const pct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);
  const box = $("b-summary-body");
  box.textContent = "";
  const t = el("table", "bench-table");
  const head = el("tr");
  ["", "準備", "1発言の時間(中央値)", "遅い1割", "1秒あたりの文字数", "用語の訳がそろった割合:置き換えなし", "置き換えあり", "置き換えありの時間(中央値)"].forEach((h) => head.append(el("th", null, h)));
  t.append(head);
  for (const r of res.engines) {
    const tr = el("tr");
    if (r.error) { tr.append(el("td", null, r.name), Object.assign(el("td", "b-err", `エラー:${r.error}`), { colSpan: 7 })); t.append(tr); continue; }
    const s = summarize(r);
    [r.name, sec(r.prepareMs), sec(s.median), sec(s.p90), s.cps ? s.cps.toFixed(0) : "—", pct(s.termPlain), pct(s.termSub), sec(s.subMedian)].forEach((v) => tr.append(el("td", null, v)));
    t.append(tr);
  }
  box.append(t);
  box.append(el("p", "muted", `目標:1発言の時間は3秒以内(遅い1割でも6秒以内)。用語の訳がそろった割合は、置き換えありで9割以上。`
    + `訳す言語:${res.lang}。環境:${res.env.cores || "?"}コア・メモリ ${res.env.memoryGB || "?"}GB・WebGPU ${res.env.webgpu ? "あり" : "なし"}。`
    + `※ 授業中は文字起こしも同時に動くので、実際はこれより遅くなります(授業中の時間は、講義トラッカー本体が記録します)。`));
  $("b-summary").hidden = false;

  const tb = $("b-table");
  tb.textContent = "";
  res.spans.forEach((sp, i) => {
    const card = el("div", "bench-row");
    card.append(el("div", "bench-ja", `${sp.time}  ${sp.text}`));
    if (sp.hits.length) card.append(el("div", "muted", "用語:" + sp.hits.join("、")));
    for (const r of res.engines) {
      const row = r.rows[i];
      if (!row) continue;
      const add = (label, v) => {
        const d = el("div", "bench-en");
        d.append(el("span", "bench-tag", `${r.name}・${label}・${sec(v.ms)}`), el("span", null, v.en));
        if (v.missing.length) d.append(el("span", "b-err", `(訳に入らなかった用語:${v.missing.map((ja) => `${ja}=${r.glossary[ja]}`).join("、")})`));
        card.append(d);
      };
      add("置き換えなし", row.plain);
      if (row.sub) add("置き換えあり", row.sub);
    }
    tb.append(card);
  });
  $("b-results").hidden = false;
}

$("b-dl").onclick = () => {
  if (!lastResult) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...lastResult, summary: lastResult.engines.map((r) => ({ name: r.name, ...summarize(r), error: r.error })) }, null, 1)], { type: "application/json" }));
  const d = new Date();
  a.download = `翻訳の比較_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.json`;
  document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};

for (const [code, native, ja] of LANGS) $("b-lang").append(new Option(`${native}(${ja})`, code));
$("b-lang").onchange = () => { $("b-builtin").checked = true; engineStatus(); };
fillSources();
engineStatus();
