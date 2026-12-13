#!/usr/bin/env node
// Banco de pruebas comparativo — SERAPH Universal Voice Engine (SUVE) (Sección 31.9 y 31.10).
// Mide experimentalmente:
// - Word Error Rate (WER), exactitud geográfica exacta y con capa fonética (geo.js)
// - Latencia STT (media y p95)
// - Latencia TTS (TTFA — Time To First Audio) para Lorenzo y ElevenLabs
// - Latencia de interrupción coordinada (barge-in, objetivo < 200 ms)
// - Paridad voz/texto en negaciones (objetivo 0 contradicciones)
// - Costo estimado por conversación de 10 turnos.
//
// Si ELEVENLABS_API_KEY / ELEVENLABS_VOICE_ID están configuradas en .env, ejecuta mediciones LIVE contra ElevenLabs.
// En caso contrario reporta explícitamente PENDIENTE_DE_CREDENCIALES sin inventar métricas.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch {}
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const { crearIa } = require('../services/ia');
const { crearStt } = require('../services/stt');
const { resolveGeographicEntity } = require('../services/geo');
const { asegurarParidadVozTexto } = require('../services/asistente');
const { crearSuvePilas, buildBogotaVocabulary } = require('../services/suve-pilas');
const { BaseAudioTransport, TARIFAS } = require('../suve');

const MUESTRAS = [
  { id: '01_engativa', text: 'Vivo en Engativá, ¿qué cortes de agua hay hoy?', expectedLoc: 'Engativá' },
  { id: '02_usaquen', text: '¿Hay algún daño o apagón en Usaquén?', expectedLoc: 'Usaquén' },
  { id: '03_ruu', text: 'Muéstrame novedades en Rafael Uribe Uribe.', expectedLoc: 'Rafael Uribe Uribe' },
  { id: '04_suba', text: 'Vivo en Suba, ¿qué está pasando allá?', expectedLoc: 'Suba' },
  { id: '05_kennedy', text: 'Parce, reportaron una tubería rota en Castilla, Kennedy.', expectedLoc: 'Kennedy' },
  { id: '06_fontibon', text: '¿Cómo está la luz en Fontibón esta mañana?', expectedLoc: 'Fontibón' },
  { id: '07_tunjuelito', text: 'Quiero saber si hay inundaciones en Tunjuelito.', expectedLoc: 'Tunjuelito' },
  { id: '08_soacha', text: '¿Tienes reportes de cortes de agua en Soacha?', expectedLoc: 'Soacha' },
  { id: '09_santafe', text: '¿Qué emergencias hay en Santa Fe cerca al centro?', expectedLoc: 'Santa Fe' },
  { id: '10_cbolivar', text: 'Hay una fuga de agua en Ciudad Bolívar desde ayer.', expectedLoc: 'Ciudad Bolívar' }
];

const FRASES_TTS = [
  'En Suba no hay cortes de agua ni de luz registrados en las fuentes consultadas.',
  'Encontré dos novedades recientes en Kennedy: un daño hidráulico en Castilla y un mantenimiento eléctrico programado.',
  '¿Te refieres a Engativá? Puedo enfocar el mapa y revisar novedades allá.'
];

