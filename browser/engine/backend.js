// ブラウザ版の「サーバー役」:Python 版の web/server.py・web/launcher.py の代わりに、ブラウザの中で動く
// 画面(app.js)は Python 版と同じものを使い、/api/… への問い合わせと通知(WebSocket)を、ここで受ける
import { geminiCaller } from "./ai.js";
import { config } from "./config.js";
import { Mic, MockMic, askPermission, listMics } from "./mic.js";
import { ASR_MODELS, Models, MockModels, hasWebGPU, demoVec, isCached, pruneOldModels } from "./models.js";
import { PdfView, disposePdf, readPdf } from "./pdfdeck.js";
import { summaryText } from "./notes.js";
import { eventJson, groupJson, stateJson, statusJson } from "./serialize.js";
import { Session } from "./session.js";
import { SlideDeck, guessMode } from "./slides.js";
import * as db from "./store.js";
import { cleanTranscript } from "./text.js";

// 試験用:?mock=1 でモデルとマイクを模擬に、?mock=models でモデルだけ模擬に(マイクは本物)
// (試験用なので、手元のサーバー(localhost)で開いた時だけ使える。公開しているページでは無視する)
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const MOCK_PARAM = LOCAL ? new URLSearchParams(location.search).get("mock") : null;
const MOCK_MODELS = MOCK_PARAM != null;
const MOCK = MOCK_MODELS && MOCK_PARAM !== "models";
const KEY_ITEM = "lt-gemini-key";
const MAX_FILES = 6;
export const KEEP_NOTES = 3;           // ノートは新しいものから3つだけ残す

// 古いノートを捨てる(授業中のノートは消さない)
export async function pruneNotes(keepId = null) {
  const items = (await db.all("notes").catch(() => [])).sort((a, b) => b.updated - a.updated);
  for (const n of items.slice(KEEP_NOTES)) if (n.id !== keepId) await db.del("notes", n.id).catch(() => {});
}

// ブラウザの空きが少なくなった時に、資料やノートを勝手に消されないようにお願いする(Chrome は使っているサイトなら黙って認める)
export async function askPersist() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { /* 使えなくても動く */ }
}
const MAX_UPLOAD = 200 * 1024 * 1024;
const MAX_STORED_PDFS = 50;            // このブラウザにためておける資料の数
const MIC_HELP = [
  "ブラウザのアドレス欄の左(鍵やマイクの印)を押して、このページのマイクを「許可」にする",
  "パソコンの設定で、ブラウザ(Chrome・Edge など)にマイクの使用を許可する(Mac:システム設定 → プライバシーとセキュリティ → マイク)",
  "ZoomやTeamsなど、マイクを使っている他のアプリを閉じる",
  "画面右上の「設定」の「マイク」で、別のマイクを選んでみる",
];
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* 保存できなくても動く */ } },
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const p2 = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;

export function downloadText(name, text, type = "text/markdown") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

class Backend {
  constructor() {
    this.state = "need";            // need(モデル未準備)→ loading → ready → starting → started / error
    this.message = "文字起こしのモデルを選んで「準備する」を押してください";
    this.error = null;
    this.progress = null;
    this.models = null;
    this.mic = MOCK ? new MockMic() : new Mic();
    this.micDevices = [];
    this.micId = ls.get("lt-mic-id");      // 選んだマイク(番号ではなく、ブラウザが付ける ID で覚える)
    this.micLabeled = false;
    this.session = null;
    this.info = {};
    this.views = [];
    this.parsed = new Map();         // PDF の id → readPdf の結果
    this.sockets = new Set();
    this.queue = Promise.resolve();  // 通知は順番どおりに送る
    this.listeners = [];             // 状態の変化を知らせる(はじめる画面の表示用)
    this.finishedHooks = [];         // 授業が終わって、まとめができた時に呼ぶ関数 (text, 名前)
    this.webgpu = null;
  }

  // ---------------- モデル ----------------
  async env() {
    if (this.webgpu == null) this.webgpu = MOCK_MODELS ? false : await hasWebGPU();
    return { webgpu: this.webgpu };
  }

  defaultModel() {
    const saved = ls.get("lt-model");
    if (saved && ASR_MODELS[saved] && (!ASR_MODELS[saved].needGpu || this.webgpu)) return saved;
    return this.webgpu ? "high" : "std";
  }

