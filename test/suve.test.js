const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const {
  createSuveEngine,
  SUVE_STATES,
  ElevenLabsSTTProvider,
  ElevenLabsTTSProvider,
  BaseAudioTransport,
  prepararTextoProsodia,
  sanitizeKeyterms
} = require('../suve');
const { buildBogotaVocabulary, postProcessBogotaTranscript } = require('../services/suve-pilas');
const { LOCALIDADES } = require('../services/localidades');

// Transporte en memoria para probar el protocolo bidireccional SUVE determinísticamente
class MemoryTransport extends BaseAudioTransport {
  constructor() {
    super('memory');
    this.events = [];
    this.audioChunks = [];
    this.closed = false;
  }
  sendEvent(ev) {
    this.events.push(ev);
    return true;
  }
  sendAudioChunk(buf, meta) {
    this.audioChunks.push({ buf: Buffer.from(buf), meta });
    return true;
  }
  close(code, reason) {
    this.closed = { code, reason };
  }
}

// Mock WebSocket compatible con la API de `ws` para probar ElevenLabs Realtime STT y TTS WS
class MockWS extends EventEmitter {
  static instances = [];
  constructor(url, opts = {}) {
    super();
    this.url = url;
    this.opts = opts;
    this.readyState = 0;
    this.sent = [];
    MockWS.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit('open');
    });
  }
  send(data) {
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
  terminate() {
    this.readyState = 3;
    this.emit('close');
  }
  receiveJson(obj) {
    this.emit('message', JSON.stringify(obj));
  }
}

test('SUVE está 100 % desacoplado de services/ de Pilas Bogotá (reutilizable en Desktop y Droid)', () => {
  const suveDir = path.join(__dirname, '..', 'suve');
  const archivos = [];
  function recorrer(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) recorrer(full);
      else if (entry.name.endsWith('.js')) archivos.push(full);
    }
  }
  recorrer(suveDir);
  assert.ok(archivos.length >= 12, 'Deben existir los módulos desacoplados de SUVE');
  for (const file of archivos) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!src.includes('../services/'), `${path.basename(file)} no debe importar desde services/ de Pilas Bogotá`);
    assert.ok(!src.includes('../../services/'), `${path.basename(file)} no debe importar desde services/ de Pilas Bogotá`);
  }
});

test('Vocabulario dinámico de Bogotá incluye 20 localidades, Soacha, entidades y barrios activos <= 50 chars', () => {
  const base = buildBogotaVocabulary({});
  for (const loc of LOCALIDADES) {
    assert.ok(base.includes(loc.nombre), `Falta localidad ${loc.nombre} en keyterms`);
  }
  assert.ok(base.includes('Soacha'));
  assert.ok(base.includes('SERAPH'));
  assert.ok(base.includes('Pilas Bogotá'));
  assert.ok(base.includes('IDIGER'));
  assert.ok(base.includes('TransMilenio'));
  assert.ok(base.every((t) => t.length > 0 && t.length <= 50), 'Todos los keyterms deben medir <= 50 caracteres');

  const kennedyVocab = buildBogotaVocabulary({ active_locality: 'kennedy' }, { maxTerms: 220 });
  const subaVocab = buildBogotaVocabulary({ active_locality: 'suba' }, { maxTerms: 220 });
  assert.notDeepEqual(kennedyVocab, subaVocab, 'El vocabulario debe adaptarse dinámicamente según la localidad activa');
  assert.ok(sanitizeKeyterms(['  Engativá  ', 'engativá', 'x'.repeat(60), 'Suba']).length === 2);

  // Segunda capa fonética entrega pistas sin sobreescribir silenciosamente la transcripción
  const post = postProcessBogotaTranscript('Vivo en gatillo iba');
  assert.equal(post.text, 'Vivo en gatillo iba');
  const sug = post.hints?.primary?.locality || post.hints?.candidates?.[0]?.display_name;
  assert.equal(sug, 'Engativá', 'Debe sugerir Engativá por similitud fonética sin alterar la transcripción');
});

