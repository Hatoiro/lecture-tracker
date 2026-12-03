// 講義資料(PDF)の文字と、スライドの用語の統計(core/slides.py と同じ)
// PDF の読み込み自体は pdfdeck.js(pdf.js)が行い、ここにはページの文字・行を渡す
import { config } from "./config.js";
import { findall, sortedSet } from "./util.js";

export const TERM_RE = /その他[一-龥々]+|[一-龥々]{2,}|[ァ-ヶー]{3,}|[A-Za-z]{3,}/gu;

export function bigrams(text) {
  const t = text.replace(/[\s、。,.!?！？・「」()（）\[\]【】]/gu, "");
  const chars = [...t];
  const out = new Set();
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1]);
  return out;
}

export function charKind(c) {
  if ((c >= "一" && c <= "龥") || c === "々") return "kanji";
  if ((c >= "ァ" && c <= "ヶ") || c === "ー") return "kata";
  return "other";
}

// ---- レジュメを「項目」に分ける ----
const HEADING_RE = new RegExp(
  "^\\s*(?:[《【〇○●■◆□▼▶◎]|第\\s*[0-9０-９一二三四五六七八九十]+\\s*[章節部講回]" +
  "|[0-9０-９]{1,2}\\s*[\\.．](?![0-9０-９])|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\\s*[\\.．、\\s]" +
  "|[（(][0-9０-９]{1,2}[）)]\\s*\\S|[一二三四五六七八九十]\\s*[、．\\.])", "u");
export const PAGE_NO_RE = /^\s*[-–—]?\s*[0-9０-９]{1,3}\s*[-–—]?\s*$|^\s*以上\s*$/u;

// lines: [[page, [x0,y0,x1,y1], text, size], ...]
export function splitSections(lines, minChars = config.SECTION_MIN_CHARS, maxChars = config.SECTION_MAX_CHARS) {
  if (!lines.length) return [];
  const sizes = lines.map((l) => l[3]).sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)];
  const secs = [];
  let cur = null;
  for (const [page, rect, text, size] of lines) {
    const big = size >= body * 1.18 && [...text].length <= 40;
    const head = HEADING_RE.test(text) || big;
    if (cur == null || head || [...cur.text].length >= maxChars) {
      cur = { lines: [], text: "", title: head ? text : null };
      secs.push(cur);
    }
    cur.lines.push([page, rect, text]);
    cur.text += text;
  }
  const merged = [];
  let carry = null;
  secs.forEach((sec0, k) => {
    let sec = sec0;
    if (carry) {
      sec = { lines: [...carry.lines, ...sec.lines], text: carry.text + sec.text, title: sec.title || carry.title };
      carry = null;
    }
    if ([...sec.text].length < minChars && k < secs.length - 1) { carry = sec; return; }
    if ([...sec.text].length < 8 && merged.length) {
      merged[merged.length - 1].lines.push(...sec.lines);
      merged[merged.length - 1].text += sec.text;
      return;
    }
    merged.push(sec);
  });
  return merged.map((sec) => {
    const pages = [...new Set(sec.lines.map((l) => l[0]))];
    const weight = (p) => sec.lines.filter((l) => l[0] === p).reduce((a, l) => a + [...l[2]].length, 0);
    let page = pages[0];
    for (const p of pages) {          // 文字の多いページ(同じなら前のページ)
      if (weight(p) > weight(page) || (weight(p) === weight(page) && p < page)) page = p;
    }
    const rs = sec.lines.filter((l) => l[0] === page).map((l) => l[1]);
    const rect = [Math.min(...rs.map((r) => r[0])), Math.min(...rs.map((r) => r[1])),
                  Math.max(...rs.map((r) => r[2])), Math.max(...rs.map((r) => r[3]))];
    const title = (sec.title || sec.lines[0][2]).replace(/^[《【〇○●■◆□▼▶◎\s]+|[》】]$/gu, "").trim();
    const t = [...title];
    return { text: sec.lines.map((l) => l[2]).join(" "), page, rect,
             title: t.slice(0, 28).join("") + (t.length > 28 ? "…" : "") };
  });
}

