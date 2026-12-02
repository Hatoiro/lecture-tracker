# Python 版とブラウザ版の判定が一致するかの確認

同じ発言・同じ(簡易な)ベクトルを両方に流し、ページ・話題・ノートの中身が一致するかを比べる。

```
cd tests/equivalence
for c in small medium big; do
  PYTHONHASHSEED=0 python3 run_py.py $c.json && node run_js.mjs $c.json
  PYTHONHASHSEED=0 python3 run_py.py $c.json nd && node run_js.mjs $c.json nd   # 資料なし
done
python3 gen.py   # 架空の授業を作り直す時
python3 cmp.py small.json medium.json big.json small.json.nd medium.json.nd big.json.nd
```