test('ElevenLabsSTTProvider: single-use-token, Realtime Scribe WS, partial/committed y update_keyterms dinámico', async () => {
  MockWS.instances = [];
  let tokenReq = null;
  const mockFetch = async (url, init) => {
    tokenReq = { url, init };
    if (url.includes('/v1/single-use-token/realtime_scribe')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ token: 'sutkn_test_123456' })
      };
    }
    if (url.includes('/v1/speech-to-text')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ text: '¿Qué pasa en Engativá hoy?', language_code: 'spa' })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const stt = new ElevenLabsSTTProvider({
    apiKey: 'sk_secret_never_leak',
    baseUrl: 'https://api.elevenlabs.io',
    wsBaseUrl: 'wss://api.elevenlabs.io',
    sttModel: 'scribe_v3_live',
    sttBatchModel: 'scribe_v2',
    sttLanguageCode: 'spa',
    sttCommitStrategy: 'turn_prediction'
  }, { fetchImpl: mockFetch, WebSocketImpl: MockWS });

  assert.equal(stt.isAvailable(), true);
  assert.equal(stt.maxKeyterms, 10000);

  // 1) Single-Use Token para cliente sin exponer la API key
  const tok = await stt.createClientToken({ keyterms: ['Engativá', 'Usaquén'] });
  assert.equal(tok.token, 'sutkn_test_123456');
  assert.equal(tok.modelId, 'scribe_v3_live');
  assert.ok(!JSON.stringify(tok).includes('sk_secret_never_leak'), 'La clave privada jamás debe salir al cliente');
  assert.equal(tokenReq.init.headers['xi-api-key'], 'sk_secret_never_leak');

  // 2) Realtime WS session + partials + committed + update_keyterms
  const partials = [];
  const committed = [];
  let keytermsAck = 0;
  let startedMeta = null;

  const session = await stt.openRealtimeSession({
    keyterms: ['Engativá', 'Usaquén'],
    onSessionStarted: (m) => { startedMeta = m; },
    onPartial: (t, m) => partials.push({ t, m }),
    onCommitted: (t, m) => committed.push({ t, m }),
    onKeytermsUpdated: (c) => { keytermsAck = c; }
  });

  const ws = MockWS.instances[0];
  assert.ok(ws.url.startsWith('wss://api.elevenlabs.io/v1/speech-to-text/realtime?'));
  assert.ok(ws.url.includes('model_id=scribe_v3_live'));
  assert.ok(ws.url.includes('commit_strategy=turn_prediction'));
  assert.equal(ws.opts.headers['xi-api-key'], 'sk_secret_never_leak');

  ws.receiveJson({ message_type: 'session_started', session_id: 'el_sess_1' });
  assert.equal(startedMeta.session_id, 'el_sess_1');

  session.sendAudioChunk(Buffer.alloc(3200).toString('base64'));
  assert.equal(ws.sent[0].message_type, 'input_audio_chunk');

  ws.receiveJson({ message_type: 'partial_transcript', text: 'Qué pasa en Enga' });
  ws.receiveJson({ message_type: 'committed_transcript', text: '¿Qué pasa en Engativá?' });
  assert.equal(partials.length, 1);
  assert.ok(partials[0].m.firstPartialMs >= 0 && partials[0].m.firstPartialMs < 500);
  assert.equal(committed[0].t, '¿Qué pasa en Engativá?');

  session.updateKeyterms(['Suba', 'Tibabuyes', 'Suba Rincón']);
  assert.equal(ws.sent[1].message_type, 'update_keyterms');
  assert.deepEqual(ws.sent[1].keyterms, ['Suba', 'Tibabuyes', 'Suba Rincón']);
  ws.receiveJson({ message_type: 'keyterms_updated', keyterms: ['Suba', 'Tibabuyes', 'Suba Rincón'] });
  assert.equal(keytermsAck, 3);
  session.close();

  // 3) Batch HTTP fallback (scribe_v2)
  const batch = await stt.transcribeBuffer(Buffer.from('RIFF....WAVE'), { keyterms: ['Engativá'] });
  assert.equal(batch.ok, true);
  assert.equal(batch.provider, 'elevenlabs:scribe_v2');
  assert.equal(batch.text, '¿Qué pasa en Engativá hoy?');
});

