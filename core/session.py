"""
1回の授業の状態をまとめて持つ(画面に依存しない「中身」)

ターミナル版(cli.py)も、これから作るWeb版も、この Session を使う。
状態が変わると、登録された関数に「イベント」で知らせる:
    session.subscribe(lambda event, data: ...)

イベントの種類:
    "span"       新しい発言を記録した           data: span, decision
    "silence"    無音だった
    "switched"   ページ(またはスライド外)・話題が切り替わった
                 data: page, how("auto"/"spoken"/"manual"/"topic"/"split"), finished(終わった区間), ai_pending
                 ※ spoken = 先生が「34枚目のスライド」などと言ったので切り替えた
                 ※ topic = 同じページ(または資料なし)のまま、話題が変わったので区切った
                 ※ split = 画面の「ここで区切る」で区切った
    "ai_done"    AI要約ができた                data: group, data, mode("finished"/"live")
    "ai_failed"  AI要約に失敗した              data: group, error, mode
    "paused" / "resumed"                       data: break
    "speed"      区切りの長さを変えた           data: seconds
    "mic_error"  マイクを開けなかった           data: error, first
    "finishing"  終了処理を始めた               data: waiting(AI要約を待つか), finished(最後の区間)
    "finished"   終了処理が済んだ(保存済み)     data: notes(保存先)
"""

import threading
import time
from datetime import datetime

import numpy as np

import config
from core import ai as ai_mod
from core.judge import Decision, PageJudge
from core.summary import extract_summary
from core.topics import TopicSegmenter, transcript_keywords


def page_label(page):
    return "スライド外" if page is None else f"p.{page + 1}"


