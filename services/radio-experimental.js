// Módulo EXPERIMENTAL de ingestión de radio urbana (Fase 6 — desactivado por defecto).
// Requiere PUIE_RADIO_EXPERIMENTAL=1 y emisoras explícitamente autorizadas.
// Privacidad y derechos: nunca almacena ni redistribuye grabaciones completas; procesa
// únicamente fragmentos efímeros en memoria para detectar menciones de emergencias urbanas.

const { geolocalizarTexto } = require('./geo');
const { clasificarDeterminista, esRelevanteBogota } = require('./puie');
const { VERIFICACION, ESTADO_OPERATIVO, mapearCategoriaUi } = require('./incidentes');

function crearIngestaRadio({ store, ia, diagnostico = null, reloj = Date.now, env = process.env } = {}) {
  const habilitado = env.PUIE_RADIO_EXPERIMENTAL === '1';

  /**
   * Procesa una transcripción o segmento de audio efímero proveniente de una emisora autorizada.
   * Genera un incidente preliminar en estado `REPORTADO POR MEDIO DE COMUNICACIÓN` que deberá
   * contrastarse contra fuentes oficiales u otros medios independientes.
   */
  async function procesarSegmento({ stationName, streamRef = null, transcript = '', audioBuffer = null, mimeType = 'audio/wav' } = {}) {
    if (!habilitado) {
      return { ok: false, status: 'disabled', message: 'El módulo experimental de radio está desactivado por defecto (PUIE_RADIO_EXPERIMENTAL=1).' };
    }
    if (!stationName) {
      return { ok: false, status: 'invalid', message: 'Se requiere identificar la emisora autorizada.' };
    }

    let texto = String(transcript || '').trim();
    if (!texto && Buffer.isBuffer(audioBuffer) && ia?.transcribirAudio) {
      const tr = await ia.transcribirAudio({ buffer: audioBuffer, mimeType, promptExtra: `Emisión radial en Bogotá (${stationName})` });
      if (!tr.ok || tr.silence) return { ok: true, status: 'no_speech', incident: null };
      texto = tr.text;
    }

    if (!texto || !esRelevanteBogota(texto, '', true)) {
      return { ok: true, status: 'irrelevant', incident: null };
    }

    const det = clasificarDeterminista(texto, '');
    if (!det) return { ok: true, status: 'no_incident_detected', incident: null };

    const geo = geolocalizarTexto(texto);
    const ahora = new Date(reloj()).toISOString();

    const { action, incident } = store.upsertDynamic({
      category: det.category,
      ui_category: mapearCategoriaUi(det.category),
      subcategory: `Mención radial (${det.category})`,
      title: `Posible novedad reportada en ${stationName}${geo.locality ? ` (${geo.locality})` : ''}`,
      description: texto.slice(0, 320),
      location: {
        municipality: geo.municipality || 'Bogotá',
        locality_code: geo.locality_code || '',
        locality: geo.locality || null,
        neighborhood: geo.neighborhood || null,
        latitude: geo.latitude,
        longitude: geo.longitude,
        precision: geo.precision || 'city'
      },
      source: {
        name: `${stationName} (radio experimental)`,
        type: 'radio_experimental',
        url: streamRef && /^https?:\/\//i.test(streamRef) ? streamRef : null,
        official: false
      },
      event_started_at: ahora,
      published_at: ahora,
      retrieved_at: ahora,
      last_verified_at: ahora,
      operational_status: det.operational_status || ESTADO_OPERATIVO.DESCONOCIDO,
      verification_status: VERIFICACION.PENDIENTE,
      is_test_data: false
    });

    diagnostico?.registrarFuente('radio_experimental', {
      nombre: `Radio experimental (${stationName})`,
      tipo: 'radio_experimental',
      oficial: false,
      conectada: true,
      ultimaActualizacion: ahora,
      registrosUltimoCiclo: 1
    });

    return { ok: true, status: action, incident: store.vistaPublica(incident) };
  }

  return { habilitado, procesarSegmento };
}

module.exports = { crearIngestaRadio };
