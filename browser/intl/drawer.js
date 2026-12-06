// 用語集の確認・手直しのパネル(授業の前も、授業中も同じもの)
import { langInfo } from "./config.js";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let dlg = null, current = null, filter = { q: "", check: false };

function ensure() {
  if (dlg) return dlg;
  dlg = el("dialog", "drawer tr-drawer");
  dlg.setAttribute("aria-labelledby", "tr-drawer-title");
  const head = el("div", "tr-drawer-head");
  const title = el("h2", null, "用語集 / Glossary");
  title.id = "tr-drawer-title";
  const close = el("button", "btn btn-small", "閉じる");
  close.type = "button";
  close.onclick = () => dlg.close();
  head.append(title, close);
  const sub = el("p", "muted tr-drawer-sub");
  const tools = el("div", "tr-drawer-tools");
  const q = el("input");
  q.type = "search"; q.placeholder = "検索(日本語・訳)"; q.setAttribute("aria-label", "用語を検索");
  q.oninput = () => { filter.q = q.value.trim(); draw(); };
  const chk = el("label", "check");
  const cb = el("input"); cb.type = "checkbox";
  cb.onchange = () => { filter.check = cb.checked; draw(); };
  chk.append(cb, el("span", null, "要確認だけ"));
  tools.append(q, chk);
  const list = el("div", "tr-gl-list");
  const add = el("form", "tr-gl-add");
  add.setAttribute("aria-label", "用語を追加");
  const aJa = el("input"); aJa.placeholder = "日本語の用語"; aJa.setAttribute("aria-label", "追加する日本語の用語");
  const aEn = el("input"); aEn.className = "tr-add-en"; aEn.placeholder = "訳"; aEn.setAttribute("aria-label", "追加する用語の訳");
  const aBtn = el("button", "btn btn-small", "追加"); aBtn.type = "submit";
  add.append(aJa, aEn, aBtn);
  add.onsubmit = async (e) => {
    e.preventDefault();
    if (!current || !aJa.value.trim() || !aEn.value.trim()) return;
    await current.setUser(aJa.value, aEn.value, "global");
    aJa.value = ""; aEn.value = "";
    draw();
  };
  const note = el("p", "muted tr-drawer-note",
    "直した訳は「自分の用語集」に入り、ほかの授業でも同じ語に使います。この資料だけで使いたい時は「この資料だけ」を選んでください。訳を空にして保存すると、その語の訳は表示しません。");
  dlg.append(head, sub, tools, list, el("h3", null, "用語を追加"), add, note);
  dlg.addEventListener("close", () => { if (dlg._onClose) dlg._onClose(); });
  document.body.append(dlg);
  return dlg;
}

function draw() {
  const g = current;
  const list = dlg.querySelector(".tr-gl-list");
  list.textContent = "";
  const c = g.counts();
  const L = langInfo(g.lang);
  dlg.querySelector("#tr-drawer-title").textContent = `用語集 / Glossary:日本語 → ${L.native}`;
  dlg.querySelector(".tr-add-en").placeholder = `${L.native} の訳`;
  dlg.querySelector(".tr-drawer-sub").textContent =
    `${g.name || "資料なし"}:${c.n} 語` + (c.check ? `(要確認 ${c.check})` : "") + "。訳の欄を直すと、その場で保存されます。";
  const q = filter.q.toLowerCase();
  const items = g.list().filter((x) => (!filter.check || x.needsCheck) && (!q || x.ja.includes(filter.q) || (x.en || "").toLowerCase().includes(q)));
  // 並びは資料のページの順で固定する(直した行が動くと、続けて直しにくいため)。要確認は色で示し、「要確認だけ」で絞れる
  items.sort((a, b) => ((a.firstPage || 9999) - (b.firstPage || 9999)));
  if (!items.length) { list.append(el("p", "muted", "該当する用語はありません")); return; }
  for (const x of items.slice(0, 400)) {
    const row = el("div", "tr-gl-row" + (x.needsCheck ? " needs-check" : "") + (x.hidden ? " hidden-term" : ""));
    const ja = el("div", "tr-gl-ja");
    ja.append(el("span", "tr-gl-term", x.ja));
    ja.append(el("span", "muted tr-gl-where", x.firstPage ? `p.${x.firstPage}` : "自分の用語集"));
    if (x.line) ja.title = x.line;
    const en = el("input", "tr-gl-en");
    en.value = x.en || "";
    en.setAttribute("aria-label", `${x.ja} の訳`);
    en.lang = g.lang;
    en.disabled = x.hidden;
    const scope = el("select", "tr-gl-scope");
    scope.setAttribute("aria-label", `${x.ja} の訳を使う範囲`);
    scope.append(new Option("ほかの授業でも", "global"), new Option("この資料だけ", "deck"));
    scope.value = x.source === "deck" ? "deck" : "global";
    scope.disabled = x.hidden || !g.deckId;
    const save = async () => {
      if (en.value.trim() === (x.en || "") && (x.source === "auto" || scope.value === (x.source === "deck" ? "deck" : "global"))) return;
      await g.setUser(x.ja, en.value, scope.value);
      draw();
    };
    en.onchange = save;
    en.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); en.blur(); } };
    scope.onchange = () => { if (x.source !== "auto" || en.value.trim() !== (x.en || "")) save(); else g.setUser(x.ja, en.value, scope.value).then(draw); };
    const tag = el("span", "tr-gl-src muted", x.hidden ? "使わない" : x.source === "auto" ? (x.needsCheck ? "要確認" : "自動") : "手直し");
    const acts = el("div", "tr-gl-acts");
    if (x.source === "user" || x.source === "deck") {
      const back = el("button", "btn btn-small", "自動の訳に戻す"); back.type = "button";
      back.onclick = async () => { await g.resetUser(x.ja); draw(); };
      acts.append(back);
    }
    if (!x.extra) {
      const hide = el("button", "btn btn-small", x.hidden ? "使う" : "使わない"); hide.type = "button";
      hide.title = "この資料では、この語を用語集に入れない";
      hide.onclick = async () => { await g.hide(x.ja, !x.hidden); draw(); };
      acts.append(hide);
    }
    row.append(ja, en, scope, tag, acts);
    list.append(row);
  }
}

export function openGlossary(glossary, onClose = null) {
  current = glossary;
  ensure();
  dlg._onClose = onClose;
  draw();
  if (!dlg.open) dlg.showModal();
}
export const glossaryOpen = () => !!(dlg && dlg.open);
