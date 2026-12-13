// SUVE Provider — ElevenLabs Text-to-Speech Streaming (HTTP /stream y WebSocket /stream-input).
// Soporta modelos oficiales eleven_flash_v2_5 (baja latencia ~75-100ms), eleven_multilingual_v2 y eleven_v3,
// configuración completa de identidad vocal (velocidad, estabilidad, similitud, estilo, prosodia, pausas,
// pronunciación) y cancelación inmediata vía AbortSignal para barge-in < 200 ms.

const WebSocket = require('ws');
const { BaseTTSProvider } = require('../interfaces');

const DEFAULT_PRONUNCIATION_RULES = [
  [/\bSERAPH\b/g, 'Seraf'],
  [/\bIDIGER\b/g, 'Idiger'],
  [/\bEAAB\b/g, 'Acueducto de Bogotá']
];

// Reglas de prosodia y pausas para claridad en español colombiano y conservación estricta de negaciones.
function prepararTextoProsodia(texto, { pauses = true, pronunciationRules = DEFAULT_PRONUNCIATION_RULES } = {}) {
  let out = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  for (const [pattern, replacement] of pronunciationRules) {
    out = out.replace(pattern, replacement);
  }
  if (pauses) {
    // Asegurar pausas respiratorias sutiles antes de aclaraciones importantes o negaciones tras topónimos.
    out = out
      .replace(/\bElsu no registra\b/gi, 'No hay registros en Elsu de')
      .replace(/;\s+/g, '. ');
  }
  return out;
}

class ElevenLabsTTSProvider extends BaseTTSProvider {
  constructor(config, { fetchImpl = fetch, WebSocketImpl = WebSocket, clock = Date.now } = {}) {
    super('elevenlabs', {
      supportsStreaming: true,
      supportsWebSocket: true,
      contentType: 'audio/mpeg'
    });
    this.cfg = config || {};
    this.fetch = fetchImpl;
    this.WebSocket = WebSocketImpl;
    this.clock = clock;
    this.runtimeSettings = {
      voiceId: this.cfg.voiceId || '',
      modelId: this.cfg.ttsModel || 'eleven_flash_v2_5',
      outputFormat: this.cfg.ttsOutputFormat || 'mp3_44100_128',
      languageCode: this.cfg.ttsLanguageCode || 'es',
      voiceSettings: { ...(this.cfg.voiceSettings || { speed: 0.97, stability: 0.58, similarity_boost: 0.78, style: 0.18, use_speaker_boost: true }) },
      pauses: true,
      pronunciationRules: [
        [/\bSERAPH\b/g, 'Seraf'],
        [/\bIDIGER\b/g, 'Idiger'],
        [/\bEAAB\b/g, 'Acueducto de Bogotá']
      ]
    };
  }

  isAvailable() {
    return Boolean(this.cfg.apiKey && this.runtimeSettings.voiceId);
  }

  hasApiKey() {
    return Boolean(this.cfg.apiKey);
  }

  updateSettings(patch = {}) {
    if (typeof patch.voiceId === 'string' && patch.voiceId.trim()) this.runtimeSettings.voiceId = patch.voiceId.trim();
    if (typeof patch.modelId === 'string' && patch.modelId.trim()) this.runtimeSettings.modelId = patch.modelId.trim();
    if (typeof patch.outputFormat === 'string' && patch.outputFormat.trim()) this.runtimeSettings.outputFormat = patch.outputFormat.trim();
    if (typeof patch.pauses === 'boolean') this.runtimeSettings.pauses = patch.pauses;
    if (patch.voiceSettings && typeof patch.voiceSettings === 'object') {
      const vs = this.runtimeSettings.voiceSettings;
      if (Number.isFinite(Number(patch.voiceSettings.speed))) vs.speed = Math.max(0.7, Math.min(1.2, Number(patch.voiceSettings.speed)));
      if (Number.isFinite(Number(patch.voiceSettings.stability))) vs.stability = Math.max(0, Math.min(1, Number(patch.voiceSettings.stability)));
      if (Number.isFinite(Number(patch.voiceSettings.similarity_boost))) vs.similarity_boost = Math.max(0, Math.min(1, Number(patch.voiceSettings.similarity_boost)));
      if (Number.isFinite(Number(patch.voiceSettings.style))) vs.style = Math.max(0, Math.min(1, Number(patch.voiceSettings.style)));
      if (typeof patch.voiceSettings.use_speaker_boost === 'boolean') vs.use_speaker_boost = patch.voiceSettings.use_speaker_boost;
    }
    return this.getSettings();
  }

  getSettings() {
    return {
      voiceId: this.runtimeSettings.voiceId,
      modelId: this.runtimeSettings.modelId,
      outputFormat: this.runtimeSettings.outputFormat,
      languageCode: this.runtimeSettings.languageCode,
      voiceSettings: { ...this.runtimeSettings.voiceSettings },
      pauses: this.runtimeSettings.pauses
    };
  }

