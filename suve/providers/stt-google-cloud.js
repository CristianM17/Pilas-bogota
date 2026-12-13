// SUVE Provider — Google Cloud Speech-to-Text (adaptador intercambiable, listo para credenciales).
const { BaseSTTProvider } = require('../interfaces');

class GoogleCloudSTTProvider extends BaseSTTProvider {
  constructor(config = {}, { fetchImpl = fetch, clock = Date.now } = {}) {
    super('google', { supportsRealtime: false, supportsKeyterms: true, maxKeyterms: 500 });
    this.cfg = config;
    this.fetch = fetchImpl;
    this.clock = clock;
  }

  isAvailable() {
    return Boolean(this.cfg.sttKey && !this.cfg.sttKey.endsWith('.json'));
  }

  async transcribeBuffer(audioBuffer, { mimeType = 'audio/wav', keyterms = [], signal = null } = {}) {
    if (!this.isAvailable()) {
      return { ok: false, provider: 'google', error: 'GOOGLE_CLOUD_STT_KEY no configurada', text: '' };
    }
    const t0 = this.clock();
    const encoding = mimeType.includes('ogg') ? 'OGG_OPUS' : (mimeType.includes('flac') ? 'FLAC' : 'LINEAR16');
    const url = `https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(this.cfg.sttKey)}`;
    const body = {
      config: {
        encoding,
        sampleRateHertz: 16000,
        languageCode: this.cfg.sttLanguage || 'es-CO',
        enableAutomaticPunctuation: true,
        ...(keyterms.length ? { speechContexts: [{ phrases: keyterms.slice(0, 200), boost: 12 }] } : {})
      },
      audio: { content: audioBuffer.toString('base64') }
    };
    try {
      const res = await this.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal || AbortSignal.timeout(12000)
      });
      const json = await res.json().catch(() => ({}));
      const ms = this.clock() - t0;
      if (!res.ok) return { ok: false, provider: 'google', ms, error: json.error?.message || `HTTP ${res.status}`, text: '' };
      const text = (json.results || []).map((r) => r.alternatives?.[0]?.transcript || '').join(' ').trim();
      return { ok: true, provider: 'google', ms, text, silence: !text };
    } catch (error) {
      return { ok: false, provider: 'google', ms: this.clock() - t0, error: error.message, text: '' };
    }
  }
}

module.exports = { GoogleCloudSTTProvider };