test('ElevenLabsTTSProvider: streaming HTTP, voice_settings, prosodia segura en negaciones, WS stream-input y cancelación', async () => {
  MockWS.instances = [];
  const pros = prepararTextoProsodia('Elsu no registra cortes en SERAPH ni EAAB; verifica IDIGER.');
  assert.ok(pros.includes('No hay registros en Elsu'), 'Debe preservar la negación con pausa acústica clara');
  assert.ok(pros.includes('Seraf') && pros.includes('Acueducto de Bogotá') && pros.includes('Idiger'));

  let lastBody = null;
  let lastUrl = '';
  const mockFetch = async (url, init) => {
    lastUrl = url;
    if (url.includes('/v1/voices')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          voices: [{ voice_id: 'v_seraph_co', name: 'Seraph CO', category: 'premade', labels: { accent: 'colombian', gender: 'male' } }]
        })
      };
    }
    lastBody = JSON.parse(init.body);
    const chunks = [Buffer.from('MP3_CHUNK_1'), Buffer.from('MP3_CHUNK_2'), Buffer.from('MP3_CHUNK_3')];
    let idx = 0;
    return {
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            async read() {
              if (init.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
              if (idx >= chunks.length) return { done: true };
              await new Promise((r) => setTimeout(r, 5));
              return { done: false, value: chunks[idx++] };
            },
            async cancel() {}
          };
        }
      }
    };
  };

  const tts = new ElevenLabsTTSProvider({
    apiKey: 'sk_tts_key',
    baseUrl: 'https://api.elevenlabs.io',
    wsBaseUrl: 'wss://api.elevenlabs.io',
    voiceId: 'v_seraph_co',
    ttsModel: 'eleven_flash_v2_5',
    ttsOutputFormat: 'mp3_44100_128',
    ttsLanguageCode: 'es',
    voiceSettings: { speed: 0.96, stability: 0.6, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true }
  }, { fetchImpl: mockFetch, WebSocketImpl: MockWS });

  // Ajuste de parámetros vocales con clamping seguro
  const updated = tts.updateSettings({ voiceSettings: { speed: 1.9, stability: -0.2, style: 0.35 } });
  assert.equal(updated.voiceSettings.speed, 1.2);
  assert.equal(updated.voiceSettings.stability, 0);
  assert.equal(updated.voiceSettings.style, 0.35);

  const voices = await tts.listVoices();
  assert.equal(voices.length, 1);
  assert.equal(voices[0].voice_id, 'v_seraph_co');

  // Streaming HTTP
  const received = [];
  let ttfa = null;
  for await (const c of tts.synthesizeStream('No hay cortes registrados en Suba.', { onFirstChunk: (ms) => { ttfa = ms; } })) {
    received.push(c);
  }
  assert.equal(received.length, 3);
  assert.ok(ttfa >= 0);
  assert.ok(lastUrl.includes('/v1/text-to-speech/v_seraph_co/stream?output_format=mp3_44100_128'));
  assert.equal(lastBody.model_id, 'eleven_flash_v2_5');
  assert.equal(lastBody.voice_settings.speed, 1.2);

  // Cancelación mid-stream vía AbortController
  const ctrl = new AbortController();
  const partialChunks = [];
  for await (const c of tts.synthesizeStream('Respuesta larga para cancelar.', { signal: ctrl.signal })) {
    partialChunks.push(c);
    ctrl.abort('barge_in');
  }
  assert.equal(partialChunks.length, 1, 'Debe detener el streaming inmediatamente al abortar');

  // WebSocket stream-input
  const wsAudio = [];
  const wsStream = await tts.openWebSocketStream({
    onAudioChunk: (buf) => wsAudio.push(buf)
  });
  const ws = MockWS.instances[0];
  wsStream.sendText('Hola desde SERAPH', { flush: true });
  wsStream.finish();
  assert.ok(ws.sent.length >= 3, 'Debe enviar BOS, fragmento de texto y EOS');
  assert.ok(ws.sent[1].text.includes('Seraf'));
  ws.receiveJson({ audio: Buffer.from('WS_AUDIO_1').toString('base64') });
  assert.equal(wsAudio.length, 1);
  wsStream.abort();
});

