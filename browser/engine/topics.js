// 話題の自動区切り(core/topics.py と同じ)
import { config } from "./config.js";
import { REPEAT_RE } from "./text.js";
import { dot, findall, hasDigit, isAscii, mean, meanVec, norm, std } from "./util.js";

const CUE_RE = /次に|次は|続いて|ここから(?:は|が)|本題|[0-9０-９一二三四五六七八九]つ目|最後に|話を(?:変え|戻)|第[0-9０-９一二三四五六七八九十]+[章節]|では(?:、)?(?:次|今日)|それでは(?:、)?(?:次|今日)/u;
export const hasCue = (text, head = 30) => CUE_RE.test([...text].slice(0, head).join(""));

export class TopicSegmenter {
  constructor() { this.vecs = []; this.sims = []; this.pending = null; this.start = null; }

  reset(vecs = [], start = null) {
    this.vecs = vecs.filter((v) => v != null);
    this.pending = null;
    this.start = start;
  }

  threshold() {
    if (this.sims.length < config.TOPIC_WARMUP) return config.TOPIC_SIM;
    return mean(this.sims) - config.TOPIC_Z * std(this.sims);
  }

  // 戻り値:0 = 区切らない / 1 = この発言から / 2 = 1つ前の発言から
  feed(vec, text, t) {
    if (this.start == null) this.start = t;
    if (!this.vecs.length) { this.vecs.push(vec); return 0; }
    const recent = meanVec(this.vecs.slice(-config.TOPIC_RECENT));
    const n = norm(recent) + 1e-9;
    const sim = dot(vec, recent) / n;
    const thr = this.threshold();
    this.sims.push(sim);
    if (this.sims.length > 300) this.sims.shift();
    const low = sim < thr;
    const age = (when) => (when - this.start) / 1000;
    let cut = 0;
    if (age(t) >= config.TOPIC_MAX_SEC) cut = 1;
    else if (low && hasCue(text) && age(t) >= config.TOPIC_MIN_SEC) cut = 1;
    else if (low && this.pending != null && age(this.pending[1]) >= config.TOPIC_MIN_SEC) cut = 2;
    if (cut) {
      if (cut === 2) this.reset([this.pending[0], vec], this.pending[1]);
      else this.reset([vec], t);
      return cut;
    }
    if (low) {
      if (this.pending != null) this.vecs.push(this.pending[0]);
      this.pending = [vec, t];
    } else {
      if (this.pending != null) { this.vecs.push(this.pending[0]); this.pending = null; }
      this.vecs.push(vec);
    }
    return 0;
  }
}

const TERM_RE = /[一-龥々]{2,}|[ァ-ヶー]{3,}|[A-Za-z][A-Za-z0-9]{2,}/gu;
const STOP = new Set(`
皆さん 今日 本日 先生 大学 授業 講義 説明 問題 場合 自分 必要 部分 最初 最後 意味 内容 質問 今回 前回 次回
時間 資料 関係 一番 非常 本当 全部 結構 普通 最近 前提 可能 具体的 基本的 実際 時代 世界 日本 人間 一緒
スライド ページ レジュメ オッケー ポイント パターン イメージ ケース レベル テーマ 話題 方法 状態 結果 理由
感じ 程度 大体 確認 皆様 自体 言葉 名前 理解 説明 状況 部分 一方 他方 以上 以下 前後 左右 今後 現在 将来
`.split(/\s+/).filter(Boolean));

export function usable(t) {
  if (STOP.has(t) || [...t].length > 16 || hasDigit(t) || REPEAT_RE.test(t)) return false;
  if (isAscii(t) && !/[A-Z]/.test(t)) return false;
  return true;
}

export function transcriptKeywords(text, others = [], limit = null) {
  limit = limit || config.KEYWORDS;
  const tf = new Map();
  for (const t of findall(TERM_RE, text)) if (usable(t)) tf.set(t, (tf.get(t) || 0) + 1);
  if (!tf.size) return [];
  const docs = others.map((o) => new Set(findall(TERM_RE, o)));
  const n = docs.length + 1;
  const score = new Map();
  for (const [t, c] of tf) {
    if (c >= 2 || [...t].length >= 5) {
      score.set(t, c * Math.log((n + 1) / (docs.filter((d) => d.has(t)).length + 1)) * (1 + 0.1 * Math.min([...t].length, 6)));
    }
  }
  const order = [...score.keys()].sort((a, b) => score.get(b) - score.get(a));
  const picked = [];
  for (const t of order) {
    if (score.get(t) <= 0) break;
    if (picked.some((p) => t.includes(p) || p.includes(t))) continue;
    picked.push(t);
    if (picked.length >= limit) break;
  }
  return picked;
}
