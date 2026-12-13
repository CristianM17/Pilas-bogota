// SERAPH Universal Voice Engine (SUVE) — Interfaces abstractas y contratos de proveedores.
// Totalmente desacoplado de Pilas Bogotá para reutilización en SERAPH Desktop, SERAPH Droid y web.

const SUVE_STATES = Object.freeze({
  IDLE: 'IDLE',
  LISTENING: 'LISTENING',
  TRANSCRIBING: 'TRANSCRIBING',
  THINKING: 'THINKING',
  SEARCHING: 'SEARCHING',
  EXECUTING: 'EXECUTING',
  SPEAKING: 'SPEAKING',
  INTERRUPTED: 'INTERRUPTED',
  ERROR: 'ERROR'
});

/**
 * Contrato base para proveedores STT intercambiables (ElevenLabs, Gemini, Google Cloud, Faster-Whisper).
 */
class BaseSTTProvider {
  constructor(id, { supportsRealtime = false, supportsKeyterms = false, maxKeyterms = 0 } = {}) {
    this.id = id;
    this.supportsRealtime = supportsRealtime;
    this.supportsKeyterms = supportsKeyterms;
    this.maxKeyterms = maxKeyterms;
  }

  isAvailable() { return false; }

  async transcribeBuffer(_audioBuffer, _options = {}) {
    throw new Error(`STTProvider(${this.id}).transcribeBuffer no implementado`);
  }

  async openRealtimeSession(_options = {}) {
    throw new Error(`STTProvider(${this.id}) no soporta sesiones realtime`);
  }

  async createClientToken(_options = {}) {
    return null;
  }

  getInfo() {
    return {
      id: this.id,
      available: this.isAvailable(),
      supportsRealtime: this.supportsRealtime,
      supportsKeyterms: this.supportsKeyterms,
      maxKeyterms: this.maxKeyterms
    };
  }
}

/**
 * Contrato base para proveedores TTS intercambiables (ElevenLabs, Lorenzo Edge, Google TTS, Local/Piper).
 */
class BaseTTSProvider {
  constructor(id, { supportsStreaming = false, supportsWebSocket = false, contentType = 'audio/mpeg' } = {}) {
    this.id = id;
    this.supportsStreaming = supportsStreaming;
    this.supportsWebSocket = supportsWebSocket;
    this.contentType = contentType;
  }

  isAvailable() { return false; }

  /**
   * Genera un AsyncIterable<Buffer> de fragmentos de audio con soporte de cancelación inmediata vía AbortSignal.
   */
  async *synthesizeStream(_text, _options = {}) {
    throw new Error(`TTSProvider(${this.id}).synthesizeStream no implementado`);
  }

  async listVoices() { return []; }

  getInfo() {
    return {
      id: this.id,
      available: this.isAvailable(),
      supportsStreaming: this.supportsStreaming,
      supportsWebSocket: this.supportsWebSocket,
      contentType: this.contentType
    };
  }
}

/**
 * Contrato base para transportes de audio bidireccionales (WebSocket, WebRTC).
 */
class BaseAudioTransport {
  constructor(type) {
    this.type = type;
  }

  sendEvent(_event) { throw new Error('sendEvent no implementado'); }
  sendAudioChunk(_chunk, _meta) { throw new Error('sendAudioChunk no implementado'); }
  close(_code, _reason) {}
}

module.exports = {
  SUVE_STATES,
  BaseSTTProvider,
  BaseTTSProvider,
  BaseAudioTransport
};
