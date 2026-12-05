// 軽量の翻訳モデル(OPUS-MT ja→en)を、画面とも文字起こしとも別の Web Worker で動かす
// 文字起こし(Whisper)が GPU を使っている時に取り合わないよう、CPU(WASM)で動かす
// モデルは初回だけ Hugging Face からダウンロードされ、ブラウザに保存される。訳す文字はこのブラウザの外へ送らない
import { env, pipeline } from "../vendor/transformers/transformers.min.js";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL("../vendor/transformers/", import.meta.url).href;

let tr = null;
const post = (m) => self.postMessage(m);

async function load({ model, rev }) {
  if (tr) return;
  env.remotePathTemplate = `{model}/resolve/${rev}/`;      // 版を固定する(engine/worker.js と同じやり方)
  const progress = (p) => post({ type: "progress", ...p });
  try {
    tr = await pipeline("translation", model, { device: "wasm", dtype: "q8", revision: rev, progress_callback: progress });
  } catch (e) {
    tr = await pipeline("translation", model, { device: "wasm", dtype: "fp32", revision: rev, progress_callback: progress });
  }
  await tr("準備");
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === "load") { await load(e.data); post({ id, ok: true }); }
    else if (type === "translate") {
      const texts = e.data.texts;
      const out = [];
      for (const t of texts) out.push(((await tr(t, { max_new_tokens: 256 }))[0] || {}).translation_text || "");
      post({ id, ok: true, texts: out });
    }
  } catch (err) {
    post({ id, ok: false, error: String((err && err.message) || err) });
  }
};
