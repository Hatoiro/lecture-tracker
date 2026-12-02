"""AI要約(任意)
送るのは「そのページのスライドの文字」と「書き起こし(文字)」だけ。音声は送らない。"""

import json
import os
import queue
import re
import ssl
import threading
import time
import urllib.error
import urllib.request

import config


def _clean(v):
    """.env.example の「ここにキーを貼る」のまま、などの、キーではない値は無いものとして扱う"""
    v = (v or "").strip()
    return v if v and v.isascii() and " " not in v else None


def get_api_key():
    if config.AI_PROVIDER == "gemini":
        return _clean(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))
    return _clean(os.environ.get("LLM_API_KEY"))


def ai_ready():
    """AI要約を使える状態か(設定がONで、APIキーなどが揃っている)"""
    if not config.AI_SUMMARY or not get_api_key():
        return False
    return config.AI_PROVIDER == "gemini" or bool(config.OPENAI_MODEL)


def provider_label():
    return "Google(Gemini)" if config.AI_PROVIDER == "gemini" else config.OPENAI_BASE_URL


def ssl_context():
    """通信の安全確認に使う証明書を用意する。
    python.org版のPythonはMacの証明書を持っておらず CERTIFICATE_VERIFY_FAILED になるため、
    certifi の証明書を使う"""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def http_post_json(url, payload, headers):
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "User-Agent": "lecture-tracker/9", **headers})
    with urllib.request.urlopen(req, timeout=config.AI_TIMEOUT, context=ssl_context()) as r:
        return json.loads(r.read().decode("utf-8"))


def call_llm(prompt, post=None, sleep=time.sleep):
    """AIに質問を送り、返事の文字列を返す。失敗したら例外を投げる
    (post / sleep はテスト用に差し替えられる)"""
    post = post or http_post_json
    key = get_api_key()
    if config.AI_PROVIDER == "gemini":
        last_error = RuntimeError("GEMINI_MODELS が空です")
        for model in config.GEMINI_MODELS:           # 失敗したら次のモデルを試す
            url = ("https://generativelanguage.googleapis.com/v1beta/models/"
                   f"{model}:generateContent")
            payload = {"contents": [{"parts": [{"text": prompt}]}],
                       "generationConfig": {"temperature": 0.2,
                                            "responseMimeType": "application/json"}}
            for attempt in range(2):
                try:
                    data = post(url, payload, {"x-goog-api-key": key})
                    return data["candidates"][0]["content"]["parts"][0]["text"]
                except urllib.error.HTTPError as e:
                    last_error = e
                    if e.code in (429, 500, 503) and attempt == 0:
                        sleep(config.AI_RETRY_WAIT)  # 少し待って同じモデルをもう一度
                        continue
                    break
                except Exception as e:               # 通信エラー、返事の形が違う、など
                    last_error = e
                    break
        raise last_error

    # OpenAI互換のサービス(Groq / Cerebras / OpenRouter など)
    url = config.OPENAI_BASE_URL.rstrip("/") + "/chat/completions"
    for use_json_mode in (True, False):
        body = {"model": config.OPENAI_MODEL, "temperature": 0.2,
                "messages": [{"role": "user", "content": prompt}]}
        if use_json_mode:
            body["response_format"] = {"type": "json_object"}
        try:
            data = post(url, body, {"Authorization": f"Bearer {key}"})
            return data["choices"][0]["message"]["content"]
        except urllib.error.HTTPError as e:
            if e.code == 400 and use_json_mode:      # JSON指定に未対応のサービス
                continue
            raise
    raise RuntimeError("AIから返事がありませんでした")


def describe_error(e):
    if isinstance(e, urllib.error.HTTPError):
        hint = {400: "リクエスト不正、またはAPIキーが無効", 401: "APIキーが無効",
                403: "APIキーの権限がない/利用できない地域", 404: "モデル名が見つからない(config.py を確認)",
                429: "無料枠の上限(1分あたり or 1日あたり)に達した"}.get(e.code, "")
        return f"HTTP {e.code} {hint}".strip()
    if "CERTIFICATE_VERIFY_FAILED" in str(e):
        return ("SSL証明書の確認に失敗(`pip install --upgrade certifi` を実行するか、"
                "Python フォルダの Install Certificates.command を実行)")
    return f"{type(e).__name__}: {e}"


