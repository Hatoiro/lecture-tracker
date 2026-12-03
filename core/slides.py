"""講義資料(PDF)の文字と、スライドの用語の統計"""

import math
import re
import unicodedata
from collections import Counter

import config

TERM_RE = re.compile(r"その他[一-龥々]+|[一-龥々]{2,}|[ァ-ヶー]{3,}|[A-Za-z]{3,}")


def bigrams(text):
    t = re.sub(r"[\s、。,.!?！？・「」()（）\[\]【】]", "", text)
    return {t[i:i + 2] for i in range(len(t) - 1)}


def char_kind(c):
    if "一" <= c <= "龥" or c == "々":
        return "kanji"
    if "ァ" <= c <= "ヶ" or c == "ー":
        return "kata"
    return "other"


def load_pdf_texts(pdf_path):
    """PDFの各ページ(=スライド)からテキストを取り出してリストにする"""
    import pymupdf as fitz            # 使う時だけ読み込む(テストを軽くするため)
    doc = fitz.open(str(pdf_path))
    result = []
    for page in doc:
        # PDF の文字には、見た目は同じでも別の文字(「⼀」部首の一、全角英数字など)が混ざるので、ふつうの文字にそろえる
        text = unicodedata.normalize("NFKC", page.get_text()).strip().replace("\n", " ")
        result.append(text if text else "(このページには文字がありません)")
    return result


# ---- レジュメ(文字の多い配布資料)を「項目」に分ける ----
# 見出しとみなす行の書き出し:《》【】〇●■◆□・第N章/節・1. 2. ・Ⅰ Ⅱ ・(1) など(①②は項目の中の箇条書きとして扱う)
HEADING_RE = re.compile(
    r"^\s*(?:[《【〇○●■◆□▼▶◎]|第\s*[0-9０-９一二三四五六七八九十]+\s*[章節部講回]"
    r"|[0-9０-９]{1,2}\s*[\.．](?![0-9０-９])|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\s*[\.．、\s]"
    r"|[（(][0-9０-９]{1,2}[）)]\s*\S|[一二三四五六七八九十]\s*[、．\.])")
PAGE_NO_RE = re.compile(r"^\s*[-–—]?\s*[0-9０-９]{1,3}\s*[-–—]?\s*$|^\s*以上\s*$")


def _pdf_lines(doc):
    """PDFの行を [(ページ, [x0,y0,x1,y1](割合), 文字, 文字の大きさ)] で返す(ページ番号の行は除く)"""
    out = []
    for i, page in enumerate(doc):
        w, h = page.rect.width, page.rect.height
        for b in page.get_text("dict")["blocks"]:
            if b.get("type"):
                continue
            for ln in b["lines"]:
                text = unicodedata.normalize("NFKC", "".join(sp["text"] for sp in ln["spans"])).strip()
                if not text or PAGE_NO_RE.match(text):
                    continue
                x0, y0, x1, y1 = ln["bbox"]
                size = max(sp["size"] for sp in ln["spans"])
                out.append((i, [x0 / w, y0 / h, x1 / w, y1 / h], text, size))
    return out


