// Servicio híbrido de reconocimiento de voz (STT) en español colombiano para Pilas Bogotá.
// Prioridad:
// 1. Gemini Audio Multimodal STT (gemini-3.5-transcribe / gemini-3.5-flash-lite) con vocabulario de Bogotá.
// 2. Whisper local (whisper-cli.exe + ggml-base.bin) como respaldo sin nube cuando existe en el equipo.
// Incluye compuerta acústica local para descartar silencio puro y filtro de alucinaciones.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const PROMPT_BOGOTA =
  'Bogotá, Usaquén, Chapinero, Santa Fe, San Cristóbal, Usme, Tunjuelito, Bosa, Kennedy, Fontibón, '
  + 'Engativá, Suba, Barrios Unidos, Teusaquillo, Los Mártires, Antonio Nariño, Puente Aranda, '
  + 'La Candelaria, Rafael Uribe Uribe, Ciudad Bolívar, Sumapaz, Soacha, Castilla, Cedritos, Timiza, '
  + 'SERAPH, Pilas Bogotá, TransMilenio, Acueducto, Enel, Elsu, IDIGER.';

const ALUCINACIONES_STT = new Set([
  'gracias por ver el video',
  'gracias por ver este video',
  'suscribete al canal',
  'subtitulos realizados por la comunidad de amara org',
  'thank you for watching',
  'silencio',
  'silence',
  'musica',
  'ruido',
  'inaudible'
]);

function limpiarTranscripcion(texto = '') {
  const limpio = String(texto || '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const norm = limpio.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  if (!norm || ALUCINACIONES_STT.has(norm)) return '';
  return limpio;
}

// Compuerta acústica rápida sobre buffers WAV PCM16 mono para evitar llamadas vacías.
function analizarWavPcm16(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return { isWav: false, hasSpeech: true, durationSec: 0, rms: 0 };
  const isRiff = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE';
  if (!isRiff) return { isWav: false, hasSpeech: true, durationSec: 0, rms: 0 };
  const sampleRate = buffer.readUInt32LE(24) || 16000;
  const bitsPerSample = buffer.readUInt16LE(34) || 16;
  if (bitsPerSample !== 16) return { isWav: true, hasSpeech: true, durationSec: 0, rms: 0 };
  const dataOffset = buffer.indexOf(Buffer.from('data'), 12);
  const start = dataOffset >= 0 ? dataOffset + 8 : 44;
  const bytes = Math.max(0, buffer.length - start);
  const samples = Math.floor(bytes / 2);
  const durationSec = samples / sampleRate;
  if (samples < sampleRate * 0.18) return { isWav: true, hasSpeech: false, durationSec, rms: 0 };

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples; i += 1) {
    const v = buffer.readInt16LE(start + i * 2) / 32768;
    sumSq += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sumSq / samples);
  return { isWav: true, hasSpeech: rms >= 0.005 || peak >= 0.03, durationSec, rms };
}

function detectarWhisperLocal(env = process.env) {
  const localAppData = env.LOCALAPPDATA || '';
  const binCandidatos = [
    env.WHISPER_BIN,
    localAppData ? path.join(localAppData, 'Seraph-PC', 'models', 'whisper', 'whisper-cli.exe') : ''
  ].filter(Boolean);
  const modelCandidatos = [
    env.WHISPER_MODEL,
    localAppData ? path.join(localAppData, 'Seraph-PC', 'models', 'whisper', 'ggml-base.bin') : ''
  ].filter(Boolean);

  const bin = binCandidatos.find((p) => fs.existsSync(p)) || null;
  const model = modelCandidatos.find((p) => fs.existsSync(p)) || null;
  return bin && model ? { bin, model } : null;
}