  /**
   * Lista las voces disponibles en la cuenta de ElevenLabs (destacando voces masculinas compatibles con español).
   */
  async listVoices() {
    if (!this.hasApiKey()) return [];
    const res = await this.fetch(`${this.cfg.baseUrl}/v1/voices`, {
      headers: { 'xi-api-key': this.cfg.apiKey },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return [];
    const json = await res.json().catch(() => ({}));
    return (json.voices || []).map((v) => ({
      voice_id: v.voice_id,
      name: v.name,
      category: v.category,
      labels: v.labels || {},
      preview_url: v.preview_url || null,
      recommended_seraph: /male/i.test(v.labels?.gender || '') && /deep|calm|warm|narrat|conversat|colomb|latin|span/i.test(JSON.stringify(v.labels || ''))
    }));
  }

  /**
   * Streaming HTTP chunked de baja latencia (`POST /v1/text-to-speech/{voice_id}/stream`).
   * Entrega fragmentos de audio apenas llegan y corta inmediatamente si `signal` se aborta.
   */
  async *synthesizeStream(text, { signal = null, voiceId = null, modelId = null, voiceSettings = null, onFirstChunk = null } = {}) {
    const activeVoice = voiceId || this.runtimeSettings.voiceId;
    if (!this.cfg.apiKey || !activeVoice) {
      throw new Error('ElevenLabs TTS requiere ELEVENLABS_API_KEY y ELEVENLABS_VOICE_ID configurados.');
    }
    const prepared = prepararTextoProsodia(text, {
      pauses: this.runtimeSettings.pauses,
      pronunciationRules: this.runtimeSettings.pronunciationRules
    });
    if (!prepared) return;

    const activeModel = modelId || this.runtimeSettings.modelId;
    const activeSettings = { ...this.runtimeSettings.voiceSettings, ...(voiceSettings || {}) };
    const format = this.runtimeSettings.outputFormat || 'mp3_44100_128';
    const url = `${this.cfg.baseUrl}/v1/text-to-speech/${encodeURIComponent(activeVoice)}/stream?output_format=${encodeURIComponent(format)}`;

    const body = {
      text: prepared,
      model_id: activeModel,
      language_code: this.runtimeSettings.languageCode || 'es',
      voice_settings: activeSettings
    };
    if (this.cfg.pronunciationDictionaryId && this.cfg.pronunciationVersionId) {
      body.pronunciation_dictionary_locators = [{
        pronunciation_dictionary_id: this.cfg.pronunciationDictionaryId,
        version_id: this.cfg.pronunciationVersionId
      }];
    }

    const t0 = this.clock();
    const res = await this.fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': this.cfg.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg'
      },
      body: JSON.stringify(body),
      signal: signal || AbortSignal.timeout(15000)
    });

    if (!res.ok || !res.body) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.detail?.message || errJson.message || `ElevenLabs TTS HTTP ${res.status}`);
    }

    let firstSent = false;
    const reader = res.body.getReader();
    try {
      while (true) {
        if (signal?.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (signal?.aborted) break;
        if (value && value.byteLength) {
          if (!firstSent) {
            firstSent = true;
            onFirstChunk?.(this.clock() - t0);
          }
          yield Buffer.from(value);
        }
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
  }

  /**
   * Streaming WebSocket bidireccional de entrada de texto (`wss://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream-input`).
   * Ideal cuando el LLM transmite tokens incrementales o se requiere cancelación ultra rápida con `auto_mode=true`.
   */
  async openWebSocketStream({ voiceId = null, modelId = null, onAudioChunk = () => {}, onDone = () => {}, onError = () => {} } = {}) {
    const activeVoice = voiceId || this.runtimeSettings.voiceId;
    if (!this.cfg.apiKey || !activeVoice) throw new Error('ElevenLabs WS TTS requiere apiKey y voiceId');
    const activeModel = modelId || this.runtimeSettings.modelId;
    const format = this.runtimeSettings.outputFormat || 'mp3_44100_128';
    const url = `${this.cfg.wsBaseUrl}/v1/text-to-speech/${encodeURIComponent(activeVoice)}/stream-input?model_id=${encodeURIComponent(activeModel)}&output_format=${encodeURIComponent(format)}&auto_mode=true`;

    const ws = new this.WebSocket(url, { headers: { 'xi-api-key': this.cfg.apiKey } });
    let closed = false;

    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout conectando con ElevenLabs TTS WS')), 8000);
      ws.once('open', () => {
        clearTimeout(t);
        ws.send(JSON.stringify({
          text: ' ',
          voice_settings: this.runtimeSettings.voiceSettings
        }));
        resolve();
      });
      ws.once('error', (err) => { clearTimeout(t); reject(err); });
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.audio) onAudioChunk(Buffer.from(msg.audio, 'base64'), msg);
      if (msg.isFinal) onDone();
    });
    ws.on('error', (err) => onError(err));
    ws.on('close', () => { closed = true; onDone(); });

    const settingsRef = this.runtimeSettings;
    return {
      sendText(chunk, { flush = false } = {}) {
        if (closed || ws.readyState !== 1) return;
        const clean = prepararTextoProsodia(chunk, { pauses: settingsRef.pauses, pronunciationRules: settingsRef.pronunciationRules });
        if (!clean) return;
        ws.send(JSON.stringify({ text: clean + ' ', ...(flush ? { flush: true } : {}) }));
      },
      finish() {
        if (closed || ws.readyState !== 1) return;
        ws.send(JSON.stringify({ text: '' }));
      },
      abort() {
        if (closed) return;
        closed = true;
        try { ws.terminate(); } catch { try { ws.close(); } catch {} }
      }
    };
  }
}

module.exports = { ElevenLabsTTSProvider, prepararTextoProsodia };
