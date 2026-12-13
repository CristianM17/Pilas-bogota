// PAUDC — Motor de Búsqueda Urbana Continua (Sección 36 y 45).
// Estrategia jerárquica:
// 1) Búsqueda especializada por categorías urbanas en toda Bogotá (accidentes, huecos/obras, incendios/emergencias,
//    lluvias/fugas/alcantarillado, energía/semáforos, cierres/TransMilenio).
// 2) Identificación de localidades con baja cobertura en `store.coverageMatrix()`.
// 3) Búsquedas rotativas específicas para cubrir progresivamente las 20 localidades de Bogotá.
// 4) Backfill inicial autorizado (últimas 24–72 h) rechazando noticias históricas disfrazadas de actuales.
//
// Política de cumplimiento: NO utiliza Gemini Google Search Grounding como raspador masivo persistente;
// almacena únicamente metadatos y enlaces de feeds RSS autorizados y fuentes abiertas gubernamentales.

const { LOCALIDADES } = require('../services/localidades');

const CONSULTAS_TEMATICAS_BOGOTA = [
  {
    id: 'topic_movilidad_accidentes',
    nombre: 'Búsqueda Urbana — Accidentes y Movilidad Bogotá',
    ventana: '2d',
    query: '"Bogotá" ("accidente de tránsito" OR "siniestro vial" OR volcamiento OR "choque múltiple" OR "vehículo varado" OR "trancón")'
  },
  {
    id: 'topic_huecos_infraestructura',
    nombre: 'Búsqueda Urbana — Huecos, Hundimientos y Malla Vial',
    ventana: '5d',
    query: '"Bogotá" (hueco OR huecos OR bache OR hundimiento OR "malla vial" OR UMV OR socavación OR "daño vial")'
  },
  {
    id: 'topic_emergencias_incendios',
    nombre: 'Búsqueda Urbana — Incendios, Bomberos y Emergencias',
    ventana: '3d',
    query: '"Bogotá" (incendio OR conflagración OR "fuga de gas" OR explosión OR deslizamiento OR derrumbe OR "emergencia" bomberos)'
  },
  {
    id: 'topic_agua_inundaciones',
    nombre: 'Búsqueda Urbana — Inundaciones, Fugas y Alcantarillado',
    ventana: '3d',
    query: '"Bogotá" (inundación OR encharcamiento OR "fuga de agua" OR "tubería rota" OR alcantarilla OR "árbol caído" OR "corte de agua")'
  },
  {
    id: 'topic_energia_semaforos',
    nombre: 'Búsqueda Urbana — Fallas Eléctricas y Semáforos',
    ventana: '3d',
    query: '"Bogotá" ("corte de luz" OR apagón OR "sin energía" OR Enel OR "semáforo dañado" OR "semáforo apagado" OR transformador)'
  },
  {
    id: 'topic_cierres_transmilenio',
    nombre: 'Búsqueda Urbana — Cierres Viales, Obras y TransMilenio',
    ventana: '3d',
    query: '"Bogotá" ("cierre vial" OR "cierre total" OR "desvío" OR "estación cerrada" TransMilenio OR "obras del metro" OR IDU)'
  }
];

function generarConsultaLocalidad(nombreLocalidad, dias = 4) {
  return `"${nombreLocalidad}" Bogotá (hueco OR accidente OR siniestro OR incendio OR inundación OR "corte de agua" OR "corte de luz" OR "árbol caído" OR "semáforo" OR "cierre vial" OR "fuga de agua") when:${dias}d`;
}

