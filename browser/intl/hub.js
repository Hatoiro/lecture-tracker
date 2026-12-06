// 授業中の翻訳:発言(span)を受け取り、用語の訳をすぐ付け、文の翻訳を待ち行列で順に行う
// 訳す言語は英語に限らない(lang)。画面の部品の名前(tr-en など)は、言語に関係なく「訳」の意味
// 翻訳がオンの時だけ読み込まれる(オフの時は、このファイルは読み込まれない)
import { downloadText } from "../engine/backend.js";
import { intlConfig, langInfo, MODES } from "./config.js";
import { openGlossary, glossaryOpen } from "./drawer.js";
import { translateSpan } from "./engines.js";
import { buildRecord, pruneBilingual, recordToMd, saveRecord } from "./notes.js";
import { median, TranslateQueue } from "./queue.js";
import { prefs } from "./store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// 表示の切り替え。"en" は「訳だけ」の意味(英語以外でも同じ値。ラベルだけ言語の名前にする)
const displayOptions = (lang) => [["both", "両方"], ["ja", "日本語"], ["en", langInfo(lang).native]];
const ENGINE_NAMES = { builtin: "ブラウザ内蔵の翻訳", opus: "軽量モデル", gemini: "Gemini", mock: "模擬" };

// LT:engine/backend.js。mode:"glossary"|"builtin"|"opus"|"gemini"。engine:文を訳すもの(用語集だけなら null)
// fallback:外部が失敗した時に代わりに使う端末内のエンジン(なければ null)
export function startHub(LT, { mode, engine, fallback = null, glossary }) {
  const lang = glossary.lang || "en";
  const DISPLAY = displayOptions(lang);
  const records = new Map();        // spanId → { status, en, missing, how, ms, engine, error }
  const texts = new Map();          // spanId → 日本語
  const order = [];
  let sentences = mode !== "glossary" && !!engine;   // 文を訳すか(遅れた時は止められる)
  let pausedBySlow = false, errors = 0, lastNotice = null;
  let display = prefs.get("display", "both");
  if (!DISPLAY.some(([k]) => k === display)) display = "both";

  // ---------------- 翻訳 ----------------
  const queue = new TranslateQueue(run, { onState: notice });
  async function run(job) {
    const rec = records.get(job.id), text = texts.get(job.id);
    if (!rec || !text) return;
    const hits = glossary.find(text);
    const i = order.indexOf(job.id);
    const context = i > 0 ? texts.get(order[i - 1]) : "";
    const enOf = (ja) => glossary.en(ja);
    try {
      let r, used = engine;
      try { r = await translateSpan(engine, text, hits, enOf, { context }); } catch (e) {
        if (!fallback) throw e;
        used = fallback;
        r = await translateSpan(fallback, text, hits, enOf, {});
      }
      Object.assign(rec, r, { status: "done", engine: used.id, fallback: used !== engine, error: null,
                              ms: job.live ? Math.round(performance.now() - job.at) : null });
      if (rec.ms != null) queue.times.push(rec.ms / 1000);
      errors = 0;
    } catch (e) {
      rec.status = "error"; rec.error = String(e.message || e);
      errors++;
    }
    refreshLine(job.id);
    notice();
  }

  function addSpan(sp, live) {
    if (!sp || sp.id == null || records.has(sp.id)) return;
    texts.set(sp.id, sp.text);
    order.push(sp.id);
    records.set(sp.id, { status: sentences ? "pending" : "none" });
    if (sentences) queue.push({ id: sp.id, at: performance.now(), live });
  }

  function setSentences(on) {
    sentences = on && mode !== "glossary" && !!engine;
    queue.pause(!sentences);
    if (sentences) for (const [id, r] of records) if (r.status === "none" || r.status === "pending") { r.status = "pending"; queue.push({ id, at: performance.now(), live: false }); }
    refreshAll();
    notice();
  }

  // ---------------- 通知の窓口(既存の画面と同じイベントを受け取る) ----------------
  const sock = LT.socket();
  sock.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.type === "hello") (m.spans || []).forEach((sp) => addSpan(sp, false));
    else if (m.type === "span") addSpan(m.span, true);
    else if (m.type === "slow" && sentences && engine && engine.id !== "gemini") {
      // 文字起こしが追いついていない:文字起こしを守るため、文の翻訳を止める(用語の訳は続ける)
      pausedBySlow = true;
      setSentences(false);
    }
  };

  // ---------------- 表示 ----------------
  function decorate(line, id, text) {
    const textEl = line.querySelector(".line-text");
    if (!textEl) return;
    const hits = glossary.find(text);
    textEl.textContent = "";
    let last = 0;
    for (const h of hits) {
      textEl.append(text.slice(last, h.start));
      const t = el("span", "tr-term", h.ja);
      t.append(el("span", "tr-gloss", glossary.en(h.ja)));
      textEl.append(t);
      last = h.end;
    }
    textEl.append(text.slice(last));
    line.querySelectorAll(".tr-en, .tr-terms").forEach((x) => x.remove());
    const rec = records.get(id) || {};
    if (rec.status && rec.status !== "none") {
      const box = el("div", "tr-en");
      box.lang = lang;
      if (rec.status === "done") {
        box.append(el("span", null, rec.en || "(訳がありませんでした)"));
        if (rec.missing && rec.missing.length) box.append(el("span", "tr-miss", ` (${rec.missing.map((ja) => `${ja} = ${glossary.en(ja)}`).join("; ")})`));
        if (rec.fallback) box.append(el("span", "tr-flag", "端末内で翻訳"));
      } else if (rec.status === "error") {
        box.classList.add("err");
        box.textContent = "訳せませんでした";
        box.title = rec.error || "";
      } else {
        box.classList.add("wait");
        box.textContent = sentences ? "訳しています…" : "(文の翻訳は止まっています)";
      }
      line.append(box);
    }
    if (hits.length) {
      const terms = el("div", "tr-terms");
      terms.lang = lang;
      terms.textContent = [...new Map(hits.map((h) => [h.ja, glossary.en(h.ja)]))].map(([ja, en]) => `${en} (${ja})`).join(" · ");
      line.append(terms);
    }
  }
  function refreshLine(id) {
    document.querySelectorAll(`#feed .line[data-span="${id}"]`).forEach((line) => decorate(line, id, texts.get(id) || ""));
  }
  function refreshAll() {
    document.querySelectorAll("#feed .line[data-span]").forEach((line) => {
      const id = Number(line.dataset.span);
      decorate(line, id, texts.get(id) || line.dataset.text || "");
    });
    document.querySelectorAll("#chips .chip").forEach((c) => decorateChip(c, c.dataset.ja || c.firstChild?.textContent || ""));
    document.querySelectorAll("#hl-layer .tr-mark").forEach((m) => { const en = glossary.en(m.dataset.ja); if (en) m.textContent = en; else m.remove(); });
  }
  function decorateChip(chip, ja) {
    if (!ja) return;
    chip.dataset.ja = ja;
    chip.querySelectorAll(".tr-chip-en").forEach((x) => x.remove());
    const en = glossary.en(ja);
    if (en) { const s = el("span", "tr-chip-en", en); s.lang = lang; chip.append(s); }
  }
  glossary.onChange(refreshAll);

  // app.js の差し込み口(build_ui.py が入れる)
  window.LTX = {
    line(line, sp) {
      line.dataset.span = sp.id;
      line.dataset.text = sp.text;
      if (!texts.has(sp.id)) addSpan(sp, false);
      decorate(line, sp.id, sp.text);
    },
    chip(chip, t) { decorateChip(chip, t.term); },
    mark(rect, t) {
      if (!t.spoken) return;
      const en = glossary.en(t.term);
      const layer = rect.parentNode;
      if (!en || !layer) return;
      if ([...layer.querySelectorAll(".tr-mark")].some((m) => m.dataset.ja === t.term)) return;
      if (layer.querySelectorAll(".tr-mark").length >= intlConfig.GLOSSARY_LABELS_ON_SLIDE) return;
      const label = el("span", "tr-mark", en);
      label.dataset.ja = t.term;
      label.lang = lang;
      rect.append(label);
    },
  };

  // 書き起こし欄の見出し:表示の切り替え・訳の状態
  const head = document.querySelector("#feed-card .feed-head");
  const bar = el("div", "tr-bar");
  const seg = el("div", "segmented tr-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "訳の表示(T キーでも切り替え)");
  for (const [k, label] of DISPLAY) {
    const b = el("button", null, label);
    b.type = "button"; b.dataset.tr = k;
    b.onclick = () => setDisplay(k);
    seg.append(b);
  }
  const state = el("span", "muted tr-state");
  bar.append(seg, state);
  if (head) head.after(bar);
  const note = el("div", "tr-notice");
  note.hidden = true;
  note.setAttribute("role", "status");
  bar.after(note);

  function setDisplay(k) {
    display = k;
    prefs.set("display", k);
    const feed = $("feed");
    if (feed) feed.dataset.tr = k;
    document.body.dataset.tr = k;
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tr === k)));
  }
  setDisplay(display);

  function notice() {
    // 状態の1行:訳しているもの・遅れ
    const med = median(queue.times.slice(-40));
    const name = mode === "glossary" ? "用語集だけ" : ENGINE_NAMES[engine && engine.id] || MODES[mode].label;
    state.textContent = `訳(β):${name}` + (sentences && med != null ? ` · 遅れ 約${med.toFixed(1)}秒` : "") + (sentences && queue.size ? ` · 待ち ${queue.size}件` : "");
    // 知らせ
    let msg = null, btn = null;
    if (pausedBySlow && !sentences) {
      msg = "文字起こしが遅れているため、文の翻訳を止めました(用語の訳は続けます)。";
      btn = ["文の翻訳を再開", () => { pausedBySlow = false; setSentences(true); }];
    } else if (!sentences && mode !== "glossary" && engine) {
      msg = "文の翻訳を止めています(用語の訳だけ表示しています)。";
      btn = ["文の翻訳を再開", () => setSentences(true)];
    } else if (sentences && queue.pending.length > intlConfig.QUEUE_WARN) {
      msg = `翻訳が遅れています(${queue.size}件待ち)。「用語集だけ」にすると軽くなります。`;
      btn = ["用語集だけにする", () => setSentences(false)];
    } else if (errors >= 3) {
      msg = "翻訳がうまくいっていません。" + (mode === "gemini" ? "キー・無料枠の上限・インターネット接続を確認してください。" : "設定画面で別の翻訳を選んでください。");
      btn = ["用語集だけにする", () => setSentences(false)];
    }
    const key = msg + (btn ? btn[0] : "");
    if (key === lastNotice) return;
    lastNotice = key;
    note.textContent = "";
    note.hidden = !msg;
    if (msg) {
      note.append(el("span", null, msg));
      if (btn) { const b = el("button", "btn btn-small", btn[0]); b.type = "button"; b.onclick = btn[1]; note.append(b); }
    }
  }
  notice();

  // 上のバー:用語集
  const gBtn = el("button", "btn", "用語集");
  gBtn.type = "button";
  gBtn.id = "btn-glossary";
  gBtn.title = "用語集を開く(訳を直せます)";
  gBtn.onclick = () => openGlossary(glossary);
  const save = $("btn-save-notes");
  if (save) save.before(gBtn);

  // キー操作:T で表示を切り替える
  document.addEventListener("keydown", (e) => {
    if (e.key !== "t" && e.key !== "T") return;
    if (e.metaKey || e.ctrlKey || e.altKey || glossaryOpen()) return;
    const tg = e.target;
    if (tg && (tg.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(tg.tagName))) return;
    if (document.querySelector("dialog[open]")) return;
    const i = DISPLAY.findIndex(([k]) => k === display);
    setDisplay(DISPLAY[(i + 1) % DISPLAY.length][0]);
    e.preventDefault();
  });
  const keys = document.querySelector(".statusbar .keys");
  if (keys) { keys.append(" · "); keys.append(el("kbd", null, "T")); keys.append(" 訳の表示"); }

  // ---------------- 授業の終わり:対訳ノート ----------------
  let lastRecord = null;
  LT.finishedHooks.push(async () => {
    const dlgBtn = el("button", "btn", "対訳ノート(.md)を保存");
    dlgBtn.type = "button";
    dlgBtn.disabled = true;
    const label = dlgBtn.textContent;
    dlgBtn.textContent = "対訳ノートを作っています…";
    const row = document.querySelector("dialog.summary-dialog .summary-actions");
    if (row) row.prepend(dlgBtn);
    await queue.drain(30000);                    // 残りの訳を待つ(最大30秒)
    const s = LT.session;
    lastRecord = buildRecord(s, records, glossary, { mode, lang, engineName: mode === "glossary" ? "用語集だけ" : ENGINE_NAMES[engine.id] || engine.id });
    if (!LT.demo) { await saveRecord(lastRecord); await pruneBilingual(); }
    dlgBtn.disabled = false;
    dlgBtn.textContent = label;
    dlgBtn.onclick = () => downloadText(`${lastRecord.name}`, recordToMd(lastRecord));
    try { if (engine && engine.dispose) engine.dispose(); if (fallback && fallback.dispose) fallback.dispose(); } catch (e) { /* 無視 */ }
  });

  return {
    records, queue, glossary,
    stats: () => ({ n: records.size, done: [...records.values()].filter((r) => r.status === "done").length, median: median(queue.times), times: [...queue.times] }),
  };
}