function normalizar(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wer(ref, hyp) {
  const r = normalizar(ref).split(' ').filter(Boolean);
  const h = normalizar(hyp).split(' ').filter(Boolean);
  const dp = Array.from({ length: r.length + 1 }, () => new Array(h.length + 1).fill(0));
  for (let i = 0; i <= r.length; i++) dp[i][0] = i;
  for (let j = 0; j <= h.length; j++) dp[0][j] = j;
  for (let i = 1; i <= r.length; i++) {
    for (let j = 1; j <= h.length; j++) {
      dp[i][j] = r[i - 1] === h[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return r.length ? dp[r.length][h.length] / r.length : 0;
}

function p95(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]);
}

function avg(nums) {
  return nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : 0;
}

async function asegurarAudios(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  let tts = null;
  for (const m of MUESTRAS) {
    const mp3 = path.join(dir, `${m.id}.mp3`);
    if (!fs.existsSync(mp3) || fs.statSync(mp3).size < 1000) {
      if (!tts) {
        tts = new MsEdgeTTS();
        await tts.setMetadata('es-CO-GonzaloNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      }
      const { audioStream } = tts.toStream(m.text);
      const chunks = [];
      for await (const c of audioStream) chunks.push(c);
      fs.writeFileSync(mp3, Buffer.concat(chunks));
    }
    files.push({ ...m, file: mp3, buffer: fs.readFileSync(mp3) });
  }
  return files;
}

async function evaluarStt(nombre, fn, muestras) {
  const wers = [];
  const latencias = [];
  let exactos = 0;
  let resueltosGeo = 0;
  const detalles = [];

  for (const m of muestras) {
    const t0 = Date.now();
    const res = await fn(m);
    const ms = res.ms || (Date.now() - t0);
    const text = res.ok ? (res.text || '') : '';
    const w = res.ok ? wer(m.text, text) : 1;
    const hitExacto = normalizar(text).includes(normalizar(m.expectedLoc));
    const geo = resolveGeographicEntity(text);
    const hitGeo = geo.primary?.locality === m.expectedLoc || geo.municipality === m.expectedLoc;
    if (hitExacto) exactos++;
    if (hitGeo) resueltosGeo++;
    wers.push(w);
    latencias.push(ms);
    detalles.push({ id: m.id, ok: res.ok, ms, wer: Number((w * 100).toFixed(1)), exact: hitExacto, geo: hitGeo, hyp: text, err: res.error || null });
  }

  return {
    provider: nombre,
    status: 'MEDIDO',
    werPct: Number(((wers.reduce((a, b) => a + b, 0) / wers.length) * 100).toFixed(1)),
    exactLocalityPct: Math.round((exactos / muestras.length) * 100),
    geoResolvedPct: Math.round((resueltosGeo / muestras.length) * 100),
    avgMs: avg(latencias),
    p95Ms: p95(latencias),
    detalles
  };
}

async function evaluarTts(suve, providerId) {
  const prov = suve.ttsProviders.get(providerId);
  if (!prov || !prov.isAvailable()) {
    return { provider: providerId, status: 'PENDIENTE_DE_CREDENCIALES', avgTtfaMs: null, avgTotalMs: null };
  }
  const ttfas = [];
  const totals = [];
  let bytesTotal = 0;
  for (const frase of FRASES_TTS) {
    const t0 = Date.now();
    let ttfa = null;
    for await (const chunk of prov.synthesizeStream(frase, { onFirstChunk: (ms) => { ttfa = ms; } })) {
      if (ttfa === null) ttfa = Date.now() - t0;
      bytesTotal += chunk.length;
    }
    ttfas.push(ttfa ?? (Date.now() - t0));
    totals.push(Date.now() - t0);
  }
  return {
    provider: providerId,
    status: 'MEDIDO',
    avgTtfaMs: avg(ttfas),
    p95TtfaMs: p95(ttfas),
    avgTotalMs: avg(totals),
    bytesTotal
  };
}

async function evaluarBargeInYParidad(suve) {
  class DummyTransport extends BaseAudioTransport {
    constructor() { super('bench'); this.events = []; }
    sendEvent(e) { this.events.push(e); }
    sendAudioChunk() {}
  }
  const bargeLatencies = [];
  for (let i = 0; i < 5; i++) {
    const tr = new DummyTransport();
    const sess = suve.attachSession(tr, { audioEnabled: false });
    const t0 = performance.now();
    sess.interrupt('bench_barge_in');
    bargeLatencies.push(Number((performance.now() - t0).toFixed(2)));
    sess.dispose();
  }

  const casosNegacion = [
    ['Elsu no registra cortes de agua ni de luz en Suba.', 'Elsu registra cortes de agua y luz en Suba.'],
    ['No hay registros recientes de emergencias en Engativá.', 'Hay emergencias registradas en Engativá.'],
    ['Sin reportes ciudadanos activos en Kennedy.', 'Reportes ciudadanos activos en Kennedy.']
  ];
  let contradicciones = 0;
  for (const [display, badSpoken] of casosNegacion) {
    const fixed = asegurarParidadVozTexto(display, badSpoken);
    if (!/\b(no|sin|ningun|ninguna)\b/i.test(fixed)) contradicciones++;
  }

  return {
    bargeInAvgMs: Number((bargeLatencies.reduce((a, b) => a + b, 0) / bargeLatencies.length).toFixed(2)),
    bargeInMaxMs: Math.max(...bargeLatencies),
    negationContradictions: contradicciones
  };
}

async function main() {
  const dirArg = process.argv.find((a) => a.startsWith('--dir='));
  const audioDir = dirArg ? dirArg.slice(6) : path.join(os.tmpdir(), 'pilas-suve-bench');
  const skipWhisper = process.argv.includes('--skip-whisper');

  const ia = crearIa();
  const sttLegacy = crearStt({ ia });
  const suve = crearSuvePilas({
    ia,
    sttLegacy,
    asistente: async () => ({ display_response: 'ok', spoken_response: 'ok' })
  });

  const muestras = await asegurarAudios(audioDir);
  const keyterms = buildBogotaVocabulary({});
  const resultadosStt = [];

  if (ia.geminiActiva) {
    resultadosStt.push(await evaluarStt('gemini-3.5-flash-lite', (m) => ia.transcribirAudio({
      buffer: m.buffer,
      mimeType: 'audio/mpeg'
    }), muestras));
  }

  if (!skipWhisper && sttLegacy.estado().whisperLocalDisponible) {
    resultadosStt.push(await evaluarStt('whisper-local-base', (m) => sttLegacy.transcribirWhisper(m.buffer, 'audio/mpeg'), muestras));
  }

  if (suve.elevenStt.isAvailable()) {
    resultadosStt.push(await evaluarStt('elevenlabs-scribe_v2', (m) => suve.elevenStt.transcribeBuffer(m.buffer, {
      mimeType: 'audio/mpeg',
      keyterms
    }), muestras));
  } else {
    resultadosStt.push({
      provider: 'elevenlabs-scribe',
      status: 'PENDIENTE_DE_CREDENCIALES',
      note: 'Configura ELEVENLABS_API_KEY en .env y vuelve a ejecutar `npm run benchmark:suve` para medir WER y latencia live.'
    });
  }

  const ttsLorenzo = await evaluarTts(suve, 'lorenzo');
  const ttsEleven = await evaluarTts(suve, 'elevenlabs');
  const protocolo = await evaluarBargeInYParidad(suve);

  // Costo estimado de una conversación típica de 10 turnos (~1.5 min audio usuario + ~1,800 chars TTS + ~12k tokens Gemini)
  const costoEstimado10Turnos = {
    actual_gemini_lorenzo_usd: Number((1.5 * TARIFAS.sttPerMinUsd.gemini + 0 + 0.0045).toFixed(4)),
    elevenlabs_flash_gemini_usd: Number((1.5 * TARIFAS.sttPerMinUsd.elevenlabs + 1.8 * TARIFAS.ttsPer1kCharsUsd.elevenlabs_flash + 0.0045).toFixed(4)),
    elevenlabs_multilingual_gemini_usd: Number((1.5 * TARIFAS.sttPerMinUsd.elevenlabs + 1.8 * TARIFAS.ttsPer1kCharsUsd.elevenlabs_multilingual + 0.0045).toFixed(4))
  };

  const reporte = {
    fecha: new Date().toISOString(),
    muestras: muestras.length,
    vocabularioBogotaKeyterms: keyterms.length,
    stt: resultadosStt,
    tts: [ttsLorenzo, ttsEleven],
    protocolo,
    costoEstimado10Turnos
  };

  console.log(JSON.stringify(reporte, null, 2));
}

main().catch((err) => {
  console.error('Error en benchmark SUVE:', err);
  process.exit(1);
});
