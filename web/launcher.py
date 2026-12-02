"""起動の準備をする係(ブラウザの「はじめる」画面から、授業を始めるところまで)

  1. サーバーが起動したら、すぐ裏でモデルを読み込んで・温めておく(preload)
  2. 画面で PDF・開始ページ・区切りの長さ・マイクを選んで「授業を始める」(start)
  3. セッションと録音の係を作って、ダッシュボードに切り替える

コマンドで PDF を指定して起動した時も、同じ部品(build_live)を使う。
"""

import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path

import config

ENV_PATH = config.BASE_DIR / ".env"
MAX_UPLOAD = 200 * 1024 * 1024      # 資料PDFの最大サイズ(200MB)
MAX_FILES = 6                       # 1回の授業にまとめられる資料の数
KEY_RE = re.compile(r"[A-Za-z0-9_.\-]{20,300}")


class MicControl:
    """マイクの一覧・切り替え係(次の録音から、選んだマイクを使う)"""

    def __init__(self, holder, info):
        self.holder, self.info = holder, info

    def snapshot(self):
        from core.audio import Microphone
        mic = self.holder["mic"] or Microphone()
        devices = mic.list_inputs()
        cur = self.holder.get("device")
        if cur is None:
            cur = next((d["index"] for d in devices if d["default"]), None)
        if not self.info.get("mic"):
            try:
                self.info["mic"] = mic.info()["name"]
            except Exception:
                pass
        return {"devices": devices, "current": cur, "name": self.info.get("mic")}

    def select(self, index):
        """戻り値:(成功したか, マイク名 または エラーの文)"""
        from core.audio import Microphone
        try:
            m = Microphone(device=index)
            name = m.info()["name"]
        except Exception as e:
            return False, f"このマイクは使えませんでした:{e}"
        self.holder["mic"] = m
        self.holder["device"] = index
        self.info["mic"] = name
        print(f"🎤 マイクを切り替えました: {name}")
        return True, name


def warm_up(transcriber, embedder):
    """モデルを一度動かしておく。初回だけ、読み込みや準備に1分ほどかかることがあるので、
    授業を始める前に済ませる(授業中に最初の発言で画面が固まらないように)"""
    import numpy as np
    t0 = time.time()
    print("🔥 ウォームアップ中…(初回だけ、1分ほどかかることがあります)")
    try:
        embedder.encode(["ウォームアップ"])
        print(f"   ベクトル化 OK({time.time() - t0:.0f}秒)")
        t1 = time.time()
        transcriber(np.zeros(16000, dtype="float32"))
        print(f"   文字起こし OK({time.time() - t1:.0f}秒)")
    except Exception as e:                     # 失敗しても授業中に自然に読み込まれるので、止めない
        print(f"   ウォームアップに失敗しました(そのまま続けます):{e}")


def key_name():
    return "GEMINI_API_KEY" if config.AI_PROVIDER == "gemini" else "LLM_API_KEY"


def has_key():
    from core import ai as ai_mod
    try:
        return bool(ai_mod.ai_ready())
    except Exception:
        return False


def save_key(key):
    """APIキーを .env に保存する(このMacの、このフォルダの中だけ。本人以外は読めない権限にする)。
    画面にも、ログにも、キーは出さない"""
    key = (key or "").strip()
    if not KEY_RE.fullmatch(key):
        raise ValueError("キーの形が正しくありません(英数字と - _ . だけの、20文字以上)")
    name = key_name()
    lines = ENV_PATH.read_text(encoding="utf-8").splitlines() if ENV_PATH.exists() else []
    out, done = [], False
    for ln in lines:
        if re.match(rf"\s*{name}\s*=", ln):
            if not done:
                out.append(f"{name}={key}")
                done = True
            continue                              # 重複した行は1つにまとめる
        out.append(ln)
    if not done:
        out.append(f"{name}={key}")
    tmp = ENV_PATH.with_name(".env.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")
    os.replace(tmp, ENV_PATH)
    os.chmod(ENV_PATH, 0o600)
    os.environ[name] = key


