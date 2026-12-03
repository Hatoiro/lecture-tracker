"""マイクからの録音と、Whisperでの文字起こし

文字起こしのエンジンは、パソコンに合わせて自動で選ぶ(config.WHISPER_BACKEND = "auto"):
  ・Apple Silicon の Mac(M1/M2/M3…) → mlx-whisper(速い)
  ・Windows・Intel の Mac・Linux      → faster-whisper(NVIDIAのGPUがあれば使う。なければCPU)
どちらも、音声はこのパソコンの中だけで文字にする(外へは送らない)。
"""

import platform
import re
import sys

import numpy as np

import config
from core.text import clean_transcript


def is_apple_silicon():
    return sys.platform == "darwin" and platform.machine() == "arm64"


def pick_backend():
    """使う文字起こしエンジン:"mlx" か "faster" """
    b = (config.WHISPER_BACKEND or "auto").lower()
    if b in ("mlx", "faster"):
        return b
    if is_apple_silicon():
        try:
            import mlx_whisper  # noqa: F401
            return "mlx"
        except ImportError:
            pass
    return "faster"


def resample_to_16k(audio, rate):
    """rate Hz で録音した音声を、Whisperが期待する SAMPLE_RATE(16kHz)に変換する"""
    target = config.SAMPLE_RATE
    if rate == target:
        return audio
    if rate % target == 0:                       # 48000 → 16000 など割り切れる場合
        k = rate // target
        n = len(audio) // k * k
        return audio[:n].reshape(-1, k).mean(axis=1).astype("float32")
    x_old = np.arange(len(audio)) / rate         # 44100 など割り切れない場合
    x_new = np.arange(int(len(audio) * target / rate)) / target
    return np.interp(x_new, x_old, audio).astype("float32")


class WavWriter:
    """録音した音声を .wav に書き足していく(16kHz・モノラル。1時間で約115MB)"""

    def __init__(self, path):
        import wave
        from pathlib import Path
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.w = wave.open(str(path), "wb")
        self.w.setnchannels(1)
        self.w.setsampwidth(2)
        self.w.setframerate(config.SAMPLE_RATE)

    def __call__(self, audio):
        pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
        self.w.writeframes(pcm.tobytes())

    def close(self):
        self.w.close()


def load_audio_file(path):
    """録音ファイルを16kHz・モノラルの数値配列にする
    .wav はそのまま読む。.m4a / .mp3 などは ffmpeg が必要(brew install ffmpeg)"""
    from pathlib import Path
    path = Path(path)
    if path.suffix.lower() == ".wav":
        import wave
        with wave.open(str(path), "rb") as w:
            rate, ch, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
            raw = w.readframes(w.getnframes())
        if width == 2:
            x = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768
        elif width == 4:
            x = np.frombuffer(raw, dtype="<i4").astype("float32") / 2147483648
        elif width == 1:
            x = (np.frombuffer(raw, dtype="u1").astype("float32") - 128) / 128
        else:
            raise ValueError(f"対応していない .wav の形式です(1サンプル {width} バイト)")
        if ch > 1:
            x = x.reshape(-1, ch).mean(axis=1)
        return resample_to_16k(x.astype("float32"), rate)
    try:                                               # faster-whisper があれば ffmpeg なしで読める
        from faster_whisper import decode_audio
        return decode_audio(str(path), sampling_rate=config.SAMPLE_RATE).astype("float32")
    except ImportError:
        pass
    try:
        from mlx_whisper.audio import load_audio      # 中で ffmpeg を使う
    except ImportError as e:
        raise RuntimeError(".wav 以外の音声を読むには faster-whisper(または mlx-whisper と ffmpeg)が必要です") from e
    try:
        return load_audio(str(path)).astype("float32")
    except FileNotFoundError as e:
        raise RuntimeError("ffmpeg が見つかりません。`brew install ffmpeg` で入れるか、"
                           ".wav に変換してから使ってください") from e


class AudioFile:
    """録音ファイルを、マイクと同じように「指定秒数ずつ」取り出す(再生モード用)"""

    def __init__(self, path=None, audio=None):
        self.audio = load_audio_file(path) if audio is None else audio
        self.pos = 0

    @property
    def seconds(self):
        return len(self.audio) / config.SAMPLE_RATE

    def record(self, seconds):
        from core.listener import EndOfStream
        if self.pos >= len(self.audio):
            raise EndOfStream()
        n = int(seconds * config.SAMPLE_RATE)
        chunk = self.audio[self.pos:self.pos + n]
        self.pos += n
        return chunk


