// Puente Pilas Bogotá <-> SERAPH Universal Voice Engine (SUVE).
// Aporta:
// 1) Vocabulario contextual dinámico de Bogotá (20 localidades, barrios activos, municipios vecinos,
//    entidades distritales, corredores viales y expresiones coloquiales colombianas).
// 2) Segunda capa de resolución fonética/semántica (services/geo.js) sin alterar silenciosamente la intención.
// 3) Enlace al Gemini Cognitive Engine (services/asistente.js) y guardia de paridad voz/texto.

const { LOCALIDADES, buscarPorNombre } = require('./localidades');
const { listaBarrios } = require('./ubicacion');
const { resolveGeographicEntity, MUNICIPIOS_VECINOS } = require('./geo');
const { asegurarParidadVozTexto } = require('./asistente');
const { createSuveEngine, sanitizeKeyterms } = require('../suve');

const ENTIDADES_Y_VIAS_BOGOTA = [
  'SERAPH', 'Pilas Bogotá', 'TransMilenio', 'SITP', 'IDIGER', 'SAB', 'Elsu',
  'Acueducto de Bogotá', 'EAAB', 'Enel Colombia', 'IDU', 'UMV', 'IDECA',
  'Alcaldía de Bogotá', 'Secretaría de Movilidad', 'Bomberos de Bogotá', 'Línea 123',
  'Avenida NQS', 'Avenida Boyacá', 'Avenida Caracas', 'Autopista Norte', 'Autopista Sur',
  'Calle 80', 'Calle 26', 'Avenida El Dorado', 'Avenida 68', 'Carrera Séptima',
  'Avenida Primero de Mayo', 'Avenida Suba', 'Avenida Las Américas', 'Calle 13', 'Calle 100',
  'corte de agua', 'corte de luz', 'apagón', 'tubería rota', 'fuga de agua',
  'alcantarillado', 'inundación', 'deslizamiento', 'árbol caído', 'semáforo dañado',
  'cierre vial', 'hundimiento', 'racionamiento', 'parce', 'por ahí', 'qué más'
];

const BARRIOS_PRIORITARIOS = [
  'Castilla', 'Timiza', 'Cedritos', 'Chicó', 'Patio Bonito', 'Bosa Porvenir', 'Modelia',
  'Salitre', 'Normandía', 'Álamos', 'Venecia', 'Restrepo', 'Quiroga', 'Suba Rincón',
  'Tibabuyes', 'Mazurén', 'Colina Campestre', 'Galerías', 'Chapinero Alto', 'Usaquén',
  'Tintal', 'Mandalay', 'Banderas', 'Corabastos', 'Fontibón Centro', 'Hayuelos',
  'Ferias', 'Quirigua', 'Minuto de Dios', 'Bochica', 'Ciudad Montes', 'Muzú', 'Meissen',
  'Lucero', 'Perdomo', '20 de Julio', 'San Blas', 'La Candelaria', 'Las Nieves'
];

const todosLosBarrios = listaBarrios();

/**
 * Construye el vocabulario contextual dinámico para ElevenLabs Scribe (`keyterms`) y otros STT.
 * Incluye siempre las 20 localidades + municipios vecinos + entidades + vías y añade dinámicamente
 * los barrios de la localidad activa en el mapa/sesión sin exceder límites del proveedor.
 */
function buildBogotaVocabulary(context = {}, { maxTerms = 180 } = {}) {
  const terminos = [
    ...LOCALIDADES.map((l) => l.nombre),
    ...MUNICIPIOS_VECINOS.map((m) => m.nombre),
    ...ENTIDADES_Y_VIAS_BOGOTA
  ];

  const locRaw = context?.active_locality || context?.localidad || context?.selected_locality || context?.nombre || '';
  const locCode = buscarPorNombre(locRaw)?.codigo || String(locRaw || '').trim();
  if (locCode) {
    const barriosZona = todosLosBarrios
      .filter((b) => b.localidad === locCode)
      .map((b) => b.nombre)
      .slice(0, 65);
    terminos.push(...barriosZona);
  }
  terminos.push(...BARRIOS_PRIORITARIOS);
  return sanitizeKeyterms(terminos, maxTerms);
}

/**
 * Segunda capa de resolución fonética/semántica sobre la transcripción STT.
 * Nunca reescribe silenciosamente transcripciones ambiguas: entrega pistas estructuradas al motor cognitivo.
 */
function postProcessBogotaTranscript(transcript, context = {}) {
  const clean = String(transcript || '').trim();
  if (!clean) return { text: '', hints: null };
  const activeLocality = context?.active_locality || context?.localidad || '';
  const geo = resolveGeographicEntity(clean, { activeLocality });
  return {
    text: clean,
    hints: geo.status === 'not_found' ? null : {
      status: geo.status,
      primary: geo.primary ? { locality: geo.primary.locality, locality_code: geo.primary.locality_code, neighborhood: geo.primary.neighborhood, confidence: geo.primary.confidence } : null,
      candidates: (geo.candidates || []).slice(0, 3).map((c) => ({ display_name: c.display_name, confidence: c.confidence })),
      municipality: geo.municipality || null,
      clarification_question: geo.clarification_question || null
    }
  };
}

function crearSuvePilas({
  env = process.env,
  ia,
  sttLegacy,
  asistente,
  obtenerSubcategorias,
  sincronizarReportes,
  diagnostico = null,
  fetchImpl = fetch,
  WebSocketImpl = undefined
} = {}) {
  return createSuveEngine({
    env,
    fetchImpl,
    WebSocketImpl,
    vocabularyBuilder: (ctx) => buildBogotaVocabulary(ctx),
    postProcessTranscript: postProcessBogotaTranscript,
    validateSpokenParity: asegurarParidadVozTexto,
    geminiStt: ia ? {
      transcribeFn: (opts) => ia.transcribirAudio(opts),
      isAvailableFn: () => Boolean(ia.geminiActiva)
    } : null,
    whisperStt: sttLegacy ? {
      transcribeWhisperFn: (buf, mime, extra) => sttLegacy.transcribirWhisper(buf, mime, extra),
      isAvailableFn: () => Boolean(sttLegacy.estado().whisperLocalDisponible)
    } : null,
    cognitiveHandler: async ({ text, sessionId, context, signal, onProgress }) => {
      if (sincronizarReportes) await sincronizarReportes();
      const tipos = obtenerSubcategorias ? await obtenerSubcategorias() : [];
      return asistente([text], tipos, {
        sessionId,
        contexto: context,
        signal,
        progreso: (tool) => {
          const stage = (tool === 'search_recent_urban_news' || tool === 'refresh_urban_sources') ? 'buscando' : 'ejecutando';
          onProgress?.(stage, tool);
        }
      });
    },
    onTelemetry: (kind, info) => {
      if (!diagnostico) return;
      if (kind === 'stt') diagnostico.registrarStt({ proveedor: info.provider, ms: info.ms, ok: info.ok, error: info.error });
      if (kind === 'tts') diagnostico.registrarTts({ proveedor: info.provider, ms: info.ms, ok: info.ok, error: info.error });
    }
  });
}

module.exports = { crearSuvePilas, buildBogotaVocabulary, postProcessBogotaTranscript };
