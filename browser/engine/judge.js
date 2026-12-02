// いま先生がどのページを説明しているかの判定(core/judge.py と同じ)
import { config } from "./config.js";
import { findSpokenPage } from "./spoken.js";
import { argmax, argsortDesc } from "./util.js";

export const isNear = (page, base) => base == null || (base - 1 <= page && page <= base + config.AHEAD_PAGES);

export function adjustScores(scores, base) {
  const a = Array.from(scores);
  if (base == null) return a;
  const n = a.length;
  a[base] += config.BONUS_CURRENT;
  for (let p = base + 1; p < Math.min(base + config.AHEAD_PAGES + 1, n); p++) a[p] += config.BONUS_AHEAD;
  if (base - 1 >= 0) a[base - 1] += config.BONUS_BEHIND;
  return a;
}

// 長さに上限のある列(Python の deque(maxlen=...))
class Deque {
  constructor(max) { this.max = max; this.items = []; }
  push(x) { this.items.push(x); if (this.items.length > this.max) this.items.shift(); }
  clear() { this.items = []; }
  get length() { return this.items.length; }
}

export class PageJudge {
  constructor(deck, startPage = null) {
    this.deck = deck;
    this.confirmed = startPage;
    this.anchor = startPage;
    this.off_streak = 0;
    this.history = new Deque(config.WINDOW);
    this.recent = new Deque(Math.max(config.RESCUE_WINDOW, 1));
    this.miss = 0;
    this.home = null;
    this.detour_left = 0;
  }

  _inDetour() { return this.home != null && this.detour_left > 0; }
  _near(page) { return isNear(page, this.anchor) || (this._inDetour() && isNear(page, this.home)); }

  _scores(raw) {
    let s = adjustScores(raw, this.anchor);
    if (this._inDetour()) {
      const h = adjustScores(raw, this.home);
      s = s.map((v, i) => Math.max(v, h[i]));
    }
    return s;
  }

  _move(page) {
    if (this._inDetour() && Math.abs(page - this.home) <= config.AHEAD_PAGES + 1) {
      this.home = null; this.detour_left = 0;
    }
    this.confirmed = this.anchor = page;
    this.miss = 0;
  }

  judge(text, raw) {
    if (this.detour_left > 0) this.detour_left -= 1;
    const scores = this._scores(raw);
    const best = argsortDesc(scores).slice(0, config.TOP_K);
    const top1 = best[0];
    const cosMax = Math.max(...raw);
    const hits = this.deck.termHits(text, this.anchor, argmax(raw));
    const short = text.length < config.MIN_JUDGE_CHARS;
    let offSpan = config.OFF_SLIDE_DETECT && !this.deck.sparse && !short && cosMax < config.OFF_COS && hits === 0;

    let switched = false, reason = null, spoken = null;
    if (config.SPOKEN_PAGE) {
      spoken = findSpokenPage(text, this.deck.pdf_pages);
      if (spoken != null) spoken = this.deck.unitOfPage(spoken, this.anchor);
    }
    if (spoken != null) {
      offSpan = false;
      this.off_streak = 0;
      this.history.clear();
      this.history.push(spoken);
      if (spoken !== this.confirmed) {
        const far = this.anchor != null && !this._near(spoken);
        if (far && !this._inDetour()) { this.home = this.anchor; this.detour_left = config.DETOUR_SPANS; }
        this._move(spoken);
        switched = true; reason = "spoken";
      }
      this.miss = 0;
    } else if (short) {
      // 短すぎる発言は判定に使わない
    } else if (offSpan) {
      this.off_streak += 1;
      if (this.confirmed != null && this.off_streak >= config.OFF_STREAK) {
        this.confirmed = null;
        this.history.clear();
        switched = true; reason = "off";
      }
    } else {
      this.off_streak = 0;
      this.recent.push(scores);
      this.history.push(top1);
      // Counter.most_common(1):回数が同じなら、先に出てきたもの
      const counts = new Map();
      for (const p of this.history.items) counts.set(p, (counts.get(p) || 0) + 1);
      let page = null, wins = 0;
      for (const [p, c] of counts) if (c > wins) { page = p; wins = c; }
      const need = this._near(page) ? config.MIN_WINS : config.WINDOW;
      if (wins >= need && page !== this.confirmed) {
        this._move(page);
        switched = true; reason = "votes";
      } else if (config.RESCUE && this.confirmed != null) {
        switched = this._rescue(best);
        reason = switched ? "rescue" : null;
      }
    }
    return { top1, best, scores, cos_max: cosMax, hits, short, off_span: offSpan,
             switched, confirmed: this.confirmed, spoken, reason };
  }

  _rescue(best) {
    this.miss = best.includes(this.confirmed) ? 0 : this.miss + 1;
    if (this.miss < config.RESCUE_AFTER || this.recent.length < config.RESCUE_WINDOW) return false;
    const rows = this.recent.items.slice(-config.RESCUE_WINDOW);
    const total = rows[0].map((_, i) => rows.reduce((a, r) => a + r[i], 0));
    const bases = [this.anchor, ...(this._inDetour() ? [this.home] : [])];
    const cands = new Set();
    for (const b of bases) for (let p = Math.max(0, b - 1); p < Math.min(total.length, b + config.RESCUE_AHEAD + 1); p++) cands.add(p);
    let page = null;
    for (const p of [...cands].sort((a, b) => a - b)) if (page == null || total[p] > total[page]) page = p;
    if (page === this.confirmed) return false;
    this._move(page);
    this.history.clear();
    return true;
  }

  setPage(page) {
    this.confirmed = this.anchor = page;
    this.off_streak = 0;
    this.history.clear();
    this.miss = 0;
    this.home = null; this.detour_left = 0;
  }
  setOff() { this.confirmed = null; this.history.clear(); }
  reset() { this.history.clear(); this.recent.clear(); this.off_streak = 0; this.miss = 0; }
}