test('ConversationManager: conversación continua, barge-in coordinado < 200 ms, conservación de contexto y Audio OFF = 0 consumo', async () => {
  MockWS.instances = [];
  let llmAborted = false;
  let lastSessionReceived = null;
  let turnNum = 0;

  const mockFetch = async (url, init) => {
    if (url.includes('/stream')) {
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              async read() {
                if (init.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
                if (i >= 10) return { done: true };
                await new Promise((r) => setTimeout(r, 25));
                i++;
                return { done: false, value: Buffer.from(`CHUNK_${i}`) };
              },
              async cancel() {}
            };
          }
        }
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const engine = createSuveEngine({
    env: {
      ELEVENLABS_API_KEY: 'sk_test_live',
      ELEVENLABS_VOICE_ID: 'voice_seraph_test',
      ELEVENLABS_STT_MODEL: 'scribe_v3_live',
      ELEVENLABS_TTS_MODEL: 'eleven_flash_v2_5',
      SERAPH_STT_PROVIDER: 'elevenlabs',
      SERAPH_TTS_PROVIDER: 'elevenlabs',
      SUVE_MAX_CONCURRENT_WS: '2'
    },
    fetchImpl: mockFetch,
    WebSocketImpl: MockWS,
    vocabularyBuilder: (ctx) => buildBogotaVocabulary(ctx),
    postProcessTranscript: postProcessBogotaTranscript,
    cognitiveHandler: async ({ text, sessionId, signal }) => {
      turnNum++;
      lastSessionReceived = sessionId;
      signal.addEventListener('abort', () => { llmAborted = true; });
      if (text.includes('lento')) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 600);
          signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); });
        });
      }
      return {
        session_id: sessionId,
        display_response: `En Suba no hay cortes activos en este momento (${turnNum}).`,
        spoken_response: `En Suba no hay cortes activos en este momento (${turnNum}).`,
        contexto: { active_locality: 'suba', localidad: 'suba', nombre: 'Suba' }
      };
    }
  });

  // Verificación de estado y decisión arquitectónica sobre Pipecat y radio 24/7
  const st = engine.status();
  assert.equal(st.pipecat.adopted, false);
  assert.ok(st.pipecat.reason.includes('Node.js'));
  assert.equal(st.configured.radioContinuousBlocked, true);
  assert.equal(st.active.stt, 'elevenlabs');
  assert.equal(st.active.tts, 'elevenlabs');

  const transport = new MemoryTransport();
  const sess = engine.attachSession(transport, { sessionId: 'sess_suba_1', audioEnabled: true });
  await sess.handleClientMessage({ type: 'start_listening' });
  const ws = MockWS.instances[0];
  ws.receiveJson({ message_type: 'session_started', session_id: 'el_1' });

  // 1) Turno completo con audio streaming y actualización automática de keyterms a Suba
  const turnPromise = sess.handleClientMessage({ type: 'text_turn', text: '¿Qué hay en Suba?' });
  await new Promise((r) => setTimeout(r, 70));

  // Mientras SERAPH está hablando (SPEAKING), el usuario interrumpe (barge-in)
  const bargeStart = Date.now();
  const bargeRes = sess.interrupt('user_barge_in');
  const bargeElapsed = Date.now() - bargeStart;
  await turnPromise;

  assert.ok(bargeRes.elapsedMs < 200 && bargeElapsed < 200, `Barge-in debe completarse en <200ms (fue ${bargeRes.elapsedMs}ms)`);
  assert.ok(transport.events.some((e) => e.type === 'audio_cancel'), 'Debe emitir audio_cancel al cliente');
  assert.ok(transport.events.some((e) => e.type === 'assistant_response'));
  assert.ok(ws.sent.some((m) => m.message_type === 'update_keyterms'), 'Debe actualizar keyterms dinámicamente al cambiar contexto a Suba');

  // 2) Interrupción durante generación LLM lenta debe abortar AbortSignal y conservar session_id
  llmAborted = false;
  const slowTurn = sess.handleClientMessage({ type: 'text_turn', text: 'consulta lento por favor' });
  await new Promise((r) => setTimeout(r, 30));
  sess.interrupt('voice_barge_in');
  await slowTurn;
  assert.equal(llmAborted, true, 'El barge-in debe abortar operaciones LLM en curso');
  assert.equal(sess.sessionId, 'sess_suba_1', 'La interrupción no debe perder el session_id');

  // 3) Audio OFF -> 0 caracteres TTS consumidos
  const charsBefore = engine.budget.snapshot().daily.ttsChars;
  await sess.handleClientMessage({ type: 'config', audio_enabled: false });
  const chunksBefore = transport.audioChunks.length;
  await sess.handleClientMessage({ type: 'text_turn', text: '¿Y qué más hay allá?' });
  assert.equal(lastSessionReceived, 'sess_suba_1', 'Debe conservar contexto de sesión tras barge-in');
  assert.equal(engine.budget.snapshot().daily.ttsChars, charsBefore, 'Con audio apagado el consumo TTS debe ser 0');
  assert.equal(transport.audioChunks.length, chunksBefore, 'No debe enviar audio cuando el usuario apagó el audio');

  // 4) Límite de conexiones simultáneas (SUVE_MAX_CONCURRENT_WS=2)
  const t2 = new MemoryTransport();
  const s2 = engine.attachSession(t2);
  assert.ok(s2);
  const t3 = new MemoryTransport();
  const s3 = engine.attachSession(t3);
  assert.equal(s3, null, 'Debe rechazar la 3a conexión cuando el límite es 2');
  assert.equal(t3.events[0].code, 'MAX_CONNECTIONS');

  sess.dispose();
  s2.dispose();
  assert.equal(engine.budget.snapshot().activeConnections, 0);
});

