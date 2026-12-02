// 先生が口にしたスライドの番号を聞き取る(core/spoken.py と同じ)
import { config } from "./config.js";

const KANJI_DIGIT = { "〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
const NUM = "[0-9０-９]{1,3}|[〇零一二三四五六七八九十百]{1,6}";
const PATTERNS = [
  new RegExp(`(?<n>${NUM})\\s*(?:枚目|ページ目?)\\s*の?\\s*スライド`, "gu"),
  new RegExp(`スライド\\s*の?\\s*(?<n>${NUM})\\s*(?:枚目|ページ目?)`, "gu"),
  new RegExp(`スライド\\s*(?<n>[0-9０-９]{1,3})\\s*番`, "gu"),
  new RegExp(`(?<n>${NUM})\\s*枚目`, "gu"),
];
const AFTER_SWITCH = /^\s*(?:の?スライド)?\s*(?:に|へ|を|では|です|になります|ですね|で、)/u;
const BEFORE_SWITCH = /(?:今|いま|この|さて|早速|では|それでは|次は|じゃあ)\s*$/u;
const BEFORE_REJECT = /(?:以前は?|先程の?|先ほどの?|前回の?|前の|さっきの?|昨年の?)\s*$/u;
const NOW_BEFORE = /(?:今|いま|この)\s*$/u;
const AFTER_FAR = /^\s*(?:の?スライド)?\s*(?:以降|以前|以外|まで)/u;
const AFTER_REJECT = /^\s*(?:の?スライド)?\s*(?:以降|以前|以外|で(?:ご)?紹介|でお話|で説明|でやっ|の\d|の[一二三四五六七八九]番|まで)/u;

export function toInt(s) {
  s = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 48));
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  let total = 0, cur = 0;
  for (const ch of s) {
    if (ch in KANJI_DIGIT) cur = KANJI_DIGIT[ch];
    else if (ch === "十") { total += (cur || 1) * 10; cur = 0; }
    else if (ch === "百") { total += (cur || 1) * 100; cur = 0; }
    else return null;
  }
  return total + cur;
}

export function findSpokenPage(text, nPages) {
  let found = null;
  const taken = [];
  for (const pat of PATTERNS) {
    for (const m of text.matchAll(pat)) {
      const start = m.index, end = m.index + m[0].length;
      if (taken.some(([a, b]) => a <= start && start < b)) continue;
      taken.push([start, end]);
      const num = toInt(m.groups.n);
      if (num == null) continue;
      const page = num - 1 + config.SLIDE_NUMBER_OFFSET;
      if (!(page >= 0 && page < nPages)) continue;
      const before = text.slice(Math.max(0, start - 8), start), after = text.slice(end, end + 10);
      if (BEFORE_REJECT.test(before) || AFTER_FAR.test(after)) continue;
      if (NOW_BEFORE.test(before)) { /* いま映っているスライドの話 */ }
      else if (AFTER_REJECT.test(after)) continue;
      if (BEFORE_SWITCH.test(before) || AFTER_SWITCH.test(after)) {
        if (found == null || start > found[0]) found = [start, page];
      }
    }
  }
  return found ? found[1] : null;
}