class Launcher:
    def __init__(self, args=None):
        self.a = args
        self.state = "loading"          # loading → ready → starting → started / error
        self.message = "モデルを読み込み中…(初回は1分ほどかかります)"
        self.error = None
        self.embedder = None
        self.transcriber = None
        self.holder = {"mic": None, "device": None}
        self.mic_info = {}
        self.mic_ctl = MicControl(self.holder, self.mic_info)
        self.session = None
        self.on_ready = None            # 画面側(server.create_app)が受け取る関数: (session, info, mic_ctl)
        self._lock = threading.Lock()
        self._pdf_pages = {}

    # ---------------- モデル ----------------
    def load_embedder(self):
        if self.embedder is None:
            print("🧠 ベクトル化モデルを読み込み中…")
            from core.embed import Embedder
            self.embedder = Embedder()
        return self.embedder

    def load_transcriber(self):
        if self.transcriber is None:
            print("🎙  文字起こしモデルを読み込み中…")
            from core.audio import Transcriber
            self.transcriber = Transcriber()
            print(f"   文字起こし:{self.transcriber.label}")
        return self.transcriber

    def preload(self):
        """モデルを読み込んで、温める(裏のスレッドで呼ぶ)"""
        try:
            self.message = "ベクトル化モデルを読み込み中…"
            self.load_embedder()
            self.message = "文字起こしモデルを読み込み中…"
            self.load_transcriber()
            self.message = "ウォームアップ中…(初回だけ、少し時間がかかります)"
            warm_up(self.transcriber, self.embedder)
            self.state, self.message = "ready", "準備できました"
            print("✅ モデルの準備ができました")
        except Exception as e:
            self.state, self.error = "error", str(e)
            self.message = "モデルを読み込めませんでした"
            print(f"⚠️  {self.message}:{e}")

    # ---------------- 資料PDF ----------------
    def pdf_dirs(self):
        return [config.BASE_DIR, config.BASE_DIR / "slides"]

    def list_pdfs(self):
        found = []
        for d in self.pdf_dirs():
            if d.is_dir():
                found += [p for p in d.glob("*.pdf") if not p.name.startswith(".")]
        found.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return [{"name": p.name, "path": str(p)} for p in found]

    def pdf_pages(self, path):
        """そのPDFのページ数(開始ページの入力の目安)"""
        return self.pdf_info(path)["pages"]

    def pdf_info(self, path):
        """そのPDFのページ数と、自動で見分けた資料の種類(slides / sections)"""
        p = self._allowed_pdf(path)
        if p not in self._pdf_pages:
            import pymupdf as fitz
            from core.slides import guess_mode
            with fitz.open(p) as doc:
                self._pdf_pages[p] = {"pages": doc.page_count, "guess": guess_mode(doc)}
        return self._pdf_pages[p]

    def _allowed_pdf(self, path):
        p = Path(path or "").resolve()
        if p.suffix.lower() != ".pdf" or not p.is_file():
            raise ValueError("そのPDFが見つかりません")
        if not any(p.parent == d.resolve() for d in self.pdf_dirs()):
            raise ValueError("このフォルダのPDFは選べません(アップロードするか、lecture-tracker の中に置いてください)")
        return p

    def save_upload(self, name, data):
        """画面から選んだPDFを slides/ に保存する"""
        if not data.startswith(b"%PDF"):
            raise ValueError("PDFファイルではありません")
        if len(data) > MAX_UPLOAD:
            raise ValueError("ファイルが大きすぎます(200MBまで)")
        stem = re.sub(r"[^\w\-.぀-ヿ㐀-鿿 ]", "_", Path(name or "slides").stem)[:80] or "slides"
        d = config.BASE_DIR / "slides"
        d.mkdir(exist_ok=True)
        path = d / f"{stem}.pdf"
        n = 2
        while path.exists():
            path = d / f"{stem}_{n}.pdf"
            n += 1
        path.write_bytes(data)
        return str(path)

    # ---------------- 画面に見せる状態 ----------------
    def status(self):
        a = self.a
        engine = self.transcriber.label if self.transcriber else None
        return {
            "engine": engine,
            "started": self.session is not None,
            "state": self.state, "message": self.message, "error": self.error,
            "pdfs": self.list_pdfs(),
            "has_key": has_key(), "key_name": key_name(),
            "defaults": {"seconds": config.CHUNK_SECONDS, "ai": bool(getattr(a, "ai", False) or config.AI_DEFAULT) and config.AI_SUMMARY,
                         "deck_mode": config.DECK_MODE,
                         "save_audio": bool(getattr(a, "save_audio", False))},
            "limits": {"min": config.CHUNK_MIN, "max": config.CHUNK_MAX},
        }

    # ---------------- 授業の組み立て ----------------
    def build_live(self, pdf, start, seconds, use_ai, save_audio, deck_mode=None):
        """pdf=None なら資料なし。複数のPDFの一覧なら、1つにまとめる。
        start は(最初の)PDFのページ(0始まり)。戻り値:(session, 録音を始める関数, info)"""
        from core.listener import Listener
        from core.session import Session
        from core.slides import SlideDeck

        pdfs = [] if pdf is None else ([pdf] if isinstance(pdf, (str, Path)) else list(pdf))
        if not pdfs:
            deck = SlideDeck.empty()
            print("📄 資料なしで始めます(話題ごとに自動で区切ります)")
        else:
            deck = SlideDeck.from_pdfs(pdfs, deck_mode or config.DECK_MODE)
            if len(pdfs) > 1:
                print(f"📄 {len(pdfs)} 個の資料を1つにまとめました(判定の単位 合計 {len(deck)} 個)")
            elif deck.mode == "sections":
                print(f"📄 レジュメ {deck.pdf_pages} ページを {len(deck)} 個の項目に分けました")
            else:
                print(f"📄 スライド {len(deck)} 枚を読み込みました")
            start = deck.unit_of_page(start)
        stamp = datetime.now().strftime("%Y%m%d_%H%M")
        stem = "資料なし" if not pdfs else Path(pdfs[0]).stem + (f"_他{len(pdfs) - 1}" if len(pdfs) > 1 else "")
        notes_path = config.NOTES_DIR / f"notes_{stem}_{stamp}.md"
        s = Session(deck, self.load_embedder(), start_page=start, chunk_seconds=seconds,
                    notes_path=notes_path, use_ai=use_ai)
        if use_ai and not s.use_ai:
            print("⚠️  AI要約は使えません(APIキーが未設定です)")
        info = {"mode": "live", "notes": str(notes_path), "source": None, "can_mic": True, "auto_exit": True,
                "mic": self.mic_info.get("mic")}

        from core.audio import Microphone
        if self.holder["mic"] is None:
            try:
                self.holder["mic"] = Microphone() if self.holder["device"] is None else Microphone(device=self.holder["device"])
            except Exception as e:
                print(f"⚠️  マイクを開けませんでした:{e}(画面に対処法を出します。直れば自動で再開)")
        if self.holder["mic"] is not None:
            try:
                info["mic"] = self.mic_info["mic"] = self.holder["mic"].info()["name"]
                print(f"🎤 マイク: {info['mic']}")
            except Exception:
                pass

        def record(sec):
            if self.holder["mic"] is None:
                d = self.holder["device"]
                self.holder["mic"] = Microphone() if d is None else Microphone(device=d)
            return self.holder["mic"].record(sec)

        wav = None
        if save_audio:
            from core.audio import WavWriter
            wav = WavWriter(notes_path.with_suffix(".wav"))
            info["audio"] = str(wav.path)
        s.wav = wav
        transcriber = self.load_transcriber()
        info["engine"] = getattr(transcriber, "label", None)

        def start_listening():
            Listener(s, record, transcriber, on_audio=wav).start()
        return s, start_listening, info

    def start(self, opts):
        """画面の「授業を始める」から呼ばれる。すぐ返って、裏で組み立てる。戻り値:(結果, エラーの文)"""
        with self._lock:
            if self.state != "ready":
                return "busy", "モデルの準備ができていません。少し待ってください"
            try:
                deck_mode = opts.get("deck_mode") or config.DECK_MODE
                if deck_mode not in ("auto", "slides", "sections"):
                    return "invalid", "資料の種類が正しくありません"
                raw = opts.get("paths")
                if raw is None:                       # 以前の形(1つだけ)
                    raw = [] if opts.get("path") in (None, "", "__none__") else [opts.get("path")]
                if not isinstance(raw, list) or len(raw) > MAX_FILES:
                    return "invalid", f"資料は {MAX_FILES} 個までです"
                raw = [x for x in raw if x not in (None, "", "__none__")]
                pdf = [self._allowed_pdf(x) for x in raw]
                if len(set(pdf)) != len(pdf):
                    return "invalid", "同じ資料が2回選ばれています"
                pdf = pdf or None
                pages = self.pdf_pages(pdf[0]) if pdf else 0
                start = opts.get("start") if pdf and len(pdf) == 1 else None     # 開始ページは、資料が1つの時だけ
                if start in (None, ""):
                    start = None
                else:
                    start = int(start)
                    if not 1 <= start <= pages:
                        return "invalid", f"開始ページは 1〜{pages} で入力してください"
                    start -= 1
                seconds = int(opts.get("seconds", config.CHUNK_SECONDS))
                if not config.CHUNK_MIN <= seconds <= config.CHUNK_MAX:
                    return "invalid", f"区切りは {config.CHUNK_MIN}〜{config.CHUNK_MAX} 秒で選んでください"
            except (ValueError, TypeError) as e:
                return "invalid", str(e)
            self.state, self.message = "starting", "授業の準備をしています…"
        threading.Thread(target=self._start, daemon=True,
                         args=(pdf, start, seconds, bool(opts.get("ai")), bool(opts.get("save_audio")),
                               deck_mode)).start()
        return "ok", None

    def _start(self, pdf, start, seconds, use_ai, save_audio, deck_mode=None):
        try:
            s, start_listening, info = self.build_live(pdf, start, seconds, use_ai, save_audio, deck_mode)
            if self.on_ready:
                self.on_ready(s, info, self.mic_ctl)
            s.start()
            start_listening()
            self.session = s
            self.state, self.message = "started", "授業を始めました"
            print(f"📝 ノート保存先: {info['notes']}")
        except Exception as e:
            self.session = None
            self.state, self.error = "ready", None
            self.message = f"授業を始められませんでした:{e}"
            print(f"⚠️  {self.message}")
