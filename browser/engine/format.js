// AI要約を表示用の行にする(core/format.py の format_ai と同じ)
export function formatAi(d) {
  if ("raw" in d) return ["【AI要約】", String(d.raw)];
  const lines = ["【AI要約】" + String(d.title || "").trim()];
  lines.push(...(d.points || []).map((p) => `・${p}`));
  const extra = d.extra || [];
  if (extra.length) { lines.push("【補足(スライドにない内容)】"); lines.push(...extra.map((e) => `・${e}`)); }
  const fixes = (d.fixes || []).filter((f) => f && typeof f === "object");
  if (fixes.length) lines.push("【聞き間違いの訂正案】" + fixes.map((f) => `${f.wrong}→${f.right}`).join("、"));
  return lines;
}