function crearMotorBusquedaUrbana({ puie, store, pedir = fetch, reloj = Date.now, registrarSalud = () => {} } = {}) {
  let cursorLocalidad = 0;

  async function ejecutarConsultaRss({ id, nombre, query, maxItems = 15, maxAgeHours = 96, permitirGemini = true }) {
    const meta = { id, name: nombre, source_type: 'news', official: false, interval_ms: 40 * 60_000 };
    const t0 = reloj();
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=es-419&gl=CO&ceid=CO:es-419`;
      const res = await pedir(url, {
        headers: { 'User-Agent': 'PilasBogota-PAUDC/2.0 (monitoreo-urbano-civico)', Accept: 'application/rss+xml, application/xml' },
        signal: AbortSignal.timeout(9500)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const items = puie.parsearRss(xml, 'Medios Bogotá').slice(0, maxItems);
      const quota = { usadas: 0 };
      let ingested = 0;
      let rejected = 0;

      for (const item of items) {
        // Rechazar explícitamente noticias viejas que no correspondan a la ventana de actualidad (Sección 45)
        if (item.published_at) {
          const ageHours = (reloj() - Date.parse(item.published_at)) / 3600_000;
          if (Number.isFinite(ageHours) && ageHours > maxAgeHours) {
            store.persistencia?.recordRejected(id, item.title, 'too_old');
            rejected += 1;
            continue;
          }
        }
        const inc = await puie.procesarItemTexto(item, { id, nombre, tipo: 'news', oficial: false }, { permitirGemini, geminiQuotaRef: quota });
        if (inc) ingested += 1;
        else rejected += 1;
      }

      registrarSalud(meta, {
        connected: true,
        latency_ms: reloj() - t0,
        records_acquired: ingested,
        records_rejected: rejected,
        last_incident_at: ingested ? new Date(reloj()).toISOString() : null
      });
      return { ok: true, id, fetched: items.length, ingested, rejected };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, id, error: err.message };
    }
  }

  /**
   * Nivel 1: Ejecuta las consultas especializadas por categoría en toda Bogotá.
   */
  async function ejecutarBarridoTematico({ ventanaOverride = null, permitirGemini = true, pausaMs = 650 } = {}) {
    const resultados = [];
    for (const q of CONSULTAS_TEMATICAS_BOGOTA) {
      const days = ventanaOverride || q.ventana;
      const r = await ejecutarConsultaRss({
        id: q.id,
        nombre: q.nombre,
        query: `${q.query} when:${days}`,
        maxItems: 16,
        maxAgeHours: days === '5d' ? 144 : 96,
        permitirGemini
      });
      resultados.push(r);
      if (pausaMs > 0) await new Promise((res) => setTimeout(res, pausaMs));
    }
    return resultados;
  }

  /**
   * Nivel 2: Identifica localidades con baja cobertura y ejecuta búsquedas específicas rotativas
   * cubriendo progresivamente las 20 localidades de Bogotá sin depender del usuario.
   */
  async function ejecutarBarridoLocalidades({ lote = 4, dias = 4, permitirGemini = false, pausaMs = 650 } = {}) {
    const cov = store.coverageMatrix({ includeDemo: false });
    const bajas = cov.low_coverage_localities.map((x) => x.locality);
    const candidatas = [];

    // Priorizar primero localidades de baja cobertura, completando con rotación determinista de las 20
    for (const loc of bajas) {
      if (!candidatas.includes(loc)) candidatas.push(loc);
      if (candidatas.length >= Math.ceil(lote / 2)) break;
    }
    for (let i = 0; i < LOCALIDADES.length && candidatas.length < lote; i += 1) {
      const idx = (cursorLocalidad + i) % LOCALIDADES.length;
      const nombre = LOCALIDADES[idx].nombre;
      if (!candidatas.includes(nombre)) candidatas.push(nombre);
    }
    cursorLocalidad = (cursorLocalidad + lote) % LOCALIDADES.length;

    const resultados = [];
    for (const nombreLoc of candidatas) {
      const r = await ejecutarConsultaRss({
        id: `loc_search_${nombreLoc.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        nombre: `Búsqueda Localidad — ${nombreLoc}`,
        query: generarConsultaLocalidad(nombreLoc, dias),
        maxItems: 10,
        maxAgeHours: dias * 24 + 12,
        permitirGemini
      });
      resultados.push({ locality: nombreLoc, ...r });
      if (pausaMs > 0) await new Promise((res) => setTimeout(res, pausaMs));
    }
    return resultados;
  }

  return {
    CONSULTAS_TEMATICAS_BOGOTA,
    generarConsultaLocalidad,
    ejecutarConsultaRss,
    ejecutarBarridoTematico,
    ejecutarBarridoLocalidades
  };
}

module.exports = { crearMotorBusquedaUrbana, CONSULTAS_TEMATICAS_BOGOTA, generarConsultaLocalidad };
