// 翻訳エンジン。どれも同じ形:{ id, label, needsGesture, status(), prepare(onProgress), translateMany(texts) }
// 外部(Gemini)だけは用語の指示を受け取れる(translateSpan(text, terms, context))
// lang:訳す言語(config.js の LANGS。既定は英語)。※ 中の変数名の en は「訳」の意味(英語に限らない)
import { intlConfig, langInfo, NO_SPACE, OPUS_LANGS } from "./config.js";
import { containsTerm, endsOpen, splitSentences, substitute } from "./extract.js";

const SRC = intlConfig.SOURCE_LANG;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, sec, msg) => Promise.race([p, sleep(sec * 1000).then(() => { throw new Error(msg); })]);

// ---- ① ブラウザ内蔵の翻訳(Translator API:Chrome 138〜・Edge 148〜) ----
export class BuiltinEngine {
  constructor(lang = intlConfig.TARGET_LANG) { this.id = "builtin"; this.lang = lang; this.translator = null; this.creating = null; }
  static supported() { return typeof self !== "undefined" && "Translator" in self; }
  // "available" | "downloadable" | "downloading" | "unavailable" | "unsupported"(言語ごとに違う)
  static async statusFor(lang) {
    if (!BuiltinEngine.supported()) return "unsupported";
    try { return await self.Translator.availability({ sourceLanguage: SRC, targetLanguage: lang }); } catch (e) { return "unavailable"; }
  }
  async status() { return BuiltinEngine.statusFor(this.lang); }
  get ready() { return !!this.translator; }
  // ダウンロードが要る時は、ボタンを押した流れ(ユーザー操作)の中で呼ぶ必要がある
  prepare(onProgress) {
    if (this.translator) return Promise.resolve();
    if (!this.creating) {
      this.creating = self.Translator.create({
        sourceLanguage: SRC, targetLanguage: this.lang,
        monitor(m) { m.addEventListener("downloadprogress", (e) => { if (onProgress) onProgress(e.loaded); }); },
      }).then((t) => { this.translator = t; }).finally(() => { this.creating = null; });
    }
    return this.creating;
  }
  async translateMany(texts) {
    if (!this.translator) await this.prepare();
    const out = [];
    for (const t of texts) out.push(await withTimeout(this.translator.translate(t), intlConfig.TRANSLATE_TIMEOUT, "翻訳が時間内に終わりませんでした"));
    return out;
  }
  dispose() { try { if (this.translator && this.translator.destroy) this.translator.destroy(); } catch (e) { /* 無視 */ } this.translator = null; }
}

// ---- ② 軽量モデル(OPUS-MT、transformers.js、別の Worker) ----
export class OpusEngine {
  // 置き換え方式(用語を先に英語にしてから訳す)は使わない。M0 の実測で、文中の英語を崩してしまい、
  // 用語の訳がそろう割合が 58% → 5% に下がったため(2026/12/4)。用語は訳の後ろに対訳を添えて補う
  constructor() { this.id = "opus"; this.lang = "en"; this.substitutes = false; this.worker = null; this.seq = 0; this.waiting = new Map(); this.loaded = false; this.onProgress = null; }
  static supported() { return typeof WebAssembly !== "undefined" && typeof Worker !== "undefined"; }
  async status() {
    if (!OpusEngine.supported()) return "unsupported";
    if (this.loaded) return "available";
    try {
      const c = await caches.open("transformers-cache");
      const keys = await c.keys();
      return keys.some((r) => r.url.includes(`${intlConfig.OPUS_MODEL}/resolve/${intlConfig.OPUS_REV}/`)) ? "available" : "downloadable";
    } catch (e) { return "downloadable"; }
  }
  get ready() { return this.loaded; }
  _call(msg) {
    if (!this.worker) {
      this.worker = new Worker(new URL("./opus-worker.js", import.meta.url), { type: "module" });
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "progress") { if (this.onProgress && m.status === "progress" && m.total) this.onProgress(m.loaded / m.total, m.file); return; }
        const w = this.waiting.get(m.id);
        if (!w) return;
        this.waiting.delete(m.id);
        m.ok ? w.resolve(m) : w.reject(new Error(m.error));
      };
      this.worker.onerror = (e) => {
        for (const w of this.waiting.values()) w.reject(new Error(e.message || "翻訳モデルでエラーが起きました"));
        this.waiting.clear();
      };
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.worker.postMessage({ ...msg, id }); });
  }
  async prepare(onProgress) {
    if (this.loaded) return;
    this.onProgress = onProgress || null;
    await this._call({ type: "load", model: intlConfig.OPUS_MODEL, rev: intlConfig.OPUS_REV });
    this.loaded = true;
  }
  async translateMany(texts) {
    if (!this.loaded) await this.prepare();
    return (await withTimeout(this._call({ type: "translate", texts }), intlConfig.TRANSLATE_TIMEOUT * 2, "翻訳が時間内に終わりませんでした")).texts;
  }
  dispose() { if (this.worker) this.worker.terminate(); this.worker = null; this.loaded = false; this.waiting.clear(); }
}

