// 翻訳の待ち行列:一度に1件・新しい発言を先に。たまった古い発言は、手が空いた時に訳す(ノート用)
export class TranslateQueue {
  constructor(run, { onState = null } = {}) {
    this.run = run;               // async (job) => void
    this.onState = onState;       // ({ pending, busy, paused }) => void
    this.pending = [];
    this.busy = false;
    this.paused = false;
    this.times = [];              // 1件ごとの「届いてから訳が出るまで」の秒数
    this.idleWaiters = [];
  }
  push(job) {
    if (this.pending.some((j) => j.id === job.id)) return;
    this.pending.push(job);
    this._state();
    this._next();
  }
  pause(on) { this.paused = on; this._state(); if (!on) this._next(); }
  get size() { return this.pending.length + (this.busy ? 1 : 0); }
  _state() { if (this.onState) { try { this.onState({ pending: this.pending.length, busy: this.busy, paused: this.paused }); } catch (e) { console.warn(e); } } }
  async _next() {
    if (this.busy || this.paused) return;
    if (!this.pending.length) { const ws = this.idleWaiters; this.idleWaiters = []; ws.forEach((f) => f()); return; }
    // 新しい発言を先に(id が大きい=新しい)
    this.pending.sort((a, b) => a.id - b.id);
    const job = this.pending.pop();
    this.busy = true;
    this._state();
    try { await this.run(job); } catch (e) { console.warn("翻訳でエラー", e); }
    this.busy = false;
    this._state();
    this._next();
  }
  // すべて訳し終わるまで待つ(授業の終わりに。待つ時間には上限)
  drain(ms) {
    if (!this.size || this.paused) return Promise.resolve(this.size === 0);
    return Promise.race([
      new Promise((r) => this.idleWaiters.push(() => r(true))),
      new Promise((r) => setTimeout(() => r(false), ms)),
    ]);
  }
}

export const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
export const p90 = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)]; };
