// 文を区切る・整える・文の良し悪しを点数にする(core/text.py と同じ)
import { config } from "./config.js";

const SENT_END = new RegExp(
  "(?<=[。！？!?])" +
  "|(?<=ですね)(?![、,。！？!?])|(?<=ますね)(?![、,。！？!?])" +
  "|(?<=ました)(?![、,。！？!?])|(?<=でした)(?![、,。！？!?])" +
  "|(?<=ます)(?![ねよがけしかの、,。！？!?])|(?<=です)(?![ねよがけしかの、,。！？!?])", "u");

// Python の re.split(パターン, 文字列) と同じ(幅0の区切りにも対応)
export function pySplit(re, text) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  const out = [];
  let last = 0;
  for (const m of text.matchAll(g)) {
    if (m[0].length === 0 && m.index === 0) continue;   // 先頭の幅0の一致は区切らない(Python と同じ結果)
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export function splitSentences(text) {
  const out = [];
  for (let part of pySplit(SENT_END, text)) {
    part = part.trim();
    if (!part) continue;
    let buf = "";
    for (let piece of pySplit(/(?<=[、,])/u, part)) {
      while (piece.length > config.MAX_SENT_LEN) {
        out.push(piece.slice(0, config.MAX_SENT_LEN));
        piece = piece.slice(config.MAX_SENT_LEN);
      }
      if (buf && buf.length + piece.length > config.MAX_SENT_LEN) {
        out.push(buf);
        buf = "";
      }
      buf += piece;
    }
    if (buf) out.push(buf);
  }
  const cleaned = out.map((s) => s.trim().replace(/^[、,]+/u, "").trim());
  return cleaned.filter((s) => s.length >= config.MIN_SENT_LEN);
}

// Whisper の「同じ言葉の繰り返し」と決まり文句の幻覚
export const REPEAT_RE = /(.{2,12}?)\1{2,}/u;
const HALLUCINATIONS = ["ご視聴ありがとうございました", "チャンネル登録", "大学の講義を教えてください",
  "最後までご視聴", "字幕視聴ありがとう"];

export function cleanTranscript(text) {
  text = text.replace(/(.{2,12}?)\1{2,}/gu, "$1");
  const out = [];
  for (const part of pySplit(/(?<=[。！？!?])/u, text)) {
    const p = part.trim();
    if (!p || HALLUCINATIONS.some((h) => p.includes(h))) continue;
    if (out.length && p === out[out.length - 1]) continue;
    out.push(p);
  }
  return out.join("");
}

export function tidy(s) {
  s = s.trim().replace(/^[、,]+/u, "").trim();
  return s.endsWith("、") || s.endsWith(",") ? s.slice(0, -1) + "…" : s;
}

const CUE_WORDS = ["と呼", "といい", "と言い", "とは", "定められ", "決められ", "必要",
  "重要", "大事", "ポイント", "つまり", "要するに", "結論", "原則",
  "なぜなら", "意味", "定義", "ことになって", "になっています"];
const FILLER_WORDS = ["皆さん", "どうですか", "ですよね", "思いますか", "いかがで",
  "嬉しい", "お話しした", "先ほど", "繰り返し", "申し上げ", "幸いです"];
const FILLER_START = /^(えー+|ええと|あの+|まあ|はい|さて|それでは|では|次に|ここまで)/u;
const INCOMPLETE_END = /[、,がはをにでとてのもへやか]$/u;
const FRAGMENT_START = /^[をにがとてのもへ、,]/u;

export function sentenceAdjust(s) {
  let a = 0;
  if (CUE_WORDS.some((w) => s.includes(w))) a += 0.15;
  if (FILLER_WORDS.some((w) => s.includes(w))) a -= 0.25;
  if (FILLER_START.test(s)) a -= 0.15;
  if (INCOMPLETE_END.test(s)) a -= 0.2;
  if (FRAGMENT_START.test(s)) a -= 0.2;
  if (s.length < 15) a -= 0.2;
  return a;
}