test('Proveedores intercambiables y failover automático: ElevenLabs ausente/fallando -> Gemini STT y Lorenzo/Local TTS', async () => {
  const engine = createSuveEngine({
    env: {
      // Sin ELEVENLABS_API_KEY: debe operar sin errores cayendo a Gemini + Lorenzo/Local
      SERAPH_STT_PROVIDER: 'elevenlabs',
      SERAPH_STT_FALLBACK: 'gemini',
      SERAPH_TTS_PROVIDER: 'elevenlabs',
      SERAPH_TTS_FALLBACK: 'local',
      SUVE_DAILY_STT_MINUTES: '1',
      SUVE_DAILY_TTS_CHARS: '1000'
    },
    geminiStt: {
      isAvailableFn: () => true,
      transcribeFn: async () => ({ ok: true, provider: 'gemini:gemini-3.5-flash-lite', ms: 120, text: 'Cortes de agua en Kennedy' })
    },
    postProcessTranscript: postProcessBogotaTranscript,
    cognitiveHandler: async () => ({ display_response: 'Ok', spoken_response: 'Ok' })
  });

  assert.equal(engine.status().active.stt, 'gemini', 'Debe seleccionar gemini automáticamente cuando ElevenLabs no tiene clave');
  assert.equal(engine.status().configured.lorenzoPreserved, true, 'La voz Lorenzo debe mantenerse disponible como alternativa');

  const tr = await engine.transcribeOneShot(Buffer.from('RIFF....WAVE'), { durationSecs: 2 });
  assert.equal(tr.ok, true);
  assert.equal(tr.text, 'Cortes de agua en Kennedy');
  assert.equal(tr.geoHints?.primary?.locality, 'Kennedy');

  // Límite diario STT (1 min)
  const blockedStt = await engine.transcribeOneShot(Buffer.from('RIFF....WAVE'), { durationSecs: 90 });
  assert.equal(blockedStt.ok, false);
  assert.equal(blockedStt.reason, 'daily_stt_limit');

  // Límite diario TTS (1000 chars)
  const blockedTts = await engine.streamSpeech('x'.repeat(1050));
  assert.equal(blockedTts.ok, false);
  assert.equal(blockedTts.reason, 'daily_tts_limit');

  // Audio desactivado
  const mutedTts = await engine.streamSpeech('Corto', { audioEnabled: false });
  assert.equal(mutedTts.skipped, true);
  assert.equal(mutedTts.reason, 'audio_disabled_by_user');
});
