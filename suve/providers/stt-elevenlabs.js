// SUVE Provider — ElevenLabs Speech-to-Text Realtime (Scribe v3 Live / Scribe v2 Realtime)
// + Single-Use Token minting + Dynamic Keyterm Prompting + Batch HTTP fallback (scribe_v2).
// Endpoints y contratos verificados contra la documentación oficial de elevenlabs.io/docs.

const WebSocket = require('ws');
const { BaseSTTProvider } = require('../interfaces');

function sanitizeKeyterms(terms = [], maxTerms = 1000) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(terms) ? terms : []) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 50) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxTerms) break;
  }
  return out;
}

class ElevenLabsSTTProvider extends BaseSTTProvider {
  constructor(config, { fetchImpl = fetch, WebSocketImpl = WebSocket, clock = Date.now } = {}) {
    const isV3 = String(config?.sttModel || '').includes('v3');
    super('elevenlabs', {
      supportsRealtime: true,
      supportsKeyterms: true,
      maxKeyterms: isV3 ? 10000 : 1000
    });
    this.cfg = config || {};
    this.fetch = fetchImpl;
    this.WebSocket = WebSocketImpl;
    this.clock = clock;
  }

  isAvailable() {
    return Boolean(this.cfg.apiKey);
  }

  /**
   * Genera un token temporal de un solo uso en el backend (expira en 15 min) para conexiones
   * directas autorizadas desde navegador/app móvil sin exponer jamás ELEVENLABS_API_KEY.
   */
  async createClientToken({ maxSessionDurationSecs = null, keyterms = [] } = {}) {
    if (!this.isAvailable()) return null;
    const dur = Math.max(60, Math.min(1800, Number(maxSessionDurationSecs || this.cfg.maxSessionDurationSecs || 900)));
    const url = `${this.cfg.baseUrl}/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${dur}`;
    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': this.cfg.apiKey },
      signal: AbortSignal.timeout(8000)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.token) {
      throw new Error(json.detail?.message || json.message || `ElevenLabs single-use-token HTTP ${res.status}`);
    }
    const cleanTerms = sanitizeKeyterms(keyterms, Math.min(100, this.maxKeyterms));
    return {
      token: json.token,
      expiresInSecs: 900,
      wsBaseUrl: `${this.cfg.wsBaseUrl}/v1/speech-to-text/realtime`,
      modelId: this.cfg.sttModel || 'scribe_v3_live',
      commitStrategy: this.cfg.sttCommitStrategy || 'vad',
      languageCode: this.cfg.sttLanguageCode || 'spa',
      audioFormat: 'pcm_16000',
      initialKeyterms: cleanTerms
    };
  }

  /**
   * Abre una sesión WebSocket en tiempo real contra ElevenLabs Scribe Realtime desde el backend.
   * Soporta `partial_transcript`, `committed_transcript`, VAD / `turn_prediction` y `update_keyterms` en vivo.
   */
  async openRealtimeSession({
    keyterms = [],
    languageCode = null,
    commitStrategy = null,
    audioFormat = 'pcm_16000',
    onSessionStarted = () => {},
    onPartial = () => {},
    onCommitted = () => {},
    onKeytermsUpdated = () => {},
    onKeytermsRejected = () => {},
    onError = () => {},
    onClose = () => {}
  } = {}) {
    if (!this.isAvailable()) throw new Error('ELEVENLABS_API_KEY no configurada');

    const modelId = this.cfg.sttModel || 'scribe_v3_live';
    const strategy = commitStrategy || this.cfg.sttCommitStrategy || (modelId === 'scribe_v3_live' ? 'turn_prediction' : 'vad');
    const lang = languageCode || this.cfg.sttLanguageCode || 'spa';
    const params = new URLSearchParams({
      model_id: modelId,
      language_code: lang,
      audio_format: audioFormat,
      commit_strategy: strategy
    });
    if (strategy === 'vad' || strategy === 'turn_prediction') {
      if (this.cfg.sttVadSilenceSecs) params.set('vad_silence_threshold_secs', String(this.cfg.sttVadSilenceSecs));
      if (this.cfg.sttVadThreshold) params.set('vad_threshold', String(this.cfg.sttVadThreshold));
      if (this.cfg.sttMinSpeechMs) params.set('min_speech_duration_ms', String(this.cfg.sttMinSpeechMs));
    }

    const cleanTerms = sanitizeKeyterms(keyterms, Math.min(200, this.maxKeyterms));
    // Pasar hasta 30 términos prioritarios en la URL y el resto vía update_keyterms tras abrir.
    for (const term of cleanTerms.slice(0, 30)) params.append('keyterms', term);

    const url = `${this.cfg.wsBaseUrl}/v1/speech-to-text/realtime?${params.toString()}`;
    const ws = new this.WebSocket(url, {
      headers: { 'xi-api-key': this.cfg.apiKey }
    });

    let speechStartTs = 0;
    let firstPartialSent = false;
    let closed = false;

    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout conectando con ElevenLabs Realtime STT')), 9000);
      ws.once('open', () => {
        clearTimeout(timer);
        if (cleanTerms.length > 30) {
          try {
            ws.send(JSON.stringify({ message_type: 'update_keyterms', keyterms: cleanTerms }));
          } catch {}
        }
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      const type = msg.message_type || msg.type;
      if (type === 'session_started') {
        onSessionStarted(msg);
      } else if (type === 'partial_transcript') {
        const text = String(msg.text || '').trim();
        if (!text) return;
        const firstPartialMs = (!firstPartialSent && speechStartTs) ? (this.clock() - speechStartTs) : null;
        if (firstPartialMs !== null) firstPartialSent = true;
        onPartial(text, { raw: msg, firstPartialMs });
      } else if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
        const text = String(msg.text || '').trim();
        const finalMs = speechStartTs ? (this.clock() - speechStartTs) : null;
        speechStartTs = 0;
        firstPartialSent = false;
        if (text) onCommitted(text, { raw: msg, finalMs, words: msg.words || null });
      } else if (type === 'keyterms_updated') {
        onKeytermsUpdated(msg.keyterm_count ?? (Array.isArray(msg.keyterms) ? msg.keyterms.length : 0));
      } else if (type === 'keyterms_update_rejected') {
        onKeytermsRejected(msg.reason || msg.error || 'rejected');
      } else if (type === 'error' || type === 'auth_error' || type === 'quota_exceeded' || type === 'rate_limited') {
        onError(new Error(msg.error || msg.message || type));
      }
    });

    ws.on('error', (err) => onError(err));
    ws.on('close', (code, reason) => {
      closed = true;
      onClose(code, String(reason || ''));
    });

    await ready;

    return {
      provider: `elevenlabs:${modelId}`,
      sendAudioChunk(audioBase64, { commit = false, sampleRate = 16000 } = {}) {
        if (closed || ws.readyState !== 1) return false;
        if (!speechStartTs && audioBase64) speechStartTs = Date.now();
        ws.send(JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: audioBase64,
          commit: Boolean(commit),
          sample_rate: sampleRate
        }));
        return true;
      },
      updateKeyterms(newTerms) {
        if (closed || ws.readyState !== 1) return false;
        const sanitized = sanitizeKeyterms(newTerms, this.maxKeyterms);
        ws.send(JSON.stringify({
          message_type: 'update_keyterms',
          keyterms: sanitized
        }));
        return true;
      },
      commit() {
        if (closed || ws.readyState !== 1) return false;
        ws.send(JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: '',
          commit: true
        }));
        return true;
      },
      close() {
        if (closed) return;
        closed = true;
        try { ws.close(); } catch {}
      },
      get isOpen() { return !closed && ws.readyState === 1; }
    };
  }

  /**
   * Transcripción por archivo / lote mediante HTTP (`POST /v1/speech-to-text`, modelo `scribe_v2`).
   * Útil como respaldo si WebSocket falla y para bancos de pruebas comparativos deterministas.
   */
  async transcribeBuffer(audioBuffer, { mimeType = 'audio/wav', languageCode = null, keyterms = [], signal = null } = {}) {
    if (!this.isAvailable()) {
      return { ok: false, provider: 'elevenlabs', error: 'ELEVENLABS_API_KEY no configurada', text: '' };
    }
    const t0 = this.clock();
    const modelId = this.cfg.sttBatchModel || 'scribe_v2';
    const ext = mimeType.includes('mp3') || mimeType.includes('mpeg') ? 'mp3'
      : mimeType.includes('ogg') ? 'ogg'
        : mimeType.includes('webm') ? 'webm' : 'wav';

    const form = new FormData();
    form.append('model_id', modelId);
    form.append('language_code', languageCode || this.cfg.sttLanguageCode || 'spa');
    form.append('file', new Blob([audioBuffer], { type: mimeType }), `audio.${ext}`);
    const cleanTerms = sanitizeKeyterms(keyterms, 100);
    for (const term of cleanTerms) form.append('keyterms', term);

    try {
      const res = await this.fetch(`${this.cfg.baseUrl}/v1/speech-to-text`, {
        method: 'POST',
        headers: { 'xi-api-key': this.cfg.apiKey },
        body: form,
        signal: signal || AbortSignal.timeout(15000)
      });
      const json = await res.json().catch(() => ({}));
      const ms = this.clock() - t0;
      if (!res.ok) {
        return {
          ok: false,
          provider: `elevenlabs:${modelId}`,
          ms,
          error: json.detail?.message || json.message || `HTTP ${res.status}`,
          text: ''
        };
      }
      const text = String(json.text || '').trim();
      return {
        ok: true,
        provider: `elevenlabs:${modelId}`,
        ms,
        text,
        silence: !text,
        languageCode: json.language_code || null,
        words: json.words || null
      };
    } catch (error) {
      return {
        ok: false,
        provider: `elevenlabs:${modelId}`,
        ms: this.clock() - t0,
        error: error.message,
        text: ''
      };
    }
  }
}

module.exports = { ElevenLabsSTTProvider, sanitizeKeyterms };