class Session:
    def __init__(self, deck, embedder, start_page=None, chunk_seconds=config.CHUNK_SECONDS,
                 notes_path=None, use_ai=True, ai_call=None, now=datetime.now):
        self.deck = deck
        self.embedder = embedder
        self.judge = PageJudge(deck, start_page)
        self.start_page = start_page
        self.chunk_seconds = chunk_seconds
        self.notes_path = notes_path
        self.now = now
        self.started_at = now()

        self.spans = []            # 発言 {id, time, text, top1, page, topic, off, cos, hits, fixes}
        self.topic = 0             # いまの話題の番号(ページが変わるか、話題が変わると増える)
        self.topics = TopicSegmenter()
        self.breaks = []           # 一時停止 {start, end}
        self.actions = []          # 手動の操作 {time, type: page/off/speed, page/seconds}(再生モードで再現する用)
        self.summary_cache = {}    # 終わった区間の抜き出し要約 {区間の最初の発言id: {"n", "data"}}
        self.kw_cache = {}         # 区間のキーワード {区間の最初の発言id: (発言数, [言葉])}
        self.ai_cache = {}         # 終わった区間のAI要約   {区間の最初の発言id: {"n", "data"}}
        self._next_id = 1
        self._reported = {}        # 「終わった」と知らせた区間 {最初の発言id: 発言数}(二重に知らせないため)

        self.lock = threading.RLock()     # 録音側・操作側・AI側が同時にデータを触らないための鍵
        self.paused = threading.Event()
        self.pause_epoch = 0              # 一時停止するたびに増える(停止をまたいだ録音を捨てるため)
        self.shutting_down = False
        self._finishing = False
        self.done = threading.Event()     # 終了処理(最後の要約・保存)が済んだ
        self._listeners = []

        self.use_ai = use_ai and (ai_call is not None or ai_mod.ai_ready())
        self.ai = None
        if self.use_ai:
            self.ai = ai_mod.AIWorker(self._on_ai_done, self._on_ai_failed, call=ai_call)

        if deck.vecs is None and len(deck):
            deck.vecs = embedder.encode(deck.texts)

    @property
    def has_deck(self):
        return len(self.deck) > 0

    # ---------------- イベント ----------------
    def subscribe(self, fn):
        self._listeners.append(fn)

    def emit(self, event, **data):
        for fn in list(self._listeners):
            try:
                fn(event, data)
            except Exception as e:     # 表示側のエラーで録音が止まらないように
                print(f"⚠️  表示の処理でエラー({event}):{e}")

    def start(self):
        if self.ai:
            self.ai.start()

    # ---------------- 状態の参照 ----------------
    @property
    def confirmed(self):
        return self.judge.confirmed

    @property
    def anchor(self):
        return self.judge.anchor

    def whisper_prompt(self):
        return self.deck.build_prompt(self.anchor)

    def get_groups(self):
        """同じページ・同じ話題が続いている発言をひとまとまり(区間)にする"""
        groups = []
        for s in self.spans:
            if groups and groups[-1]["page"] == s["page"] and groups[-1]["topic"] == s["topic"]:
                groups[-1]["items"].append(s)
            else:
                groups.append({"page": s["page"], "topic": s["topic"], "items": [s]})
        for i, g in enumerate(groups):
            g["key"] = g["items"][0]["id"]
            g["label"] = self._label(groups, i)
        return groups

    def _label(self, groups, i):
        """区間の名前:資料なし →「話題3」/ ページの中で話題が分かれた →「p.2(話題2)」"""
        g = groups[i]
        if not self.has_deck:
            return f"話題{i + 1}"
        k, j = 1, i - 1
        while j >= 0 and groups[j]["page"] == g["page"]:
            k, j = k + 1, j - 1
        base = self.deck.label(g["page"])
        return base if k == 1 else f"{base}(話題{k})"

    def label(self, page):
        return self.deck.label(page) if self.has_deck else "話題"

    def _finish(self, g):
        """区間を「終わった」として扱う。すでに同じ中身で知らせた区間なら None(要約を二重に頼まない)"""
        if self._reported.get(g["key"]) == len(g["items"]):
            return None
        self._reported[g["key"]] = len(g["items"])
        return self.snapshot(g)

    @staticmethod
    def snapshot(g):
        """区間のコピー(あとから元の区間が変わっても影響を受けない)"""
        return {"page": g["page"], "key": g["key"], "items": list(g["items"]),
                "topic": g.get("topic"), "label": g.get("label")}

    @staticmethod
    def group_text(g):
        return " ".join(s["text"] for s in g["items"])

    def group_title(self, g):
        start = g["items"][0]["time"].strftime("%H:%M:%S")
        end = g["items"][-1]["time"].strftime("%H:%M:%S")
        return f"{g.get('label') or self.label(g['page'])}({start}〜{end})"

    def keywords(self, g):
        """区間のキーワード:スライドの用語のうち話に出たもの。足りなければ、話の中に多く出た言葉で補う
        (同じ中身の区間は、1回だけ計算して使い回す。ノートを書き直すたびに全部を計算し直さないため)"""
        hit = self.kw_cache.get(g["key"])
        if hit and hit[0] == len(g["items"]):
            return list(hit[1])
        words = self._keywords(g)
        self.kw_cache[g["key"]] = (len(g["items"]), words)
        return list(words)

    def _keywords(self, g):
        text = self.group_text(g)
        words = self.deck.keywords(g["page"], text) if self.has_deck else []
        if len(words) < config.KEYWORDS:
            others = [self.group_text(x) for x in self.get_groups() if x["key"] != g["key"]]
            for w in transcript_keywords(text, others):
                if len(words) >= config.KEYWORDS:
                    break
                if not any(w in x or x in w for x in words):
                    words.append(w)
        return words

    def summary(self, g, finished):
        """抜き出し要約。終わった区間は1回だけ計算して使い回す"""
        entry = self.summary_cache.get(g["key"])
        if finished and entry and entry["n"] == len(g["items"]):
            return entry["data"]
        result = extract_summary([s["text"] for s in g["items"]], g["page"],
                                 self.deck, self.embedder)
        if finished:
            self.summary_cache[g["key"]] = {"n": len(g["items"]), "data": result}
        return result

    def ai_result(self, g):
        """終わった区間のAI要約があれば返す(その後、区間の中身が変わっていたら使わない)"""
        entry = self.ai_cache.get(g["key"])
        return entry["data"] if entry and entry["n"] == len(g["items"]) else None

    # ---------------- 発言の処理(録音側から呼ばれる) ----------------
    def handle_transcript(self, text, epoch=None):
        """文字起こし1回分を受け取って、判定・記録する。記録しなかったら None"""
        if not text:
            return None
        fixes = []
        if config.AUTO_CORRECT_TERMS and self.has_deck:
            text, fixes = self.deck.fix_terms(text, self.anchor)
        q = np.asarray(self.embedder.encode(text), dtype=float)
        raw = self.deck.vecs @ q if self.has_deck else None

        finished, ai_pending, how = None, False, None
        with self.lock:
            if self.shutting_down:
                return None
            if epoch is not None and (epoch != self.pause_epoch or self.paused.is_set()):
                return None                  # 文字起こし中に一時停止された:この発言は捨てる

            if self.has_deck:
                d = self.judge.judge(text, raw)
            else:                            # 資料なし:ページの判定はせず、話題の区切りだけ
                d = Decision(None, [], np.zeros(0), 0.0, 0, len(text) < config.MIN_JUDGE_CHARS,
                             False, False, None)
            span = {"id": self._next_id, "time": self.now(), "text": text,
                    "top1": d.top1, "page": d.confirmed, "topic": self.topic, "off": d.off_span,
                    "cos": round(d.cos_max, 3), "hits": d.hits, "fixes": fixes,
                    "spoken": d.spoken, "reason": d.reason,
                    "best": [(p, round(float(d.scores[p]), 3)) for p in d.best]}
            self._next_id += 1
            self.spans.append(span)

            if d.switched:
                if d.confirmed is None:
                    # さかのぼって、スライド外だった発言をスライド外側へ移す
                    for s in self.spans[-config.OFF_STREAK:]:
                        if s["off"]:
                            s["page"] = None
                elif d.reason != "spoken":
                    # 直近の「新ページが1位だった発言」をさかのぼって新ページ側へ移す
                    # (先生がスライド番号を言って切り替えた時は、その発言から新ページとする)
                    for s in self.spans[-config.WINDOW:]:
                        if s["top1"] == d.confirmed and not s["off"]:
                            s["page"] = d.confirmed
                # ページが変わったら、話題も新しくする(移した発言も、新しい話題に入れる)
                self.topic += 1
                for s in self.spans[-(config.WINDOW + 1):]:
                    if s["page"] == d.confirmed:
                        s["topic"] = self.topic
                self.topics.reset([q], span["time"])
                how = "spoken" if d.reason == "spoken" else "auto"
            elif config.TOPIC_SPLIT and not d.short:
                cut = self.topics.feed(q, text, span["time"])
                if cut:                      # 同じページのまま、話題が変わった
                    self.topic += 1
                    for s in self.spans[-cut:]:
                        if s["page"] == d.confirmed:
                            s["topic"] = self.topic
                    how = "topic"
            if how:
                groups = self.get_groups()
                if len(groups) >= 2:         # 1つ前の区間 = いま終わったページ(またはスライド外・話題)
                    finished = self._finish(groups[-2])
                    ai_pending = finished is not None and self.request_ai(finished, "finished")
            self.write_notes()

        self.emit("span", span=span, decision=d)
        if finished is not None:
            self.emit("switched", page=d.confirmed, how=how,
                      reason=d.reason, finished=finished, ai_pending=ai_pending)
        return span

    # ---------------- 手動の操作(画面側から呼ばれる) ----------------
    def set_page(self, page):
        """ページを手動で確定する。戻り値: "ok" / "same" / "invalid" """
        if not 0 <= page < len(self.deck):
            return "invalid"
        with self.lock:
            if page == self.confirmed:
                return "same"
            groups = self.get_groups()
            finished = self._finish(groups[-1]) if groups else None
            ai_pending = self.request_ai(finished, "finished") if finished else False
            self.judge.set_page(page)
            self.topic += 1
            self.topics.reset(start=self.now())
            self.actions.append({"time": self.now(), "type": "page", "page": page})
            self.write_notes()
        self.emit("switched", page=page, how="manual", finished=finished, ai_pending=ai_pending)
        return "ok"

    def set_off(self):
        """「いまはスライドに沿っていない」と手動で指定する。戻り値: "ok" / "same" """
        with self.lock:
            if self.confirmed is None:
                return "same"
            groups = self.get_groups()
            finished = self._finish(groups[-1]) if groups else None
            ai_pending = self.request_ai(finished, "finished") if finished else False
            self.judge.set_off()
            self.topic += 1
            self.topics.reset(start=self.now())
            self.actions.append({"time": self.now(), "type": "off"})
            self.write_notes()
        self.emit("switched", page=None, how="manual", finished=finished, ai_pending=ai_pending)
        return "ok"

    def split_topic(self):
        """「ここで区切る」:いまの区間を終わりにして、次の発言から新しい話題にする。戻り値: "ok" / "same" """
        with self.lock:
            groups = self.get_groups()
            if not groups or groups[-1]["topic"] != self.topic:
                return "same"                 # まだ新しい話題に発言がない(続けて押した)
            finished = self._finish(groups[-1])
            ai_pending = self.request_ai(finished, "finished") if finished else False
            self.topic += 1
            self.topics.reset(start=self.now())
            self.actions.append({"time": self.now(), "type": "split"})
            self.write_notes()
        self.emit("switched", page=self.confirmed, how="split", finished=finished, ai_pending=ai_pending)
        return "ok"

    def set_pause(self, on):
        """一時停止/再開(休憩・雑談・質疑など)。戻り値: "ok" / "same" """
        with self.lock:
            if on == self.paused.is_set():
                return "same"
            t = self.now()
            if on:
                self.paused.set()
                self.pause_epoch += 1
                self.breaks.append({"start": t, "end": None})
            else:
                self.paused.clear()
                self.breaks[-1]["end"] = t
                self.judge.reset()            # 中断をまたいだ判定は持ち越さない
            self.write_notes()
            brk = dict(self.breaks[-1])
        self.emit("paused" if on else "resumed", **{"break": brk})
        return "ok"

    def set_speed(self, seconds):
        """区切りの長さを変える(次の録音から)。範囲外なら False"""
        if not (config.CHUNK_MIN <= seconds <= config.CHUNK_MAX):
            return False
        with self.lock:
            self.chunk_seconds = seconds
            self.actions.append({"time": self.now(), "type": "speed", "seconds": seconds})
        self.emit("speed", seconds=seconds)
        return True

    # ---------------- AI要約 ----------------
    def request_ai(self, g, mode):
        """この区間のAI要約を依頼する。依頼できたら True(できあがりはイベントで届く)
        mode: "finished"(終わった区間。ノートに保存する) / "live"(進行中。表示だけ)"""
        text = self.group_text(g)
        if not self.ai or len(text) < config.MIN_CHARS_FOR_AI:
            return False
        page = g["page"]
        self.ai.submit({"group": self.snapshot(g), "text": text,
                        "slide_text": self.deck.texts[page] if page is not None else None,
                        "no_deck": not self.has_deck,
                        "key": g["key"], "n": len(g["items"]), "mode": mode})
        return True

    def request_live_ai(self):
        """いまの区間(進行中)を、いまの時点でAI要約する(聞き逃し用)。
        戻り値: "ok" / "unavailable" / "too_short" """
        if not self.ai:
            return "unavailable"
        with self.lock:
            groups = self.get_groups()
            ok = bool(groups) and self.request_ai(groups[-1], "live")
        return "ok" if ok else "too_short"

    def _on_ai_done(self, job, data):
        if job["mode"] == "finished":
            with self.lock:
                self.ai_cache[job["key"]] = {"n": job["n"], "data": data}
                self.write_notes()
        self.emit("ai_done", group=job["group"], data=data, mode=job["mode"])

    def _on_ai_failed(self, job, error):
        self.emit("ai_failed", group=job["group"], error=error, mode=job["mode"])

    # ---------------- 終了 ----------------
    def finish(self, wait=config.FINISH_AI_WAIT, on_wait=None):
        """終了処理:新しい発言の受付を止め、最後の区間もAI要約して、ノートを保存する。
        on_wait:AI要約を待つ前に呼ぶ関数(「要約中…」の表示用)。戻り値: 待ったか"""
        with self.lock:
            if self.done.is_set() or (self.shutting_down and self._finishing):
                return False                          # すでに終了処理済み(または処理中)
            self.shutting_down = True
            self._finishing = True
            if self.breaks and self.breaks[-1]["end"] is None:
                self.breaks[-1]["end"] = self.now()   # 停止中に終了した場合は、そこで中断を閉じる
            groups = self.get_groups()
            last = self._finish(groups[-1]) if groups else None
            waited = last is not None and self.request_ai(last, "finished")
        self.emit("finishing", waiting=waited, finished=last)
        if waited:
            if on_wait:
                on_wait()
            deadline = time.time() + wait
            while self.ai.pending() and time.time() < deadline:
                time.sleep(0.5)
        with self.lock:
            self.write_notes(final=True)
        self.done.set()
        self.emit("finished", notes=str(self.notes_path) if self.notes_path else None)
        return waited

    # ---------------- 保存 ----------------
    def write_notes(self, final=False):
        if self.notes_path is None:
            return
        from core import notes
        notes.write(self, final=final)
