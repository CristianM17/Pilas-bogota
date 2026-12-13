// SUVE Provider — Lorenzo TTS (Microsoft Edge Read Aloud, es-CL-LorenzoNeural).
// Conservado como alternativa activa y respaldo para comparación auditiva con ElevenLabs (Sección 31.4).

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { BaseTTSProvider } = require('../interfaces');

class LorenzoTTSProvider extends BaseTTSProvider {
  constructor(config = {}, { createClient = null, clock = Date.now } = {}) {
    super('lorenzo', { supportsStreaming: true, supportsWebSocket: false, contentType: 'audio/mpeg' });
    this.cfg = {
      enabled: config.enabled !== false,
      voice: config.voice || 'es-CL-LorenzoNeural',
      rate: config.rate || '-4%',
      volume: config.volume || '+20%',
      pitch: config.pitch || '+0Hz'
    };
    this._createClient = createClient || (() => new MsEdgeTTS({ connectionTimeoutMs: 4000, synthesisTimeoutMs: 6000 }));
    this.clock = clock;
  }

  isAvailable() {
    return Boolean(this.cfg.enabled);
  }

  async listVoices() {
    return [{
      voice_id: this.cfg.voice,
      name: 'Lorenzo (Microsoft Edge — Alternativa actual de SERAPH)',
      category: 'edge-neural',
      labels: { gender: 'male', language: 'es-CL', accent: 'Latinoamericano' },
      recommended_seraph: true
    }];
  }

  async *synthesizeStream(text, { signal = null, onFirstChunk = null } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const t0 = this.clock();
    const client = this._createClient();
    const abortHandler = () => { try { client.close(); } catch {} };
    signal?.addEventListener('abort', abortHandler, { once: true });
    try {
      await client.setMetadata(this.cfg.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      if (signal?.aborted) return;
      const escaped = clean.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const { audioStream } = client.toStream(escaped, {
        rate: this.cfg.rate,
        volume: this.cfg.volume,
        pitch: this.cfg.pitch
      });
      let first = false;
      for await (const chunk of audioStream) {
        if (signal?.aborted) break;
        if (!first) {
          first = true;
          onFirstChunk?.(this.clock() - t0);
        }
        yield Buffer.from(chunk);
      }
    } finally {
      signal?.removeEventListener('abort', abortHandler);
      try { client.close(); } catch {}
    }
  }
}

module.exports = { LorenzoTTSProvider };
