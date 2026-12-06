// 留学生向け拡張(翻訳・対訳用語集)の設定
export const intlConfig = {
  SOURCE_LANG: "ja",
  TARGET_LANG: "en",                // 訳す言語の既定(設定画面の「訳す言語」で変えられる。LANGS を参照)

  // 用語集
  GLOSSARY_MAX: 200,                // 資料1つあたりの用語の上限
  GLOSSARY_LABELS_ON_SLIDE: 6,      // スライド上に訳のラベルを出す用語の数の上限
  // どの授業にも出る言葉(用語集に入れない)。2文字の漢字語を入れるようにしたので、よく出るものを除く
  STOP_TERMS: [
    "以下", "以上", "場合", "今回", "次回", "前回", "本日", "今日", "授業", "講義", "資料", "参考", "目次", "概要", "内容",
    "説明", "問題", "課題", "例題", "解答", "回答", "質問", "注意", "確認", "復習", "予習", "関係", "方法", "部分", "全体",
    "必要", "可能", "一般", "具体", "重要", "基本", "基礎", "応用", "前提", "結果", "結論", "理由", "目的", "意味", "定義",
    "第一", "第二", "第三", "全員","以外", "同様", "通常", "各自", "提出", "締切", "期限", "出席", "成績", "評価", "教科書",
    "テーマ", "右下", "右上", "左下", "左上", "上下", "左右", "前後", "スライド", "ページ", "レポート", "テスト", "ポイント", "ステップ", "サンプル",
  ],

  // 書き起こしの翻訳
  QUEUE_WARN: 2,                    // たまった件数がこれを超えたら「遅れています」と知らせる
  TRANSLATE_TIMEOUT: 20,            // 端末内の翻訳1件の待ち時間の上限(秒)

  // 軽量モデル(OPUS-MT ja→en)。版(コミット)を固定する。日本語→英語しかないので、英語の時だけ使える
  OPUS_MODEL: "Xenova/opus-mt-ja-en",
  OPUS_REV: "1a906cfaaf7c8f4193f67f5885c082aa6dbd9d16",
  OPUS_SIZE: "約110MB",

  // 外部(Gemini)での翻訳。要約とは別の待ち行列・別のオン/オフ
  GEMINI_TR_MODELS: ["gemini-3.5-flash-lite", "gemini-3.6-flash"],
  GEMINI_TR_TIMEOUT: 12,
};

// 翻訳の設定の選択肢
export const MODES = {
  off:     { label: "オフ", en: "Off", note: "いまの講義トラッカーと同じです" },
  glossary:{ label: "用語集だけ", en: "Glossary only", note: "専門用語の訳だけを出します(文は訳しません)。一番軽い設定です" },
  builtin: { label: "標準:ブラウザ内蔵の翻訳", en: "Built-in translation", note: "Chrome・Edge に入っている翻訳を使います。このパソコンの中で訳します" },
  opus:    { label: "軽量モデル", en: "Light model", note: `内蔵の翻訳が使えない時の代わり(英語だけ)。初回だけダウンロード(${intlConfig.OPUS_SIZE})。このパソコンの中で訳します` },
  gemini:  { label: "外部:Gemini(自分のキー)", en: "External: Gemini", note: "書き起こしの文字が、25秒ごとにあなたのキーで Google に送られます。音声は送りません" },
};

// 訳す言語。[コード(BCP 47), その言語での名前, 日本語での名前, Gemini に伝える英語名]
// 内蔵の翻訳で使えるかは、ブラウザ・パソコンごとに違うので、設定画面で1つずつ確かめる
export const LANGS = [
  ["en", "English", "英語", "English"],
  ["zh", "简体中文", "中国語(簡体字)", "Simplified Chinese"],
  ["zh-Hant", "繁體中文", "中国語(繁体字)", "Traditional Chinese"],
  ["ko", "한국어", "韓国語", "Korean"],
  ["vi", "Tiếng Việt", "ベトナム語", "Vietnamese"],
  ["ne", "नेपाली", "ネパール語", "Nepali"],
  ["id", "Bahasa Indonesia", "インドネシア語", "Indonesian"],
  ["th", "ไทย", "タイ語", "Thai"],
  ["my", "မြန်မာ", "ミャンマー語", "Burmese"],
  ["mn", "Монгол", "モンゴル語", "Mongolian"],
  ["es", "Español", "スペイン語", "Spanish"],
  ["fr", "Français", "フランス語", "French"],
  ["de", "Deutsch", "ドイツ語", "German"],
  ["pt", "Português", "ポルトガル語", "Portuguese"],
];
export const langInfo = (code) => {
  const l = LANGS.find((x) => x[0] === code) || LANGS[0];
  return { code: l[0], native: l[1], ja: l[2], name: l[3] };
};
export const isLang = (code) => LANGS.some((x) => x[0] === code);
// 単語の間に空白を入れない言語(訳の中で用語を探す時・文をつなぐ時に使う)
export const NO_SPACE = (code) => ["zh", "zh-Hant", "ja", "th", "my"].includes(code);
// 軽量モデル(OPUS-MT)がある言語
export const OPUS_LANGS = ["en"];
