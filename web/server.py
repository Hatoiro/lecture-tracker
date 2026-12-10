"""
Web版のサーバー(Mac の中だけで動く。ブラウザで http://127.0.0.1:8765 を開く)

  GET  /api/state      いまの状態をまとめて返す(画面を開いた時に使う)
  GET  /api/mics        使えるマイクの一覧と、いま使っているマイク
  GET  /api/groups/{key} 終わったページひとつ分の要点・キーワード
  GET  /api/pages/{n}  そのページ(レジュメなら項目)の文字
  GET  /api/pages/{n}/image?width=1200   そのページ(項目なら、項目が載っているPDFのページ)の画像
  GET  /api/pages/{n}/terms              ページの用語と、話に出たか・スライド上の位置(ハイライト用)
  GET  /api/topic      いまの区間(話題)の、話に多く出た言葉
  POST /api/command    操作:{"action": "pause" | "resume" | "toggle_pause" | "off" | "split" |
                              "page" (+ "page": 1始まり) | "speed" (+ "seconds") | "ai" | "finish"}
  ※ n は「判定の単位」の番号(1始まり)。スライドなら PDF のページ、レジュメなら項目の番号
  WS   /ws             通知:発言・ページの切り替え・AI要約などが起きるたびに届く
"""

import asyncio
import threading
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlparse

LOOPBACK = {"127.0.0.1", "localhost", "::1", "[::1]"}
MAX_UPLOAD_BYTES = 200 * 1024 * 1024


def _hostname(value):
    """ "127.0.0.1:8765" や "[::1]:8765" から、ホスト名だけを取り出す"""
    if not value:
        return ""
    try:
        return (urlparse("//" + value).hostname or "").lower()
    except ValueError:
        return ""


def local_request_ok(headers):
    """この画面(同じアドレス・同じポート)からの通信だけを通す。次のものは断る:
    ・Host が 127.0.0.1 / localhost 以外(DNS リバインディング:悪意のあるサイトが自分のドメインをこのパソコンに向ける攻撃)
    ・別のサイトからの通信(Sec-Fetch-Site が cross-site / same-site。同じパソコンの別のポートの画面も含む)
    ・Origin が別のサイト、または "null"(サンドボックスの iframe などで出どころを隠した通信。
      以前は通していたため、どのサイトからでも書き起こしを受け取れてしまっていた)"""
    host = headers.get("host") or ""
    if _hostname(host) not in LOOPBACK:
        return False
    site = (headers.get("sec-fetch-site") or "").lower()
    if site and site not in ("same-origin", "none"):
        return False
    origin = headers.get("origin")
    if origin is not None:
        try:
            o = urlparse(origin)
        except ValueError:
            return False
        if o.scheme not in ("http", "https") or _hostname(o.netloc) not in LOOPBACK or o.netloc != host:
            return False
    return True


def security_headers(host):
    """すべての返事に付ける安全のための設定(画面のプログラムは、このサーバーのファイルだけを動かす)"""
    return {
        "Content-Security-Policy": (
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; "
            f"connect-src 'self' ws://{host}; font-src 'self' data:; object-src 'none'; base-uri 'none'; "
            "form-action 'none'; frame-ancestors 'none'"),
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",                       # 別のサイトに埋め込ませない(クリックジャッキング対策)
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",   # 別のサイトから画像などを読み込ませない
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",   # 録音は Python 側でする(画面はマイクを使わない)
    }

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from core.serialize import event_json, group_json, state_json, status_json
from core.session import Session

Session_snapshot = Session.snapshot

WEB_DIR = Path(__file__).resolve().parent