def build_prompt(slide_text, transcript, no_deck=False):
    if no_deck:
        slide_text = "(この授業は資料なしです。書き起こしだけをもとに、話した内容をまとめてください)"
        intro = ("以下は、資料のない講義のうち、1つの話題を話していた間の「音声認識の書き起こし」です。")
        title = "この話題で先生が話した主題(25字以内)"
        extra = "先生が強調したこと・具体例・注意点(なければ空の配列)"
    else:
        slide_text = slide_text if slide_text is not None else (
            "(この区間は、スライドに沿わない話でした。雑談・脱線・補足・質疑など。"
            "スライドとは結びつけず、話した内容だけをまとめてください)")
        intro = ("以下は講義の1ページ分(または資料の1項目分)の「スライドの文字」と、"
                 "そこを説明していた間の「音声認識の書き起こし」です。")
        title = "このページで先生が話した主題(25字以内)"
        extra = "スライドに書かれていない、先生の補足・具体例・強調(なければ空の配列)"
    return f"""あなたは大学生の講義ノート作成を助けるアシスタントです。
{intro}
書き起こしは音声認識なので、専門用語の聞き間違いや、文の途中での途切れを含みます。

ルール:
- 聞き間違いは、スライドの用語と文脈を手がかりに、正しい語として理解する。確信が持てない箇所は推測で断定しない。
- 書き起こしに無い内容は書かない。スライドに書いてあるだけで、先生が話していない内容を、話したことにしない。
- 雑談・出席確認・事務連絡は除く。
- すべて日本語で書く。

次のJSONだけを出力してください(前置きや説明は不要):
{{
  "title": "{title}",
  "points": ["要点(1つ60字以内)を3〜5個"],
  "extra": ["{extra}"],
  "fixes": [{{"wrong": "書き起こしの誤変換", "right": "正しいと思われる語"}}]
}}
fixes は確信が高いものだけ、最大8個。

【スライドの文字】
{slide_text}

【書き起こし】
{transcript}
"""


def parse_ai(text):
    """AIの返事(JSON)を辞書にする。JSONでなければ、返事の文章をそのまま使う"""
    t = text.strip()
    m = re.search(r"\{.*\}", t, re.S)
    try:
        d = json.loads(m.group(0) if m else t)
    except Exception:
        return {"raw": t}
    return d if isinstance(d, dict) else {"raw": t}


class AIWorker:
    """裏でAIへの依頼を1件ずつ処理する(無料枠の「1分あたりの回数」を超えないよう間隔をあける)
    job は dict。結果は on_done(job, data) / on_fail(job, error_text) で知らせる"""

    def __init__(self, on_done, on_fail, call=None, sleep=time.sleep):
        self.queue = queue.Queue()
        self.on_done, self.on_fail = on_done, on_fail
        self.call = call or call_llm
        self.sleep = sleep
        self.thread = None

    def start(self):
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def submit(self, job):
        self.queue.put(job)

    def pending(self):
        return self.queue.unfinished_tasks

    def _run(self):
        last_call = 0.0
        while True:
            job = self.queue.get()
            try:
                wait = config.AI_MIN_INTERVAL - (time.time() - last_call)
                if wait > 0:
                    self.sleep(wait)
                last_call = time.time()
                try:
                    data = parse_ai(self.call(build_prompt(job["slide_text"], job["text"],
                                                           job.get("no_deck", False))))
                except Exception as e:
                    self.on_fail(job, describe_error(e))
                else:
                    self.on_done(job, data)
            except Exception as e:      # 結果の処理中のエラーで係が止まらないように
                print(f"⚠️  AI要約の処理でエラー:{e}")
            finally:
                self.queue.task_done()
