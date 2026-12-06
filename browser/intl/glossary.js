// 対訳用語集。訳を選ぶ順番:
//   ① 自分の用語集で「この資料だけ」にした訳  ② 自分の用語集(ほかの授業でも使う訳)  ③(将来)読み込んだ用語集  ④ 資料ごとの自動訳
// 訳す言語ごとに別の用語集になる(lang)。英語の保存の形(キー)は、言語を選べるようにする前と同じ
// ※ 中の変数名の en は「訳」の意味(英語に限らない)
import { intlConfig } from "./config.js";
import { deckId as makeDeckId, findTerms, glossaryCandidates } from "./extract.js";
import * as store from "./store.js";

const HAS_JA = /[ぁ-んァ-ヶ一-龥々]/u, HAS_KANA = /[ぁ-んァ-ヶ]/u;
// 要確認:訳が空・日本語のまま・長すぎる。中国語は漢字を使うので、かなが残っている時だけ「日本語のまま」とみなす
export const needsCheck = (ja, en, lang = "en") =>
  !en || en.trim() === ja || (String(lang).startsWith("zh") ? HAS_KANA : HAS_JA).test(en) || en.length > 60;

// 保存のキー:英語は以前と同じ形(ja・ja@deckId・deckId)、ほかの言語は先頭(または末尾)に言語を付ける
const userKey = (lang, ja) => (lang === "en" ? ja : `${lang}:${ja}`);
const deckUserKey = (lang, ja, deckId) => `${userKey(lang, ja)}@${deckId}`;
const deckKey = (lang, deckId) => (lang === "en" ? deckId : `${deckId}@${lang}`);

export class Glossary {
  constructor(deckId, name = "", lang = intlConfig.TARGET_LANG) {
    this.deckId = deckId;
    this.name = name;
    this.lang = lang;
    this.auto = new Map();       // ja → en(資料ごとの自動訳)
    this.meta = new Map();       // ja → { firstPage, line }
    this.hidden = new Set();     // この資料では使わない語
    this.user = new Map();       // ja → en(自分の用語集・共通)
    this.deckUser = new Map();   // ja → en(自分の用語集・この資料だけ)
    this.engine = null;          // 自動訳に使ったもの
    this.listeners = [];
    this._terms = null;
  }

  static async forDeck(deck, lang = intlConfig.TARGET_LANG) {
    const g = new Glossary(deck.length ? await makeDeckId(deck.texts) : null, (deck.fileNames || []).join("・"), lang);
    await g.load();
    return g;
  }

  async load() {
    this.user.clear(); this.deckUser.clear();
    for (const r of await store.all("glossary").catch(() => [])) {
      if ((r.lang || "en") !== this.lang) continue;
      if (r.scope === "deck") { if (r.deckId === this.deckId) this.deckUser.set(r.ja, r.en); } else this.user.set(r.ja, r.en);
    }
    const d = this.deckId ? await store.get("deckTerms", deckKey(this.lang, this.deckId)).catch(() => null) : null;
    if (d) {
      this.engine = d.engine;
      for (const t of d.terms) { if (t.en) this.auto.set(t.ja, t.en); this.meta.set(t.ja, { firstPage: t.firstPage, line: t.line }); }
      (d.hidden || []).forEach((ja) => this.hidden.add(ja));
    }
    this._changed();
  }

  onChange(fn) { this.listeners.push(fn); }
  _changed() { this._terms = null; for (const fn of this.listeners) { try { fn(); } catch (e) { console.warn(e); } } }

  get built() { return this.meta.size > 0; }

  en(ja) {
    if (this.deckUser.has(ja)) return this.deckUser.get(ja);
    if (this.user.has(ja)) return this.user.get(ja);
    if (this.hidden.has(ja)) return null;
    return this.auto.get(ja) || null;
  }
  source(ja) {
    if (this.deckUser.has(ja)) return "deck";
    if (this.user.has(ja)) return "user";
    return this.auto.has(ja) ? "auto" : null;
  }

  // 発言の中で探す語:この資料の語+自分の用語集の語(ほかの授業で直した語も、出てきたら表示する)
  terms() {
    if (!this._terms) {
      const s = new Set([...this.meta.keys()].filter((ja) => !this.hidden.has(ja)));
      for (const ja of this.user.keys()) s.add(ja);
      for (const ja of this.deckUser.keys()) s.add(ja);
      this._terms = [...s].filter((ja) => this.en(ja));
    }
    return this._terms;
  }
  find(text) { return findTerms(text, this.terms()); }

