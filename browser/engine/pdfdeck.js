// PDF をブラウザの中で読む(pdf.js)。文字・行の取り出し、ページの画像、用語の位置
import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { PAGE_NO_RE } from "./slides.js";

const BASE = new URL("../vendor/pdfjs/", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = BASE + "pdf.worker.min.mjs";

export async function openPdf(data) {
  return pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), cMapUrl: BASE + "cmaps/", cMapPacked: true,
                             standardFontDataUrl: BASE + "standard_fonts/", isEvalSupported: false }).promise;
}

// ページの文字を「行」にまとめる:[{text, rect:[x0,y0,x1,y1](割合), size, items}]
async function pageLines(page) {
  const vp = page.getViewport({ scale: 1 });
  const W = vp.width, H = vp.height;
  const tc = await page.getTextContent();
  const lines = [];
  let cur = null;
  for (const it of tc.items) {
    if (typeof it.str !== "string") continue;
    // PDF の文字には、見た目は同じでも別の文字(「⼀」部首の一、全角英数字など)が混ざるので、ふつうの文字にそろえる
    it.str = it.str.normalize("NFKC");
    // 画面の座標(左上が原点)に直す
    const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
    const size = Math.hypot(it.transform[2], it.transform[3]) || Math.hypot(it.transform[0], it.transform[1]) || 10;
    const w = it.width || 0;
    const same = cur && Math.abs(y - cur.base) < size * 0.5 && !cur.eol;
    if (!it.str.trim()) {                        // 空白だけのかたまり
      if (cur) { if (same) cur.text += " "; cur.eol = cur.eol || it.hasEOL; }
      continue;
    }
    if (!same) {
      cur = { text: "", base: y, x0: x, x1: x + w, top: y - size, bottom: y, size: 0, items: [], eol: false };
      lines.push(cur);
    }
    cur.items.push({ str: it.str, x0: x / W, x1: (x + w) / W, y0: (y - size) / H, y1: (y + size * 0.25) / H });
    cur.text += it.str;
    cur.x0 = Math.min(cur.x0, x); cur.x1 = Math.max(cur.x1, x + w);
    cur.top = Math.min(cur.top, y - size); cur.bottom = Math.max(cur.bottom, y + size * 0.25);
    cur.size = Math.max(cur.size, size);
    cur.eol = !!it.hasEOL;
  }
  return {
    width: W, height: H,
    lines: lines.map((l) => ({ text: l.text.trim(), size: l.size, items: l.items,
                               rect: [l.x0 / W, Math.max(0, l.top / H), l.x1 / W, Math.min(1, l.bottom / H)] }))
                .filter((l) => l.text),
  };
}

// PDF を読んで、SlideDeck が使う形にする:{name, pages:[{width,height,text}], lines:[[page,rect,text,size]]}
export const MAX_PAGES = 600;          // 1つの資料のページ数の上限(異常に大きいPDFでブラウザが固まらないように)
const READ_TIMEOUT = 90 * 1000;         // 読み込みの時間の上限

export async function readPdf(name, data) {
  const doc = await openPdf(data);
  if (doc.numPages > MAX_PAGES) {
    await doc.destroy();
    throw new Error(`ページが多すぎます(${MAX_PAGES}ページまで)`);
  }
  const deadline = Date.now() + READ_TIMEOUT;
  const pages = [], lines = [], detail = [];
  for (let i = 1; i <= doc.numPages; i++) {
    if (Date.now() > deadline) {
      await doc.destroy();
      throw new Error("PDFの読み込みに時間がかかりすぎました(壊れているか、複雑すぎる可能性があります)");
    }
    const page = await doc.getPage(i);
    const pl = await pageLines(page);
    pages.push({ width: pl.width, height: pl.height, text: pl.lines.map((l) => l.text).join(" ") });
    detail.push(pl.lines);
    for (const l of pl.lines) if (!PAGE_NO_RE.test(l.text)) lines.push([i - 1, l.rect, l.text, l.size]);
    page.cleanup();
  }
  return { name, pages, lines, detail, doc };
}

// ページの画像・用語の位置(資料ごとに1つ)
// 使い終わった資料の後片付け(画像の URL と pdf.js の中身を捨てる)
export function disposePdf(pdf) {
  try { if (pdf && pdf.doc) pdf.doc.destroy(); } catch (e) { /* 片付けに失敗しても続ける */ }
}

export class PdfView {
  constructor(pdf) {
    this.pdf = pdf;              // readPdf の結果
    this.cache = new Map();      // "page:width" → objectURL
  }

  async image(n, width) {        // n:1始まり
    width = Math.max(80, Math.min(2400, Math.floor(width / 40) * 40));
    const key = `${n}:${width}`;
    if (this.cache.has(key)) {                  // 最近使った画像は、捨てる順番を後ろに回す
      const hit = this.cache.get(key);
      this.cache.delete(key); this.cache.set(key, hit);
      return hit;
    }
    const p = (async () => {
      const page = await this.pdf.doc.getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / vp1.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.9));
      return URL.createObjectURL(blob);
    })();
    this.cache.set(key, p);
    if (this.cache.size > 40) {                 // 古いものから捨てる(画像をためすぎてメモリを使わないように)
      const [k, v] = this.cache.entries().next().value;
      this.cache.delete(k);
      v.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    }
    return p;
  }

  dispose() {
    for (const p of this.cache.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    this.cache.clear();
  }

  // 用語がページのどこにあるか(割合)。1つのかたまりの中にある時だけ、文字の位置から幅を割り出す
  rects(n, term) {
    const out = [];
    for (const line of this.pdf.detail[n - 1] || []) {
      for (const it of line.items) {
        let k = it.str.indexOf(term);
        if (k < 0) continue;
        // 文字の幅の目安:半角(英数字・半角カナ)は全角の半分として、位置を割り出す
        const cw = [...it.str].map((c) => (/[\x20-\x7e\uff61-\uff9f]/.test(c) ? 0.5 : 1));
        const at = [0];
        for (const x of cw) at.push(at[at.length - 1] + x);
        const total = at[at.length - 1] || 1, w = it.x1 - it.x0;
        while (k >= 0) {
          const a = [...it.str.slice(0, k)].length, b = a + [...term].length;
          out.push([it.x0 + (w * at[a]) / total, it.y0, it.x0 + (w * at[b]) / total, it.y1]);
          k = it.str.indexOf(term, k + term.length);
        }
      }
    }
    return out;
  }
}
