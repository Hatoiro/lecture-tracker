// AIを使わない要点の抜き出し(core/summary.py と同じ)
import { config } from "./config.js";
import { sentenceAdjust, splitSentences, tidy } from "./text.js";
import { dot, meanVec, minmax, norm } from "./util.js";

export async function extractSummary(texts, page, deck, embedder) {
  const sents = texts.flatMap((t) => splitSentences(t));
  if (sents.length <= config.SUMMARY_SENTENCES) return sents.map(tidy);
  const vecs = await embedder.encodeMany(sents);
  const c = meanVec(vecs);
  const cn = norm(c) + 1e-9;
  const center = Array.from(c, (x) => x / cn);
  let overlap, toSlide;
  if (page != null && deck.bigrams.length) {
    overlap = minmax(sents.map((s) => deck.overlap(s, page)));
    toSlide = minmax(vecs.map((v) => dot(v, deck.vecs[page])));
  } else {
    overlap = toSlide = sents.map(() => 0);
  }
  const toCenter = minmax(vecs.map((v) => dot(v, center)));
  const score = sents.map((s, i) => 0.45 * overlap[i] + 0.15 * toSlide[i] + 0.20 * toCenter[i] + sentenceAdjust(s));
  const picked = [], cand = sents.map((_, i) => i);
  while (cand.length && picked.length < config.SUMMARY_SENTENCES) {
    const value = (i) => score[i] - config.REDUNDANCY * (picked.length ? Math.max(...picked.map((j) => dot(vecs[i], vecs[j]))) : 0);
    let best = cand[0];
    for (const i of cand) if (value(i) > value(best)) best = i;
    picked.push(best);
    cand.splice(cand.indexOf(best), 1);
  }
  return picked.sort((a, b) => a - b).map((i) => tidy(sents[i]));
}