class Microphone:
    """マイクから一定秒数ずつ録音する"""

    def __init__(self, device=config.INPUT_DEVICE):
        import sounddevice as sd          # 使う時だけ読み込む
        self.sd = sd
        self.device = device

    def record(self, seconds):
        """指定秒数だけ録音して、16kHzの1次元の数値配列で返す
        (マイクが16kHzに対応していなければ、マイク本来の設定で録ってから変換する)"""
        sd = self.sd
        try:
            rate = config.SAMPLE_RATE
            audio = sd.rec(int(seconds * rate), samplerate=rate, channels=1,
                           dtype="float32", device=self.device)
        except Exception:
            info = sd.query_devices(self.device, "input")
            rate = int(info["default_samplerate"])
            audio = sd.rec(int(seconds * rate), samplerate=rate, channels=1,
                           dtype="float32", device=self.device)
        sd.wait()
        return resample_to_16k(audio.flatten(), rate)

    def info(self):
        """いま使うマイクの {name, rate}"""
        d = self.sd.query_devices(self.device, "input")
        return {"name": d["name"], "rate": int(d["default_samplerate"])}

    def list_inputs(self):
        """使えるマイクの一覧 [{index, name, rate, default}]"""
        try:
            default_in = self.sd.default.device[0]
        except Exception:
            default_in = None
        return [{"index": i, "name": d["name"], "rate": int(d["default_samplerate"]),
                 "default": i == default_in}
                for i, d in enumerate(self.sd.query_devices()) if d["max_input_channels"] > 0]


if sys.platform == "win32":
    MIC_HELP_STEPS = [
        "設定 → システム → サウンド → 入力 で、使いたいマイクを選ぶ",
        "設定 → プライバシーとセキュリティ → マイク で、「マイクへのアクセス」と"
        "「デスクトップ アプリがマイクにアクセスできるようにする」をオンにする",
        "ZoomやTeamsなど、マイクを使っている他のアプリを閉じる",
        "画面の「マイク」欄で、別のマイクを選んでみる",
    ]
else:
    MIC_HELP_STEPS = [
        "システム設定 → サウンド → 入力 で、使いたいマイク(「MacBook Proのマイク」など)を選ぶ"
        "(Bluetoothイヤホン・外部ディスプレイ・仮想デバイスが選ばれていると失敗しやすい)",
        "システム設定 → プライバシーとセキュリティ → マイク で、"
        "このプログラムを動かしているアプリ(ターミナルなど)がオンか",
        "ZoomやTeamsなど、マイクを使っている他のアプリを閉じる",
        "画面の「マイク」欄で、別のマイクを選んでみる",
    ]


class Transcriber:
    """音声を文字にする(このパソコンの中で処理する。エンジンは pick_backend() が選ぶ)"""

    def __init__(self, model=None, language=config.LANGUAGE, backend=None):
        self.language = language
        self.backend = backend or pick_backend()
        if self.backend == "mlx":
            import mlx_whisper                # 使う時だけ読み込む
            self.whisper = mlx_whisper
            self.model = model or config.WHISPER_MODEL
            self.label = f"mlx-whisper({self.model.split('/')[-1]})"
        else:
            try:
                from faster_whisper import WhisperModel
            except ImportError as e:
                raise RuntimeError("文字起こしの部品(faster-whisper)が入っていません。"
                                   "はじめる.command / はじめる.bat から起動し直してください") from e
            device, compute = self._device()
            self.model = model or config.FASTER_MODEL
            print(f"   faster-whisper:{self.model}({device}・{compute})"
                  "(初回はモデルのダウンロードに数分かかります)")
            self.fw = WhisperModel(self.model, device=device, compute_type=compute)
            self.beam = 5 if device == "cuda" else 1      # CPUでは速さを優先
            self.label = f"faster-whisper({self.model}・{'GPU' if device == 'cuda' else 'CPU'})"

    @staticmethod
    def _device():
        want = (config.FASTER_DEVICE or "auto").lower()
        if want == "cpu":
            return "cpu", "int8"
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() > 0:
                return "cuda", "float16"
        except Exception:
            pass
        if want == "cuda":
            print("⚠️  NVIDIAのGPUが見つからないので、CPUで動かします")
        return "cpu", "int8"

    def __call__(self, audio, prompt=None):
        """prompt:出てきそうな専門用語の手がかり"""
        prompt = prompt if (prompt and config.USE_PROMPT) else None
        if self.backend == "mlx":
            kwargs = {"initial_prompt": prompt} if prompt else {}
            try:
                result = self.whisper.transcribe(audio, path_or_hf_repo=self.model,
                                                 language=self.language, **kwargs)
            except TypeError:   # 古いmlx-whisperで initial_prompt が使えない場合
                result = self.whisper.transcribe(audio, path_or_hf_repo=self.model,
                                                 language=self.language)
            text = result["text"].strip()
        else:
            segments, _ = self.fw.transcribe(np.asarray(audio, dtype="float32"), language=self.language,
                                             initial_prompt=prompt, beam_size=self.beam,
                                             condition_on_previous_text=False)
            text = "".join(seg.text for seg in segments).strip()
        # 無音に近い部分で、手がかりの文をそのまま出力してしまう現象への備え
        if prompt and text:
            text = strip_prompt_echo(text, prompt)
        return clean_transcript(text)


def strip_prompt_echo(text, prompt):
    """手がかりの文(またはその一部、例:「大学の講義。」)だけを出力した文を取り除く"""
    text = text.replace(prompt, "")
    parts = re.split(r"(?<=[。！？!?])", text)
    return "".join(p for p in parts if not (len(p.strip()) >= 4 and p.strip() in prompt)).strip()
