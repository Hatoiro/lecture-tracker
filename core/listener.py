"""裏側で動き続ける係:録音 → 文字起こし → Session に渡す"""

import threading
import time

import numpy as np

import config


MIC_ZERO_HELP = ("マイクから音がまったく届いていません。Mac では、このプログラムを動かしているアプリ(ターミナル)に"
                 "マイクの使用が許可されていないと、こうなります。システム設定 → プライバシーとセキュリティ → マイク で"
                 "「ターミナル」をオンにして、ターミナルを終了してから講義トラッカーを開き直してください。")

class EndOfStream(Exception):
    """録音ファイルの再生で、最後まで読み終わったときに record() が投げる"""


class Listener:
    """record(seconds) -> 音声, transcribe(audio, prompt) -> 文字 を受け取って動く
    (テストや再生モードでは、ここに本物のマイク以外を渡せる)
    on_audio(audio):録音した音声を受け取る関数(録音の保存用。なくてもよい)"""

    def __init__(self, session, record, transcribe, sleep=time.sleep, on_audio=None):
        self.session = session
        self.record = record
        self.transcribe = transcribe
        self.sleep = sleep
        self.on_audio = on_audio
        self.stopped = threading.Event()
        self.finished = threading.Event()   # 最後まで再生し終えた(録音ファイルの場合)
        self.thread = None

    def _check_load(self, t_asr, t_judge, chunk):
        """処理が重いと、その間の音声が録れない。区切りの半分以上かかっていたら、一度だけ知らせる"""
        self.slow = getattr(self, "slow", 0)
        if t_asr + t_judge > chunk * 0.5:
            self.slow += 1
            if self.slow in (3, 30):        # たまたまではなく、続いた時だけ
                print(f"⚠️  処理が重くなっています(文字起こし {t_asr:.1f}秒 + 判定 {t_judge:.1f}秒 / 区切り {chunk}秒)。"
                      "この間の音声は録れません。他のアプリを閉じるか、config.py の FASTER_MODEL を \"small\" にしてください"
                      "(Apple Silicon の Mac では WHISPER_MODEL)")
                self.session.emit("slow", asr=round(t_asr, 1), judge=round(t_judge, 1), chunk=chunk)
        else:
            self.slow = 0

    def start(self):
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def stop(self):
        self.stopped.set()

    def run(self):
        s = self.session
        mic_failures = 0
        zero_run = 0                           # 音がまったく入っていない録音が続いた回数
        quiet_sec = 0.0                        # 小さすぎる音が続いた秒数
        while not self.stopped.is_set() and not s.shutting_down:
            if s.paused.is_set():              # 手動で一時停止中:マイクも使わず待つ
                self.sleep(0.3)
                continue
            epoch = s.pause_epoch
            try:
                audio = self.record(s.chunk_seconds)
                mic_failures = 0
            except EndOfStream:
                self.finished.set()
                return
            except Exception as e:             # マイクを開けない(PortAudioErrorなど)
                s.emit("mic_error", error=str(e), first=(mic_failures % 12 == 0))
                mic_failures += 1              # ↑ 最初と、1分ごとにだけ案内を出す
                self.sleep(5)
                continue
            if epoch != s.pause_epoch or s.paused.is_set():
                continue                       # 録音中に一時停止された:この録音は捨てる
            if self.on_audio:
                try:
                    self.on_audio(audio)
                except Exception as e:
                    print(f"⚠️  録音の保存に失敗しました:{e}")
            level = np.abs(audio)
            if level.size and level.max() == 0:
                # 完全な無音は、マイクの使用が許可されていない時に起きる(macOS ではエラーにならず、無音が返る)
                zero_run += 1
                if zero_run == 2 or (zero_run > 2 and zero_run % max(1, round(60 / s.chunk_seconds)) == 0):
                    s.emit("mic_error", first=True, title="マイクの音が届いていません",
                           error=MIC_ZERO_HELP)
                s.emit("silence")
                continue
            zero_run = 0
            if level.mean() < config.SILENCE_THRESHOLD:
                quiet_sec += s.chunk_seconds
                if quiet_sec >= 60 and (quiet_sec - s.chunk_seconds) < 60:   # 1分続いたら1回だけ知らせる
                    s.emit("mic_error", first=True, title="音が小さく、文字起こしできていません",
                           error="1分ほど、ほとんど音が入っていません。先生の声が届く場所か、"
                                 "画面の「マイク」欄で正しいマイクが選ばれているかを確認してください。")
                s.emit("silence")
                continue
            quiet_sec = 0.0
            t0 = time.time()
            text = self.transcribe(audio, s.whisper_prompt())
            t1 = time.time()
            s.handle_transcript(text, epoch)
            self._check_load(t1 - t0, time.time() - t1, s.chunk_seconds)
