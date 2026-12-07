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
  // 日本語の文を、用語に点線の下線+小さな訳を付けて入れる。戻り値:見つかった用語
  function glossInto(target, text) {
    const hits = glossary.find(text);
    target.textContent = "";
    let last = 0;
    for (const h of hits) {
      target.append(text.slice(last, h.start));
      const t = el("span", "tr-term", h.ja);
      const g = el("span", "tr-gloss", glossary.en(h.ja));
      g.lang = lang;
      t.append(g);
      target.append(t);
      last = h.end;
    }
    target.append(text.slice(last));
    return hits;
  }
  function decorate(line, id, text) {
    const textEl = line.querySelector(".line-text");
    if (!textEl) return;
    const hits = glossInto(textEl, text);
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

  // ---------------- 要点(要約)の訳 ----------------
  // 表示の切り替え(両方/日本語/訳)に合わせて、要点欄と授業後のまとめにも訳を付ける
  // 「両方」:日本語の下に訳 「日本語」:訳を隠す 「訳」:訳だけ(訳ができるまでは日本語を出す)
  const sumCache = new Map();          // 日本語 → { state: "wait"|"done"|"fail", tr }
  let sumChain = Promise.resolve();
  const canTranslate = () => sentences && !!engine;
  async function translateTexts(list) {
    const enOf = (ja) => glossary.en(ja);
    const run = async (eng) => {
      if (eng.translateList) {          // Gemini:用語集の訳を添えて、まとめて1回で
        const terms = [];
        for (const t of list) for (const h of glossary.find(t)) if (!terms.some((x) => x.ja === h.ja)) terms.push({ ja: h.ja, en: enOf(h.ja) });
        return eng.translateList(list, terms);
      }
      const out = [];                   // 端末内の翻訳:1つずつ(速いので)。用語の訳は置き換え方式で守る
      for (const t of list) out.push((await translateSpan(eng, t, glossary.find(t), enOf, { markOpen: false })).en);
      return out;
    };
    try { return await run(engine); } catch (e) { if (fallback) return run(fallback); throw e; }
  }
  function requestSummary(list) {
    const todo = [...new Set(list)].filter((t) => !sumCache.has(t) || sumCache.get(t).state === "fail");
    if (!todo.length || !canTranslate()) return;
    todo.forEach((t) => sumCache.set(t, { state: "wait" }));
    sumChain = sumChain.then(async () => {
      try {
        const out = await translateTexts(todo);
        todo.forEach((t, i) => sumCache.set(t, out[i] ? { state: "done", tr: out[i] } : { state: "fail" }));
      } catch (e) {
        console.warn("要点を訳せませんでした", e);
        todo.forEach((t) => sumCache.set(t, { state: "fail" }));
      }
      fillSummary();
    });
  }
  const SUM_TARGETS = ".sum-title, li, p:not(.muted), .sum-sub";
  function fillSummary() {
    document.querySelectorAll("#sum-body [data-ja]").forEach((node) => {
      const c = sumCache.get(node.dataset.ja);
      node.querySelectorAll(".tr-sum-tr").forEach((x) => x.remove());
      node.classList.toggle("has-tr", !!(c && c.state === "done"));
      if (!c || c.state === "fail") return;
      const t = el("span", "tr-sum-tr" + (c.state === "wait" ? " wait" : ""), c.state === "wait" ? "訳しています…" : c.tr);
      t.lang = lang;
      node.append(t);
    });
  }
  function decorateSummary(body) {
    const list = [];
    body.querySelectorAll(SUM_TARGETS).forEach((node) => {
      if (node.closest(".fixes") || node.dataset.ja != null) return;
      const ja = node.textContent.trim();
      if (!ja) return;
      node.dataset.ja = ja;
      const jaEl = el("span", "tr-sum-ja");
      glossInto(jaEl, ja);
      node.textContent = "";
      node.append(jaEl);
      list.push(ja);
    });
    requestSummary(list);
    fillSummary();
  }

  // 授業後のまとめ(各ページの要点)の文字:「両方」なら各行の下に訳を添え、「訳」なら訳だけにする
  async function localizeSummaryText(text) {
    if (display === "ja" || !canTranslate()) return text;
    const lines = text.split("\n");
    const parsed = lines.map((line, i) => {
      if (i === 1 || !line.trim() || /^【聞き間違いの訂正案】/.test(line)) return null;   // 日付・空行・日本語の聞き間違いは訳さない
      let m;
      if (i === 0 && (m = line.match(/^([^:：]{1,10})([:：])(.+)$/))) return { label: m[1], close: m[2], keep: m[3] };   // 「講義のまとめ:資料名」は資料名を訳さない
      if ((m = line.match(/^【([^】]+)】(.*)$/))) return { open: "【", label: m[1], close: "】", body: m[2] };
      if ((m = line.match(/^(■ |・)(.+)$/))) return { mark: m[1], body: m[2] };
      if ((m = line.match(/^(キーワード)[:：](.+)$/))) return { label: m[1], close: ":", kw: m[2].split(" / ") };
      if ((m = line.match(/^([^:：]{1,10})[:：](.+)$/))) return { label: m[1], close: ":", body: m[2] };
      return { body: line };
    });
    const need = new Set();
    for (const p of parsed) {
      if (!p) continue;
      if (p.label) need.add(p.label);
      if (p.body && /[ぁ-んァ-ヶ一-龥々]/u.test(p.body)) need.add(p.body);
      if (p.kw) p.kw.forEach((k) => { if (!glossary.en(k)) need.add(k); });
    }
    const list = [...need].filter(Boolean);
    const out = list.length ? await translateTexts(list) : [];
    const tr = new Map(list.map((t, i) => [t, out[i] || ""]));
    const T = (t) => (t ? glossary.en(t) || tr.get(t) || "" : "");
    const HAS_JA = /[ぁ-んァ-ヶ一-龥々]/u;
    const result = [];
    lines.forEach((line, i) => {
      const p = parsed[i];
      if (!p) { result.push(line); return; }
      const lab = p.label ? `${p.open || ""}${T(p.label) || p.label}${p.close || ""}` : "";
      // 日本語を含まない部分(「p.1(10:42〜10:45)」など)は訳さずにそのまま使う
      const body = p.keep != null ? p.keep : p.kw ? p.kw.map((k) => T(k) || k).join(" / ") : HAS_JA.test(p.body) ? T(p.body) : p.body;
      const whole = `${p.mark || ""}${lab}${body}`;
      if (display === "en") result.push(body || p.kw ? whole : line);
      else {
        result.push(line);
        const changed = p.kw || (p.body && HAS_JA.test(p.body)) || (p.label && T(p.label));   // 訳したものがある行だけ、下に訳を添える
        if (body && changed) result.push(`  ${p.mark === "■ " ? "" : p.mark || ""}${lab}${body}`);
      }
    });
    return result.join("\n");
  }
  // 既存の「まとめを出す」処理(extra.js)に、訳したまとめを渡す。訳に時間がかかりすぎたら日本語のまま
  LT.finishedHooks = LT.finishedHooks.map((fn) => async (text, name) => {
    let t = text;
    try { t = await Promise.race([localizeSummaryText(text), new Promise((r) => setTimeout(() => r(text), 20000))]); } catch (e) { console.warn("まとめを訳せませんでした", e); }
    return fn(t, name);
  });

  // app.js の差し込み口(build_ui.py が入れる)
  window.LTX = {
    summary(body) { decorateSummary(body); },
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

  const waitFor = (sel, ms) => new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => { const e = document.querySelector(sel); if (e || Date.now() - t0 > ms) resolve(e); else setTimeout(tick, 100); };
    tick();
  });

  // ---------------- 授業の終わり:対訳ノート ----------------
  let lastRecord = null;
  LT.finishedHooks.push(async () => {
    const dlgBtn = el("button", "btn", "対訳ノート(.md)を保存");
    dlgBtn.type = "button";
    dlgBtn.disabled = true;
    const label = dlgBtn.textContent;
    dlgBtn.textContent = "対訳ノートを作っています…";
    // まとめの画面は、まとめを訳し終えてから出る(最大20秒)ので、出るのを待ってからボタンを足す
    const row = await waitFor("dialog.summary-dialog .summary-actions", 25000);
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
