// SUVE Provider — Local TTS fallback (señala al cliente usar speechSynthesis local cuando ningún motor remoto responde).
const { BaseTTSProvider } = require('../interfaces');

class LocalTTSProvider extends BaseTTSProvider {
  constructor() {
    super('local', { supportsStreaming: false, supportsWebSocket: false, contentType: 'application/json' });
  }

  isAvailable() {
    return true;
  }

  async *synthesizeStream(_text) {
    // No genera bytes en servidor: el cliente interpreta el fallback `client_speech_synthesis`.
  }
}

module.exports = { LocalTTSProvider };
