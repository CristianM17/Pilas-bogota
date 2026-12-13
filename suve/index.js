// SERAPH Universal Voice Engine (SUVE) — Punto de entrada desacoplado y reutilizable.
// Puede integrarse en Pilas Bogotá, SERAPH Desktop, SERAPH Droid u otras aplicaciones
// inyectando únicamente el `cognitiveHandler` (Gemini + herramientas) y un `vocabularyBuilder` opcional.

const { SUVE_STATES, BaseSTTProvider, BaseTTSProvider, BaseAudioTransport } = require('./interfaces');
const { buildSuveConfig } = require('./config');
const { createBudgetController, TARIFAS } = require('./budget');
const { createConversationManager } = require('./conversation-manager');
const { WebSocketAudioTransport } = require('./transport/websocket-transport');
const { WebRTCAudioTransport } = require('./transport/webrtc-transport');
const { ElevenLabsSTTProvider, sanitizeKeyterms } = require('./providers/stt-elevenlabs');
const { GeminiSTTProvider } = require('./providers/stt-gemini');
const { GoogleCloudSTTProvider } = require('./providers/stt-google-cloud');
const { WhisperSTTProvider } = require('./providers/stt-whisper');
const { ElevenLabsTTSProvider, prepararTextoProsodia } = require('./providers/tts-elevenlabs');
const { LorenzoTTSProvider } = require('./providers/tts-lorenzo');
const { GoogleTTSProvider } = require('./providers/tts-google');
const { LocalTTSProvider } = require('./providers/tts-local');

function createSuveEngine({
  env = process.env,
  cognitiveHandler,
  vocabularyBuilder = () => [],
  postProcessTranscript = (t) => ({ text: t, hints: null }),
  validateSpokenParity = (_display, spoken) => spoken,
  geminiStt = null,
  whisperStt = null,
  onTelemetry = null,
  fetchImpl = fetch,
  WebSocketImpl = undefined,
  clock = Date.now
} = {}) {
  const config = buildSuveConfig(env);
  const budget = createBudgetController(config.budgets, { reloj: clock });

  const wsOpts = WebSocketImpl ? { fetchImpl, WebSocketImpl, clock } : { fetchImpl, clock };
  const elevenStt = new ElevenLabsSTTProvider(config.elevenlabs, wsOpts);
  const elevenTts = new ElevenLabsTTSProvider(config.elevenlabs, wsOpts);
  const lorenzoTts = new LorenzoTTSProvider(config.lorenzo, { clock });
  const googleStt = new GoogleCloudSTTProvider(config.google, { fetchImpl, clock });
  const googleTts = new GoogleTTSProvider(config.google, { fetchImpl, clock });
  const localTts = new LocalTTSProvider();

  const sttProviders = new Map([
    ['elevenlabs', elevenStt],
    ['google', googleStt]
  ]);
  if (geminiStt) sttProviders.set('gemini', new GeminiSTTProvider(geminiStt));
  if (whisperStt) sttProviders.set('whisper', new WhisperSTTProvider({ ...whisperStt, serverUrl: config.whisper.serverUrl, fetchImpl, clock }));

  const ttsProviders = new Map([
    ['elevenlabs', elevenTts],
    ['lorenzo', lorenzoTts],
    ['google', googleTts],
    ['local', localTts]
  ]);

  const manager = createConversationManager({
    config,
    sttProviders,
    ttsProviders,
    budget,
    cognitiveHandler,
    vocabularyBuilder,
    postProcessTranscript,
    validateSpokenParity,
    onTelemetry,
    clock
  });

  function status() {
    const activeStt = manager.orderedProviders(sttProviders, config.providers.sttPrimary, config.providers.sttFallbacks)[0]?.id || 'browser';
    const activeTts = manager.orderedProviders(ttsProviders, config.providers.ttsPrimary, config.providers.ttsFallbacks)[0]?.id || 'local';
    return {
      engine: 'SUVE',
      version: '1.0.0',
      pipecat: {
        adopted: false,
        reason: 'El backend de Pilas Bogotá es Node.js nativo con WebSockets (`ws`) y acceso en memoria al Urban Incident Store; Pipecat exige un servidor Python paralelo y un broker WebRTC (Daily/LiveKit). SUVE ofrece streaming bidireccional, VAD, barge-in <200ms y proveedores intercambiables en un solo proceso sin sobrecarga de RAM ni IPC.'
      },
      active: {
        stt: activeStt,
        tts: activeTts,
        llm: config.providers.llmPrimary,
        realtimeSttAvailable: elevenStt.isAvailable()
      },
      configured: {
        sttPrimary: config.providers.sttPrimary,
        sttFallbacks: config.providers.sttFallbacks,
        ttsPrimary: config.providers.ttsPrimary,
        ttsFallbacks: config.providers.ttsFallbacks,
        elevenlabsKeyConfigured: Boolean(config.elevenlabs.apiKey),
        elevenlabsVoiceIdConfigured: Boolean(elevenTts.getSettings().voiceId),
        elevenlabsSttModel: config.elevenlabs.sttModel,
        elevenlabsTtsModel: elevenTts.getSettings().modelId,
        elevenlabsCommitStrategy: config.elevenlabs.sttCommitStrategy,
        lorenzoPreserved: lorenzoTts.isAvailable(),
        radioContinuousBlocked: !config.elevenlabs.allowRadioContinuous
      },
      sttProviders: [...sttProviders.values()].map((p) => p.getInfo()),
      ttsProviders: [...ttsProviders.values()].map((p) => p.getInfo()),
      voiceSettings: elevenTts.getSettings(),
      budget: budget.snapshot()
    };
  }

  async function listAvailableVoices() {
    const [elevenVoices, lorenzoVoices] = await Promise.all([
      elevenTts.listVoices().catch(() => []),
      lorenzoTts.listVoices().catch(() => [])
    ]);
    return {
      elevenlabs: elevenVoices,
      lorenzo: lorenzoVoices
    };
  }

  return {
    config,
    budget,
    sttProviders,
    ttsProviders,
    elevenStt,
    elevenTts,
    lorenzoTts,
    status,
    listAvailableVoices,
    createClientSttToken: (opts = {}) => elevenStt.createClientToken({
      ...opts,
      keyterms: opts.keyterms || vocabularyBuilder(opts.context || {})
    }),
    updateVoiceSettings: (patch) => elevenTts.updateSettings(patch),
    transcribeOneShot: manager.transcribeOneShot,
    streamSpeech: manager.streamSpeech,
    attachSession: manager.attachSession,
    WebSocketAudioTransport,
    WebRTCAudioTransport
  };
}

module.exports = {
  createSuveEngine,
  SUVE_STATES,
  BaseSTTProvider,
  BaseTTSProvider,
  BaseAudioTransport,
  WebSocketAudioTransport,
  WebRTCAudioTransport,
  ElevenLabsSTTProvider,
  ElevenLabsTTSProvider,
  LorenzoTTSProvider,
  sanitizeKeyterms,
  prepararTextoProsodia,
  TARIFAS
};
