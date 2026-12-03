// 講義トラッカー(ブラウザ版)の設定。Python 版の config.py と同じ値・同じ意味
export const config = {
  // 録音・文字起こし
  CHUNK_SECONDS: 25, CHUNK_MIN: 20, CHUNK_MAX: 30,
  SAMPLE_RATE: 16000,
  LANGUAGE: "ja",
  SILENCE_THRESHOLD: 0.005,
  AUTO_CORRECT_TERMS: true,
  // よくある同じ読みの聞き間違い[間違い, 正しい]。正しい方だけが資料にある時に直す(Python 版と同じ)
  HOMOPHONES: [["障害", "生涯"], ["公用", "効用"], ["経列", "系列"]],
  USE_PROMPT: true,          // 文字起こしに「出てきそうな専門用語」を教える(Python 版と同じ)
  PROMPT_CHARS: 120,
  // 資料の種類
  DECK_MODE: "auto", RESUME_MIN_CHARS: 300, SECTION_MIN_CHARS: 40, SECTION_MAX_CHARS: 700, SPARSE_PAGES: 3,
  // 話題の自動区切り
  TOPIC_SPLIT: true, TOPIC_MIN_SEC: 180, TOPIC_MAX_SEC: 900, TOPIC_RECENT: 6, TOPIC_Z: 1.0, TOPIC_SIM: 0.45, TOPIC_WARMUP: 8,
  // ページ判定
  TOP_K: 3, WINDOW: 3, MIN_WINS: 2,
  AHEAD_PAGES: 3, BONUS_CURRENT: 0.06, BONUS_AHEAD: 0.03, BONUS_BEHIND: 0.02,
  OFF_SLIDE_DETECT: true, OFF_COS: 0.45, OFF_STREAK: 2, TERM_MIN_IDF: 1.0, MIN_JUDGE_CHARS: 15,
  SPOKEN_PAGE: true, SLIDE_NUMBER_OFFSET: 0, DETOUR_SPANS: 12,
  RESCUE: true, RESCUE_AFTER: 3, RESCUE_WINDOW: 3, RESCUE_AHEAD: 3,
  // 要点・表示
  SUMMARY_SENTENCES: 3, KEYWORDS: 6, MAX_SENT_LEN: 110, MIN_SENT_LEN: 8, REDUNDANCY: 0.4,
  // AI要約(任意。標準はオフ)
  AI_SUMMARY: true, AI_DEFAULT: false,
  GEMINI_MODELS: ["gemini-3.6-flash", "gemini-3.5-flash-lite"],
  AI_MIN_INTERVAL: 6, AI_TIMEOUT: 60, AI_RETRY_WAIT: 15, MIN_CHARS_FOR_AI: 80, FINISH_AI_WAIT: 90,
};
