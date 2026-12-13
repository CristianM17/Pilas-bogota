// SERAPH Universal Voice Engine (SUVE) — Control de consumo, presupuestos y escalabilidad (Sección 31.11).
// Mide minutos STT, caracteres/créditos TTS, tokens LLM, costo por sesión/usuario,
// límites diarios/mensuales y conexiones simultáneas.

// Tarifas orientativas por proveedor (USD) para estimación de presupuesto:
const TARIFAS = {
  sttPerMinUsd: {
    elevenlabs: 0.0085,   // ~USD 0.40–0.50 / hora en planes comerciales Scribe Realtime
    gemini: 0.0018,       // Audio en gemini-3.5-flash-lite
    google: 0.016,        // Google Cloud Speech-to-Text v2
    whisper: 0.0          // Local en CPU
  },
  ttsPer1kCharsUsd: {
    elevenlabs_flash: 0.075,        // Flash v2.5 (~50 % del costo de modelos pesados)
    elevenlabs_multilingual: 0.15,  // Multilingual v2 / v3
    google: 0.016,                  // Neural2 / Chirp3-HD
    lorenzo: 0.0,                   // Edge Read Aloud
    local: 0.0
  }
};

function createBudgetController(limits = {}, { reloj = Date.now } = {}) {
  const cfg = {
    dailySttMinutes: limits.dailySttMinutes || 120,
    monthlySttMinutes: limits.monthlySttMinutes || 2000,
    dailyTtsChars: limits.dailyTtsChars || 120_000,
    monthlyTtsChars: limits.monthlyTtsChars || 2_000_000,
    dailyBudgetUsd: limits.dailyBudgetUsd || 10,
    monthlyBudgetUsd: limits.monthlyBudgetUsd || 100,
    maxConcurrentConnections: limits.maxConcurrentConnections || 20,
    maxSessionChars: limits.maxSessionChars || 20_000
  };

  let currentDay = '';
  let currentMonth = '';
  const daily = { sttMinutes: 0, ttsChars: 0, llmTokens: 0, costUsd: 0 };
  const monthly = { sttMinutes: 0, ttsChars: 0, llmTokens: 0, costUsd: 0 };
  const bySession = new Map();
  const byUser = new Map();
  const activeConnections = new Set();

  const latencias = {
    sttFirstPartialMs: [],
    sttFinalMs: [],
    ttsFirstAudioMs: [],
    bargeInMs: [],
    totalTurnMs: []
  };

  function rollover() {
    const iso = new Date(reloj()).toISOString();
    const day = iso.slice(0, 10);
    const month = iso.slice(0, 7);
    if (day !== currentDay) {
      currentDay = day;
      daily.sttMinutes = 0; daily.ttsChars = 0; daily.llmTokens = 0; daily.costUsd = 0;
    }
    if (month !== currentMonth) {
      currentMonth = month;
      monthly.sttMinutes = 0; monthly.ttsChars = 0; monthly.llmTokens = 0; monthly.costUsd = 0;
    }
  }

  function ensureBucket(map, id) {
    if (!id) return null;
    let b = map.get(id);
    if (!b) {
      b = { sttMinutes: 0, ttsChars: 0, llmTokens: 0, costUsd: 0, turns: 0, updatedAt: reloj() };
      map.set(id, b);
      if (map.size > 500) map.delete(map.keys().next().value);
    }
    b.updatedAt = reloj();
    return b;
  }

  function pushLatency(key, ms) {
    if (!latencias[key] || !Number.isFinite(ms) || ms < 0) return;
    latencias[key].push(ms);
    if (latencias[key].length > 200) latencias[key].shift();
  }

  function summarizeLatency(arr) {
    if (!arr.length) return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
    const sorted = [...arr].sort((a, b) => a - b);
    const sum = sorted.reduce((a, b) => a + b, 0);
    const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    return {
      count: sorted.length,
      avgMs: Math.round(sum / sorted.length),
      p50Ms: Math.round(at(0.5)),
      p95Ms: Math.round(at(0.95)),
      maxMs: Math.round(sorted[sorted.length - 1])
    };
  }

  function acquireConnection(connId) {
    if (activeConnections.size >= cfg.maxConcurrentConnections) {
      return { ok: false, reason: 'max_concurrent_connections' };
    }
    activeConnections.add(connId);
    return { ok: true, active: activeConnections.size };
  }

  function releaseConnection(connId) {
    activeConnections.delete(connId);
  }

  function canUseStt({ minutes = 0.1 } = {}) {
    rollover();
    if (daily.sttMinutes + minutes > cfg.dailySttMinutes) return { ok: false, reason: 'daily_stt_limit' };
    if (monthly.sttMinutes + minutes > cfg.monthlySttMinutes) return { ok: false, reason: 'monthly_stt_limit' };
    if (daily.costUsd >= cfg.dailyBudgetUsd) return { ok: false, reason: 'daily_budget_exceeded' };
    if (monthly.costUsd >= cfg.monthlyBudgetUsd) return { ok: false, reason: 'monthly_budget_exceeded' };
    return { ok: true };
  }

  function canUseTts({ chars = 0, sessionId = null, audioEnabled = true } = {}) {
    if (!audioEnabled) return { ok: false, reason: 'audio_disabled_by_user' };
    rollover();
    if (daily.ttsChars + chars > cfg.dailyTtsChars) return { ok: false, reason: 'daily_tts_limit' };
    if (monthly.ttsChars + chars > cfg.monthlyTtsChars) return { ok: false, reason: 'monthly_tts_limit' };
    if (daily.costUsd >= cfg.dailyBudgetUsd) return { ok: false, reason: 'daily_budget_exceeded' };
    if (monthly.costUsd >= cfg.monthlyBudgetUsd) return { ok: false, reason: 'monthly_budget_exceeded' };
    const sess = sessionId ? bySession.get(sessionId) : null;
    if (sess && sess.ttsChars + chars > cfg.maxSessionChars) return { ok: false, reason: 'session_tts_limit' };
    return { ok: true };
  }

  function recordStt({ provider = 'elevenlabs', seconds = 0, sessionId = null, userId = null, firstPartialMs = null, finalMs = null }) {
    rollover();
    const mins = Math.max(0, Number(seconds) || 0) / 60;
    const rate = TARIFAS.sttPerMinUsd[provider] ?? 0.005;
    const usd = Number((mins * rate).toFixed(6));
    daily.sttMinutes = Number((daily.sttMinutes + mins).toFixed(4));
    monthly.sttMinutes = Number((monthly.sttMinutes + mins).toFixed(4));
    daily.costUsd = Number((daily.costUsd + usd).toFixed(6));
    monthly.costUsd = Number((monthly.costUsd + usd).toFixed(6));
    for (const b of [ensureBucket(bySession, sessionId), ensureBucket(byUser, userId)]) {
      if (!b) continue;
      b.sttMinutes = Number((b.sttMinutes + mins).toFixed(4));
      b.costUsd = Number((b.costUsd + usd).toFixed(6));
    }
    if (Number.isFinite(firstPartialMs)) pushLatency('sttFirstPartialMs', firstPartialMs);
    if (Number.isFinite(finalMs)) pushLatency('sttFinalMs', finalMs);
    return { minutes: mins, costUsd: usd };
  }

  function recordTts({ provider = 'elevenlabs', model = 'eleven_flash_v2_5', chars = 0, sessionId = null, userId = null, ttfaMs = null }) {
    rollover();
    const n = Math.max(0, Number(chars) || 0);
    const rateKey = provider === 'elevenlabs'
      ? (/flash|turbo/i.test(model) ? 'elevenlabs_flash' : 'elevenlabs_multilingual')
      : provider;
    const rate = TARIFAS.ttsPer1kCharsUsd[rateKey] ?? 0;
    const usd = Number(((n / 1000) * rate).toFixed(6));
    daily.ttsChars += n;
    monthly.ttsChars += n;
    daily.costUsd = Number((daily.costUsd + usd).toFixed(6));
    monthly.costUsd = Number((monthly.costUsd + usd).toFixed(6));
    for (const b of [ensureBucket(bySession, sessionId), ensureBucket(byUser, userId)]) {
      if (!b) continue;
      b.ttsChars += n;
      b.costUsd = Number((b.costUsd + usd).toFixed(6));
    }
    if (Number.isFinite(ttfaMs)) pushLatency('ttsFirstAudioMs', ttfaMs);
    return { chars: n, costUsd: usd };
  }

  function recordTurn({ sessionId = null, userId = null, llmTokens = 0, llmCostUsd = 0, totalMs = null }) {
    rollover();
    const tok = Math.max(0, Number(llmTokens) || 0);
    const usd = Math.max(0, Number(llmCostUsd) || 0);
    daily.llmTokens += tok;
    monthly.llmTokens += tok;
    daily.costUsd = Number((daily.costUsd + usd).toFixed(6));
    monthly.costUsd = Number((monthly.costUsd + usd).toFixed(6));
    for (const b of [ensureBucket(bySession, sessionId), ensureBucket(byUser, userId)]) {
      if (!b) continue;
      b.llmTokens += tok;
      b.costUsd = Number((b.costUsd + usd).toFixed(6));
      b.turns += 1;
    }
    if (Number.isFinite(totalMs)) pushLatency('totalTurnMs', totalMs);
  }

  function recordBargeIn(ms) {
    if (Number.isFinite(ms)) pushLatency('bargeInMs', ms);
  }

  function snapshot() {
    rollover();
    return {
      activeConnections: activeConnections.size,
      maxConcurrentConnections: cfg.maxConcurrentConnections,
      daily: { ...daily, limits: { sttMinutes: cfg.dailySttMinutes, ttsChars: cfg.dailyTtsChars, budgetUsd: cfg.dailyBudgetUsd } },
      monthly: { ...monthly, limits: { sttMinutes: cfg.monthlySttMinutes, ttsChars: cfg.monthlyTtsChars, budgetUsd: cfg.monthlyBudgetUsd } },
      activeSessionsTracked: bySession.size,
      activeUsersTracked: byUser.size,
      latencies: {
        sttFirstPartial: summarizeLatency(latencias.sttFirstPartialMs),
        sttFinal: summarizeLatency(latencias.sttFinalMs),
        ttsFirstAudio: summarizeLatency(latencias.ttsFirstAudioMs),
        bargeIn: summarizeLatency(latencias.bargeInMs),
        totalTurn: summarizeLatency(latencias.totalTurnMs)
      }
    };
  }

  return {
    acquireConnection,
    releaseConnection,
    canUseStt,
    canUseTts,
    recordStt,
    recordTts,
    recordTurn,
    recordBargeIn,
    snapshot,
    TARIFAS
  };
}

module.exports = { createBudgetController, TARIFAS };