  async autoload() {                 // 前回ダウンロードしたモデルが残っていれば、開いた時にすぐ準備する
    await this.env();
    if (!MOCK_MODELS) await pruneOldModels();   // 古い版のモデルが残っていれば消す
    const key = this.defaultModel();
    if (!(MOCK_MODELS || await isCached(ASR_MODELS[key].id, ASR_MODELS[key].rev))) return;
    if (!(await this._lock(false))) return;      // 別のタブで使っている時は、自動では読み込まない
    this.loadModels(key);
  }

  // モデルは大きい(高精度で約1.6GB)ので、同時に使うのは1つのタブだけにする(タブごとに読み込むとメモリが何倍にもなる)
  // steal=true なら、ほかのタブから使う権利を取り上げる(取り上げられたタブはモデルを片付ける)
  async _lock(steal) {
    if (this.holding) return true;
    if (!navigator.locks) return true;
    return new Promise((resolve) => {
      navigator.locks.request("lt-models", steal ? { steal: true } : { ifAvailable: true }, (lock) => {
        if (!lock) {
          this.state = "error";
          this.busyElsewhere = true;
          this.message = "別のタブ(またはウィンドウ)で講義トラッカーが開いています";
          this.error = "モデルは大きく、タブごとに読み込むとメモリを何倍も使います。ほかのタブを閉じるか、「このタブで使う」を押してください(ほかのタブではモデルを片付けます)";
          this._changed();
          resolve(false);
          return undefined;
        }
        this.holding = true;
        this.busyElsewhere = false;
        resolve(true);
        return new Promise((release) => { this._releaseLock = release; });   // 片付けるまで持ち続ける
      }).catch(() => {                       // ほかのタブに取り上げられた
        this.holding = false;
        if (this.session && !this.session.done) return;   // 授業中なら片付けない(録音を止めない)
        this.unload("ほかのタブで使い始めたので、このタブのモデルを片付けました");
      });
    });
  }

  unload(message) {
    if (this.models) this.models.dispose();
    this.models = null;
    if (this._releaseLock) { this._releaseLock(); this._releaseLock = null; }
    this.holding = false;
    if (!this.session) {
      this.state = "need";
      this.message = message || "文字起こしのモデルを選んで「準備する」を押してください";
      this.error = null;
      this._changed();
    }
  }

  async loadModels(key) {
    if (this.state === "loading" || this.state === "starting" || this.session) return;
    if (!(await this._lock(true))) return;
    const m = ASR_MODELS[key];
    await this.env();
    if (!m) return;
    if (m.needGpu && !this.webgpu) {
      this.error = "このブラウザでは GPU(WebGPU)が使えないため、高精度のモデルは使えません。「標準」か「軽量」を選んでください";
      this.state = "error"; this.message = "モデルを準備できませんでした"; this._changed();
      return;
    }
    ls.set("lt-model", key);
    this.modelKey = key;
    this.progress = null;
    this.state = "loading"; this.error = null;
    this.message = `モデルを準備中…(初回だけダウンロード:${m.size}。2回目からは不要)`;
    this._changed();
    const files = new Map();
    const models = MOCK_MODELS ? new MockModels(window.LT_MOCK_SCRIPT) : (this.models || new Models());
    models.onProgress = (p) => {
      if (p.status === "progress" && p.file) {
        files.set(p.what + "/" + p.file, [p.loaded || 0, p.total || 0]);
        let a = 0, b = 0;
        for (const [x, y] of files.values()) { a += x; b += y; }
        // ファイルは順に見つかるので、全体の大きさは途中で増える。棒は戻さず、文字は「ダウンロード済みの量」で示す
        this.progress = Math.max(this.progress || 0, b ? Math.min(1, a / b) : 0);
        this.message = `モデルをダウンロード中…(${(a / 1e6).toFixed(0)} MB 済み/全体 ${m.size})`;
        this._changed();
      } else if (p.status === "ready") {
        this.message = "モデルを動かす準備をしています…(少し時間がかかります)";
        this._changed();
      }
    };
    try {
      await models.load(key, this.webgpu && !MOCK_MODELS ? "webgpu" : "wasm");
      this.models = models;
      this.state = "ready"; this.message = "準備できました"; this.progress = null;
    } catch (e) {
      this.state = "error"; this.message = "モデルを準備できませんでした"; this.progress = null;
      this.error = String(e.message || e) + "(インターネット接続を確認して、もう一度「準備する」を押してください)";
    }
    this._changed();
  }