function crearStt({ ia = null, diagnostico = null, env = process.env, reloj = Date.now } = {}) {
  const whisperLocal = detectarWhisperLocal(env);
  const limiteMinutosDiarios = Math.max(5, Number(env.STT_MAX_MINUTOS_DIARIOS || 120));
  let dia = '';
  let minutosUsados = 0;

  function verificarCupoAudio(duracionSeg) {
    const hoy = new Date(reloj()).toISOString().slice(0, 10);
    if (hoy !== dia) { dia = hoy; minutosUsados = 0; }
    if (minutosUsados >= limiteMinutosDiarios) return false;
    minutosUsados += Math.max(0.05, (duracionSeg || 3) / 60);
    return true;
  }

  async function transcribirWhisper(buffer, mimeType = 'audio/wav', promptExtra = '') {
    if (!whisperLocal) return { ok: false, provider: 'whisper-local', error: 'Whisper local no disponible', text: '' };
    const ext = mimeType.includes('mp3') || mimeType.includes('mpeg') ? '.mp3'
      : mimeType.includes('ogg') ? '.ogg'
        : mimeType.includes('flac') ? '.flac' : '.wav';
    const tmp = path.join(os.tmpdir(), `pilas-stt-${crypto.randomUUID()}${ext}`);
    const t0 = reloj();
    try {
      await fs.promises.writeFile(tmp, buffer);
      const args = [
        '-m', whisperLocal.model,
        '-l', 'es',
        '--no-timestamps',
        '-nt',
        '--prompt', promptExtra ? `${PROMPT_BOGOTA} ${promptExtra}` : PROMPT_BOGOTA,
        '-f', tmp
      ];
      const { stdout } = await execFileAsync(whisperLocal.bin, args, { timeout: 14000, windowsHide: true });
      const texto = limpiarTranscripcion(stdout);
      const ms = reloj() - t0;
      diagnostico?.registrarStt({ proveedor: 'whisper-local', ms, ok: true });
      return { ok: true, provider: 'whisper-local', ms, text: texto, silence: !texto };
    } catch (error) {
      const ms = reloj() - t0;
      diagnostico?.registrarStt({ proveedor: 'whisper-local', ms, ok: false, error: error.message });
      return { ok: false, provider: 'whisper-local', ms, error: error.message, text: '' };
    } finally {
      fs.promises.unlink(tmp).catch(() => {});
    }
  }

  async function transcribir({ buffer, mimeType = 'audio/wav', provider = 'auto', promptExtra = '', signal = null } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 320) {
      return { ok: false, error: 'Audio vacío o demasiado corto.', text: '', silence: true };
    }
    if (buffer.length > 4 * 1024 * 1024) {
      return { ok: false, error: 'El audio supera el límite de 4 MB.', text: '' };
    }

    const analisis = analizarWavPcm16(buffer);
    if (analisis.isWav && !analisis.hasSpeech) {
      return { ok: true, provider: 'acoustic-gate', ms: 1, text: '', silence: true };
    }
    if (!verificarCupoAudio(analisis.durationSec)) {
      return { ok: false, error: 'Se alcanzó el límite diario de transcripción de audio.', text: '' };
    }

    // 1. Primario: Gemini Audio Multimodal STT (mejor WER y topónimos bogotanos)
    if ((provider === 'auto' || provider === 'gemini') && ia?.geminiActiva && typeof ia.transcribirAudio === 'function') {
      const res = await ia.transcribirAudio({ buffer, mimeType, promptExtra, signal });
      if (res.ok) {
        const texto = limpiarTranscripcion(res.text);
        return { ...res, text: texto, silence: !texto };
      }
      if (provider === 'gemini') return res;
    }

    // 2. Respaldo local: Whisper.cpp (ggml-base.bin)
    if ((provider === 'auto' || provider === 'whisper') && whisperLocal && (mimeType.includes('wav') || mimeType.includes('mp3') || mimeType.includes('mpeg') || mimeType.includes('ogg'))) {
      return transcribirWhisper(buffer, mimeType, promptExtra);
    }

    return { ok: false, provider: 'none', error: 'No hay proveedor STT de servidor disponible; usa el micrófono del navegador.', text: '' };
  }

  function estado() {
    return {
      geminiDisponible: Boolean(ia?.geminiActiva),
      whisperLocalDisponible: Boolean(whisperLocal),
      whisperModelo: whisperLocal ? path.basename(whisperLocal.model) : null,
      minutosUsadosHoy: Number(minutosUsados.toFixed(2)),
      limiteMinutosDiarios
    };
  }

  return { transcribir, transcribirWhisper, estado, analizarWavPcm16, limpiarTranscripcion };
}

module.exports = { crearStt, analizarWavPcm16, limpiarTranscripcion, PROMPT_BOGOTA };
