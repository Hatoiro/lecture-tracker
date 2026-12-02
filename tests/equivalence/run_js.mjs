import fs from "fs";
import { SlideDeck } from "../../browser/engine/slides.js";
import { Session } from "../../browser/engine/session.js";
const case_ = JSON.parse(fs.readFileSync(process.argv[2]));
const nodeck = process.argv.length > 3;
function hv(t) {
  const v = new Array(64).fill(0); const cs = [...t];
  for (let i = 0; i < cs.length - 1; i++) v[(cs[i].codePointAt(0) * 31 + cs[i + 1].codePointAt(0) * 7) % 64] += 1;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)); return n > 0 ? v.map((x) => x / n) : v;
}
const E = { encode: async (t) => hv(t), encodeMany: async (ts) => ts.map(hv) };
const deck = nodeck ? SlideDeck.empty() : new SlideDeck(case_.texts, { mode: case_.mode, units: case_.units.map(u => ({...u, src: 0})), pdfPages: case_.pdf_pages, name: "sample.pdf" });
let t = new Date(2026, 11, 1, 9, 0, 0);
const s = await new Session(deck, E, { startPage: nodeck ? null : 0, now: () => t }).init();
for (let i = 0; i < case_.utts.length; i++) {
  t = new Date(2026, 11, 1, 9, 0, 25 * (i + 1));
  await s.handleTranscript(case_.utts[i]);
  if (i === 20) s.splitTopic();
}
await s.finish(0);
const out = { spans: s.spans.map((x) => [x.page, x.topic, x.off, x.reason, x.text]), md: await s.notesText(true) };
fs.writeFileSync(process.argv[2] + (nodeck ? ".nd" : "") + ".js.out", JSON.stringify(out));
