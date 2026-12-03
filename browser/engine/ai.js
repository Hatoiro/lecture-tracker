// AI要約(任意。標準はオフ)。core/ai.py と同じプロンプト・同じ返事の形
// ブラウザから直接、Google の Gemini API に送る。送るのは「スライドの文字」と「書き起こしの文字」だけ(音声は送らない)
import { config } from "./config.js";

class HttpError extends Error {
  constructor(code, body) { super(`HTTP ${code}`); this.code = code; this.body = body; }
}

async function postJson(url, payload, headers) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), config.AI_TIMEOUT * 1000);
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers },
                                 body: JSON.stringify(payload), signal: ctl.signal });
    if (!r.ok) throw new HttpError(r.status, await r.text().catch(() => ""));
    return await r.json();
  } finally { clearTimeout(timer); }
}

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

// key: Gemini の APIキー。戻り値:返事の文字列
export function geminiCaller(key, models = config.GEMINI_MODELS, post = postJson) {
  return async (prompt) => {
    let last = new Error("モデルが指定されていません");
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const payload = { contents: [{ parts: [{ text: prompt }] }],
                        generationConfig: { temperature: 0.2, responseMimeType: "application/json" } };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const data = await post(url, payload, { "x-goog-api-key": key });
          return data.candidates[0].content.parts[0].text;
        } catch (e) {
          last = e;
          if (e instanceof HttpError && [429, 500, 503].includes(e.code) && attempt === 0) { await sleep(config.AI_RETRY_WAIT); continue; }
          break;
        }
      }
    }
    throw last;
  };
}

export function describeError(e) {
  if (e instanceof HttpError) {
    const hint = { 400: "リクエスト不正、またはAPIキーが無効", 401: "APIキーが無効",
                   403: "APIキーの権限がない/利用できない地域", 404: "モデル名が見つからない",
                   429: "無料枠の上限(1分あたり or 1日あたり)に達した" }[e.code] || "";
    return `HTTP ${e.code} ${hint}`.trim();
  }
  if (e && e.name === "AbortError") return "AIの返事が時間内に届きませんでした";
  if (e instanceof TypeError) return "AIのサービスに接続できませんでした(インターネット接続を確認してください)";
  return `${(e && e.name) || "Error"}: ${(e && e.message) || e}`;
}

export function buildPrompt(slideText, transcript, noDeck = false) {
  let intro, title, extra;
  if (noDeck) {
    slideText = "(この授業は資料なしです。書き起こしだけをもとに、話した内容をまとめてください)";
    intro = "以下は、資料のない講義のうち、1つの話題を話していた間の「音声認識の書き起こし」です。";
    title = "この話題で先生が話した主題(25字以内)";
    extra = "先生が強調したこと・具体例・注意点(なければ空の配列)";
  } else {
    if (slideText == null) slideText = "(この区間は、スライドに沿わない話でした。雑談・脱線・補足・質疑など。スライドとは結びつけず、話した内容だけをまとめてください)";
    intro = "以下は講義の1ページ分(または資料の1項目分)の「スライドの文字」と、そこを説明していた間の「音声認識の書き起こし」です。";
    title = "このページで先生が話した主題(25字以内)";
    extra = "スライドに書かれていない、先生の補足・具体例・強調(なければ空の配列)";
  }
  return `あなたは大学生の講義ノート作成を助けるアシスタントです。
${intro}
書き起こしは音声認識なので、専門用語の聞き間違いや、文の途中での途切れを含みます。

ルール:
- 聞き間違いは、スライドの用語と文脈を手がかりに、正しい語として理解する。確信が持てない箇所は推測で断定しない。
- 書き起こしに無い内容は書かない。スライドに書いてあるだけで、先生が話していない内容を、話したことにしない。
- 雑談・出席確認・事務連絡は除く。
- すべて日本語で書く。

次のJSONだけを出力してください(前置きや説明は不要):
{
  "title": "${title}",
  "points": ["要点(1つ60字以内)を3〜5個"],
  "extra": ["${extra}"],
  "fixes": [{"wrong": "書き起こしの誤変換", "right": "正しいと思われる語"}]
}
fixes は確信が高いものだけ、最大8個。

【スライドの文字】
${slideText}

【書き起こし】
${transcript}
`;
}

export function parseAi(text) {
  const t = text.trim();
  const m = t.match(/\{[\s\S]*\}/);
  try {
    const d = JSON.parse(m ? m[0] : t);
    return d && typeof d === "object" && !Array.isArray(d) ? d : { raw: t };
  } catch (e) { return { raw: t }; }
}

// 依頼を1件ずつ、間隔をあけて処理する
export class AIWorker {
  constructor(onDone, onFail, call) {
    this.onDone = onDone; this.onFail = onFail; this.call = call;
    this.queue = []; this.busy = false; this.lastCall = 0;
  }
  start() {}
  submit(job) {
    if (this.queue.length >= 20) this.queue.shift();      // 待ちが増えすぎたら、古い依頼から捨てる(通信の上限で詰まった時など)
    this.queue.push(job); this._run();
  }
  pending() { return this.queue.length + (this.busy ? 1 : 0); }
  async _run() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const job = this.queue.shift();
      const wait = config.AI_MIN_INTERVAL - (Date.now() - this.lastCall) / 1000;
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();
      let data;
      try {
        data = parseAi(await this.call(buildPrompt(job.slide_text, job.text, job.no_deck)));
      } catch (e) {
        try { this.onFail(job, describeError(e)); } catch (e2) { console.warn(e2); }
        continue;
      }
      try { this.onDone(job, data); } catch (e) { console.warn("AI要約の処理でエラー", e); }
    }
    this.busy = false;
  }
}
