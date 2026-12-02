// ブラウザ版の入口:サーバー役(engine/backend.js)を用意してから、画面(app.js)を動かす
import { backend } from "./engine/backend.js";

const problems = [];
if (!window.isSecureContext) problems.push("このページは https で開いてください(マイクが使えません)");
if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) problems.push("このブラウザではマイクが使えません");
if (!window.AudioWorkletNode) problems.push("このブラウザは古いため、録音の部品が使えません");
if (!window.indexedDB) problems.push("このブラウザでは、資料やノートを保存できません(プライベートウィンドウでは使えないことがあります)");

await import("./app.js");
const extra = await import("./extra.js");
extra.init(backend, problems);
