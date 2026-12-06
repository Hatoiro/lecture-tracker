// 用語集の候補を資料から抜き出す・文の中の用語を探す(画面やブラウザの機能を使わない、純粋な計算だけ)
import { intlConfig } from "./config.js";

const KANJI = /^[一-龥々]+$/u;
const KATAKANA = /^[ァ-ヶー]+$/u;
const LATIN = /^[A-Za-z]+$/;
const NUMERAL = /^[〇一二三四五六七八九十百千万億兆第]+$/u;
const STOP = new Set(intlConfig.STOP_TERMS);

// 用語集に入れてよい語か
export function isGlossaryTerm(t) {
  const n = [...t].length;
  if (STOP.has(t)) return false;
  if (LATIN.test(t)) return false;            // もう英語なので訳さない
  if (NUMERAL.test(t)) return false;          // 数字(漢数字)だけ
  if (KANJI.test(t)) return n >= 2 && n <= 12; // 「効用」のような2文字の漢字語も入れる
  if (KATAKANA.test(t)) return n >= 3;
  if (/^その他/u.test(t)) return false;
  return n >= 2;
}

// 漢字の並びの末尾に付いた「以外・以上…」などを外す(例:価格以外 → 価格)
const TAIL = /(以外|以上|以下|未満|全体|自体|同士|毎|別|等|用|上|中)$/u;
export function normTerm(t) {
  if (!KANJI.test(t)) return t;
  const m = t.match(TAIL);
  if (!m) return t;
  const rest = t.slice(0, -m[1].length);
  // 1文字の付属(上・中・後…)は、残りが2文字以上で、もとが4文字以上の時だけ外す(「以上」「中間」などを壊さない)
  if (m[1].length === 1 && ([...t].length < 4 || [...rest].length < 2)) return t;
  return [...rest].length >= 2 ? rest : t;
}

// 語が出てくる1行(授業前の訳で、意味を決める手がかりにする)
function contextLine(text, term) {
  const line = text.split(/\n/).find((l) => l.includes(term)) || "";
  const s = line.trim();
  if ([...s].length <= 80) return s;
  const i = s.indexOf(term);
  return s.slice(Math.max(0, i - 30), i + term.length + 30);
}

// deck:engine/slides.js の SlideDeck。戻り値:[{ ja, firstPage(1から), pages, line }](最初に出てくるページの順)
export function glossaryCandidates(deck, max = intlConfig.GLOSSARY_MAX) {
  const info = new Map();
  deck.terms.forEach((terms, p) => {
    for (const raw of terms) {
      const t = normTerm(raw);
      if (!isGlossaryTerm(t)) continue;
      const e = info.get(t);
      if (e) e.pages++;
      else info.set(t, { ja: t, firstPage: p + 1, pages: 1, line: contextLine(deck.texts[p], t) });
    }
  });
  let list = [...info.values()];
  if (list.length > max) {
    // 多すぎる時は、多くのページに出る語・長い語(=専門用語らしい語)を残す。idf は使わない(主題の語が落ちるため)
    list.sort((a, b) => b.pages * (1 + 0.15 * [...b.ja].length) - a.pages * (1 + 0.15 * [...a.ja].length) || (a.ja < b.ja ? -1 : 1));
    list = list.slice(0, max);
  }
  list.sort((a, b) => a.firstPage - b.firstPage || (a.ja < b.ja ? -1 : a.ja > b.ja ? 1 : 0));
  return list;
}

// 文の中の用語を探す。長い語から先に取り、重なる短い語は取らない。戻り値:[{ ja, start, end }](文の中の順)
export function findTerms(text, terms) {
  if (!text || !terms.length) return [];
  const sorted = [...new Set(terms)].sort((a, b) => b.length - a.length);
  const used = new Uint8Array(text.length);
  const out = [];
  for (const t of sorted) {
    let i = text.indexOf(t);
    while (i >= 0) {
      let free = true;
      for (let k = i; k < i + t.length; k++) if (used[k]) { free = false; break; }
      if (free) {
        for (let k = i; k < i + t.length; k++) used[k] = 1;
        out.push({ ja: t, start: i, end: i + t.length });
      }
      i = text.indexOf(t, i + t.length);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

// 文に分ける(。!?で区切る)。区切りの記号は前の文に含める
export function splitSentences(text) {
  return (text || "").split(/(?<=[。！？!?])/u).map((s) => s.trim()).filter(Boolean);
}

// 最後が文の途中で切れているか
export const endsOpen = (text) => !!text && !/[。！？!?」』)）]\s*$/u.test(text.trim());

// 資料の指紋(同じ資料なら同じ値)。資料ごとの自動訳を使い回すためのキー
export async function deckId(texts) {
  const data = new TextEncoder().encode(texts.join("␞"));
  const buf = await crypto.subtle.digest("SHA-256", data);
  return "deck_" + [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 置き換え方式:文の中の用語を、用語集の訳に置き換える(翻訳の前に)。hits は findTerms の結果、en は ja→訳
export function substitute(text, hits, en) {
  let out = "", last = 0;
  for (const h of hits) {
    const e = en(h.ja);
    if (!e) continue;
    out += text.slice(last, h.start) + ` ${e} `;
    last = h.end;
  }
  return (out + text.slice(last)).replace(/ {2,}/g, " ").trim();
}

// 訳の中に用語の訳が入っているか
//  英語:大文字・小文字、複数形の s などは区別しない
//  ほかの空白で区切る言語(ベトナム語など):大文字・小文字と記号を無視して、そのまま含まれるかで探す
//  空白で区切らない言語(中国語・タイ語など)と韓国語(助詞が語に付く・分かち書きが揺れる):空白と記号も除いて探す
export function containsTerm(translation, term, lang = "en") {
  const text = String(translation || ""), t0 = String(term || "").trim();
  if (!t0) return true;
  if (["zh", "zh-Hant", "ja", "th", "my", "ko"].includes(lang)) {
    const strip = (s) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
    return strip(text).includes(strip(t0));
  }
  const norm = (s) => ` ${s.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const e = norm(text), t = norm(t0).trim();
  if (!t) return true;
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (lang === "en") {
    const words = t.split(" ").map((w) => w.replace(/(es|s)$/, ""));
    return new RegExp(`(^|\\s)${words.map((w) => esc(w) + "[a-z]{0,3}").join("\\s+")}(?=\\s|$)`).test(e);
  }
  return e.includes(t);
}

// ノート(.md)から書き起こしを取り出す(比較ページ用):「- [10:42:15] 本文」の行と、「**キーワード**:」の行
export function parseNotesMd(md) {
  const spans = [], keywords = new Set();
  for (const line of (md || "").split(/\r?\n/)) {
    const m = line.match(/^- \[(\d{1,2}:\d{2}:\d{2})\] (.+)$/);
    if (m) spans.push({ time: m[1], text: m[2].trim() });
    const k = line.match(/^\*\*キーワード\*\*[::](.+)$/);
    if (k) k[1].split("/").map((x) => x.trim()).filter(Boolean).forEach((x) => keywords.add(x));
  }
  return { spans, keywords: [...keywords] };
}
