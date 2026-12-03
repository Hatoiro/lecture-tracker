// 文字起こし(Whisper)と文章のベクトル化を、画面とは別の場所(Web Worker)で動かす
// モデルは初回だけ Hugging Face からダウンロードされ、ブラウザに保存される(2回目からはダウンロード不要)
// 音声はこのブラウザの中で処理し、外へは送らない
import { env, pipeline } from "../vendor/transformers/transformers.min.js";

env.allowLocalModels = false;            // モデルは Hugging Face の、版を固定したものだけを使う
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL("../vendor/transformers/", import.meta.url).href;

let asr = null, emb = null, asrInfo = null;

const post = (m) => self.postMessage(m);

async function hasF16() {
  try {
    const a = await navigator.gpu?.requestAdapter();
    return !!a && a.features.has("shader-f16");
  } catch (e) { return false; }
}

async function load({ asrModel, asrRev, device, embedModel, embedRev }) {
  const progress = (what) => (p) => post({ type: "progress", what, ...p });
  // 版(コミット)を固定して読み込む。この版の transformers.js は revision の指定を使わないため、
  // ダウンロード先の URL の型(remotePathTemplate)に、版を直接書き込む(読み込みは1つずつ順番なので混ざらない)
  const pin = (rev) => { env.remotePathTemplate = `{model}/resolve/${rev}/`; };
  if (!emb) {
    pin(embedRev);
    try {
      emb = await pipeline("feature-extraction", embedModel, { device: "wasm", dtype: "q8", revision: embedRev, progress_callback: progress("embed") });
    } catch (e) {
      emb = await pipeline("feature-extraction", embedModel, { device: "wasm", dtype: "fp32", revision: embedRev, progress_callback: progress("embed") });
    }
  }
  if (!asr || asrInfo.model !== asrModel || asrInfo.rev !== asrRev || asrInfo.device !== device) {
    if (asr) { try { await asr.dispose(); } catch (e) { /* 片付けに失敗しても続ける */ } }
    // モデルによって用意されている重みの形式が違うので、候補を順に試す(無い形式はすぐ失敗する)
    const f16 = device === "webgpu" && (await hasF16());
    const cands = device === "webgpu"
      // 半精度(fp16)のエンコーダーは large-v3-turbo でだけ使う(small・base では文字起こしが壊れることを確かめたため)
      ? [...(f16 && /large/.test(asrModel) ? [{ encoder_model: "fp16", decoder_model_merged: "q4f16" }, { encoder_model: "fp16", decoder_model_merged: "q4" }] : []),
         { encoder_model: "fp32", decoder_model_merged: "q4" }, { encoder_model: "fp32", decoder_model_merged: "fp32" }]
      : [{ encoder_model: "q8", decoder_model_merged: "q8" }, { encoder_model: "fp32", decoder_model_merged: "q8" }];
    let lastErr = null;
    asr = null;
    pin(asrRev);
    for (const dtype of cands) {
      try {
        asr = await pipeline("automatic-speech-recognition", asrModel, { device, dtype, revision: asrRev, progress_callback: progress("asr") });
        asrInfo = { model: asrModel, rev: asrRev, device, dtype };
        break;
      } catch (e) { lastErr = e; post({ type: "log", text: `形式 ${JSON.stringify(dtype)} は使えませんでした:${e.message || e}` }); }
    }
    if (!asr) throw lastErr;
  }
  // 1回動かしておく(最初の発言で待たされないように)
  await emb(["ウォームアップ"], { pooling: "mean", normalize: true });
  await asr(new Float32Array(16000), { language: "japanese", task: "transcribe" });
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === "load") {
      await load(e.data);
      post({ id, ok: true });
    } else if (type === "embed") {
      const out = await emb(e.data.texts, { pooling: "mean", normalize: true });
      post({ id, ok: true, vecs: out.tolist() });
    } else if (type === "transcribe") {
      const r = await asr(e.data.audio, { language: "japanese", task: "transcribe" });
      post({ id, ok: true, text: (r.text || "").trim() });
    }
  } catch (err) {
    post({ id, ok: false, error: String((err && err.message) || err) });
  }
};
