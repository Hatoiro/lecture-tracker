// numpy / Python の小さな代わり
export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export const norm = (a) => Math.sqrt(dot(a, a));
export const meanVec = (vs) => {
  const out = new Float64Array(vs[0].length);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i];
  for (let i = 0; i < out.length; i++) out[i] /= vs.length;
  return out;
};
export const unit = (v) => { const n = norm(v) + 1e-9; return Array.from(v, (x) => x / n); };
export const matVec = (m, q) => m.map((row) => dot(row, q));
export const argmax = (a) => { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; };
// np.argsort(x)[::-1]:昇順の安定な並び(同点は番号の小さい順)を、逆にしたもの
export const argsortDesc = (a) => a.map((v, i) => i).sort((i, j) => a[i] - a[j] || i - j).reverse();
export const minmax = (x) => {
  const lo = Math.min(...x), hi = Math.max(...x), r = hi - lo;
  return r > 1e-9 ? x.map((v) => (v - lo) / r) : x.map(() => 0);
};
export const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
export const std = (x) => { const m = mean(x); return Math.sqrt(mean(x.map((v) => (v - m) ** 2))); };
// Python の re.findall と同じ(グループなしの正規表現)
export const findall = (re, s) => [...s.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))].map((m) => m[0]);
export const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);
export const hasDigit = (s) => /\p{Nd}/u.test(s);
// Python の文字列比較(コードポイント順)
export const pyCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const sortedSet = (arr) => [...new Set(arr)].sort(pyCmp);
// 日時:Python の isoformat(timespec="seconds")と同じ「ローカル時刻・タイムゾーンなし」
const p2 = (n) => String(n).padStart(2, "0");
export const iso = (d) => d ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` : null;
export const hms = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
export const round = (x, n) => { const f = 10 ** n; return Math.round(x * f) / f; };
