// SERAPH Universal Voice Engine (SUVE) — Configuración tipada desde variables de entorno.
// Todas las credenciales permanecen en el backend; jamás se exponen al cliente.

const clamp = (val, min, max, def) => {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

function parseCsvList(raw, fallback = []) {
  const s = String(raw || '').trim();
  if (!s) return [...fallback];
  return s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

function buildSuveConfig(env = process.env) {
  const elevenFeatureEnabled = env.SERAPH_ELEVENLABS_ENABLED !== '0';
  const elevenKey = elevenFeatureEnabled ? String(env.ELEVENLABS_API_KEY || '').trim() : '';
  const googleSttKey = String(env.GOOGLE_CLOUD_STT_KEY || env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  const googleTtsKey = String(env.GOOGLE_CLOUD_TTS_KEY || env.GOOGLE_TTS_API_KEY || '').trim();

  // Modelos oficiales verificados en elevenlabs.io/docs:
  // STT Realtime: scribe_v3_live (turn_prediction + hasta 10.000 keyterms) | scribe_v2_realtime (VAD + manual)
  // STT Batch HTTP: scribe_v2
  // TTS Streaming baja latencia: eleven_flash_v2_5 (~75-100ms, 32 idiomas incl. es) | eleven_multilingual_v2 | eleven_v3
  const elevenSttModel = String(env.ELEVENLABS_STT_MODEL || 'scribe_v3_live').trim();
  const elevenSttBatchModel = String(env.ELEVENLABS_STT_BATCH_MODEL || 'scribe_v2').trim();
  const elevenTtsModel = String(env.ELEVENLABS_TTS_MODEL || 'eleven_flash_v2_5').trim();
  const elevenVoiceId = String(env.ELEVENLABS_VOICE_ID || '').trim();

  // Conserva Lorenzo como alternativa activa mientras se evalúa ElevenLabs o si falta clave.
  const sttPrimary = String(env.SERAPH_STT_PROVIDER || (elevenKey ? 'elevenlabs' : 'gemini')).trim().toLowerCase();
  const ttsPrimary = String(env.SERAPH_TTS_PROVIDER || (elevenKey && elevenVoiceId ? 'elevenlabs' : 'lorenzo')).trim().toLowerCase();

  const sttFallbacks = parseCsvList(env.SERAPH_STT_FALLBACK, ['gemini', 'whisper', 'google']);
  const ttsFallbacks = parseCsvList(env.SERAPH_TTS_FALLBACK, ['lorenzo', 'google', 'local']);

  return {
    providers: {
      sttPrimary,
      sttFallbacks,
      ttsPrimary,
      ttsFallbacks,
      llmPrimary: String(env.SERAPH_LLM_PROVIDER || 'gemini').trim().toLowerCase()
    },
    elevenlabs: {
      apiKey: elevenKey,
      baseUrl: String(env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, ''),
      wsBaseUrl: String(env.ELEVENLABS_WS_BASE_URL || 'wss://api.elevenlabs.io').replace(/\/$/, ''),
      sttModel: elevenSttModel,
      sttBatchModel: elevenSttBatchModel,
      sttCommitStrategy: String(env.ELEVENLABS_STT_COMMIT_STRATEGY || (elevenSttModel === 'scribe_v3_live' ? 'turn_prediction' : 'vad')).trim(),
      sttLanguageCode: String(env.ELEVENLABS_STT_LANG || 'spa').trim(),
      sttVadSilenceSecs: clamp(env.ELEVENLABS_VAD_SILENCE_SECS, 0.3, 3.0, 1.0),
      sttVadThreshold: clamp(env.ELEVENLABS_VAD_THRESHOLD, 0.1, 0.95, 0.45),
      sttMinSpeechMs: clamp(env.ELEVENLABS_MIN_SPEECH_MS, 80, 1000, 160),
      ttsModel: elevenTtsModel,
      voiceId: elevenVoiceId,
      ttsOutputFormat: String(env.ELEVENLABS_TTS_FORMAT || 'mp3_44100_128').trim(),
      ttsLanguageCode: String(env.ELEVENLABS_TTS_LANG || 'es').trim(),
      useWsTts: env.ELEVENLABS_TTS_WS === '1',
      voiceSettings: {
        speed: clamp(env.ELEVENLABS_VOICE_SPEED, 0.7, 1.2, 0.97),
        stability: clamp(env.ELEVENLABS_VOICE_STABILITY, 0.0, 1.0, 0.58),
        similarity_boost: clamp(env.ELEVENLABS_VOICE_SIMILARITY, 0.0, 1.0, 0.78),
        style: clamp(env.ELEVENLABS_VOICE_STYLE, 0.0, 1.0, 0.18),
        use_speaker_boost: env.ELEVENLABS_SPEAKER_BOOST !== '0'
      },
      pronunciationDictionaryId: String(env.ELEVENLABS_PRONUNCIATION_DICT_ID || '').trim() || null,
      pronunciationVersionId: String(env.ELEVENLABS_PRONUNCIATION_VERSION_ID || '').trim() || null,
      maxSessionDurationSecs: clamp(env.ELEVENLABS_MAX_SESSION_SECS, 60, 1800, 900),
      allowRadioContinuous: false // Prohibido en producción por política de coste y licencia (Sección 31.11)
    },
    google: {
      sttKey: googleSttKey,
      ttsKey: googleTtsKey,
      ttsVoice: String(env.GOOGLE_TTS_VOICE || 'es-US-Chirp3-HD-Charon').trim(),
      sttLanguage: String(env.GOOGLE_STT_LANG || 'es-CO').trim()
    },
    lorenzo: {
      enabled: env.VOZ_LORENZO !== '0',
      voice: String(env.SERAPH_EDGE_TTS_VOICE || 'es-CL-LorenzoNeural').trim(),
      rate: String(env.SERAPH_EDGE_TTS_RATE || '-4%').trim(),
      volume: String(env.SERAPH_EDGE_TTS_VOLUME || '+20%').trim(),
      pitch: String(env.SERAPH_EDGE_TTS_PITCH || '+0Hz').trim()
    },
    whisper: {
      bin: String(env.WHISPER_BIN || '').trim(),
      model: String(env.WHISPER_MODEL || '').trim(),
      serverUrl: String(env.FASTER_WHISPER_URL || '').trim()
    },
    budgets: {
      dailySttMinutes: clamp(env.SUVE_DAILY_STT_MINUTES, 1, 10000, 120),
      monthlySttMinutes: clamp(env.SUVE_MONTHLY_STT_MINUTES, 10, 100000, 2000),
      dailyTtsChars: clamp(env.SUVE_DAILY_TTS_CHARS, 1000, 5_000_000, 120_000),
      monthlyTtsChars: clamp(env.SUVE_MONTHLY_TTS_CHARS, 10000, 50_000_000, 2_000_000),
      dailyBudgetUsd: clamp(env.SUVE_DAILY_BUDGET_USD, 0.5, 500, 10),
      monthlyBudgetUsd: clamp(env.SUVE_MONTHLY_BUDGET_USD, 1, 5000, 100),
      maxConcurrentConnections: clamp(env.SUVE_MAX_CONCURRENT_WS, 1, 200, 20),
      maxSessionChars: clamp(env.SUVE_MAX_SESSION_CHARS, 500, 200_000, 20_000)
    }
  };
}

module.exports = { buildSuveConfig };
