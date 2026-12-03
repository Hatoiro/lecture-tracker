// 1回の授業の状態(core/session.py と同じ。ブラウザでは1つのスレッドなので鍵は不要)
// 変化は subscribe した関数に「イベント」で知らせる(種類は Python 版と同じ)
import { AIWorker } from "./ai.js";
import { config } from "./config.js";
import { PageJudge } from "./judge.js";
import { mdLines } from "./notes.js";
import { extractSummary } from "./summary.js";
import { TopicSegmenter, transcriptKeywords } from "./topics.js";
import { hms, matVec, round } from "./util.js";

const NOTES_EVERY = 15000;          // ノートの自動保存の間隔(ミリ秒)

export class Session {
  constructor(deck, embedder, { startPage = null, chunkSeconds = config.CHUNK_SECONDS, notesName = null,
                                 useAi = false, aiCall = null, now = () => new Date() } = {}) {
    this.deck = deck;
    this.embedder = embedder;
    this.judge = new PageJudge(deck, startPage);
    this.start_page = startPage;
    this.chunk_seconds = chunkSeconds;
    this.notesName = notesName;
    this.now = now;
    this.started_at = now();
    this.spans = [];
    this.topic = 0;
    this.topics = new TopicSegmenter();
    this.breaks = [];
    this.actions = [];
    this.summary_cache = new Map();
    this.kw_cache = new Map();
    this.ai_cache = new Map();
    this._next_id = 1;
    this._reported = new Map();
    this.paused = false;
    this.pause_epoch = 0;
    this.shutting_down = false;
    this._finishing = false;
    this.done = false;
    this._listeners = [];
    this.onNotes = null;               // ノート(.md の文字)ができるたびに呼ぶ関数(自動保存用)
    this.ai = useAi && aiCall ? new AIWorker((j, d) => this._onAiDone(j, d), (j, e) => this._onAiFailed(j, e), aiCall) : null;
  }

  async init() {
    if (this.deck.vecs == null && this.deck.length) this.deck.vecs = await this.embedder.encodeMany(this.deck.texts);
    return this;
  }

  get has_deck() { return this.deck.length > 0; }
  get confirmed() { return this.judge.confirmed; }
  get anchor() { return this.judge.anchor; }

  subscribe(fn) { this._listeners.push(fn); }
  emit(event, data = {}) {
    for (const fn of [...this._listeners]) {
      try { fn(event, data); } catch (e) { console.warn(`表示の処理でエラー(${event})`, e); }
    }
  }
  start() { if (this.ai) this.ai.start(); }

  whisperPrompt() { return this.deck.buildPrompt(this.anchor); }

  getGroups() {
    const groups = [];
    for (const s of this.spans) {
      const g = groups[groups.length - 1];
      if (g && g.page === s.page && g.topic === s.topic) g.items.push(s);
      else groups.push({ page: s.page, topic: s.topic, items: [s] });
    }
    groups.forEach((g, i) => { g.key = g.items[0].id; g.label = this._label(groups, i); });
    return groups;
  }

  _label(groups, i) {
    const g = groups[i];
    if (!this.has_deck) return `話題${i + 1}`;
    let k = 1, j = i - 1;
    while (j >= 0 && groups[j].page === g.page) { k++; j--; }
    const base = this.deck.label(g.page);
    return k === 1 ? base : `${base}(話題${k})`;
  }

  label(page) { return this.has_deck ? this.deck.label(page) : "話題"; }

  _finish(g) {
    if (this._reported.get(g.key) === g.items.length) return null;
    this._reported.set(g.key, g.items.length);
    return Session.snapshot(g);
  }
  static snapshot(g) { return { page: g.page, key: g.key, items: [...g.items], topic: g.topic, label: g.label }; }
  static groupText(g) { return g.items.map((s) => s.text).join(" "); }

  groupTitle(g) {
    return `${g.label || this.label(g.page)}(${hms(g.items[0].time)}〜${hms(g.items[g.items.length - 1].time)})`;
  }

  keywords(g) {
    const hit = this.kw_cache.get(g.key);
    if (hit && hit[0] === g.items.length) return [...hit[1]];
    const text = Session.groupText(g);
    const words = this.has_deck ? this.deck.keywords(g.page, text) : [];
    if (words.length < config.KEYWORDS) {
      const others = this.getGroups().filter((x) => x.key !== g.key).map(Session.groupText);
      for (const w of transcriptKeywords(text, others)) {
        if (words.length >= config.KEYWORDS) break;
        if (!words.some((x) => w.includes(x) || x.includes(w))) words.push(w);
      }
    }
    this.kw_cache.set(g.key, [g.items.length, words]);
    return [...words];
  }

