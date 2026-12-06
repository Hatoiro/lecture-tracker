// 授業後の対訳ノート:ページ(話題)ごとに「日本語・訳・そのページの用語」をまとめる(訳す言語は lang)
// 既存のノート(engine/notes.js)は変えず、同じノートIDに紐づけて別に保存する。ノートが消えたら一緒に消す
import * as notesDb from "../engine/store.js";
import { hms } from "../engine/util.js";
import { langInfo } from "./config.js";
import * as store from "./store.js";

// session:engine/session.js の Session。records:Map spanId → { en, how, missing, ms, engine }
export function buildRecord(session, records, glossary, { mode, engineName, lang = glossary.lang || "en" }) {
  const groups = session.getGroups().map((g) => {
    const items = g.items.map((s) => {
      const r = records.get(s.id) || {};
      return { id: s.id, time: hms(s.time), ja: s.text, en: r.en || "", how: r.how || null, flags: [] };
    });
    const seen = new Map();
    for (const s of g.items) for (const h of glossary.find(s.text)) if (!seen.has(h.ja)) seen.set(h.ja, glossary.en(h.ja));
    return { page: g.page == null ? null : g.page + 1, label: g.label, title: session.groupTitle(g), terms: [...seen], items };
  });
  const times = [...records.values()].map((r) => r.ms).filter((x) => x != null);
  return {
    noteId: session.notesName, name: session.notesName.replace(/^notes_/, "対訳_"), deck: session.deck.fileNames.join("・") || "(資料なし)",
    started: session.started_at.toISOString(), saved: Date.now(), lang, mode, engine: engineName, groups,
    stats: { spans: records.size, translated: [...records.values()].filter((r) => r.en).length, msMedian: median(times) },
  };
}

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };

export function recordToMd(rec) {
  const L = langInfo(rec.lang || "en"), tag = L.code.toUpperCase();
  const d = new Date(rec.started);
  const lines = [`# 対訳ノート / Bilingual notes:${rec.deck}`, "",
    `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}・日本語 → ${L.native}・訳:${rec.engine || "—"}(機械翻訳です。誤りを含むことがあります / Machine translation, may contain errors)`, ""];
  for (const g of rec.groups) {
    lines.push(`## ${g.title}`);
    if (g.terms.length) lines.push("**用語 / Terms**:" + g.terms.map(([ja, en]) => `${ja} = ${en}`).join(" / "), "");
    for (const s of g.items) {
      lines.push(`- [${s.time}] ${s.ja}`);
      if (s.en) lines.push(`  - ${tag}: ${s.en}`);
    }
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

export async function saveRecord(rec) { await store.put("bilingual", rec).catch((e) => console.warn("対訳ノートを保存できませんでした", e)); }

// 既存ノートが消えた(3件を超えた・削除した)対訳を消す
export async function pruneBilingual() {
  try {
    const ids = new Set((await notesDb.all("notes")).map((n) => n.id));
    for (const r of await store.all("bilingual")) if (!ids.has(r.noteId)) await store.del("bilingual", r.noteId);
  } catch (e) { /* 消せなくても動く */ }
}
