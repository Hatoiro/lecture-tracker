// マイクの音を少しずつ受け取って、画面側(mic.js)に渡す部品(AudioWorklet)
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) {   // コピーせずに渡して、次の入れ物を用意する
          this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(4096); this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("lt-tap", Tap);
