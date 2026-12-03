"""
講義トラッカーの設定(ここを変えれば挙動が変わる)

APIキーなどの秘密の値は、このファイルではなく同じフォルダの .env に書く
(.env.example をコピーして .env を作る)。
"""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _load_dotenv(path):
    """.env の「名前=値」を環境変数に読み込む(すでに設定されている値は上書きしない)"""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


_load_dotenv(BASE_DIR / ".env")

# ---- 録音・文字起こし ----
CHUNK_SECONDS = 25        # 何秒ごとに録音して文字起こしするか(起動時に授業のスピードで決まる)
CHUNK_MIN, CHUNK_MAX = 20, 30   # 区切りの下限・上限(秒)
SPEED_PRESETS = {"1": 20, "2": 25, "3": 30}   # 1=速い(スライドがどんどん進む) 2=ふつう 3=ゆっくり
SAMPLE_RATE = 16000       # Whisperが期待する音声のサンプリングレート
LANGUAGE = "ja"           # 講義の言語("en" にすれば英語の講義)
WHISPER_BACKEND = "auto"  # 文字起こしエンジン:"auto"(自動)/"mlx"(Apple Silicon の Mac)/"faster"(Windows・Intel Mac など)
WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo"   # mlx のときのモデル
FASTER_MODEL = "large-v3-turbo"   # faster のときのモデル。遅いPCなら "small"(精度は下がる)
FASTER_DEVICE = "auto"    # "auto"(NVIDIAのGPUがあれば使う)/"cpu"/"cuda"
EMBED_MODEL = "paraphrase-multilingual-MiniLM-L12-v2"
SILENCE_THRESHOLD = 0.005 # これより静かなら「無音」とみなしてスキップ
INPUT_DEVICE = None       # 使うマイクの番号。None = Macの標準の入力
                          # 番号は `python cli.py --devices` で一覧表示できる
USE_PROMPT = True         # 文字起こしに「出てきそうな専門用語」を教える
PROMPT_CHARS = 120        # 教える用語の文字数の上限(多すぎるとWhisperが混乱する)
AUTO_CORRECT_TERMS = True # スライドの用語と1文字だけ違う聞き間違いを自動で直す
HOMOPHONES = [("障害", "生涯"), ("公用", "効用"), ("経列", "系列")]
                          # よくある同じ読みの聞き間違い(間違い, 正しい)。正しい方だけが資料にある時に直す

# ---- 資料の種類 ----
DECK_MODE = "auto"        # "auto"(自動で見分ける)/"slides"(1ページ=1枚のスライド)/"sections"(レジュメを項目ごとに区切る)
RESUME_MIN_CHARS = 300    # 自動判定:縦長で、1ページあたりこれ以上の文字があれば「レジュメ」とみなす
SECTION_MIN_CHARS = 40    # レジュメの項目がこれより短ければ(見出しだけ等)、次の項目にくっつける
SECTION_MAX_CHARS = 700   # 見出しがないまま長く続く時は、この文字数で区切る
SPARSE_PAGES = 3          # ユニットがこれ以下の資料は「スライド外」の判定をしない(ほぼ全部スライド外になるため)

# ---- 話題の自動区切り(資料なし・ページの少ない資料で、長い区間を話題ごとに分ける)----
TOPIC_SPLIT = True        # False にすると、話題では区切らない(ページの切り替わりだけで区切る)
TOPIC_MIN_SEC = 180       # 1つの話題の最短の長さ(秒)。これより短くは区切らない
TOPIC_MAX_SEC = 900       # 1つの話題がこれより長く続いたら、区切る(秒)
TOPIC_RECENT = 6          # 話題の中心を、直近いくつの発言から作るか
TOPIC_Z = 1.0             # 区切りの厳しさ:これまでの「似ている度」の平均から、標準偏差の何倍下回ったら別の話題か
TOPIC_SIM = 0.45          # 授業の最初(比べる材料が少ない間)に使う、似ている度の基準
TOPIC_WARMUP = 8          # 何回分の材料がたまったら、授業ごとの基準(平均・標準偏差)に切り替えるか

# ---- ページ判定 ----
TOP_K = 3                 # 候補スライドを何枚表示するか
WINDOW = 3                # 安定判定:直近いくつのスパンを見るか
MIN_WINS = 2              # 安定判定:そのうち何回1位なら確定するか
                          # ※ 近くないページへのジャンプは WINDOW 回すべて1位が必要

