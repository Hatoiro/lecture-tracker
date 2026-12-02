// ページ別ノート(.md)の文字を作る(core/notes.py と同じ形)
import { formatAi } from "./format.js";
import { hms } from "./util.js";

const breakText = (b) => `${hms(b.start)}〜` + (b.end ? hms(b.end) : "(中断中)");

export async function mdLines(session, final = false) {
  const deckName = session.deck.name || "(資料なし)";
  const lines = [`# 講義ノート:${deckName}`, ""];
  const spans = session.spans;
  const after = new Map();
  for (const b of session.breaks) {
    const prev = spans.filter((s) => s.time <= b.start);
    const text = `- ⏸ 中断 ${breakText(b)}`;
    if (prev.length) {
      const id = prev[prev.length - 1].id;
      if (!after.has(id)) after.set(id, []);
      after.get(id).push(text);
    } else lines.push(text, "");
  }
  const groups = session.getGroups();
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const finished = final || i < groups.length - 1;
    lines.push(`## ${session.groupTitle(g)}${finished ? "" : "  ※進行中"}`);
    if (finished) {
      const kw = session.keywords(g);
      if (kw.length) lines.push("**キーワード**:" + kw.join(" / "), "");
      const ai = session.aiResult(g);
      if (ai) lines.push(...formatAi(ai).map((l) => (l.startsWith("・") ? "- " + l.slice(1) : `**${l}**`)));
      else {
        lines.push("**要点(抜き出し)**");
        lines.push(...(await session.summary(g, true)).map((s) => `- ${s}`));
      }
      lines.push("", "**書き起こし**");
    }
    for (const s of g.items) {
      lines.push(`- [${hms(s.time)}] ${s.text}`);
      lines.push(...(after.get(s.id) || []));
    }
    lines.push("");
  }
  return lines;
}
