// SUVE Provider — Whisper / Faster-Whisper local (adaptador intercambiable sin nube).
const { BaseSTTProvider } = require('../interfaces');

class WhisperSTTProvider extends BaseSTTProvider {
  constructor({ transcribeWhisperFn, serverUrl = '', fetchImpl = fetch, isAvailableFn = null, clock = Date.now } = {}) {
    super('whisper', { supportsRealtime: false, supportsKeyterms: true, maxKeyterms: 80 });
    this._transcribeWhisperFn = transcribeWhisperFn;
    this.serverUrl = serverUrl;
    this.fetch = fetchImpl;
    this._isAvailableFn = isAvailableFn;
    this.clock = clock;
  }

  isAvailable() {
    if (this.serverUrl) return true;
    return Boolean(this._transcribeWhisperFn && (this._isAvailableFn ? this._isAvailableFn() : true));
  }

  async transcribeBuffer(audioBuffer, { mimeType = 'audio/wav', keyterms = [], promptExtra = '', signal = null } = {}) {
    if (this.serverUrl) {
      const t0 = this.clock();
      const form = new FormData();
      form.append('file', new Blob([audioBuffer], { type: mimeType }), 'audio.wav');
      form.append('language', 'es');
      if (keyterms.length || promptExtra) {
        form.append('prompt', [keyterms.slice(0, 40).join(', '), promptExtra].filter(Boolean).join('. '));
      }
      try {
        const res = await this.fetch(this.serverUrl, { method: 'POST', body: form, signal: signal || AbortSignal.timeout(15000) });
        const json = await res.json().catch(() => ({}));
        const text = String(json.text || '').trim();
        return { ok: res.ok, provider: 'faster-whisper', ms: this.clock() - t0, text, silence: !text };
      } catch (error) {
        return { ok: false, provider: 'faster-whisper', ms: this.clock() - t0, error: error.message, text: '' };
      }
    }
    if (!this._transcribeWhisperFn) return { ok: false, provider: 'whisper', error: 'Whisper local no disponible', text: '' };
    const extra = [keyterms.slice(0, 30).join(', '), promptExtra].filter(Boolean).join('. ');
    return this._transcribeWhisperFn(audioBuffer, mimeType, extra);
  }
}

module.exports = { WhisperSTTProvider };
