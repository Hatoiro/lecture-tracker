// 文字起こし・ベクトル化のモデルを使う窓口(本物は worker.js。試験用に、モデルを使わない「模擬」もある)
export const ASR_MODELS = {
  // rev:モデルの版を固定する(モデルの置き場所で中身が差し替えられても、確かめた版だけを使う)
  high:  { id: "onnx-community/whisper-large-v3-turbo", rev: "360ebcde2559d60bb474678be3c1de9ef347d01a", label: "高精度(Whisper large-v3-turbo)", size: "約1.6GB", needGpu: true },
  std:   { id: "onnx-community/whisper-small", rev: "36050c46d777d46dc4b5f43f6d90574fc38f8732", label: "標準(Whisper small)", size: "約400MB", needGpu: false },
  light: { id: "onnx-community/whisper-base", rev: "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c", label: "軽量(Whisper base)", size: "約200MB", needGpu: false },
};
export const EMBED_MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
export const EMBED_REV = "2c4055b12046f11709e9df2c122e59ffbdc2f900";

export async function hasWebGPU() {
  try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch (e) { return false; }
}

// 以前ダウンロードしたモデルが、このブラウザに残っているか(残っていれば、開いた時に自動で準備する)
export async function isCached(modelId, rev) {
  try {
    const c = await caches.open("transformers-cache");
    const keys = await c.keys();
    return keys.some((r) => r.url.includes(`${modelId}/resolve/${rev}/`)) && keys.some((r) => r.url.includes(`${EMBED_MODEL}/resolve/${EMBED_REV}/`));
  } catch (e) { return false; }
}

// 以前の版で、版(リビジョン)を固定せずに保存したモデルなど、いまは使わない古いファイルを消す(同じモデルが二重に場所を取らないように)
// 消すのはこのアプリのモデル(上の一覧にあるもの)の、固定した版以外だけ
export async function pruneOldModels() {
  try {
    const keep = new Map(Object.values(ASR_MODELS).map((m) => [m.id, m.rev]));
    keep.set(EMBED_MODEL, EMBED_REV);
    const c = await caches.open("transformers-cache");
    let n = 0;
    for (const r of await c.keys()) {
      for (const [id, rev] of keep) {
        const m = r.url.match(new RegExp(`/${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/resolve/([^/]+)/`));
        if (m && m[1] !== rev) { await c.delete(r); n++; }
      }
    }
    return n;
  } catch (e) { return 0; }
}

export class Models {
  constructor() {
    this.worker = null; this.seq = 0; this.waiting = new Map(); this.onProgress = null;
    this.ready = false; this.label = null;
  }
  _call(msg, transfer = []) {
    if (!this.worker) {
      this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "progress") { if (this.onProgress) this.onProgress(m); return; }
        if (m.type === "log") { console.info("[文字起こしのモデル]", m.text); return; }
        const w = this.waiting.get(m.id);
        if (!w) return;
        this.waiting.delete(m.id);
        m.ok ? w.resolve(m) : w.reject(new Error(m.error));
      };
      this.worker.onerror = (e) => {
        for (const w of this.waiting.values()) w.reject(new Error(e.message || "モデルの処理でエラーが起きました"));
        this.waiting.clear();
      };
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }
  async load(key, device) {
    const m = ASR_MODELS[key];
    await this._call({ type: "load", asrModel: m.id, asrRev: m.rev, device, embedModel: EMBED_MODEL, embedRev: EMBED_REV });
    this.ready = true;
    this.label = `${m.label}・${device === "webgpu" ? "GPU" : "CPU"}`;
  }
  // モデルを片付けて、メモリ(GPUの分も)を返す。もう一度使う時は load から
  dispose() {
    if (this.worker) this.worker.terminate();
    for (const w of this.waiting.values()) w.reject(new Error("モデルを片付けました"));
    this.waiting.clear();
    this.worker = null; this.ready = false;
  }
  async encode(text) { return (await this._call({ type: "embed", texts: [text] })).vecs[0]; }
  async encodeMany(texts) {
    const out = [];
    for (let i = 0; i < texts.length; i += 16) out.push(...(await this._call({ type: "embed", texts: texts.slice(i, i + 16) })).vecs);
    return out;
  }
  async transcribe(audio, prompt = null) { return (await this._call({ type: "transcribe", audio, prompt }, [audio.buffer])).text; }
}

// ---- 模擬(画面の確認・自動テスト用。URL に ?mock=1 を付けた時だけ使う)----
// デモ用の軽いベクトル:2文字の組を 512 の箱に数える(モデルを使わずに、言葉の重なりで似ている度合いを測る)
export function demoVec(t) {
  const DIM = 512, v = new Float64Array(DIM);
  const cs = [...t.replace(/[\s、。,.!?！？・「」()（）]/gu, "")];
  for (let i = 0; i < cs.length - 1; i++) {
    let h = 2166136261;
    for (const c of cs[i] + cs[i + 1]) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
    v[(h >>> 0) % DIM] += 1;
  }
  const n = Math.hypot(...v);
  return Array.from(v, (x) => (n ? x / n : 0));
}

export function hashVec(t) {
  const v = new Array(64).fill(0), cs = [...t];
  for (let i = 0; i < cs.length - 1; i++) v[(cs[i].codePointAt(0) * 31 + cs[i + 1].codePointAt(0) * 7) % 64] += 1;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0));
  return n > 0 ? v.map((x) => x / n) : v;
}
export class MockModels {
  constructor(script) { this.ready = false; this.label = "模擬(テスト用)"; this.script = script || []; this.i = 0; this.onProgress = null; }
  dispose() { this.ready = false; }
  async load() {
    for (const p of [10, 40, 80, 100]) { if (this.onProgress) this.onProgress({ what: "asr", status: "progress", file: "mock.onnx", progress: p, loaded: p, total: 100 }); await new Promise((r) => setTimeout(r, 50)); }
    this.ready = true;
  }
  async encode(t) { return hashVec(t); }
  async encodeMany(ts) { return ts.map(hashVec); }
  async transcribe() {
    await new Promise((r) => setTimeout(r, 30));
    const t = this.script.length ? this.script[this.i % this.script.length] : "模擬の発言です。";
    this.i++;
    return t;
  }
}