// ---- ⑥ 外部:Gemini(利用者のキー。オンにした時だけ) ----
// 要約(engine/ai.js)とは別に、短い待ち時間・再試行なしで呼ぶ(失敗したら端末内の翻訳で代わりに訳す)
export class GeminiEngine {
  constructor(getKey, lang = intlConfig.TARGET_LANG) { this.id = "gemini"; this.lang = lang; this.getKey = getKey; this.glossaryAware = true; }
  async status() { return this.getKey() ? "available" : "unavailable"; }
  get ready() { return !!this.getKey(); }
  async prepare() {}
  async _ask(prompt) {
    const key = this.getKey();
    if (!key) throw new Error("Gemini のAPIキーがありません");
    let last = null;
    for (const model of intlConfig.GEMINI_TR_MODELS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), intlConfig.GEMINI_TR_TIMEOUT * 1000);
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", signal: ctl.signal,
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, responseMimeType: "application/json" } }),
        });
        if (!r.ok) { last = new Error(`HTTP ${r.status}`); if (r.status === 404) continue; throw last; }
        const d = await r.json();
        return d.candidates[0].content.parts[0].text;
      } catch (e) {
        last = e.name === "AbortError" ? new Error("Gemini の返事が時間内に届きませんでした") : e;
        if (!/HTTP 404/.test(String(last.message))) break;
      } finally { clearTimeout(timer); }
    }
    throw last || new Error("Gemini に接続できませんでした");
  }
  async translateSpan(text, terms, context) {
    const raw = await this._ask(geminiSpanPrompt(text, terms, context, this.lang));
    const d = parseJson(raw);
    return d.translation || d.en || "";
  }
  // 授業前:用語をまとめて1回で訳す。items:[{ja, line}]。戻り値:Map ja→en
  async translateTerms(items) {
    const raw = await this._ask(geminiTermsPrompt(items, this.lang));
    const d = parseJson(raw);
    return new Map(Object.entries(d.terms || d).filter(([, v]) => typeof v === "string"));
  }
  // 要点など、短い文をまとめて1回で訳す(依頼の回数を増やさないため)。戻り値:訳の配列(同じ順)
  async translateList(texts, terms = []) {
    const d = parseJson(await this._ask(geminiListPrompt(texts, terms, this.lang)));
    const out = Array.isArray(d.translations) ? d.translations : [];
    return texts.map((_, i) => (typeof out[i] === "string" ? out[i] : ""));
  }
  async translateMany(texts) {                     // 用語の指示なしで訳す(比較ページなど)
    const out = [];
    for (const t of texts) out.push(await this.translateSpan(t, [], ""));
    return out;
  }
  dispose() {}
}

function parseJson(t) {
  const m = String(t || "").match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : t); } catch (e) { return {}; }
}

export function geminiSpanPrompt(text, terms, context, lang = "en") {
  const g = terms.length ? terms.map((t) => `${t.ja} = ${t.en}`).join(" / ") : "(なし)";
  const L = langInfo(lang);
  return `あなたは日本の大学の講義を、留学生のために ${L.name}(${L.ja})に訳します。
入力は音声認識の書き起こしなので、聞き間違いや文の途切れがあります。
- 用語は、下の「用語集」の訳語を必ず使う
- 聞き間違いと思われる語は、文脈から推測してよいが、確信がなければ無理に意味を作らない
- 書き起こしに無い内容を足さない。要約しない。全部を訳す
- 文の途中で切れていれば、訳も途中で切って「…」で終える
次のJSONだけを返す:{"translation": "${L.name}の訳"}
【用語集】${g}
【直前の発言(文脈。訳さない)】${context || "(なし)"}
【訳す発言】${text}
`;
}

