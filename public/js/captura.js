// Lotes de unos 80 ms a 16 kHz. El sonido del micro nunca vuelve al altavoz.
class CapturaPilas extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(Math.round(sampleRate * 0.08));
    this.n = 0;
  }
  process(entradas) {
    const canal = entradas[0]?.[0];
    if (!canal) return true;
    for (const muestra of canal) {
      this.buffer[this.n++] = muestra;
      if (this.n === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('captura-pilas', CapturaPilas);
