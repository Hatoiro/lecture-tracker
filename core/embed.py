"""文章をベクトルにする(意味の近さを測るため)"""

import threading

import config


class Embedder:
    def __init__(self, model_name=config.EMBED_MODEL, model=None):
        if model is None:
            from sentence_transformers import SentenceTransformer   # 重いので使う時だけ読み込む
            model = SentenceTransformer(model_name)
        self.model = model
        self.lock = threading.Lock()   # 録音側・要約側から同時に呼ばれても安全なように

    def encode(self, texts):
        with self.lock:
            return self.model.encode(texts, normalize_embeddings=True)
