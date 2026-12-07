// ブラウザ版の入口:サーバー役(engine/backend.js)を用意してから、画面(app.js)を動かす
import { backend } from "./engine/backend.js";

// ほかのサイトの中に埋め込まれて(iframe)動くことは許さない(押し間違いを誘う攻撃を防ぐ)
if (window.top !== window.self) {
  document.body.textContent = "講義トラッカーは、ほかのページの中では使えません。直接このページを開いてください。";
  throw new Error("framed");
}

const problems = [];
if (!window.isSecureContext) problems.push("このページは https で開いてください(マイクが使えません)");
if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) problems.push("このブラウザではマイクが使えません");
if (!window.AudioWorkletNode) problems.push("このブラウザは古いため、録音の部品が使えません");
if (!window.indexedDB) problems.push("このブラウザでは、資料やノートを保存できません(プライベートウィンドウでは使えないことがあります)");

await import("./app.js");
const extra = await import("./extra.js");
extra.init(backend, problems);

// 留学生向け拡張(翻訳・対訳用語集)。設定画面に欄を足すだけで、翻訳が「オフ」なら授業中は何もしない
try {
  const intl = await import("./intl/settings.js");
  await intl.init(backend);
} catch (e) { console.warn("留学生向け拡張を読み込めませんでした(講義トラッカーはそのまま使えます)", e); }

// 画面の表示言語(日本語 / English)。地球儀の印で切り替える。日本語の時は印を出すだけで、画面には何もしない
try {
  const i18n = await import("./intl/i18n.js");
  await i18n.init();
} catch (e) { console.warn("表示言語の切り替えを読み込めませんでした(日本語のまま使えます)", e); }
