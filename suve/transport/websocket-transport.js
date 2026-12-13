// SUVE Transport — Transporte bidireccional WebSocket (compatible con web, SERAPH Desktop y SERAPH Droid).
const { BaseAudioTransport } = require('../interfaces');

class WebSocketAudioTransport extends BaseAudioTransport {
  constructor(ws) {
    super('websocket');
    this.ws = ws;
  }

  get isOpen() {
    return Boolean(this.ws && this.ws.readyState === 1);
  }

  sendEvent(event) {
    if (!this.isOpen) return false;
    try {
      this.ws.send(JSON.stringify(event));
      return true;
    } catch {
      return false;
    }
  }

  sendAudioChunk(buffer, meta = {}) {
    if (!this.isOpen || !buffer?.length) return false;
    return this.sendEvent({
      type: 'audio_chunk',
      turn_id: meta.turnId || null,
      seq: meta.seq ?? 0,
      content_type: meta.contentType || 'audio/mpeg',
      provider: meta.provider || '',
      audio_base64: Buffer.from(buffer).toString('base64')
    });
  }

  close(code = 1000, reason = 'closed') {
    try { this.ws?.close(code, reason); } catch {}
  }
}

module.exports = { WebSocketAudioTransport };