class PdfPages:
    """PDFのページを画像にしたり、用語の位置を調べたりする(結果は覚えておいて使い回す)。
    複数のPDFをまとめた資料では、src(何番目のPDFか)で見分ける"""

    def __init__(self, paths):
        self.paths = [paths] if isinstance(paths, (str, Path)) else list(paths)
        self.lock = threading.Lock()
        self.docs = {}
        self._image = lru_cache(maxsize=256)(self._render)

    def _open(self, src):
        if src not in self.docs:
            import pymupdf as fitz
            self.docs[src] = fitz.open(str(self.paths[src]))
        return self.docs[src]

    def _render(self, src, n, width):
        with self.lock:
            page = self._open(src)[n - 1]
            zoom = width / page.rect.width
            import pymupdf as fitz
            # JPEG は PNG より、作るのも・送るのも・表示するのも速い(スライドの文字は十分きれい)
            return page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False).tobytes("jpeg", jpg_quality=90)

    def image(self, n, width, src=0):
        width = max(80, min(2400, int(width) // 40 * 40))   # 細かい違いで作り直さないよう丸める
        return self._image(src, n, width)

    def rects(self, n, term, src=0):
        """用語がスライドのどこにあるか(ページ全体を1とした割合)"""
        with self.lock:
            page = self._open(src)[n - 1]
            w, h = page.rect.width, page.rect.height
            return [[r.x0 / w, r.y0 / h, r.x1 / w, r.y1 / h] for r in page.search_for(term)]


class Hub:
    """Session のイベント(録音側のスレッドで起きる)を、つながっている全部の画面へ配る"""

    def __init__(self):
        self.loop = None
        self.clients = set()
        self.lock = threading.Lock()

    def attach(self, loop):
        self.loop = loop

    def add(self, q):
        with self.lock:
            self.clients.add(q)

    def remove(self, q):
        with self.lock:
            self.clients.discard(q)

    def publish(self, msg):
        """どのスレッドから呼んでもよい"""
        if self.loop is None:
            return
        with self.lock:
            targets = list(self.clients)
        for q in targets:
            self.loop.call_soon_threadsafe(q.put_nowait, msg)


def create_app(session=None, info=None, mic=None, on_finished=None, launcher=None):
    """session:core.session.Session。info:画面に見せる起動情報(マイク名・モードなど)
    mic:マイクの切り替え係(app.MicControl。なければ画面にマイク欄を出さない)
    on_finished:画面の「授業を終える」で終了処理が済んだあとに呼ぶ関数(サーバーを止める用)
    launcher:はじめる画面の係(web.launcher.Launcher)。session=None で起動した時は、これが授業を始める"""
    hub = Hub()
    info = dict(info or {})

    def on_event(event, data):
        try:
            hub.publish(event_json(session, event, data))
        except Exception as e:      # 送る形にできなかった時も、録音は止めない
            print(f"⚠️  画面への通知でエラー({event}):{e}")

    def attach(sess, inf, mic_):
        """授業(セッション)をつなぐ。起動時、または「はじめる」画面から授業を始めた時に呼ばれる"""
        nonlocal session, info, mic, pdf
        info = dict(inf or {})
        mic = mic_
        pdf = PdfPages(sess.deck.paths) if sess.deck.paths else None
        sess.subscribe(on_event)
        session = sess
        app.state.session = sess

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def lifespan(app):
        hub.attach(asyncio.get_running_loop())
        yield

    app = FastAPI(title="講義トラッカー", lifespan=lifespan)
    app.state.hub = hub
    app.state.session = None
    pdf = None

    first, session = session, None
    if first is not None:
        attach(first, info, mic)
    if launcher is not None:
        launcher.on_ready = attach

    @app.middleware("http")
    async def guard(request: Request, call_next):
        p = request.url.path
        host = request.headers.get("host") or ""

        def deny(body, code):
            r = JSONResponse(body, status_code=code)
            r.headers.update(security_headers(host))
            return r
        # このパソコンの中のページからだけ使える(別のサイトや、DNS リバインディングで読まれ・操作されないように)
        if not local_request_ok(request.headers):
            return deny({"error": "forbidden"}, 403)
        # 操作(POST)は JSON だけ受け付ける。フォームや text/plain など、ブラウザが確認なしに
        # 別のサイトから送れる形の通信では、操作できないようにする(PDF の追加だけはファイルそのものを送る)
        if request.method not in ("GET", "HEAD", "OPTIONS") and p != "/api/setup/upload":
            ct = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
            if ct != "application/json":
                return deny({"error": "unsupported_media_type"}, 415)
        if session is None and p.startswith("/api/") and not p.startswith("/api/setup"):
            return deny({"error": "not_started"}, 409)
        resp = await call_next(request)
        for k, v in security_headers(host).items():
            resp.headers.setdefault(k, v)
        # 画面のプログラム(html/js/css)と状態は、ブラウザに古いものを使い回させない
        # (更新したのに古い app.js が残って、ボタンが反応しなくなるのを防ぐ)
        if (p == "/" or p.startswith("/static") or p.startswith("/api/")) and "cache-control" not in resp.headers:
            resp.headers["Cache-Control"] = "no-store"
        return resp

    # ---- はじめる画面(授業を始める前) ----
    @app.get("/api/setup")
    def setup_status():
        if launcher is None:
            return {"started": session is not None}
        return launcher.status()

    @app.get("/api/setup/mics")
    def setup_mics():
        if launcher is None:
            return {"enabled": False, "devices": [], "current": None}
        try:
            return {"enabled": True, **launcher.mic_ctl.snapshot()}
        except Exception as e:
            return {"enabled": True, "devices": [], "current": None, "error": str(e)}

    @app.post("/api/setup/mic")
    def setup_mic(body: dict):
        if launcher is None:
            return JSONResponse({"error": "使えません"}, status_code=400)
        try:
            ok, detail = launcher.mic_ctl.select(int(body.get("device")))
        except (TypeError, ValueError):
            ok, detail = False, "マイクの番号が正しくありません"
        return JSONResponse({"result": "ok", "mic": detail} if ok else {"result": "invalid", "error": detail},
                            status_code=200 if ok else 400)

    @app.get("/api/setup/pdf")
    def setup_pdf(path: str):
        try:
            return launcher.pdf_info(path)
        except Exception as e:
            return JSONResponse({"error": str(e)}, status_code=400)

    @app.post("/api/setup/upload")
    async def setup_upload(request: Request, name: str = "slides.pdf"):
        if launcher is None or session is not None:
            return JSONResponse({"error": "いまは使えません"}, status_code=409)
        try:                                       # 大きさは、読み込む前に確かめる
            if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES:
                return JSONResponse({"error": "ファイルが大きすぎます(200MBまで)"}, status_code=413)
        except ValueError:
            return JSONResponse({"error": "大きさが分かりません"}, status_code=400)
        data = await request.body()
        try:
            return {"path": launcher.save_upload(name, data)}
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)

    @app.post("/api/setup/key")
    def setup_key(body: dict):
        from web.launcher import save_key
        try:
            save_key(body.get("key"))
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        except OSError:
            return JSONResponse({"error": "保存できませんでした(フォルダの書き込み権限を確認してください)"}, status_code=500)
        return {"result": "ok"}

    @app.post("/api/setup/start")
    def setup_start(body: dict):
        if launcher is None or session is not None:
            return JSONResponse({"result": "busy", "error": "すでに始まっています"}, status_code=409)
        result, err = launcher.start(body)
        return JSONResponse({"result": result, "error": err}, status_code=200 if result == "ok" else 400)

    @app.get("/")
    def index():
        return FileResponse(WEB_DIR / "index.html")

    @app.get("/debug")
    def debug():
        return FileResponse(WEB_DIR / "debug.html")

    @app.get("/api/state")
    def get_state():
        return {**state_json(session), "info": info}

    @app.get("/api/mics")
    def get_mics():
        if mic is None:
            return {"enabled": False, "devices": [], "current": None}
        try:
            return {"enabled": True, **mic.snapshot()}
        except Exception as e:
            return {"enabled": True, "devices": [], "current": None, "error": str(e)}

    @app.get("/api/groups/{key}")
    def get_group(key: int):
        """終わったページ(区間)ひとつ分の要点・キーワード。「これまでの要点」で選んだ時に取りに来る"""
        with session.lock:
            groups = session.get_groups()
            for i, g in enumerate(groups):
                if g["key"] == key:
                    return group_json(session, g, i < len(groups) - 1)
        return JSONResponse({"error": "その区間はありません"}, status_code=404)

    @app.get("/api/pages/{n}")
    def get_page(n: int):
        if not 1 <= n <= len(session.deck):
            return JSONResponse({"error": f"{n} 番はありません"}, status_code=404)
        u = session.deck.units[n - 1]
        return {"page": n, "text": session.deck.texts[n - 1], "pdf_page": u["page"] + 1,
                "rect": u["rect"], "title": u["title"], "src": u.get("src", 0)}

    @app.get("/api/pages/{n}/image")
    def get_image(n: int, width: int = 1200):
        if pdf is None or not 1 <= n <= len(session.deck):
            return JSONResponse({"error": "ページがありません"}, status_code=404)
        u = session.deck.units[n - 1]
        return Response(pdf.image(u["page"] + 1, width, src=u.get("src", 0)), media_type="image/jpeg",
                        headers={"Cache-Control": "max-age=3600"})

    @app.get("/api/topic")
    def get_topic():
        """いまの区間(進行中の話題)の、話に多く出た言葉。資料なしの時のキーワード欄に使う"""
        with session.lock:
            groups = session.get_groups()
            if not groups:
                return {"label": None, "keywords": []}
            g = Session_snapshot(groups[-1])
            label = g["label"]
        return {"label": label, "keywords": session.keywords(g)}

    @app.get("/api/pages/{n}/terms")
    def get_terms(n: int, limit: int = 8):
        """そのページの用語(珍しい順)と、授業でそのページの説明中に話に出たか"""
        if not 1 <= n <= len(session.deck):
            return JSONResponse({"error": "ページがありません"}, status_code=404)
        import config
        deck = session.deck
        with session.lock:
            spoken = " ".join(x["text"] for x in session.spans if x["page"] == n - 1)
        terms = [t for t in deck.terms[n - 1]
                 if len(t) >= 3 and deck.term_idf[t] >= config.TERM_MIN_IDF]
        terms.sort(key=lambda t: deck.term_idf[t] * (1 + 0.1 * len(t)), reverse=True)
        picked = []
        for t in terms:                                   # 長い用語に含まれる短い用語は省く
            if not any(t in p for p in picked):
                picked.append(t)
        picked = picked[:limit]
        unit = deck.units[n - 1]

        def where(t):
            """用語がスライドのどこにあるか(レジュメの項目なら、その項目の範囲の中だけ)"""
            if not pdf or t not in spoken:
                return []
            rs = pdf.rects(unit["page"] + 1, t, src=unit.get("src", 0))
            box = unit.get("rect")
            if box:
                rs = [r for r in rs if r[1] >= box[1] - 0.01 and r[3] <= box[3] + 0.01]
            return rs
        out = [{"term": t, "spoken": t in spoken, "rects": where(t)} for t in picked]
        return {"page": n, "terms": out}

    @app.post("/api/command")
    async def command(body: dict):
        # 録音側の処理で鍵が長く使われていても、画面が固まらないように、6秒で一度返事をする
        # (操作そのものは、裏で続けて実行される)
        try:
            return await asyncio.wait_for(asyncio.to_thread(run_command, body), 6)
        except asyncio.TimeoutError:
            print("⚠️  画面の操作が6秒以上待たされています(録音側の処理が重いようです)")
            return JSONResponse({"result": "busy", "status": status_json(session)}, status_code=202)

    def run_command(body):
        a = body.get("action")
        if a == "pause":
            result = session.set_pause(True)
        elif a == "resume":
            result = session.set_pause(False)
        elif a == "toggle_pause":
            result = session.set_pause(not session.paused.is_set())
        elif a == "off":
            result = session.set_off()
        elif a == "split":
            result = session.split_topic()
        elif a == "page":
            try:
                result = session.set_page(int(body.get("page")) - 1)
            except (TypeError, ValueError):
                result = "invalid"
        elif a == "speed":
            try:
                result = "ok" if session.set_speed(int(body.get("seconds"))) else "invalid"
            except (TypeError, ValueError):
                result = "invalid"
        elif a == "ai":
            result = session.request_live_ai()
        elif a == "mic":
            if mic is None:
                return JSONResponse({"result": "unavailable", "error": "マイクは切り替えられません"}, status_code=400)
            try:
                ok, detail = mic.select(int(body.get("device")))
            except (TypeError, ValueError):
                ok, detail = False, "マイクの番号が正しくありません"
            if not ok:
                return JSONResponse({"result": "invalid", "error": detail}, status_code=400)
            return JSONResponse({"result": "ok", "mic": detail, "status": status_json(session)})
        elif a == "finish":
            # 最後の要約を待つと時間がかかるので、裏で終了処理をする(済んだら "finished" が届く)
            if session.shutting_down:
                result = "same"
            else:
                def work():
                    session.finish()
                    if on_finished:
                        on_finished()
                threading.Thread(target=work, daemon=True).start()
                result = "ok"
        else:
            return JSONResponse({"result": "unknown", "error": f"知らない操作です:{a}"},
                                status_code=400)
        code = 400 if result == "invalid" else 200
        return JSONResponse({"result": result, "status": status_json(session)}, status_code=code)

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        if not local_request_ok(websocket.headers):
            await websocket.close(code=1008)      # このパソコンの中のページ以外からは使えない
            return
        if session is None:
            await websocket.close(code=1013)      # まだ授業が始まっていない
            return
        await websocket.accept()
        q = asyncio.Queue()
        hub.add(q)

        async def watch():           # 画面側が閉じた/サーバーが止まる時に気づくための見張り
            try:
                while True:
                    await websocket.receive_text()
            except Exception:
                pass

        watcher = asyncio.create_task(watch())
        try:
            # 状態の組み立ては別スレッドで(録音側が鍵を持っていても、サーバー全体が止まらないように)
            state = await asyncio.to_thread(state_json, session)
            await websocket.send_json({"type": "hello", **state, "info": info})
            while True:
                getter = asyncio.create_task(q.get())
                done, _ = await asyncio.wait({getter, watcher}, return_when=asyncio.FIRST_COMPLETED)
                if watcher in done:
                    getter.cancel()
                    break
                await websocket.send_json(getter.result())
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            watcher.cancel()
            hub.remove(q)

    static = WEB_DIR / "static"
    if static.exists():
        app.mount("/static", StaticFiles(directory=static), name="static")
    return app
