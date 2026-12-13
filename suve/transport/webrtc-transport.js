// SUVE Transport — Adaptador preparado para WebRTC (DataChannel + pista de audio).
// Permite enchufar LiveKit/Daily/WebRTC nativo en SERAPH Desktop/Droid sin alterar el ConversationManager.
const { BaseAudioTransport } = require('../interfaces');

class WebRTCAudioTransport extends BaseAudioTransport {
  constructor({ dataChannel = null, onAudioFrame = null } = {}) {
    super('webrtc');
    this.dataChannel = dataChannel;
    this._onAudioFrame = onAudioFrame;
  }

  get isOpen() {
    return Boolean(this.dataChannel && this.dataChannel.readyState === 'open');
  }

  sendEvent(event) {
    if (!this.isOpen) return false;
    try {
      this.dataChannel.send(JSON.stringify(event));
      return true;
    } catch {
      return false;
    }
  }

  sendAudioChunk(buffer, meta = {}) {
    if (this._onAudioFrame) {
      this._onAudioFrame(buffer, meta);
      return true;
    }
    return this.sendEvent({
      type: 'audio_chunk',
      turn_id: meta.turnId || null,
      seq: meta.seq ?? 0,
      content_type: meta.contentType || 'audio/mpeg',
      audio_base64: Buffer.from(buffer).toString('base64')
    });
  }

  close() {
    try { this.dataChannel?.close(); } catch {}
  }
}

module.exports = { WebRTCAudioTransport };
