const { randomUUID, createHmac, timingSafeEqual } = require('node:crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { datosPersonales } = require('./categorias');

const LORENZO = 'es-CL-LorenzoNeural';

const { narrar } = require('../public/js/conversacion');

function secretoVoz() {
  return process.env.VOICE_TOKEN_SECRET || process.env.ADMIN_DIAGNOSTICS_TOKEN || process.env.GEMINI_API_KEY || 'pilas-bogota-voz-v1';
}

function firmarTokenVoz(frase, hasta) {
  const payload = Buffer.from(JSON.stringify({ f: frase, h: hasta }), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secretoVoz()).update(payload).digest('base64url');
  return `v1.${payload}.${sig}`;
}

function verificarTokenVoz(token, ahora) {
  if (typeof token !== 'string' || !token.startsWith('v1.')) return null;
  const partes = token.split('.');
  if (partes.length !== 3) return null;
  const [, payload, sig] = partes;
  const esperada = createHmac('sha256', secretoVoz()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(esperada);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.f || typeof data.h !== 'number' || data.h < ahora) return null;
    return { frase: String(data.f), hasta: data.h };
  } catch {
    return null;
  }
}

function crearVoz({
  crearCliente = () => new MsEdgeTTS({ connectionTimeoutMs: 4000, synthesisTimeoutMs: 6000 }),
  reloj = Date.now,
  diagnostico = null,
  rate = '-4%'
} = {}) {
  const permisos = new Map();
  const cache = new Map();
  let cliente;
  let conexion;
  let descanso;
  let activos = 0;
  let ventana = 0;
  let peticiones = 0;

  function autorizar(resultado) {
    const raw = (resultado && typeof resultado.spoken_response === 'string' && !resultado.borrador)
      ? resultado.spoken_response
      : narrar(resultado);
    const frase = raw?.replace(/\s+/g, ' ').trim();
    if (!frase || frase.length > 800 || (resultado.herramienta !== 'canales' && datosPersonales(frase))) return null;
    const hasta = reloj() + 60000;
    if (process.env.VERCEL === '1') {
      return firmarTokenVoz(frase, hasta);
    }
    const id = randomUUID();
    for (const [k, v] of permisos) if (v.hasta < reloj()) permisos.delete(k);
    if (permisos.size >= 128) permisos.delete(permisos.keys().next().value);
    permisos.set(id, { frase, hasta });
    return id;
  }

  function cerrar() {
    cliente?.close();
    cliente = null;
    conexion = null;
  }

  async function reproducir(id, res) {
    const ahora = reloj();
    let permiso = permisos.get(id);
    if (permiso) {
      permisos.delete(id);
    } else {
      permiso = verificarTokenVoz(id, ahora);
    }
    res.set({ 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (!permiso || permiso.hasta < ahora) return res.status(404).end();
    const { frase } = permiso;
    if (ahora >= ventana) { ventana = ahora + 60000; peticiones = 0; }
    if (++peticiones > 40 || activos >= 4) return res.status(429).end();
    res.type('audio/mpeg');
    if (cache.has(frase)) {
      const buf = cache.get(frase);
      res.set('Content-Length', String(buf.length));
      res.set('Accept-Ranges', 'bytes');
      diagnostico?.registrarTts({ proveedor: 'lorenzo-cache', ms: 1, ok: true });
      return res.end(buf);
    }

    const bufferCompleto = process.env.VERCEL === '1';
    clearTimeout(descanso);
    activos++;
    const partes = [];
    let bytes = 0;
    const t0 = reloj();
    try {
      const seguro = frase.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      // Una conexión ociosa puede cerrarse al pedir el siguiente turno. Solo
      // reconectar antes del primer byte y sin interrumpir a otros oyentes.
      for (let intento = 0; ; intento++) {
        try {
          cliente ||= crearCliente();
          conexion ||= cliente.setMetadata(LORENZO, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
          await conexion;
          const { audioStream } = cliente.toStream(seguro, { rate, volume: '+20%', pitch: '+0Hz' });
          for await (const parte of audioStream) {
            bytes += parte.length;
            if (bytes > 1024 * 1024) throw new Error('Audio demasiado largo');
            partes.push(parte);
            if (!bufferCompleto && !res.destroyed) res.write(parte);
          }
          if (bytes < 256) throw new Error('Audio incompleto');
          break;
        } catch (error) {
          if (intento || bytes || res.destroyed || res.headersSent || activos !== 1 ||
              !/stream closed|socket|ECONNRESET|audio incompleto/i.test(error.message)) throw error;
          cerrar();
        }
      }
      const totalBuf = Buffer.concat(partes);
      if (frase.length <= 200) {
        if (cache.size >= 64) cache.delete(cache.keys().next().value);
        cache.set(frase, totalBuf);
      }
      diagnostico?.registrarTts({ proveedor: 'lorenzo-edge', ms: reloj() - t0, ok: true });
      if (bufferCompleto) {
        res.set('Content-Length', String(totalBuf.length));
        res.set('Accept-Ranges', 'bytes');
        res.end(totalBuf);
      } else {
        res.end();
      }
    } catch (error) {
      diagnostico?.registrarTts({ proveedor: 'lorenzo-edge', ms: reloj() - t0, ok: false, error: error?.message });
      if (activos === 1) cerrar();
      if (!res.headersSent) res.status(503).end();
      else res.destroy();
    } finally {
      activos--;
      if (!activos) {
        descanso = setTimeout(cerrar, 45000);
        descanso.unref();
      }
    }
  }

  return { autorizar, reproducir, cerrar };
}
module.exports = { crearVoz, narrar, LORENZO };
