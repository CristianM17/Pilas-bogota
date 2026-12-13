// SUVE Provider — Google Cloud Text-to-Speech (respaldo intercambiable, listo para credenciales).
const { BaseTTSProvider } = require('../interfaces');

class GoogleTTSProvider extends BaseTTSProvider {
  constructor(config = {}, { fetchImpl = fetch, clock = Date.now } = {}) {
    super('google', { supportsStreaming: false, supportsWebSocket: false, contentType: 'audio/mpeg' });
    this.cfg = config;
    this.fetch = fetchImpl;
    this.clock = clock;
  }

  isAvailable() {
    return Boolean(this.cfg.ttsKey);
  }

  async *synthesizeStream(text, { signal = null, onFirstChunk = null } = {}) {
    if (!this.isAvailable()) throw new Error('GOOGLE_CLOUD_TTS_KEY no configurada');
    const clean = String(text || '').trim();
    if (!clean) return;
    const t0 = this.clock();
    const url = `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(this.cfg.ttsKey)}`;
    const voiceName = this.cfg.ttsVoice || 'es-US-Chirp3-HD-Charon';
    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { text: clean },
        voice: { languageCode: voiceName.slice(0, 5), name: voiceName },
        audioConfig: { audioEncoding: 'MP3', speakingRate: 0.96 }
      }),
      signal: signal || AbortSignal.timeout(10000)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.audioContent) throw new Error(json.error?.message || `Google TTS HTTP ${res.status}`);
    onFirstChunk?.(this.clock() - t0);
    yield Buffer.from(json.audioContent, 'base64');
  }
}

module.exports = { GoogleTTSProvider };
