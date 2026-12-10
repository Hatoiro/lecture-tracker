"""zip 版のサーバーが、ほかのサイトからの通信を断るかの確認。
  python3 tests/security/server_guard.py(lecture-tracker のフォルダで。NG 件数: 0 なら合格)"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from web.server import local_request_ok
H = "127.0.0.1:8765"
cases = [
 ("同じ画面(Origin あり)", {"host": H, "origin": "http://127.0.0.1:8765", "sec-fetch-site": "same-origin"}, True),
 ("同じ画面(GET、Origin なし)", {"host": H, "sec-fetch-site": "same-origin"}, True),
 ("アドレス欄から開く", {"host": H, "sec-fetch-site": "none"}, True),
 ("curl など(見出しなし)", {"host": H}, True),
 ("localhost で開いた画面", {"host": "localhost:8765", "origin": "http://localhost:8765"}, True),
 ("Origin: null(サンドボックス iframe)", {"host": H, "origin": "null"}, False),
 ("別のサイト", {"host": H, "origin": "https://evil.example"}, False),
 ("同じパソコンの別ポート", {"host": H, "origin": "http://127.0.0.1:9911"}, False),
 ("localhost と 127.0.0.1 の取り違え", {"host": H, "origin": "http://localhost:8765"}, False),
 ("Sec-Fetch-Site cross-site(Origin なし。画像など)", {"host": H, "sec-fetch-site": "cross-site"}, False),
 ("Sec-Fetch-Site same-site", {"host": H, "sec-fetch-site": "same-site"}, False),
 ("DNS リバインディング", {"host": "evil.example:8765", "origin": "http://evil.example:8765"}, False),
 ("おかしな Origin", {"host": H, "origin": "file://"}, False),
]
bad = 0
for name, h, want in cases:
    got = local_request_ok(h); ok = got == want; bad += not ok
    print(("OK " if ok else "NG ") + name, got)
from fastapi.testclient import TestClient
from web.server import create_app
c = TestClient(create_app(None, {}), base_url="http://127.0.0.1:8765")
r = c.post("/api/setup/key", content=b'{"key":"x"}', headers={"origin": "http://127.0.0.1:8765"})
print("text なしの POST →", r.status_code); bad += r.status_code != 415
r = c.post("/api/setup/key", content=b'{"key":"x"}', headers={"origin": "http://127.0.0.1:8765", "content-type": "text/plain"})
print("text/plain の POST →", r.status_code); bad += r.status_code != 415
r = c.post("/api/setup/key", json={"key": "x"}, headers={"origin": "null"})
print("Origin null の POST →", r.status_code); bad += r.status_code != 403
r = c.get("/", headers={"sec-fetch-site": "none"})
need = ["content-security-policy", "x-frame-options", "x-content-type-options", "cross-origin-resource-policy", "referrer-policy"]
miss = [k for k in need if k not in r.headers]; print("見出し:", r.status_code, "足りない:", miss); bad += bool(miss)
print("CSP:", r.headers.get("content-security-policy"))
r = c.get("/api/state", headers={"origin": "null"}); print("拒否の返事にも見出し:", r.status_code, "content-security-policy" in r.headers); bad += r.status_code != 403
print("NG 件数:", bad)
sys.exit(1 if bad else 0)