# 「講義は順番に進む」前提の優遇(スコアに足す点数)
AHEAD_PAGES = 3           # 今のページの何ページ先までを「近い」とみなすか
BONUS_CURRENT = 0.06      # 今のページへの加点(一番大きく:今のページに粘らせる)
BONUS_AHEAD = 0.03        # 次の AHEAD_PAGES ページへの加点
BONUS_BEHIND = 0.02       # 1つ前のページへの加点(先生が戻って説明する時用)

# 「スライドに沿っていない話」の検出(雑談・脱線・質疑など。無理にページへ結びつけない)
OFF_SLIDE_DETECT = True   # False にすると、常にどれかのページに結びつける
OFF_COS = 0.45            # スライドへの類似度の最高値がこれ未満で、かつ用語が1つも出ていなければ「スライド外」
                          # ※ スライド外なのにページに付くなら上げる、スライドの話なのにスライド外になるなら下げる
OFF_STREAK = 2            # 何スパン続けて「スライド外」なら、スライド外に切り替えるか
TERM_MIN_IDF = 1.0        # 「スライドの用語が話に出た」と数える用語の珍しさの下限
MIN_JUDGE_CHARS = 15      # これより短い発言は、判定の材料にしない(相づちだけ等)

# 先生が口にしたスライド番号(「34枚目のスライドに進んでください」など)で、すぐにページを切り替える
SPOKEN_PAGE = True        # False にすると使わない
SLIDE_NUMBER_OFFSET = 0   # 「N枚目」と PDF のページ番号のずれ(表紙が数えられていない資料なら 1 など)
DETOUR_SPANS = 12         # 遠くのページへ寄り道した時、元のページを何発言ぶん覚えておくか

# 迷子からの復帰:似たスライドが続いて1位がばらばらになり、どのページも確定できない時の救済
RESCUE = True             # False にすると使わない
RESCUE_AFTER = 3          # 今のページが上位に入らないことが何回続いたら救済するか
RESCUE_WINDOW = 3         # 直近いくつの発言のスコアを合計するか
RESCUE_AHEAD = 3          # 今のページの何ページ先までを移り先の候補にするか

# ---- 要点・表示 ----
SHOW_LIVE_TEXT = True     # 区切りごとの文字起こしも画面に出すか
SUMMARY_SENTENCES = 3     # 要点として抜き出す文の数
KEYWORDS = 6              # キーワードとして表示する用語の数
RECAP_PAGES = 2           # 振り返りで表示する直近ページ数
MAX_SENT_LEN = 110        # これより長い文は「、」などで区切る
MIN_SENT_LEN = 8          # これより短い文は要点の候補から外す
REDUNDANCY = 0.4          # 似た文を重複して選ばない強さ(0で無効、大きいほど厳しい)

# ---- AI要約(任意)----
AI_SUMMARY = True         # False にすると、AIを完全に使えなくする(管理者が外部送信を禁止したい時用)
AI_DEFAULT = False        # AI要約を「始める時の初期値」にするか。公開版の標準はオフ(何も外へ送らない)
                          # 使う人だけが、画面の「AI要約」にチェックを入れる(自分のAPIキーが必要)
AI_PROVIDER = os.environ.get("AI_PROVIDER", "gemini")   # "gemini" か "openai"(Groq などOpenAI互換)
GEMINI_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash-lite"]
                          # 左から順に試す。無料枠の上限などで失敗したら次のモデルへ
OPENAI_BASE_URL = os.environ.get("LLM_BASE_URL", "https://api.groq.com/openai/v1")
OPENAI_MODEL = os.environ.get("LLM_MODEL", "")
AI_MIN_INTERVAL = 6       # AIを呼ぶ最低間隔(秒)。無料枠の「1分あたりの回数」を超えないため
AI_TIMEOUT = 60           # AIの返事を待つ最大秒数
AI_RETRY_WAIT = 15        # 混雑(429など)のとき、同じモデルで再試行するまで待つ秒数
MIN_CHARS_FOR_AI = 80     # 書き起こしがこれより短いページはAIに送らない
FINISH_AI_WAIT = 90       # 終了時、最後のページのAI要約を待つ最大秒数

# ---- 保存 ----
NOTES_DIR = BASE_DIR / "notes"   # ノート(.md)と記録(.json)の保存先
