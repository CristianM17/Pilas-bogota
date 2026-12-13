// SERAPH Universal Voice Engine (SUVE) — Conversation Manager bidireccional.
// Orquesta:
// - STT en streaming (ElevenLabs Scribe Realtime) con actualización dinámica de keyterms y failover automático
// - Resolución fonética/semántica opcional sobre transcripciones finales
// - Invocación del motor cognitivo (Gemini + herramientas) con cancelación limpia por AbortSignal
// - TTS en streaming (ElevenLabs Flash v2.5 / Lorenzo / Google / Local) con cancelación coordinada < 200 ms
// - Recuperación de contexto tras interrupciones (barge-in) y control de presupuestos.

const crypto = require('crypto');
const { SUVE_STATES } = require('./interfaces');

function buildWavFromPcm16(chunks, sampleRate = 16000) {
  const pcm = Buffer.concat(chunks);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function createConversationManager({
  config,
  sttProviders,
  ttsProviders,
  budget,
  cognitiveHandler,
  vocabularyBuilder = () => [],
  postProcessTranscript = (t) => ({ text: t, hints: null }),
  validateSpokenParity = (_display, spoken) => spoken,
  onTelemetry = null,
  clock = Date.now
}) {
  function orderedProviders(map, primary, fallbacks = [], preferred = null) {
    const names = [];
    if (preferred && preferred !== 'auto' && map.has(preferred)) names.push(preferred);
    if (primary && map.has(primary) && !names.includes(primary)) names.push(primary);
    for (const fb of fallbacks) {
      if (map.has(fb) && !names.includes(fb)) names.push(fb);
    }
    for (const key of map.keys()) {
      if (!names.includes(key)) names.push(key);
    }
    return names.map((k) => map.get(k)).filter((p) => p && p.isAvailable());
  }

  /**
   * Transcribe un buffer único a través de la cadena ordenada de proveedores STT con control de presupuesto.
   */
  async function transcribeOneShot(audioBuffer, {
    mimeType = 'audio/wav',
    preferredProvider = 'auto',
    context = {},
    sessionId = null,
    userId = null,
    durationSecs = 3,
    signal = null
  } = {}) {
    const allowed = budget.canUseStt({ minutes: Math.max(0.05, durationSecs / 60) });
    if (!allowed.ok) {
      return { ok: false, error: `Límite STT alcanzado (${allowed.reason}).`, text: '', reason: allowed.reason };
    }
    const keyterms = vocabularyBuilder(context);
    const chain = orderedProviders(sttProviders, config.providers.sttPrimary, config.providers.sttFallbacks, preferredProvider);
    let lastErr = 'No hay proveedores STT disponibles';

    for (const provider of chain) {
      try {
        const res = await provider.transcribeBuffer(audioBuffer, { mimeType, keyterms, signal });
        if (res.ok) {
          budget.recordStt({
            provider: provider.id,
            seconds: durationSecs,
            sessionId,
            userId,
            finalMs: res.ms
          });
          onTelemetry?.('stt', { provider: res.provider || provider.id, ms: res.ms, ok: true });
          const post = res.text ? postProcessTranscript(res.text, context) : { text: '', hints: null };
          return { ...res, rawText: res.text, text: post.text || res.text, geoHints: post.hints || null };
        }
        lastErr = res.error || lastErr;
        onTelemetry?.('stt', { provider: provider.id, ms: res.ms || 0, ok: false, error: lastErr });
      } catch (err) {
        lastErr = err.message;
        onTelemetry?.('stt', { provider: provider.id, ms: 0, ok: false, error: lastErr });
      }
    }
    return { ok: false, provider: 'none', error: lastErr, text: '' };
  }

  /**
   * Sintetiza voz en streaming usando la cadena ordenada de proveedores TTS (ElevenLabs -> Lorenzo -> Google -> Local).
   * Respeta audioEnabled=false (0 consumo), presupuesto y cancelación inmediata vía AbortSignal.
   */
  async function streamSpeech(text, {
    preferredProvider = 'auto',
    audioEnabled = true,
    sessionId = null,
    userId = null,
    signal = null,
    voiceId = null,
    modelId = null,
    voiceSettings = null,
    onChunk = () => {},
    onStart = () => {}
  } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return { ok: true, skipped: true, reason: 'empty_text' };
    const gate = budget.canUseTts({ chars: clean.length, sessionId, audioEnabled });
    if (!gate.ok) {
      return { ok: false, skipped: true, reason: gate.reason };
    }

    const chain = orderedProviders(ttsProviders, config.providers.ttsPrimary, config.providers.ttsFallbacks, preferredProvider);
    let lastError = 'Sin proveedores TTS disponibles';

    for (const provider of chain) {
      if (signal?.aborted) return { ok: false, cancelled: true };
      if (provider.id === 'local') {
        return { ok: true, provider: 'local', fallbackToClientSpeech: true, text: clean };
      }
      let seq = 0;
      let ttfaMs = null;
      const t0 = clock();
      try {
        onStart({ provider: provider.id, contentType: provider.contentType });
        for await (const chunk of provider.synthesizeStream(clean, {
          signal,
          voiceId,
          modelId,
          voiceSettings,
          onFirstChunk: (ms) => { ttfaMs = ms; }
        })) {
          if (signal?.aborted) return { ok: false, cancelled: true, provider: provider.id };
          if (ttfaMs === null) ttfaMs = clock() - t0;
          onChunk(chunk, { seq: seq++, provider: provider.id, contentType: provider.contentType });
        }
        if (signal?.aborted) return { ok: false, cancelled: true, provider: provider.id };
        if (seq > 0) {
          budget.recordTts({
            provider: provider.id,
            model: modelId || config.elevenlabs?.ttsModel || '',
            chars: clean.length,
            sessionId,
            userId,
            ttfaMs
          });
          onTelemetry?.('tts', { provider: provider.id, ms: ttfaMs ?? (clock() - t0), ok: true });
          return { ok: true, provider: provider.id, chunks: seq, ttfaMs };
        }
      } catch (err) {
        if (signal?.aborted || err.name === 'AbortError') {
          return { ok: false, cancelled: true, provider: provider.id };
        }
        lastError = err.message;
        onTelemetry?.('tts', { provider: provider.id, ms: clock() - t0, ok: false, error: lastError });
      }
    }
    return { ok: false, error: lastError, fallbackToClientSpeech: true, text: clean };
  }

  /**
   * Adjunta una conexión bidireccional persistente (WebSocket o WebRTC) con:
   * - Escucha continua (ElevenLabs Realtime WS o fallback por buffers)
   * - Actualización dinámica de keyterms según la localidad/contexto
   * - Interrupción coordinada < 200 ms (barge-in): detiene audio, cola TTS, LLM y herramientas cancelables
   * - Recuperación intacta del contexto de sesión tras cada interrupción.
   */
  function attachSession(transport, initialOptions = {}) {
    const connId = crypto.randomUUID();
    const acquired = budget.acquireConnection(connId);
    if (!acquired.ok) {
      transport.sendEvent({ type: 'error', code: 'MAX_CONNECTIONS', message: 'Límite de conexiones simultáneas de voz alcanzado.' });
      transport.close(1013, 'max_connections');
      return null;
    }

    let state = SUVE_STATES.IDLE;
    let sessionId = initialOptions.sessionId || crypto.randomUUID();
    let userId = initialOptions.userId || null;
    let uiContext = initialOptions.context || {};
    let audioEnabled = initialOptions.audioEnabled !== false;
    let preferredStt = initialOptions.sttProvider || 'auto';
    let preferredTts = initialOptions.ttsProvider || 'auto';
    let voiceOverride = initialOptions.voiceId || null;

    let turnCounter = 0;
    let activeTurnId = null;
    let activeAbort = null;
    let realtimeStt = null;
    let pcmBufferChunks = [];
    let lastKeytermHash = '';

    function setState(next, detail = '') {
      state = next;
      transport.sendEvent({ type: 'state', state: next, detail, session_id: sessionId });
    }

    /**
     * Interrupción coordinada (Sección 31.5 y 31.10: objetivo < 200 ms):
     * 1) Cancela reproducción en cliente (`audio_cancel`)
     * 2) Limpia cola de fragmentos TTS y aborta stream activo
     * 3) Cancela generación Gemini / herramientas cancelables vía AbortController
     * 4) Conserva session_id y contexto para continuar la conversación inmediatamente.
     */
    function interrupt(reason = 'barge_in') {
      const t0 = clock();
      const cancelledTurn = activeTurnId;
      if (activeAbort && !activeAbort.signal.aborted) {
        try { activeAbort.abort(reason); } catch {}
      }
      activeAbort = null;
      activeTurnId = null;
      const elapsedMs = clock() - t0;
      budget.recordBargeIn(elapsedMs);
      transport.sendEvent({
        type: 'audio_cancel',
        turn_id: cancelledTurn,
        reason,
        elapsed_ms: elapsedMs,
        session_id: sessionId
      });
      setState(SUVE_STATES.INTERRUPTED, 'Interrupción detectada; escuchando…');
      return { cancelledTurn, elapsedMs };
    }

    async function syncDynamicKeyterms() {
      if (!realtimeStt?.isOpen) return;
      const terms = vocabularyBuilder(uiContext);
      const hash = terms.join('|');
      if (hash === lastKeytermHash) return;
      lastKeytermHash = hash;
      try { realtimeStt.updateKeyterms(terms); } catch {}
    }

    async function ensureRealtimeStt() {
      if (realtimeStt?.isOpen) return true;
      const sttChain = orderedProviders(sttProviders, config.providers.sttPrimary, config.providers.sttFallbacks, preferredStt);
      const rtProvider = sttChain.find((p) => p.supportsRealtime);
      if (!rtProvider) return false;

      const gate = budget.canUseStt({ minutes: 0.25 });
      if (!gate.ok) {
        transport.sendEvent({ type: 'warning', message: `Límite STT alcanzado (${gate.reason}).` });
        return false;
      }
      const keyterms = vocabularyBuilder(uiContext);
      lastKeytermHash = keyterms.join('|');
      try {
        realtimeStt = await rtProvider.openRealtimeSession({
          keyterms,
          onSessionStarted: (meta) => {
            transport.sendEvent({ type: 'stt_ready', provider: realtimeStt?.provider || rtProvider.id, mode: 'realtime', meta });
          },
          onPartial: (text, meta) => {
            // Si el usuario empieza a hablar con palabras claras mientras SERAPH habla, ejecutar barge-in inmediato.
            if ((state === SUVE_STATES.SPEAKING || state === SUVE_STATES.THINKING) && text.length >= 3) {
              interrupt('voice_barge_in');
            }
            if (meta?.firstPartialMs != null) {
              budget.recordStt({ provider: rtProvider.id, seconds: 0, sessionId, userId, firstPartialMs: meta.firstPartialMs });
            }
            transport.sendEvent({
              type: 'partial_transcript',
              text,
              first_partial_ms: meta?.firstPartialMs ?? null,
              provider: rtProvider.id
            });
          },
          onCommitted: (text, meta) => {
            budget.recordStt({
              provider: rtProvider.id,
              seconds: Math.max(1, text.split(' ').length * 0.45),
              sessionId,
              userId,
              finalMs: meta?.finalMs ?? null
            });
            handleUserUtterance(text, { fromVoice: true, sttProvider: rtProvider.id });
          },
          onKeytermsUpdated: (count) => {
            transport.sendEvent({ type: 'keyterms_updated', count });
          },
          onKeytermsRejected: (reason) => {
            transport.sendEvent({ type: 'warning', message: `Vocabulario contextual rechazado: ${reason}` });
          },
          onError: (err) => {
            onTelemetry?.('stt', { provider: rtProvider.id, ms: 0, ok: false, error: err.message });
            transport.sendEvent({ type: 'warning', message: `STT realtime degradado (${err.message}); activando respaldo.` });
            realtimeStt?.close();
            realtimeStt = null;
          },
          onClose: () => {
            realtimeStt = null;
          }
        });
        return true;
      } catch (err) {
        onTelemetry?.('stt', { provider: rtProvider.id, ms: 0, ok: false, error: err.message });
        realtimeStt = null;
        return false;
      }
    }

    async function handleUserUtterance(rawText, { fromVoice = true, sttProvider = '' } = {}) {
      const cleaned = String(rawText || '').trim();
      if (!cleaned) return;

      // Comandos directos de interrupción inmediata
      const norm = cleaned.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
      if (/^(para|basta|silencio|detente|alto|callate|deja de hablar)$/.test(norm)) {
        interrupt('voice_stop_command');
        setState(SUVE_STATES.LISTENING, 'Silencio aplicado. Te escucho…');
        return;
      }

      // Cancelar turno previo si aún estaba en curso (sin perder contexto de sesión)
      if (activeAbort) interrupt('superseded_by_new_turn');

      const post = postProcessTranscript(cleaned, uiContext);
      const finalText = post.text || cleaned;
      const turnId = `turn_${++turnCounter}`;
      const ctrl = new AbortController();
      activeTurnId = turnId;
      activeAbort = ctrl;
      const turnStart = clock();

      transport.sendEvent({
        type: 'committed_transcript',
        turn_id: turnId,
        text: finalText,
        raw_text: cleaned,
        geo_hints: post.hints || null,
        provider: sttProvider,
        from_voice: fromVoice
      });

      setState(SUVE_STATES.THINKING, 'Razonando con Gemini…');

      try {
        const result = await cognitiveHandler({
          text: finalText,
          sessionId,
          context: uiContext,
          signal: ctrl.signal,
          onProgress: (stage, toolName) => {
            if (ctrl.signal.aborted || activeTurnId !== turnId) return;
            const mapped = stage === 'buscando' ? SUVE_STATES.SEARCHING : SUVE_STATES.EXECUTING;
            setState(mapped, toolName || '');
            transport.sendEvent({ type: 'tool_progress', turn_id: turnId, state: mapped, tool: toolName });
          }
        });

        if (ctrl.signal.aborted || activeTurnId !== turnId) return;

        sessionId = result.session_id || sessionId;
        if (result.contexto) {
          uiContext = { ...uiContext, ...result.contexto };
          syncDynamicKeyterms();
        }

        const displayResponse = result.display_response || result.pregunta || '';
        const spokenResponse = validateSpokenParity(displayResponse, result.spoken_response || result.voz || displayResponse);

        // Emitir primero la respuesta visual y acciones de UI (baja latencia percibida)
        transport.sendEvent({
          type: 'assistant_response',
          turn_id: turnId,
          session_id: sessionId,
          result: { ...result, display_response: displayResponse, spoken_response: spokenResponse }
        });

        // Sintetizar voz en streaming únicamente si el usuario tiene audio habilitado (Sección 31.11)
        if (audioEnabled && spokenResponse && !ctrl.signal.aborted && activeTurnId === turnId) {
          setState(SUVE_STATES.SPEAKING, 'Sintetizando respuesta…');
          const speechRes = await streamSpeech(spokenResponse, {
            preferredProvider: preferredTts,
            audioEnabled,
            sessionId,
            userId,
            signal: ctrl.signal,
            voiceId: voiceOverride,
            onStart: ({ provider, contentType }) => {
              transport.sendEvent({ type: 'audio_start', turn_id: turnId, provider, content_type: contentType });
            },
            onChunk: (buf, meta) => {
              if (!ctrl.signal.aborted && activeTurnId === turnId) {
                transport.sendAudioChunk(buf, { ...meta, turnId });
              }
            }
          });
          if (!ctrl.signal.aborted && activeTurnId === turnId) {
            transport.sendEvent({
              type: 'audio_end',
              turn_id: turnId,
              provider: speechRes.provider || preferredTts,
              fallback_client_speech: Boolean(speechRes.fallbackToClientSpeech),
              text: speechRes.fallbackToClientSpeech ? spokenResponse : undefined,
              ttfa_ms: speechRes.ttfaMs ?? null
            });
          }
        }

        budget.recordTurn({ sessionId, userId, totalMs: clock() - turnStart });
        if (!ctrl.signal.aborted && activeTurnId === turnId) {
          activeTurnId = null;
          activeAbort = null;
          setState(SUVE_STATES.LISTENING, 'Te escucho…');
        }
      } catch (err) {
        if (ctrl.signal.aborted || err.name === 'AbortError') return;
        setState(SUVE_STATES.ERROR, err.message || 'Error procesando tu solicitud');
        transport.sendEvent({ type: 'error', turn_id: turnId, message: err.message || 'No pude completar la consulta.' });
        activeTurnId = null;
        activeAbort = null;
      }
    }

    async function handleClientMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'config': {
          if (typeof msg.session_id === 'string' && msg.session_id) sessionId = msg.session_id;
          if (typeof msg.user_id === 'string') userId = msg.user_id;
          if (msg.context && typeof msg.context === 'object') {
            uiContext = { ...uiContext, ...msg.context };
            syncDynamicKeyterms();
          }
          if (typeof msg.audio_enabled === 'boolean') audioEnabled = msg.audio_enabled;
          if (typeof msg.stt_provider === 'string') preferredStt = msg.stt_provider;
          if (typeof msg.tts_provider === 'string') preferredTts = msg.tts_provider;
          if (typeof msg.voice_id === 'string') voiceOverride = msg.voice_id || null;
          transport.sendEvent({
            type: 'config_ack',
            session_id: sessionId,
            audio_enabled: audioEnabled,
            stt_provider: preferredStt,
            tts_provider: preferredTts
          });
          break;
        }
        case 'start_listening': {
          setState(SUVE_STATES.LISTENING, 'Escuchando…');
          const rtOk = await ensureRealtimeStt();
          transport.sendEvent({
            type: 'listening_ready',
            mode: rtOk ? 'realtime' : 'buffered',
            provider: rtOk ? realtimeStt?.provider : (orderedProviders(sttProviders, config.providers.sttPrimary, config.providers.sttFallbacks, preferredStt)[0]?.id || 'browser')
          });
          break;
        }
        case 'stop_listening': {
          pcmBufferChunks = [];
          realtimeStt?.close();
          realtimeStt = null;
          setState(SUVE_STATES.IDLE, 'Micrófono en pausa.');
          break;
        }
        case 'audio_chunk': {
          if (!msg.audio_base64) return;
          if (realtimeStt?.isOpen) {
            realtimeStt.sendAudioChunk(msg.audio_base64, {
              commit: Boolean(msg.commit),
              sampleRate: Number(msg.sample_rate || 16000)
            });
          } else {
            // Modo bufferizado para respaldo (Gemini / Whisper / Google)
            pcmBufferChunks.push(Buffer.from(msg.audio_base64, 'base64'));
            if (pcmBufferChunks.length > 260) pcmBufferChunks.shift();
          }
          break;
        }
        case 'turn_end': {
          if (realtimeStt?.isOpen) {
            realtimeStt.commit();
          } else if (pcmBufferChunks.length) {
            const chunks = pcmBufferChunks;
            pcmBufferChunks = [];
            const wav = buildWavFromPcm16(chunks, Number(msg.sample_rate || 16000));
            const durationSecs = Math.max(0.5, (wav.length - 44) / 32000);
            setState(SUVE_STATES.TRANSCRIBING, 'Transcribiendo…');
            const tr = await transcribeOneShot(wav, {
              mimeType: 'audio/wav',
              preferredProvider: preferredStt,
              context: uiContext,
              sessionId,
              userId,
              durationSecs
            });
            if (tr.ok && tr.text && !tr.silence) {
              await handleUserUtterance(tr.text, { fromVoice: true, sttProvider: tr.provider });
            } else {
              setState(SUVE_STATES.LISTENING, 'Te escucho…');
            }
          }
          break;
        }
        case 'text_turn': {
          if (msg.context && typeof msg.context === 'object') uiContext = { ...uiContext, ...msg.context };
          await handleUserUtterance(msg.text, { fromVoice: false, sttProvider: 'text' });
          break;
        }
        case 'barge_in':
        case 'interrupt': {
          interrupt(msg.reason || 'client_barge_in');
          break;
        }
        default:
          break;
      }
    }

    function dispose() {
      if (activeAbort) {
        try { activeAbort.abort('disconnect'); } catch {}
      }
      realtimeStt?.close();
      realtimeStt = null;
      pcmBufferChunks = [];
      budget.releaseConnection(connId);
    }

    return {
      connId,
      get sessionId() { return sessionId; },
      get state() { return state; },
      handleClientMessage,
      interrupt,
      dispose
    };
  }

  return {
    transcribeOneShot,
    streamSpeech,
    attachSession,
    orderedProviders
  };
}

module.exports = { createConversationManager, buildWavFromPcm16 };