  async summary(g, finished) {
    const entry = this.summary_cache.get(g.key);
    if (finished && entry && entry.n === g.items.length) return entry.data;
    const result = await extractSummary(g.items.map((s) => s.text), g.page, this.deck, this.embedder);
    if (finished) this.summary_cache.set(g.key, { n: g.items.length, data: result });
    return result;
  }

  aiResult(g) {
    const e = this.ai_cache.get(g.key);
    return e && e.n === g.items.length ? e.data : null;
  }

  // ---------------- 発言の処理 ----------------
  async handleTranscript(text, epoch = null) {
    if (!text) return null;
    let fixes = [];
    if (config.AUTO_CORRECT_TERMS && this.has_deck) [text, fixes] = this.deck.fixTerms(text, this.anchor);
    const q = await this.embedder.encode(text);
    const raw = this.has_deck ? matVec(this.deck.vecs, q) : null;
    if (this.shutting_down) return null;
    if (epoch != null && (epoch !== this.pause_epoch || this.paused)) return null;

    const d = this.has_deck ? this.judge.judge(text, raw)
      : { top1: null, best: [], scores: [], cos_max: 0, hits: 0, short: text.length < config.MIN_JUDGE_CHARS,
          off_span: false, switched: false, confirmed: null, spoken: null, reason: null };
    const span = { id: this._next_id++, time: this.now(), text, top1: d.top1, page: d.confirmed, topic: this.topic,
                   off: d.off_span, cos: round(d.cos_max, 3), hits: d.hits, fixes, spoken: d.spoken, reason: d.reason,
                   best: d.best.map((p) => [p, round(d.scores[p], 3)]) };
    this.spans.push(span);

    let finished = null, aiPending = false, how = null;
    if (d.switched) {
      if (d.confirmed == null) {
        for (const s of this.spans.slice(-config.OFF_STREAK)) if (s.off) s.page = null;
      } else if (d.reason !== "spoken") {
        for (const s of this.spans.slice(-config.WINDOW)) if (s.top1 === d.confirmed && !s.off) s.page = d.confirmed;
      }
      this.topic += 1;
      for (const s of this.spans.slice(-(config.WINDOW + 1))) if (s.page === d.confirmed) s.topic = this.topic;
      this.topics.reset([q], span.time);
      how = d.reason === "spoken" ? "spoken" : "auto";
    } else if (config.TOPIC_SPLIT && !d.short) {
      const cut = this.topics.feed(q, text, span.time);
      if (cut) {
        this.topic += 1;
        for (const s of this.spans.slice(-cut)) if (s.page === d.confirmed) s.topic = this.topic;
        how = "topic";
      }
    }
    if (how) {
      const groups = this.getGroups();
      if (groups.length >= 2) {
        finished = this._finish(groups[groups.length - 2]);
        aiPending = finished != null && this.requestAi(finished, "finished");
      }
    }
    this.writeNotes();
    this.emit("span", { span, decision: d });
    if (finished != null) this.emit("switched", { page: d.confirmed, how, reason: d.reason, finished, ai_pending: aiPending });
    return span;
  }

  // ---------------- 手動の操作 ----------------
  _closeCurrent() {
    const groups = this.getGroups();
    const finished = groups.length ? this._finish(groups[groups.length - 1]) : null;
    const aiPending = finished ? this.requestAi(finished, "finished") : false;
    return [finished, aiPending];
  }

  setPage(page) {
    if (!(page >= 0 && page < this.deck.length)) return "invalid";
    if (page === this.confirmed) return "same";
    const [finished, aiPending] = this._closeCurrent();
    this.judge.setPage(page);
    this.topic += 1;
    this.topics.reset([], this.now());
    this.actions.push({ time: this.now(), type: "page", page });
    this.writeNotes();
    this.emit("switched", { page, how: "manual", finished, ai_pending: aiPending });
    return "ok";
  }

  setOff() {
    if (this.confirmed == null) return "same";
    const [finished, aiPending] = this._closeCurrent();
    this.judge.setOff();
    this.topic += 1;
    this.topics.reset([], this.now());
    this.actions.push({ time: this.now(), type: "off" });
    this.writeNotes();
    this.emit("switched", { page: null, how: "manual", finished, ai_pending: aiPending });
    return "ok";
  }