export function geminiListPrompt(texts, terms, lang = "en") {
  const L = langInfo(lang);
  const g = terms.length ? terms.map((t) => `${t.ja} = ${t.en}`).join(" / ") : "(なし)";
  return `次は、日本の大学の講義の要点(箇条書き)です。留学生のために ${L.name}(${L.ja})に訳してください。
- 用語は、下の「用語集」の訳語を必ず使う
- 1つずつ、同じ順で訳す。足したり、まとめたりしない
次のJSONだけを返す:{"translations": ["1つ目の訳", "2つ目の訳", ...]}(${texts.length}個)
【用語集】${g}
【訳すもの】
${JSON.stringify(texts, null, 0)}
`;
}

export function geminiTermsPrompt(items, lang = "en") {
  const L = langInfo(lang);
  const list = items.map((x) => `- ${x.ja}${x.line ? `(スライドの行:${x.line})` : ""}`).join("\n");
  return `次は、日本の大学の講義スライドから抜き出した専門用語です。留学生向けの対訳用語集を作ります。
それぞれを、その分野で一般的な ${L.name}(${L.ja})の専門用語に訳してください。スライドの行は、意味を決める手がかりです。
- 訳は短く(用語そのもの。説明文にしない)
- 固有名詞は、その言語で一般的な名前(なければローマ字)
次のJSONだけを返す:{"terms": {"日本語の用語": "${L.name}の訳", ...}}
${list}
`;
}

// ---- 試験用(?mock=1 の時だけ):決まった形の「訳」を返す ----
export class MockEngine {
  constructor(delayMs = 60, lang = "en") { this.id = "mock"; this.lang = lang; this.delay = delayMs; }
  async status() { return "available"; }
  get ready() { return true; }
  async prepare(onProgress) { if (onProgress) onProgress(1); }
  async translateMany(texts) { await sleep(this.delay); return texts.map((t) => `[${this.lang.toUpperCase()}] ${t}`); }
  async translateTerms(items) { return new Map(items.map((x) => [x.ja, `${this.lang}:${x.ja}`])); }
  dispose() {}
}

// ---- 1発言を訳す(用語の訳を守らせる) ----
// terms:[{ja, en}](この発言に出た用語と、用語集の訳)。hits:findTerms の結果
// 戻り値:{ en, missing:[ja…](訳に入らなかった用語), how:"sub"|"plain"|"glossary" }
// markOpen:文の途中で切れている時に「…」を付けるか(要点の見出しなど、もともと文でないものには付けない)
export async function translateSpan(engine, text, hits, enOf, { context = "", substituteTerms = engine.substitutes !== false, markOpen = true } = {}) {
  const lang = engine.lang || "en";
  const terms = [];
  for (const h of hits) { const e = enOf(h.ja); if (e && !terms.some((t) => t.ja === h.ja)) terms.push({ ja: h.ja, en: e }); }
  let en, how;
  if (engine.glossaryAware) {
    en = await engine.translateSpan(text, terms, context);
    how = "glossary";
  } else {
    const src = substituteTerms && terms.length ? substitute(text, hits, enOf) : text;
    const parts = splitSentences(src);
    en = (await engine.translateMany(parts.length ? parts : [src])).map((s) => s.trim()).filter(Boolean).join(NO_SPACE(lang) ? "" : " ");
    how = substituteTerms && terms.length ? "sub" : "plain";
  }
  en = (en || "").trim();
  if (markOpen && endsOpen(text) && en && !/(\.\.\.|…)$/.test(en)) en = en.replace(/[.。]$/, "") + (NO_SPACE(lang) ? "…" : " …");
  const missing = terms.filter((t) => !containsTerm(en, t.en, lang)).map((t) => t.ja);
  return { en, missing, how };
}

export function makeEngine(mode, { getKey, mock = false, lang = intlConfig.TARGET_LANG } = {}) {
  if (mock && mode !== "glossary" && mode !== "off") return new MockEngine(60, lang);
  if (mode === "builtin") return new BuiltinEngine(lang);
  if (mode === "opus") return OPUS_LANGS.includes(lang) ? new OpusEngine() : null;
  if (mode === "gemini") return new GeminiEngine(getKey, lang);
  return null;
}