// pages: [{width, height, text}]
export function guessMode(pages) {
  const n = pages.length;
  if (!n) return "slides";
  const portrait = pages.filter((p) => p.height > p.width * 1.1).length / n;
  const chars = pages.reduce((a, p) => a + [...p.text.trim()].length, 0) / n;
  return portrait >= 0.5 && chars >= config.RESUME_MIN_CHARS ? "sections" : "slides";
}

export class SlideDeck {
  constructor(texts, { name = "", mode = "slides", units = null, pdfPages = null, files = null } = {}) {
    this.mode = mode;
    this.texts = [...texts];
    this.units = units || this.texts.map((_, i) => ({ page: i, rect: null, title: "", src: 0 }));
    this.pdf_pages = pdfPages != null ? pdfPages : this.texts.length;
    this.fileNames = files || (name ? [name] : []);
    this.sparse = mode === "sections" || this.texts.length <= config.SPARSE_PAGES;
    this.vecs = null;
    const n = this.texts.length;
    this.bigrams = this.texts.map(bigrams);
    const df = new Map();
    for (const bs of this.bigrams) for (const b of bs) df.set(b, (df.get(b) || 0) + 1);
    this.bigram_idf = new Map([...df].map(([b, c]) => [b, Math.log((n + 1) / (c + 0.5))]));
    this.terms = this.texts.map((s) => sortedSet(findall(TERM_RE, s)));
    const all = new Set(this.terms.flat());
    this.term_idf = new Map();
    for (const t of all) this.term_idf.set(t, Math.log((n + 1) / (this.texts.filter((s) => s.includes(t)).length + 0.5)));
  }

  // 1つのPDF(pdfdeck.js が読んだもの)から作る。pdf: {name, pages:[{width,height,text}], lines}
  static fromPdf(pdf, mode = "auto") {
    if (mode === "auto") mode = guessMode(pdf.pages);
    if (mode === "sections") {
      const units = splitSections(pdf.lines);
      if (units.length >= 2) {
        return new SlideDeck(units.map((u) => u.text), {
          name: pdf.name, mode: "sections", pdfPages: pdf.pages.length,
          units: units.map((u) => ({ page: u.page, rect: u.rect, title: u.title, src: 0 })),
        });
      }
    }
    const texts = pdf.pages.map((p) => p.text.trim() || "(このページには文字がありません)");
    return new SlideDeck(texts, { name: pdf.name, mode: "slides" });
  }

  // 複数のPDFを、渡した順に1つにまとめる
  static fromPdfs(pdfs, mode = "auto") {
    if (!pdfs.length) return SlideDeck.empty();
    const parts = pdfs.map((p) => SlideDeck.fromPdf(p, mode));
    if (parts.length === 1) return parts[0];
    const texts = [], units = [];
    parts.forEach((d, k) => {
      texts.push(...d.texts);
      units.push(...d.units.map((u) => ({ ...u, src: k })));
    });
    const kind = parts.every((d) => d.mode === "slides") ? "slides" : "sections";
    return new SlideDeck(texts, { mode: kind, units, pdfPages: parts.reduce((a, d) => a + d.pdf_pages, 0),
                                  files: pdfs.map((p) => p.name) });
  }

  static empty() { return new SlideDeck([], { mode: "none", pdfPages: 0 }); }

  get name() { return this.fileNames.join(" + "); }
  get length() { return this.texts.length; }

  files() {
    return this.fileNames.map((name, k) => {
      const idx = this.units.map((u, i) => (u.src === k ? i : -1)).filter((i) => i >= 0);
      return idx.length ? { name, start: idx[0] + 1, end: idx[idx.length - 1] + 1 } : null;
    }).filter(Boolean);
  }

  label(unit) {
    if (unit == null) return "スライド外";
    return this.mode === "sections" ? `項目${unit + 1}` : `p.${unit + 1}`;
  }

  unitOfPage(page, near = null) {
    if (page == null || page < 0) return null;
    let src = 0;
    if (near != null && near >= 0 && near < this.units.length) src = this.units[near].src || 0;
    const cand = this.units.map((u, i) => ((u.src || 0) === src && u.page >= page ? i : -1)).filter((i) => i >= 0);
    if (cand.length) return cand[0];
    if (this.mode === "slides") return null;
    const same = this.units.map((u, i) => ((u.src || 0) === src ? i : -1)).filter((i) => i >= 0);
    return same.length ? same[same.length - 1] : null;
  }