def split_sections(lines, min_chars=None, max_chars=None):
    """行の並びを、見出しごとの「項目」に分ける。戻り値: [{text, page, rect, title}]"""
    min_chars = min_chars or config.SECTION_MIN_CHARS
    max_chars = max_chars or config.SECTION_MAX_CHARS
    if not lines:
        return []
    sizes = sorted(l[3] for l in lines)
    body = sizes[len(sizes) // 2]
    secs, cur = [], None
    for page, rect, text, size in lines:
        big = size >= body * 1.18 and len(text) <= 40          # 本文より大きな字の短い行も見出し
        head = bool(HEADING_RE.match(text)) or big
        if cur is None or head or len(cur["text"]) >= max_chars:
            cur = {"lines": [], "text": "", "title": text if head else None}
            secs.append(cur)
        cur["lines"].append((page, rect, text))
        cur["text"] += text
    # 短すぎる項目(見出しだけ、など)は、次の項目の頭にくっつける(題名は次の項目のものを使う)
    # 最後の項目は、短くてもそのまま残す(「〇その他の話題」など、話はそこで長く続くことがある)
    merged, carry = [], None
    for k, sec in enumerate(secs):
        if carry:
            sec = {"lines": carry["lines"] + sec["lines"], "text": carry["text"] + sec["text"],
                   "title": sec["title"] or carry["title"]}
            carry = None
        if len(sec["text"]) < min_chars and k < len(secs) - 1:
            carry = sec
            continue
        if len(sec["text"]) < 8 and merged:
            merged[-1]["lines"] += sec["lines"]
            merged[-1]["text"] += sec["text"]
            continue
        merged.append(sec)
    units = []
    for sec in merged:
        pages = [l[0] for l in sec["lines"]]
        page = max(set(pages), key=lambda p: (sum(len(l[2]) for l in sec["lines"] if l[0] == p), -p))
        rs = [l[1] for l in sec["lines"] if l[0] == page]
        rect = [min(r[0] for r in rs), min(r[1] for r in rs), max(r[2] for r in rs), max(r[3] for r in rs)]
        title = re.sub(r"^[《【〇○●■◆□▼▶◎\s]+|[》】]$", "", sec["title"] or sec["lines"][0][2]).strip()
        units.append({"text": " ".join(l[2] for l in sec["lines"]), "page": page, "rect": rect,
                      "title": title[:28] + ("…" if len(title) > 28 else "")})
    return units


def guess_mode(doc):
    """「スライド」か「レジュメ」かを見分ける:縦長のページに文字がぎっしり → レジュメ"""
    n = len(doc)
    if n == 0:
        return "slides"
    portrait = sum(p.rect.height > p.rect.width * 1.1 for p in doc) / n
    chars = sum(len(p.get_text().strip()) for p in doc) / n
    return "sections" if portrait >= 0.5 and chars >= config.RESUME_MIN_CHARS else "slides"


class SlideDeck:
    """スライドの文字・ベクトル・用語の珍しさをまとめて持つ

    「ページ」と呼んでいるものは、正確には判定の単位(ユニット):
      mode="slides"  :PDFの1ページ = 1ユニット(これまでどおり)
      mode="sections":レジュメの見出しごとの項目 = 1ユニット(1枚に文字がぎっしりの配布資料用)
      mode="none"    :資料なし(ユニット0個。話題の区切りだけで整理する)
    """

    def __init__(self, texts, path=None, mode="slides", units=None, pdf_pages=None, paths=None):
        self.path = path
        # 複数のPDFを1つにまとめた時は、そのPDFの一覧(ユニットの "src" がこの番号)
        self.paths = list(paths) if paths else ([path] if path else [])
        self.mode = mode
        self.texts = list(texts)
        # ユニットごとの {page(PDFのページ, 0始まり), rect(ページ上の範囲の割合 or None), title}
        self.units = units or [{"page": i, "rect": None, "title": "", "src": 0} for i in range(len(self.texts))]
        self.pdf_pages = pdf_pages if pdf_pages is not None else len(self.texts)
        # ページの少ない資料(数枚のスライド・レジュメ)では「スライド外」の判定をしない
        # (話の大半がスライドの文字と重ならないため、ほぼ全部がスライド外になってしまう)
        self.sparse = mode == "sections" or len(self.texts) <= config.SPARSE_PAGES
        self.vecs = None             # スライドのベクトル(Session が用意する)
        n = len(self.texts)
        self.bigrams = [bigrams(s) for s in self.texts]
        df = Counter(b for bs in self.bigrams for b in bs)
        self.bigram_idf = {b: math.log((n + 1) / (c + 0.5)) for b, c in df.items()}
        self.terms = [sorted(set(TERM_RE.findall(s))) for s in self.texts]
        all_terms = {t for ts in self.terms for t in ts}
        self.term_idf = {t: math.log((n + 1) / (sum(t in s for s in self.texts) + 0.5))
                         for t in all_terms}

    @classmethod
    def from_pdf(cls, pdf_path, mode="auto"):
        """mode:"auto"(見分ける)/"slides"/"sections" """
        import pymupdf as fitz
        with fitz.open(str(pdf_path)) as doc:
            if mode == "auto":
                mode = guess_mode(doc)
            n_pages = len(doc)
            if mode == "sections":
                units = split_sections(_pdf_lines(doc))
                if len(units) >= 2:
                    return cls([u["text"] for u in units], path=pdf_path, mode="sections",
                               units=[{k: u[k] for k in ("page", "rect", "title")} for u in units],
                               pdf_pages=n_pages)
        return cls(load_pdf_texts(pdf_path), path=pdf_path, mode="slides")   # 項目に分けられなければページ単位

    @classmethod
    def from_pdfs(cls, pdf_paths, mode="auto"):
        """複数のPDFを1つの資料にまとめる(2コマ続けて、スライドとレジュメを両方使う先生など)。
        ユニット(判定の単位)は、PDFを渡した順に並べて通し番号にする。
        どれかがレジュメなら、画面での呼び方は「項目」にそろえる(スライドのページも1項目として扱う)"""
        paths = [str(p) for p in pdf_paths]
        if not paths:
            return cls.empty()
        parts = [cls.from_pdf(p, mode) for p in paths]
        if len(parts) == 1:
            d = parts[0]
            d.paths = paths
            return d
        texts, units = [], []
        for k, d in enumerate(parts):
            texts += d.texts
            units += [dict(u, src=k) for u in d.units]
        kind = "slides" if all(d.mode == "slides" for d in parts) else "sections"
        return cls(texts, path=paths[0], mode=kind, units=units,
                   pdf_pages=sum(d.pdf_pages for d in parts), paths=paths)

    @property
    def name(self):
        """画面・ノートに出す資料の名前(複数なら「A.pdf + B.pdf」)"""
        from pathlib import Path
        return " + ".join(Path(p).name for p in self.paths) if self.paths else ""

    def files(self):
        """複数PDFの時の、PDFごとの範囲 [{name, start, end}](start・end は通し番号の1始まり)"""
        from pathlib import Path
        out = []
        for k, p in enumerate(self.paths):
            idx = [i for i, u in enumerate(self.units) if u.get("src", 0) == k]
            if idx:
                out.append({"name": Path(p).name, "start": idx[0] + 1, "end": idx[-1] + 1})
        return out

    @classmethod
    def empty(cls):
        """資料なし"""
        return cls([], mode="none", pdf_pages=0)

    def label(self, unit):
        """画面・ノートに出す名前(unit は0始まり。None = スライド外)"""
        if unit is None:
            return "スライド外"
        return f"項目{unit + 1}" if self.mode == "sections" else f"p.{unit + 1}"

    def pdf_page_of(self, unit):
        """ユニットが載っているPDFのページ(0始まり)"""
        return self.units[unit]["page"]

    def unit_of_page(self, page, near=None):
        """PDFのページ(0始まり)の、最初のユニット。先生が「Nページ目」と言った時の行き先。
        複数のPDFをまとめた時は、いま(near)のユニットがあるPDFの中で探す(near なしなら最初のPDF)"""
        if page is None or page < 0:
            return None
        src = 0
        if near is not None and 0 <= near < len(self.units):
            src = self.units[near].get("src", 0)
        cand = [i for i, u in enumerate(self.units) if u.get("src", 0) == src and u["page"] >= page]
        if cand:
            return cand[0]
        if self.mode == "slides":
            return None
        same = [i for i, u in enumerate(self.units) if u.get("src", 0) == src]
        return same[-1] if same else None

    def __len__(self):
        return len(self.texts)

    # ---- 文とスライドの重なり ----
    def overlap(self, sentence, page):
        """文の言葉のうち、(珍しい言葉ほど重く数えて)そのスライドにも出てくる割合 0〜1"""
        bs = bigrams(sentence)
        if not bs:
            return 0.0
        total = sum(self.bigram_idf.get(b, 1.0) for b in bs)
        hit = sum(self.bigram_idf.get(b, 1.0) for b in bs if b in self.bigrams[page])
        return hit / (total + 1e-9)

    def keywords(self, page, spoken):
        """そのページのスライドの専門用語のうち、実際に話に出てきたものを返す"""
        if page is None or not self.terms:
            return []
        # 2文字の語(「値上」「億円」など)は意味が薄いので除き、3文字以上の用語だけ使う
        found = [t for t in self.terms[page] if len(t) >= 3 and t in spoken]
        found.sort(key=lambda t: self.term_idf[t] * (1 + 0.1 * len(t)), reverse=True)
        picked = []
        for t in found:                       # 長い用語に含まれる短い用語は省く
            if not any(t in p for p in picked):
                picked.append(t)
        return picked[:config.KEYWORDS]

    def term_hits(self, text, base, top_page):
        """発言の中に、(今のページ周辺+類似度1位のページの)スライドの用語が何種類出てきたか"""
        if not self.terms:
            return 0
        pages = {top_page}
        if base is not None:
            pages |= set(range(max(0, base - 1), min(len(self.terms), base + config.AHEAD_PAGES + 1)))
        return len({t for p in pages for t in self.terms[p]
                    if len(t) >= 3 and self.term_idf[t] >= config.TERM_MIN_IDF and t in text})

    # ---- 文字起こしの精度向上 ----
    def nearby_terms(self, page, minlen=1):
        """今のページとその少し先までの専門用語(そのスライド群に特有のものが先)"""
        if not self.terms:
            return []
        base = 0 if page is None else page
        pages = range(max(0, base - 1), min(len(self.terms), base + config.AHEAD_PAGES + 1))
        terms = {t for p in pages for t in self.terms[p] if len(t) >= minlen}
        return sorted(terms, key=lambda t: self.term_idf[t], reverse=True)

    def build_prompt(self, page):
        """Whisperに渡す「こういう言葉が出てきます」という手がかり"""
        out, total = [], 0
        for t in self.nearby_terms(page, minlen=3):
            if re.fullmatch(r"[A-Za-z0-9]+", t):        # 数式の切れ端(maxc・loge など)は手がかりにならない
                continue
            if total + len(t) + 1 > config.PROMPT_CHARS:
                break
            out.append(t)
            total += len(t) + 1
        return ("大学の講義。専門用語:" + "、".join(out)) if out else None

    def fix_terms(self, text, page):
        """スライドの用語(4文字以上)と「1文字だけ」違う箇所を、その用語に直す
        (例:取得減価→取得原価)。戻り値は (直した文章, [(元, 直した後), ...])"""
        fixes = []
        for term in (self.nearby_terms(page, minlen=4) if page is not None and self.terms else []):
            n, i = len(term), 0
            while i + n <= len(text):
                w = text[i:i + n]
                if w != term and w not in self.term_idf:   # 別のスライド用語そのものは直さない
                    diff = [k for k in range(n) if w[k] != term[k]]
                    if (len(diff) == 1 and char_kind(w[diff[0]]) != "other"
                            and char_kind(w[diff[0]]) == char_kind(term[diff[0]])):
                        text = text[:i] + term + text[i + n:]
                        fixes.append((w, term))
                        i += n
                        continue
                i += 1
        for wrong, right in self._homophones():          # 同じ読みの聞き間違い(例:障害→生涯)
            if wrong in text:
                text = text.replace(wrong, right)
                fixes.append((wrong, right))
        return text, fixes

    def _homophones(self):
        """config.HOMOPHONES のうち、正しい方だけが資料に出てくる組(間違った方が資料にあれば直さない)"""
        if getattr(self, "_homo", None) is None:
            whole = "".join(self.texts)
            self._homo = [(w, r) for w, r in config.HOMOPHONES if r in whole and w not in whole]
        return self._homo