  splitTopic() {
    const groups = this.getGroups();
    if (!groups.length || groups[groups.length - 1].topic !== this.topic) return "same";
    const finished = this._finish(groups[groups.length - 1]);
    const aiPending = finished ? this.requestAi(finished, "finished") : false;
    this.topic += 1;
    this.topics.reset([], this.now());
    this.actions.push({ time: this.now(), type: "split" });
    this.writeNotes();
    this.emit("switched", { page: this.confirmed, how: "split", finished, ai_pending: aiPending });
    return "ok";
  }

  setPause(on) {
    if (on === this.paused) return "same";
    const t = this.now();
    if (on) {
      this.paused = true;
      this.pause_epoch += 1;
      this.breaks.push({ start: t, end: null });
    } else {
      this.paused = false;
      this.breaks[this.breaks.length - 1].end = t;
      this.judge.reset();
    }
    this.writeNotes();
    this.emit(on ? "paused" : "resumed", { break: { ...this.breaks[this.breaks.length - 1] } });
    return "ok";
  }

  setSpeed(seconds) {
    if (!(seconds >= config.CHUNK_MIN && seconds <= config.CHUNK_MAX)) return false;
    this.chunk_seconds = seconds;
    this.actions.push({ time: this.now(), type: "speed", seconds });
    this.emit("speed", { seconds });
    return true;
  }

  // ---------------- AI要約 ----------------
  requestAi(g, mode) {
    const text = Session.groupText(g);
    if (!this.ai || text.length < config.MIN_CHARS_FOR_AI) return false;
    const page = g.page;
    this.ai.submit({ group: Session.snapshot(g), text, slide_text: page != null ? this.deck.texts[page] : null,
                     no_deck: !this.has_deck, key: g.key, n: g.items.length, mode });
    return true;
  }

  requestLiveAi() {
    if (!this.ai) return "unavailable";
    const groups = this.getGroups();
    return groups.length && this.requestAi(groups[groups.length - 1], "live") ? "ok" : "too_short";
  }

  _onAiDone(job, data) {
    if (job.mode === "finished") { this.ai_cache.set(job.key, { n: job.n, data }); this.writeNotes(); }
    this.emit("ai_done", { group: job.group, data, mode: job.mode });
  }
  _onAiFailed(job, error) { this.emit("ai_failed", { group: job.group, error, mode: job.mode }); }

  // ---------------- 終了 ----------------
  async finish(wait = config.FINISH_AI_WAIT, onWait = null) {
    if (this.done || (this.shutting_down && this._finishing)) return false;
    this.shutting_down = true;
    this._finishing = true;
    if (this.breaks.length && this.breaks[this.breaks.length - 1].end == null) this.breaks[this.breaks.length - 1].end = this.now();
    const groups = this.getGroups();
    const last = groups.length ? this._finish(groups[groups.length - 1]) : null;
    const waited = last != null && this.requestAi(last, "finished");
    this.emit("finishing", { waiting: waited, finished: last });
    if (waited) {
      if (onWait) onWait();
      const deadline = Date.now() + wait * 1000;
      while (this.ai.pending() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
    }
    const md = await this.notesText(true);
    if (this.onNotes) this.onNotes(md, true);
    this.done = true;
    this.emit("finished", { notes: this.notesName });
    return waited;
  }

  // ---------------- ノート ----------------
  async notesText(final = false) { return (await mdLines(this, final)).join("\n"); }

  // ノートの自動保存。発言のたびに全文を作り直すと長い授業で重くなるので、
  // 最大でも NOTES_EVERY ミリ秒に1回にまとめる(授業の終わりと、画面を離れる時はすぐ保存する)
  writeNotes(now = false) {
    if (!this.onNotes) return;
    if (this._notesBusy) { this._notesAgain = true; return; }
    const wait = now ? 0 : Math.max(0, (this._notesAt || 0) + NOTES_EVERY - Date.now());
    if (this._notesTimer) {
      if (!now) return;                       // もう予約してある
      clearTimeout(this._notesTimer);
    }
    this._notesTimer = setTimeout(async () => {
      this._notesTimer = null;
      this._notesBusy = true;
      this._notesAgain = false;
      try {
        this._notesAt = Date.now();
        const md = await this.notesText(false);
        if (!this.done && this.onNotes) this.onNotes(md, false);
      } catch (e) { console.warn("ノートの保存でエラー", e); }
      this._notesBusy = false;
      if (this._notesAgain && !this.done) this.writeNotes();   // 作っている間に増えた分は、次の回に
    }, wait);
  }
}