  // 一覧(確認画面用):この資料の語を先に(ページの順)、そのあとに自分の用語集だけにある語
  list() {
    const out = [];
    for (const [ja, m] of this.meta) {
      const en = this.en(ja) || "";
      out.push({ ja, en, firstPage: m.firstPage, line: m.line, source: this.source(ja), hidden: this.hidden.has(ja),
                 needsCheck: !this.hidden.has(ja) && this.source(ja) === "auto" && needsCheck(ja, en, this.lang) });
    }
    for (const ja of new Set([...this.deckUser.keys(), ...this.user.keys()])) {
      if (!this.meta.has(ja)) out.push({ ja, en: this.en(ja), firstPage: null, line: "", source: this.source(ja), hidden: false, needsCheck: false, extra: true });
    }
    return out;
  }
  counts() {
    const l = this.list().filter((x) => !x.extra && !x.hidden);
    return { n: l.length, check: l.filter((x) => x.needsCheck).length };
  }

  // 資料から用語を抜き出し、まだ訳がない語だけ訳す(授業の前に1回。同じ資料なら次回は訳し直さない)
  // engine:engines.js のエンジン(Gemini は translateTerms でまとめて1回)
  async build(deck, engine, onProgress) {
    const cands = glossaryCandidates(deck);
    for (const c of cands) if (!this.meta.has(c.ja)) this.meta.set(c.ja, { firstPage: c.firstPage, line: c.line });
    const todo = cands.filter((c) => !this.auto.get(c.ja) && !this.user.has(c.ja) && !this.deckUser.has(c.ja));
    if (todo.length && engine) {
      if (engine.translateTerms) {
        for (let i = 0; i < todo.length; i += 80) {
          const part = todo.slice(i, i + 80);
          const got = await engine.translateTerms(part);
          for (const c of part) { const en = got.get(c.ja); if (en) this.auto.set(c.ja, clean(en)); }
          if (onProgress) onProgress(Math.min(1, (i + part.length) / todo.length));
        }
      } else {
        for (let i = 0; i < todo.length; i += 20) {
          const part = todo.slice(i, i + 20);
          const ens = await engine.translateMany(part.map((c) => c.ja));
          part.forEach((c, k) => { if (ens[k]) this.auto.set(c.ja, clean(ens[k])); });
          if (onProgress) onProgress(Math.min(1, (i + part.length) / todo.length));
        }
      }
      this.engine = engine.id;
    }
    await this.saveDeck();
    this._changed();
    return this.counts();
  }

  async saveDeck() {
    if (!this.deckId) return;
    const terms = [...this.meta].map(([ja, m]) => ({ ja, en: this.auto.get(ja) || "", firstPage: m.firstPage, line: m.line }));
    await store.put("deckTerms", { deckId: deckKey(this.lang, this.deckId), deck: this.deckId, lang: this.lang, name: this.name, engine: this.engine,
                                   terms, hidden: [...this.hidden], updated: Date.now() }).catch(() => {});
  }

  // 手で直す。scope:"global"(ほかの授業でも使う)か "deck"(この資料だけ)
  async setUser(ja, en, scope = "global") {
    ja = ja.trim(); en = (en || "").trim();
    if (!ja) return;
    const lang = this.lang, gKey = userKey(lang, ja), dKey = deckUserKey(lang, ja, this.deckId);
    if (scope === "deck" && this.deckId) {
      this.deckUser.set(ja, en);
      await store.put("glossary", { key: dKey, ja, en, lang, scope: "deck", deckId: this.deckId, updated: Date.now() }).catch(() => {});
    } else {
      this.user.set(ja, en);
      this.deckUser.delete(ja);
      await store.put("glossary", { key: gKey, ja, en, lang, scope: "global", updated: Date.now() }).catch(() => {});
      await store.del("glossary", dKey).catch(() => {});
    }
    if (this.hidden.delete(ja)) await this.saveDeck();
    this._changed();
  }

  // 手直しを取り消して、自動訳に戻す
  async resetUser(ja) {
    this.user.delete(ja); this.deckUser.delete(ja);
    await store.del("glossary", userKey(this.lang, ja)).catch(() => {});
    await store.del("glossary", deckUserKey(this.lang, ja, this.deckId)).catch(() => {});
    this._changed();
  }

  // この資料では使わない(資料から抜き出した語だけ)
  async hide(ja, on = true) {
    if (on) this.hidden.add(ja); else this.hidden.delete(ja);
    await this.saveDeck();
    this._changed();
  }
}

function clean(en) {
  return String(en).replace(/^["'「『]|["'」』]$/g, "").replace(/\.$/, "").trim().slice(0, 80);
}

export { intlConfig };