  overlap(sentence, page) {
    const bs = bigrams(sentence);
    if (!bs.size) return 0;
    let total = 0, hit = 0;
    for (const b of bs) {
      const w = this.bigram_idf.has(b) ? this.bigram_idf.get(b) : 1.0;
      total += w;
      if (this.bigrams[page].has(b)) hit += w;
    }
    return hit / (total + 1e-9);
  }

  keywords(page, spoken) {
    if (page == null || !this.terms.length) return [];
    const found = this.terms[page].filter((t) => [...t].length >= 3 && spoken.includes(t));
    const key = (t) => this.term_idf.get(t) * (1 + 0.1 * [...t].length);
    found.sort((a, b) => key(b) - key(a));       // 安定な並べ替え(Python の sort(reverse=True) と同じ)
    const picked = [];
    for (const t of found) if (!picked.some((p) => p.includes(t))) picked.push(t);
    return picked.slice(0, config.KEYWORDS);
  }

  termHits(text, base, topPage) {
    if (!this.terms.length) return 0;
    const pages = new Set([topPage]);
    if (base != null) {
      for (let p = Math.max(0, base - 1); p < Math.min(this.terms.length, base + config.AHEAD_PAGES + 1); p++) pages.add(p);
    }
    const found = new Set();
    for (const p of pages) {
      for (const t of this.terms[p]) {
        if ([...t].length >= 3 && this.term_idf.get(t) >= config.TERM_MIN_IDF && text.includes(t)) found.add(t);
      }
    }
    return found.size;
  }

  nearbyTerms(page, minlen = 1) {
    if (!this.terms.length) return [];
    const base = page == null ? 0 : page;
    const set = new Set();
    for (let p = Math.max(0, base - 1); p < Math.min(this.terms.length, base + config.AHEAD_PAGES + 1); p++) {
      for (const t of this.terms[p]) if ([...t].length >= minlen) set.add(t);
    }
    // Python: sorted(set, key=idf, reverse=True)。同点の順は集合の並びに依存するので、ここでは文字の順で固定する
    return [...set].sort((a, b) => this.term_idf.get(b) - this.term_idf.get(a) || (a < b ? -1 : a > b ? 1 : 0));
  }

  buildPrompt(page) {
    const out = [];
    let total = 0;
    for (const t of this.nearbyTerms(page, 3)) {
      if (/^[A-Za-z0-9]+$/.test(t)) continue;     // 数式の切れ端(maxc・loge など)は手がかりにならない
      if (total + t.length + 1 > config.PROMPT_CHARS) break;
      out.push(t);
      total += t.length + 1;
    }
    return out.length ? "大学の講義。専門用語:" + out.join("、") : null;
  }

  // スライドの用語(4文字以上)と1文字だけ違う箇所を、その用語に直す
  fixTerms(text, page) {
    const fixes = [];
    let chars = [...text];
    for (const term of (page != null && this.terms.length ? this.nearbyTerms(page, 4) : [])) {
      const tc = [...term], n = tc.length;
      let i = 0;
      while (i + n <= chars.length) {
        const w = chars.slice(i, i + n);
        const ws = w.join("");
        if (ws !== term && !this.term_idf.has(ws)) {
          const diff = [];
          for (let k = 0; k < n; k++) if (w[k] !== tc[k]) diff.push(k);
          if (diff.length === 1 && charKind(w[diff[0]]) !== "other" && charKind(w[diff[0]]) === charKind(tc[diff[0]])) {
            chars = [...chars.slice(0, i), ...tc, ...chars.slice(i + n)];
            fixes.push([ws, term]);
            i += n;
            continue;
          }
        }
        i += 1;
      }
    }
    let out = chars.join("");
    for (const [wrong, right] of this._homophones()) {   // 同じ読みの聞き間違い(例:障害→生涯)
      if (out.includes(wrong)) { out = out.split(wrong).join(right); fixes.push([wrong, right]); }
    }
    return [out, fixes];
  }

  // config.HOMOPHONES のうち、正しい方だけが資料に出てくる組(間違った方が資料にあれば直さない)
  _homophones() {
    if (this._homo == null) {
      const whole = this.texts.join("");
      this._homo = config.HOMOPHONES.filter(([w, r]) => whole.includes(r) && !whole.includes(w));
    }
    return this._homo;
  }
}
