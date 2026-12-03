// マイクの録音(ブラウザの中だけ)。録音は止めずに続け、Whisper 用の 16kHz の音に直してためておく
const RATE = 16000;

// 録音の部品(AudioWorklet)は、別のファイル(mic-worklet.js)。CSP で blob: を許さなくて済むように

// マイクの一覧。Chrome の「既定」「通信」は本物のマイクの別名なので一覧から外し、
// 「既定」が指している本物のマイクに default の印を付ける(同じマイクが2回並ばないように)
const ALIAS_PREFIX = /^(既定|デフォルト|Default|通信|Communications)\s*-\s*/i;
export async function listMics() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  const labeled = all.some((d) => d.label);
  const defLabel = (all.find((d) => d.deviceId === "default") || {}).label || "";
  const target = defLabel.replace(ALIAS_PREFIX, "");
  let real = all.filter((d) => d.deviceId !== "default" && d.deviceId !== "communications");
  if (!real.length) real = all;
  const out = real.map((d, i) => ({ index: i, id: d.deviceId, name: d.label || `マイク ${i + 1}`,
                                    default: labeled ? (target ? d.label === target : i === 0) : i === 0 }));
  if (labeled && !out.some((d) => d.default) && out.length) out[0].default = true;
  return { devices: out, labeled };
}

export async function askPermission() {
  const s = await navigator.mediaDevices.getUserMedia({ audio: true });
  s.getTracks().forEach((t) => t.stop());
}

export class Mic {
  constructor() { this.parts = []; this.length = 0; this.waiter = null; this.pos = 0; this.acc = 0; this.accN = 0; this.ctx = null; }

  async open(deviceId) {
    await this.close();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: 1,
               echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
    try {
      await this._connect();
    } catch (e) {                                // 途中で失敗したら、マイクを確実に放す
      await this.close();
      throw e;
    }
    return this.name;
  }

  async _connect() {
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule(new URL("./mic-worklet.js", import.meta.url));
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "lt-tap");
    this.node.port.onmessage = (e) => this._push(e.data);
    src.connect(this.node);
    const mute = this.ctx.createGain(); mute.gain.value = 0;   // 出力はしない(つながっていないと止まるブラウザがある)
    this.node.connect(mute).connect(this.ctx.destination);
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.ratio = this.ctx.sampleRate / RATE;
    const track = this.stream.getAudioTracks()[0];
    this.name = track ? track.label : "マイク";
    this.deviceId = track && track.getSettings ? track.getSettings().deviceId || deviceId : deviceId;
    track.onended = () => { this.ended = true; if (this.waiter) this.waiter.reject(new Error("マイクが使えなくなりました")); };
    this.ended = false;
  }

  get isOpen() { return !!this.stream; }

  // 元の音(44.1kHz・48kHz など)を、区間の平均で 16kHz に直す
  _push(x) {
    const buf = new Float32Array(Math.ceil(x.length / this.ratio) + 1);   // 配列を伸ばしながら作るより軽い
    let n = 0;
    for (let i = 0; i < x.length; i++) {
      this.acc += x[i]; this.accN++;
      this.pos += 1;
      if (this.pos >= this.ratio) { buf[n++] = this.acc / this.accN; this.acc = 0; this.accN = 0; this.pos -= this.ratio; }
    }
    if (!n) return;
    const out = buf.subarray(0, n);
    this.parts.push(out);
    this.length += n;
    const keep = RATE * 120;                         // 2分より古い音は捨てる(処理が追いつかない時)
    while (this.length - this.parts[0].length > keep) this.length -= this.parts.shift().length;
    this._check();
  }

  _check() {
    if (this.waiter && this.length >= this.waiter.n) {
      const w = this.waiter; this.waiter = null;
      w.resolve(this._take(w.n));
    }
  }

  _take(n) {
    const out = new Float32Array(n);
    let k = 0;
    while (k < n) {
      const p = this.parts[0];
      const m = Math.min(p.length, n - k);
      out.set(p.subarray(0, m), k);
      k += m;
      if (m === p.length) this.parts.shift(); else this.parts[0] = p.subarray(m);
    }
    this.length -= n;
    return out;
  }

  // たまっている音の秒数(処理が追いついていない目安)
  get backlog() { return this.length / RATE; }

  // seconds 秒ぶんの音がたまったら返す。cancel() で null を返す
  take(seconds) {
    const n = Math.round(seconds * RATE);
    if (this.ended) return Promise.reject(new Error("マイクが使えなくなりました"));
    if (this.length >= n) return Promise.resolve(this._take(n));
    return new Promise((resolve, reject) => { this.waiter = { n, resolve, reject }; });
  }
  cancel() { if (this.waiter) { const w = this.waiter; this.waiter = null; w.resolve(null); } }
  clear() { this.parts = []; this.length = 0; }

  async close() {
    this.cancel();
    if (this.node) { try { this.node.port.onmessage = null; this.node.disconnect(); } catch (e) { /* すでに切れている */ } this.node = null; }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());   // マイクを放す(ブラウザのマイク使用中の表示も消える)
    if (this.ctx) { try { await this.ctx.close(); } catch (e) { /* すでに閉じている */ } }
    this.stream = null; this.ctx = null;
    this.clear();
  }
}

// 模擬のマイク(テスト用):すぐに「話し声らしい音」を返す
export class MockMic {
  constructor(delay = 150, name = "模擬マイク") { this.name = name; this.backlog = 0; this.delay = delay; this.isOpen = true; }
  async open() { return this.name; }
  async take(seconds) {
    await new Promise((r) => setTimeout(r, this.delay));
    if (this.cancelled) { this.cancelled = false; return null; }
    const a = new Float32Array(Math.round(seconds * RATE));
    for (let i = 0; i < a.length; i++) a[i] = (Math.random() - 0.5) * 0.2;
    return a;
  }
  cancel() { this.cancelled = true; }
  clear() {}
  async close() {}
}
