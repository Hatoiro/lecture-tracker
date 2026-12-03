// マイクの録音(ブラウザの中だけ)。録音は止めずに続け、Whisper 用の 16kHz の音に直してためておく
const RATE = 16000;

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("lt-tap", Tap);`;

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
    this.ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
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
    return this.name;
  }

  // 元の音(44.1kHz・48kHz など)を、区間の平均で 16kHz に直す
  _push(x) {
    const out = [];
    for (let i = 0; i < x.length; i++) {
      this.acc += x[i]; this.accN++;
      this.pos += 1;
      if (this.pos >= this.ratio) { out.push(this.acc / this.accN); this.acc = 0; this.accN = 0; this.pos -= this.ratio; }
    }
    if (!out.length) return;
    this.parts.push(Float32Array.from(out));
    this.length += out.length;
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
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx) { try { await this.ctx.close(); } catch (e) { /* すでに閉じている */ } }
    this.stream = null; this.ctx = null;
    this.clear();
  }
}

// 模擬のマイク(テスト用):すぐに「話し声らしい音」を返す
export class MockMic {
  constructor(delay = 150, name = "模擬マイク") { this.name = name; this.backlog = 0; this.delay = delay; }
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
