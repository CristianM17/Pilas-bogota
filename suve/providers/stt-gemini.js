// SUVE Provider — Gemini Multimodal Audio STT (adaptador intercambiable).
const { BaseSTTProvider } = require('../interfaces');

class GeminiSTTProvider extends BaseSTTProvider {
  constructor({ transcribeFn, isAvailableFn } = {}) {
    super('gemini', { supportsRealtime: false, supportsKeyterms: true, maxKeyterms: 150 });
    this._transcribeFn = transcribeFn;
    this._isAvailableFn = isAvailableFn;
  }

  isAvailable() {
    return Boolean(this._transcribeFn && (this._isAvailableFn ? this._isAvailableFn() : true));
  }

  async transcribeBuffer(audioBuffer, { mimeType = 'audio/wav', keyterms = [], promptExtra = '', signal = null } = {}) {
    if (!this.isAvailable()) return { ok: false, provider: 'gemini', error: 'Gemini STT no disponible', text: '' };
    const vocabHint = keyterms.length ? `Vocabulario prioritario: ${keyterms.slice(0, 60).join(', ')}.` : '';
    const extra = [promptExtra, vocabHint].filter(Boolean).join(' ');
    return this._transcribeFn({ buffer: audioBuffer, mimeType, promptExtra: extra, signal });
  }
}

module.exports = { GeminiSTTProvider };
