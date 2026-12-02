// Session の中身を、画面に渡す形(JSON)にする(core/serialize.py と同じ形)
import { iso } from "./util.js";

const pageJson = (p) => (p == null ? null : p + 1);

export function spanJson(sp) {
  return { id: sp.id, time: iso(sp.time), text: sp.text, page: pageJson(sp.page), top1: pageJson(sp.top1), off: sp.off,
           topic: sp.topic || 0, cos: sp.cos, hits: sp.hits, fixes: sp.fixes.map((f) => [...f]),
           spoken: pageJson(sp.spoken), reason: sp.reason, best: sp.best.map(([p, s]) => [p + 1, s]) };
}

export async function groupJson(s, g, finished, withSummary = true) {
  const out = { key: g.key, page: pageJson(g.page), label: g.label || s.label(g.page), topic: g.topic || 0,
                start: iso(g.items[0].time), end: iso(g.items[g.items.length - 1].time), n: g.items.length,
                finished, span_ids: g.items.map((x) => x.id) };
  if (withSummary) {
    out.keywords = s.keywords(g);
    out.summary = await s.summary(g, finished);
    out.ai = finished ? s.aiResult(g) : null;
  }
  return out;
}

export function deckJson(deck) {
  const out = { name: deck.name, pages: deck.length, mode: deck.mode, pdf_pages: deck.pdf_pages };
  if (deck.fileNames.length > 1) out.files = deck.files();
  if (deck.mode === "sections") out.units = deck.units.map((u) => ({ page: u.page + 1, rect: u.rect, title: u.title }));
  return out;
}

const breakJson = (b) => ({ start: iso(b.start), end: iso(b.end) });

export function statusJson(s) {
  const mode = s.paused ? "paused" : (s.confirmed == null && s.spans.length && s.has_deck ? "off" : "live");
  return { mode, page: pageJson(s.confirmed), anchor: pageJson(s.anchor), pages: s.deck.length, deck_mode: s.deck.mode,
           topic: s.topic, chunk_seconds: s.chunk_seconds, ai: !!s.ai, n_spans: s.spans.length,
           finished: s.shutting_down, saved: s.done };
}

export async function stateJson(s, recent = 300) {
  const groups = s.getGroups();
  const out = { status: statusJson(s), deck: deckJson(s.deck),
                spans: (recent ? s.spans.slice(-recent) : []).map(spanJson), breaks: s.breaks.map(breakJson) };
  const n = groups.length;
  out.groups = [];
  for (let i = 0; i < n; i++) out.groups.push(await groupJson(s, groups[i], i < n - 1, i < n - 1 && i >= n - 4));
  return out;
}

export async function eventJson(s, event, d, micHelp = []) {
  const msg = { type: event };
  if (event === "span") {
    msg.span = spanJson(d.span);
    const dec = d.decision;
    msg.decision = { cos_max: Math.round(dec.cos_max * 1000) / 1000, hits: dec.hits, short: dec.short, switched: dec.switched };
  } else if (event === "switched") {
    Object.assign(msg, { page: pageJson(d.page), how: d.how, reason: d.reason || null, ai_pending: d.ai_pending });
    if (d.finished != null) msg.finished = await groupJson(s, d.finished, true);
    msg.recent = s.spans.slice(-6).map(spanJson);
  } else if (event === "ai_done" || event === "ai_failed") {
    const g = d.group;
    Object.assign(msg, { key: g.key, page: pageJson(g.page), label: g.label || s.label(g.page), mode: d.mode });
    if (event === "ai_done") msg.data = d.data; else msg.error = d.error;
  } else if (event === "paused" || event === "resumed") {
    msg.break = breakJson(d.break);
  } else if (event === "speed") {
    msg.seconds = d.seconds;
  } else if (event === "finishing") {
    msg.waiting = d.waiting;
    if (d.finished != null) msg.finished = await groupJson(s, d.finished, true);
  } else if (event === "finished") {
    msg.notes = d.notes;
  } else if (event === "slow") {
    Object.assign(msg, { asr: d.asr, judge: d.judge, chunk: d.chunk });
  } else if (event === "mic_error") {
    Object.assign(msg, { error: d.error, first: d.first, help: micHelp });
  }
  msg.status = statusJson(s);
  return msg;
}