  onChange(fn) { this.listeners.push(fn); }
  _changed() { for (const fn of this.listeners) { try { fn(); } catch (e) { console.warn(e); } } }

  // ---------------- 資料(このブラウザの中に保存)----------------
  async listPdfs() {
    const items = await db.all("pdfs").catch(() => []);
    items.sort((a, b) => b.added - a.added);
    return items.map((p) => ({ name: p.name, path: p.id }));
  }

  async parse(id) {
    if (!this.parsed.has(id)) {
      const rec = await db.get("pdfs", id);
      if (!rec) throw new Error("その資料が見つかりません(もう一度追加してください)");
      this.parsed.set(id, readPdf(rec.name, rec.data));
    }
    try { return await this.parsed.get(id); } catch (e) { this.parsed.delete(id); throw new Error("このPDFは読み込めませんでした"); }
  }

  async addPdf(name, file) {
    // 大きさは、読み込む前に確かめる(巨大なファイルを丸ごと読んでブラウザが固まらないように)
    if (!file || typeof file.size !== "number") throw new Error("ファイルを読み込めませんでした");
    if (file.size > MAX_UPLOAD) throw new Error("ファイルが大きすぎます(200MBまで)");
    const count = (await db.all("pdfs").catch(() => [])).length;
    if (count >= MAX_STORED_PDFS) throw new Error(`保存できる資料は ${MAX_STORED_PDFS} 個までです。設定画面の「このブラウザに保存しているもの」から、使わない資料を削除してください`);
    const data = await file.arrayBuffer();
    const head = new TextDecoder().decode(new Uint8Array(data.slice(0, 4)));
    if (head !== "%PDF") throw new Error("PDFファイルではありません");
    const id = `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    disposePdf(await readPdf(name, data));         // 読めるか先に確かめる(確かめた中身はすぐ捨てる)
    try {
      await db.put("pdfs", { id, name, data, added: Date.now() });
    } catch (e) {
      throw new Error("ブラウザの保存領域が足りません。使わない資料やノートを削除してください");
    }
    askPersist();
    return id;
  }

  async removePdf(id) {
    await db.del("pdfs", id);
    const p = this.parsed.get(id);
    this.parsed.delete(id);
    if (p) p.then(disposePdf).catch(() => {});
  }

  // 共用のパソコンなどで使い終わった時:このブラウザから、講義トラッカーのデータを全部消す
  // (資料・ノート・APIキー・設定・ダウンロードしたモデル)
  async wipeAll() {
    if (this.session && !this.session.done) throw new Error("授業中は消せません。授業を終えてから消してください");
    await this.mic.close();
    if (this.models && this.models.dispose) this.models.dispose();
    this.models = null;
    if (this._releaseLock) { this._releaseLock(); this._releaseLock = null; }
    for (const p of this.parsed.values()) p.then(disposePdf).catch(() => {});
    this.parsed.clear();
    await db.deleteAll();
    for (const st of [localStorage, sessionStorage]) {
      try { for (const k of Object.keys(st)) if (k.startsWith("lt-")) st.removeItem(k); } catch (e) { /* 使えない時は飛ばす */ }
    }
    try { await caches.delete("transformers-cache"); } catch (e) { /* 使えない時は飛ばす */ }
  }

  // ---------------- マイク ----------------
  async refreshMics() {
    try {
      const r = await listMics();
      this.micDevices = r.devices;
      this.micLabeled = r.labeled;
    } catch (e) { this.micDevices = []; this.micLabeled = false; }
    return this.micDevices;
  }

  // いま選ばれているマイク:保存した ID → 保存した名前 → 「既定」が指すマイク、の順で探す
  currentMic() {
    const ds = this.micDevices;
    if (!ds.length) return null;
    return ds.find((d) => this.micId && d.id === this.micId)
      || ds.find((d) => d.name === ls.get("lt-mic-name"))
      || ds.find((d) => d.default) || ds[0];
  }

  // マイクの使用を許可してもらう(許可しないと、ブラウザはマイクの名前を教えてくれない)
  async allowMic() {
    if (MOCK) return true;
    try { await askPermission(); } catch (e) { return false; }
    await this.refreshMics();
    return this.micLabeled;
  }

  async mics() {
    if (MOCK) return { enabled: true, devices: [{ index: 0, name: "模擬マイク", default: true }], current: 0 };
    await this.refreshMics();
    const cur = this.currentMic();
    const out = { enabled: true, devices: this.micDevices, current: cur ? cur.index : null, name: cur && cur.name };
    if (!this.micLabeled) out.need_permission = true;
    return out;
  }

  _remember(d) {
    this.micId = d.id;
    ls.set("lt-mic-id", d.id);
    ls.set("lt-mic-name", d.name);
  }

  async selectMic(index) {
    if (MOCK) return [true, "模擬マイク"];
    if (!this.micDevices.length) await this.refreshMics();
    const d = this.micDevices[index];
    if (!d) return [false, "マイクの番号が正しくありません"];
    if (this.session && !this.session.paused) {
      try {
        await this.mic.open(d.id);
      } catch (e) {
        try { this.info.mic = await this.openMic(); } catch (e2) { /* 元のマイクも開けない時は、録音の繰り返しの中で再試行する */ }
        return [false, `このマイクは使えませんでした:${e.message}`];
      }
      this.info.mic = d.name;
    } else if (this.session) {
      this.info.mic = d.name;                    // 一時停止中:再開する時に、このマイクを開く
    }
    if (this.micLabeled) this._remember(d);
    return [true, d.name];
  }

  // マイクを開く(選んだもの。使えなければ「既定」のマイク)。開いた後、一覧と「いまのマイク」をそろえる
  async openMic() {
    if (!this.micLabeled) await this.allowMic();
    const want = this.currentMic();
    try {
      await this.mic.open(want && this.micLabeled ? want.id : undefined);
    } catch (e) {
      if (!want) throw e;
      await this.mic.open(undefined);           // 選んだマイクが外されていた時など
    }
    await this.refreshMics();
    const used = this.micDevices.find((d) => d.id === this.mic.deviceId)
      || this.micDevices.find((d) => d.name === this.mic.name) || this.currentMic();
    if (used && this.micLabeled) this._remember(used);
    return used ? used.name : this.mic.name;
  }

  // ---------------- APIキー(任意・このブラウザにだけ保存)----------------
  // 「このブラウザに保存する」なら localStorage、外したら sessionStorage(このタブを閉じると消える。共用のパソコン向け)
  get key() {
    let k = ls.get(KEY_ITEM) || "";
    if (!k) { try { k = sessionStorage.getItem(KEY_ITEM) || ""; } catch (e) { /* 使えない */ } }
    return k.trim();
  }
  saveKey(key, remember = this.rememberKey !== false) {
    key = (key || "").trim();
    ls.set(KEY_ITEM, null);
    try { sessionStorage.removeItem(KEY_ITEM); } catch (e) { /* 使えない */ }
    if (!key) return;
    if (!/^[A-Za-z0-9_.\-]{20,300}$/.test(key)) throw new Error("キーの形が正しくありません(英数字と - _ . だけの、20文字以上)");
    if (remember) ls.set(KEY_ITEM, key);
    else { try { sessionStorage.setItem(KEY_ITEM, key); } catch (e) { throw new Error("このブラウザでは、キーを一時的に置いておけません"); } }
    ls.set("lt-ai", "1");                 // キーを保存した時は、AI要約をオンにする(画面もオンになる)
  }

  // 「AI要約」のチェック:キーが保存されていれば、前回の選択を引き継ぐ
  // (キーを保存した=AI要約を使うつもり、なので、まだ選んだ記録がなければオン)
  aiDefault() {
    if (!this.key || !config.AI_SUMMARY) return false;
    const last = ls.get("lt-ai");
    return last == null ? true : last === "1";
  }

  status() {
    return {
      engine: this.models && this.models.ready ? this.models.label : null,
      started: !!this.session, state: this.state, message: this.message, error: this.error, progress: this.progress,
      has_key: !!this.key, key_name: "Gemini APIキー",
      defaults: { seconds: config.CHUNK_SECONDS, ai: this.aiDefault(), deck_mode: config.DECK_MODE, save_audio: false },
      limits: { min: config.CHUNK_MIN, max: config.CHUNK_MAX },
    };
  }

  // ---------------- 授業を始める ----------------
  async start(opts) {
    if (this.state !== "ready") return ["busy", "モデルの準備ができていません。先に「準備する」を押してください"];
    const raw = Array.isArray(opts.paths) ? opts.paths.filter(Boolean) : [];
    if (raw.length > MAX_FILES) return ["invalid", `資料は ${MAX_FILES} 個までです`];
    if (new Set(raw).size !== raw.length) return ["invalid", "同じ資料が2回選ばれています"];
    const mode = opts.deck_mode || config.DECK_MODE;
    if (!["auto", "slides", "sections"].includes(mode)) return ["invalid", "資料の種類が正しくありません"];
    const seconds = Number(opts.seconds || config.CHUNK_SECONDS);
    if (!(seconds >= config.CHUNK_MIN && seconds <= config.CHUNK_MAX)) return ["invalid", `区切りは ${config.CHUNK_MIN}〜${config.CHUNK_MAX} 秒で選んでください`];
    let pdfs;
    try { pdfs = await Promise.all(raw.map((id) => this.parse(id))); } catch (e) { return ["invalid", e.message]; }
    let start = null;
    if (pdfs.length === 1 && opts.start !== "" && opts.start != null) {
      start = Number(opts.start);
      if (!Number.isInteger(start) || start < 1 || start > pdfs[0].pages.length) return ["invalid", `開始ページは 1〜${pdfs[0].pages.length} で入力してください`];
      start -= 1;
    }
    // マイクを開く(ブラウザが許可を求めることがある)
    let micName;
    try { micName = await this.openMic(); } catch (e) {
      return ["invalid", `マイクを開けませんでした:${e.message}\n` + MIC_HELP.map((h, i) => `${i + 1}. ${h}`).join("\n")];
    }
    this.state = "starting"; this.message = "授業の準備をしています…"; this._changed();
    if (this.key) ls.set("lt-ai", opts.ai ? "1" : "0");     // 次に開いた時も、同じ選択にする
    this._build(pdfs, mode, start, seconds, !!opts.ai, micName).catch((e) => {
      this.state = "ready"; this.message = `授業を始められませんでした:${e.message}`;
      this.mic.close();
      this._changed();
    });
    return ["ok", null];
  }

  // ---------------- デモ(録音しない)----------------
  // 架空の講義のスライドと書き起こしを流して、動きを見せる。文字起こしのモデルは使わない(ダウンロード不要)
  async startDemo() {
    if (this.session || this.state === "starting") return ["busy", "すでに始まっています"];
    const before = this.state;
    this.state = "starting"; this.message = "デモを準備しています…"; this._changed();
    try {
      const base = new URL("../demo/", import.meta.url);
      const [data, script] = await Promise.all([
        fetch(new URL("sample.pdf", base)).then((r) => r.arrayBuffer()),
        fetch(new URL("script.json", base)).then((r) => r.json()),
      ]);
      const pdf = await readPdf("デモ:需要と供給(架空の講義).pdf", data);
      const real = this.models && this.models.ready ? this.models : null;   // モデルの準備ができていれば、判定には本物を使う
      let i = 0;
      this.realModels = this.models;
      this.models = {
        label: "デモ(用意した書き起こしを流しています)", ready: true, dispose() {},
        encode: (t) => (real ? real.encode(t) : Promise.resolve(demoVec(t))),
        encodeMany: (ts) => (real ? real.encodeMany(ts) : Promise.resolve(ts.map(demoVec))),
        transcribe: async () => {
          const t = script[i++] || "";
          if (i === script.length) setTimeout(() => { if (this.session && !this.session.shutting_down) this.finish(); }, 4000);
          return t;
        },
      };
      this.mic = new MockMic(3000, "デモ(録音していません)");
      this.demo = true;
      await this._build([pdf], "slides", 0, config.CHUNK_SECONDS, false, this.mic.name);
      return ["ok", null];
    } catch (e) {
      this.state = before; this.message = `デモを始められませんでした:${e.message}`;
      this._changed();
      return ["invalid", e.message];
    }
  }

  async _build(pdfs, mode, start, seconds, useAi, micName) {
    const deck = pdfs.length ? SlideDeck.fromPdfs(pdfs, mode) : SlideDeck.empty();
    if (pdfs.length && start != null) start = deck.unitOfPage(start);
    const now = new Date();
    const stem = !pdfs.length ? "資料なし" : pdfs[0].name.replace(/\.pdf$/i, "") + (pdfs.length > 1 ? `_他${pdfs.length - 1}` : "");
    const notesName = `notes_${stem}_${stamp(now)}.md`;
    const aiCall = useAi && this.key && config.AI_SUMMARY ? geminiCaller(this.key) : null;
    const s = await new Session(deck, this.models, { startPage: start, chunkSeconds: seconds, notesName,
                                                     useAi: !!aiCall, aiCall }).init();
    this.views = pdfs.map((p) => new PdfView(p));
    this.info = { mode: "live", notes: null, notes_name: notesName, source: null, can_mic: true, auto_exit: false,
                  mic: micName, engine: this.models.label };
    if (!this.demo) { askPersist(); pruneNotes(); }
    s.onNotes = this.demo ? null : (md, final) => {
      db.put("notes", { id: notesName, name: notesName, md, updated: Date.now(), final: !!final }).catch(() => {});
    };
    s.subscribe((event, data) => this._publish(event, data));
    this.session = s;
    s.start();
    this.state = "started"; this.message = "授業を始めました";
    this._changed();
    this._keepAwake();
    this._listen();
  }

  async _keepAwake() {               // 授業中に画面が消えて録音が止まらないように
    try { this.wake = await navigator.wakeLock.request("screen"); } catch (e) { /* 使えないブラウザもある */ }
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState === "visible" && this.session && !this.session.done) {
        try { this.wake = await navigator.wakeLock.request("screen"); } catch (e) { /* 無視 */ }
      }
    });
  }

  // 録音 → 文字起こし → 判定、を繰り返す(Python 版の core/listener.py)
  async _listen() {
    const s = this.session;
    let failures = 0, slow = 0;
    while (!s.shutting_down) {
      if (s.paused) { this.mic.clear(); await sleep(300); continue; }
      const epoch = s.pause_epoch;
      let audio;
      try {
        audio = await this.mic.take(s.chunk_seconds);
        failures = 0;
      } catch (e) {
        s.emit("mic_error", { error: e.message, first: failures % 12 === 0 });
        failures++;
        await sleep(5000);
        try { this.info.mic = await this.openMic(); } catch (e2) { /* 次の回に再試行 */ }
        continue;
      }
      if (!audio || epoch !== s.pause_epoch || s.paused) continue;
      let sum = 0;
      for (let i = 0; i < audio.length; i++) sum += Math.abs(audio[i]);
      if (sum / audio.length < config.SILENCE_THRESHOLD) { s.emit("silence"); continue; }
      const t0 = performance.now();
      let text;
      try { text = cleanTranscript(await this.models.transcribe(audio, config.USE_PROMPT ? s.whisperPrompt() : null)); } catch (e) {
        console.warn("文字起こしに失敗しました", e);
        continue;
      }
      const t1 = performance.now();
      await s.handleTranscript(text, epoch);
      const tAsr = (t1 - t0) / 1000, tJudge = (performance.now() - t1) / 1000;
      // 録音は止めずに続けているので、遅れは「たまった音」でわかる
      if (tAsr + tJudge > s.chunk_seconds * 0.9 || this.mic.backlog > s.chunk_seconds * 1.5) {
        slow++;
        if (slow === 3 || slow === 30) s.emit("slow", { asr: Math.round(tAsr * 10) / 10, judge: Math.round(tJudge * 10) / 10, chunk: s.chunk_seconds });
      } else slow = 0;
    }
  }

  _publish(event, data) {
    const s = this.session;
    this.queue = this.queue.then(async () => {
      const msg = await eventJson(s, event, data, MIC_HELP);
      if (event === "finished") msg.notes = this.info.notes;
      for (const ws of this.sockets) ws._deliver(msg);
    }).catch((e) => console.warn("通知の作成でエラー", e));
  }

  async finish() {
    const s = this.session;
    if (s.shutting_down) return "same";
    this.mic.close();                            // まずマイクを放す
    this.info.notes = this.demo ? "デモなので保存していません" : "このブラウザの中(設定画面の「これまでのノート」から、書き起こしを含む全文を取り出せます)";
    (async () => {
      s.onNotes = null;
      await s.finish();
      const md = await s.notesText(true);
      if (!this.demo) {                       // デモのノートは残さない
        await db.put("notes", { id: s.notesName, name: s.notesName, md, updated: Date.now(), final: true }).catch(() => {});
        await pruneNotes(s.notesName);
      }
      // 自動でダウンロードはしない。要点だけのまとめを画面に出し、保存の仕方を選んでもらう
      const text = await summaryText(s);
      // 授業が終わったら、すぐにモデルを片付けてメモリを返す(タブを開いたままでも軽くなる)
      if (this.models && this.models.dispose) this.models.dispose();
      if (this.realModels && this.realModels.dispose) this.realModels.dispose();
      if (this._releaseLock) { this._releaseLock(); this._releaseLock = null; }
      this.holding = false;
      for (const fn of this.finishedHooks) { try { fn(text, s.notesName.replace(/^notes_/, "まとめ_").replace(/\.md$/, "")); } catch (e) { console.warn(e); } }
      await this.mic.close();
      try { if (this.wake) await this.wake.release(); } catch (e) { /* 無視 */ }
    })();
    return "ok";
  }

  // ---------------- /api/… への問い合わせ ----------------
  async handle(method, url, body) {
    const u = new URL(url, location.href);
    const p = u.pathname.replace(/^.*?\/api\//, "/api/");
    const q = u.searchParams;
    if (!this.session && !p.startsWith("/api/setup")) return json({ error: "not_started" }, 409);
    const s = this.session;

    // はじめる画面
    if (p === "/api/setup" && method === "GET") return json({ ...this.status(), pdfs: await this.listPdfs() });
    if (p === "/api/setup/mics") return json(await this.mics());
    if (p === "/api/setup/mic") {
      const [ok, detail] = await this.selectMic(Number(body.device));
      return json(ok ? { result: "ok", mic: detail } : { result: "invalid", error: detail }, ok ? 200 : 400);
    }
    if (p === "/api/setup/pdf") {
      try {
        const pdf = await this.parse(q.get("path"));
        return json({ pages: pdf.pages.length, guess: guessMode(pdf.pages) });
      } catch (e) { return json({ error: e.message }, 400); }
    }
    if (p === "/api/setup/upload") {
      if (this.session) return json({ error: "いまは使えません" }, 409);
      try { return json({ path: await this.addPdf(q.get("name") || "slides.pdf", body) }); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (p === "/api/setup/key") {
      try { this.saveKey(body.key, body.remember == null ? this.rememberKey !== false : !!body.remember); return json({ result: "ok" }); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (p === "/api/setup/demo") {
      const [result, error] = await this.startDemo();
      return json({ result, error }, result === "ok" ? 200 : 400);
    }
    if (p === "/api/setup/start") {
      if (this.session) return json({ result: "busy", error: "すでに始まっています" }, 409);
      const [result, error] = await this.start(body || {});
      return json({ result, error }, result === "ok" ? 200 : result === "busy" ? 409 : 400);
    }

    // 授業中
    if (p === "/api/state") return json({ ...(await stateJson(s)), info: this.info });
    if (p === "/api/mics") return json(await this.mics());
    let m;
    if ((m = p.match(/^\/api\/groups\/(\d+)$/))) {
      const key = Number(m[1]);
      const groups = s.getGroups();
      const i = groups.findIndex((g) => g.key === key);
      if (i < 0) return json({ error: "その区間はありません" }, 404);
      return json(await groupJson(s, groups[i], i < groups.length - 1));
    }
    if ((m = p.match(/^\/api\/pages\/(\d+)$/))) {
      const n = Number(m[1]);
      if (!(n >= 1 && n <= s.deck.length)) return json({ error: `${n} 番はありません` }, 404);
      const u2 = s.deck.units[n - 1];
      return json({ page: n, text: s.deck.texts[n - 1], pdf_page: u2.page + 1, rect: u2.rect, title: u2.title, src: u2.src || 0 });
    }
    if ((m = p.match(/^\/api\/pages\/(\d+)\/terms$/))) return json(this.terms(Number(m[1]), Number(q.get("limit") || 8)));
    if (p === "/api/topic") {
      const groups = s.getGroups();
      if (!groups.length) return json({ label: null, keywords: [] });
      const g = Session.snapshot(groups[groups.length - 1]);
      return json({ label: g.label, keywords: s.keywords(g) });
    }
    if (p === "/api/command") return json(...(await this.command(body || {})));
    return json({ error: "not_found" }, 404);
  }

  terms(n, limit) {
    const s = this.session, deck = s.deck;
    if (!(n >= 1 && n <= deck.length)) return { error: "ページがありません" };
    const spoken = s.spans.filter((x) => x.page === n - 1).map((x) => x.text).join(" ");
    const terms = deck.terms[n - 1].filter((t) => [...t].length >= 3 && deck.term_idf.get(t) >= config.TERM_MIN_IDF);
    terms.sort((a, b) => deck.term_idf.get(b) * (1 + 0.1 * b.length) - deck.term_idf.get(a) * (1 + 0.1 * a.length));
    const picked = [];
    for (const t of terms) if (!picked.some((p) => p.includes(t))) picked.push(t);
    const unit = deck.units[n - 1];
    const view = this.views[unit.src || 0];
    const where = (t) => {
      if (!view || !spoken.includes(t)) return [];
      let rs = view.rects(unit.page + 1, t);
      if (unit.rect) rs = rs.filter((r) => r[1] >= unit.rect[1] - 0.01 && r[3] <= unit.rect[3] + 0.01);
      return rs;
    };
    return { page: n, terms: picked.slice(0, limit).map((t) => ({ term: t, spoken: spoken.includes(t), rects: where(t) })) };
  }

  async command(b) {
    const s = this.session;
    const a = b.action;
    let result;
    if (a === "pause" || a === "resume" || a === "toggle_pause") {
      // 一時停止中はマイクを放す(ブラウザのマイク使用中の表示も消える)。再開する時に開き直す
      const want = a === "pause" ? true : a === "resume" ? false : !s.paused;
      if (!want && !this.mic.isOpen) {
        try { this.info.mic = await this.openMic(); } catch (e) {
          return [{ result: "invalid", error: `マイクを開けませんでした:${e.message}`, status: statusJson(s) }, 400];
        }
      }
      result = s.setPause(want);
      if (s.paused) await this.mic.close();
    } else if (a === "off") result = s.setOff();
    else if (a === "split") result = s.splitTopic();
    else if (a === "page") result = Number.isInteger(Number(b.page)) ? s.setPage(Number(b.page) - 1) : "invalid";
    else if (a === "speed") result = s.setSpeed(Number(b.seconds)) ? "ok" : "invalid";
    else if (a === "ai") result = s.requestLiveAi();
    else if (a === "mic") {
      const [ok, detail] = await this.selectMic(Number(b.device));
      return ok ? [{ result: "ok", mic: detail, status: statusJson(s) }] : [{ result: "invalid", error: detail }, 400];
    } else if (a === "finish") result = await this.finish();
    else return [{ result: "unknown", error: `知らない操作です:${a}` }, 400];
    return [{ result, status: statusJson(s) }, result === "invalid" ? 400 : 200];
  }

  // 通知の窓口(WebSocket の代わり)
  socket() {
    const sock = {
      onopen: null, onmessage: null, onclose: null,
      _deliver: (msg) => { if (sock.onmessage) sock.onmessage({ data: JSON.stringify(msg) }); },
      close: () => this.sockets.delete(sock),
    };
    setTimeout(async () => {
      if (!this.session) { if (sock.onclose) sock.onclose({}); return; }
      if (sock.onopen) sock.onopen({});
      this.queue = this.queue.then(async () => {
        const st = await stateJson(this.session);
        sock._deliver({ type: "hello", ...st, info: this.info });
        this.sockets.add(sock);
      });
    }, 0);
    return sock;
  }

  pageImage(n, width) {
    const s = this.session;
    if (!s || !(n >= 1 && n <= s.deck.length)) return Promise.resolve(null);
    const u = s.deck.units[n - 1];
    const view = this.views[u.src || 0];
    return view ? view.image(u.page + 1, width) : Promise.resolve(null);
  }

  async notesNow() {                // 授業の途中でも、いまのノートを取り出す
    const s = this.session;
    return s ? [s.notesName, await s.notesText(s.done)] : null;
  }
}

export const backend = new Backend();

// fetch("/api/…") を、ネットワークではなく backend で受ける
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (typeof url === "string" && /^\/api\//.test(url)) {
    const method = (init.method || "GET").toUpperCase();
    let body = init.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { /* そのまま */ } }
    try { return await backend.handle(method, url, body); } catch (e) {
      console.error(e);
      return json({ error: String(e.message || e) }, 500);
    }
  }
  return realFetch(input, init);
};
window.LT = backend;
// タブを閉じる・別のページへ移る時は、マイクを確実に放す
window.addEventListener("pagehide", () => { backend.mic.close(); });
// 画面を隠した・閉じる時は、間隔を待たずにノートをすぐ保存する(自動保存は15秒に1回にまとめているので)
document.addEventListener("visibilitychange", () => {
  const s = backend.session;
  if (document.visibilityState === "hidden" && s && !s.done) s.writeNotes(true);
});
