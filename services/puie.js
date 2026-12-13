// PILAS Urban Intelligence Engine (PUIE)
// Adquisición continua y bajo demanda, filtrado determinista de bajo costo,
// extracción semántica con Gemini, geolocalización, correlación/deduplicación y salud de fuentes.

const crypto = require('crypto');
const { geolocalizarTexto, resolveGeographicEntity, limpiarTexto } = require('./geo');
const { VERIFICACION, ESTADO_OPERATIVO, mapearCategoriaUi } = require('./incidentes');
const { crearConectoresOficiales } = require('../paudc/connectors');

const USER_AGENT = 'PilasBogota-PUIE/2.0 (informacion-urbana-civica)';

const PALABRAS_URBANAS = [
  ['water_outage', /\b(corte(?:s)? de agua|sin agua|racionamiento|suspension del servicio de agua|acueducto.*corte|eaab.*corte)\b/i],
  ['pipe_damage', /\b(tuberia rota|ruptura de (?:una |la )?tuberia|dano en (?:una |la )?tuberia|tubo roto|dano hidraulico|red matriz|tubo madre)\b/i],
  ['water_leak', /\b(fuga de agua|escape de agua|filtracion de agua|derrame de agua)\b/i],
  ['power_outage', /\b(corte(?:s)? de luz|cortes de energia|sin luz|sin energia|apagon|mantenimiento(?:s)? electrico|enel.*corte|interrupcion.*energia|falla electrica)\b/i],
  ['electrical_hazard', /\b(transformador.*(?:exploto|dano|falla|incendio)|cortocircuito|cable(?:s)? (?:caido|de alta tension)|poste(?:s)? (?:caido|en riesgo))\b/i],
  ['gas_leak', /\b(fuga de gas|escape de gas|olor a gas|tuberia de gas)\b/i],
  ['flood', /\b(inundacion(?:es)?|encharcamiento(?:s)?|desbordamiento|creciente subita|aguacero.*(?:afect|colapso|emergencia)|lluvias.*(?:emergencia|afectacion|caos))\b/i],
  ['fire', /\b(incendio(?:s)?|conflagracion|llamas|bomberos.*(?:incendio|controla|atiende)|quema forestal|incendio estructural|incendio vehicular)\b/i],
  ['landslide', /\b(deslizamiento|derrumbe|remocion en masa|desprendimiento de tierra|caida de rocas)\b/i],
  ['fallen_tree', /\b(arbol(?:es)? caido|caida de (?:un )?arbol|rama caida|arbol desplomado)\b/i],
  ['traffic_light', /\b(semaforo(?:s)? (?:danado|averiado|apagado|fuera de servicio|intermitente)|falla semaforica)\b/i],
  ['pothole', /\b(hueco(?:s)?|crater(?:es)?|bache(?:s)?|hundimiento(?:s)? (?:de la |en la )?via|tapar huecos|malla vial.*(?:deterioro|huecos|critico)|umv.*hueco)\b/i],
  ['sewer_blocked', /\b(alcantarill(?:a|ado) (?:obstruid|tapad|colapsad|sin tapa)|sumidero(?:s)? tapad|taponamiento)\b/i],
  ['traffic_accident', /\b(accidente(?:s)? de transito|siniestro(?:s)? vial(?:es)?|volcamiento|choque(?:s)? (?:multiple|entre|contra|fuerte)|atropello|arrollo|vehiculo(?:s)? varado|fuerte accidente|grave accidente|accidente en (?:la |el )?(?:nqs|boyaca|caracas|calle|carrera|autopista|avenida))\b/i],
  ['road_closure', /\b(cierre(?:s)? vial(?:es)?|cierre total|cierre parcial|paso restringido|bloqueo(?:s)? vial|desvio(?:s)? por obras|cierre en la (?:nqs|boyaca|caracas|calle|avenida|autopista))\b/i],
  ['roadworks', /\b(frente(?:s)? de obra|obras? del metro|intervencion(?:es)? vial|reparacion.*malla vial|mantenimiento vial|obras? (?:del )?idu|obras? (?:de la )?umv|pavimentacion)\b/i],
  ['transit_disruption', /\b(transmilenio.*(?:cerrad|bloqueo|retraso|desvio|afectacion|suspension|sin servicio)|estacion(?:es)? cerrada|sitp.*(?:desvio|bloqueo|afectacion))\b/i],
  ['road_damage', /\b(dano vial|deterioro vial|via afectada|socavacion|grieta en la via|colapso vial)\b/i],
  ['infrastructure_damage', /\b(alumbrado publico|falla.*infraestructura|puente peatonal.*dano|anden.*dano)\b/i],
  ['emergency', /\b(emergencia en bogota|idiger.*alerta|bomberos.*emergencia|evacuacion|explosion)\b/i]
];

const RUIDO_DESCARTABLE = /\b(becas?|convocatoria|horoscopo|futbol|millonarios|santa fe.*gol|liga betplay|farandula|novela|receta|chisme|concurso|premios?|opinion|editorial|analisis de|capturan|extorsion|licor adulterado|armas blancas|homicidio|hurto|robo|asesinato|fiscalia investigara|escoltas|estreno|concierto|temen un posible|se aleja el apagon|plan de proteccion|plan para frenar|llamado.*al ahorro|ocho de cada|encuesta|sondeo|podria haber un apagon|riesgo de racionamiento|obras? teatrales?|obras? de teatro|obras? de arte|polvora incautada|destruyeron.*polvora|baloto|loteria|super bowl|caminatas ecologicas)\b/i;

function decodificarEntidades(texto = '') {
  return String(texto)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsearRss(xml = '', fuenteDefecto = 'Medio') {
  const items = [];
  const matches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of matches) {
    const bloque = m[1];
    const tag = (nombre) => {
      const r = bloque.match(new RegExp(`<${nombre}\\b[^>]*>([\\s\\S]*?)<\\/${nombre}>`, 'i'));
      return r ? decodificarEntidades(r[1]) : '';
    };
    const title = tag('title');
    const link = tag('link') || tag('guid');
    const description = tag('description');
    const pubRaw = tag('pubDate') || tag('dc:date') || tag('published');
    const sourceTag = tag('source') || fuenteDefecto;
    const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
    if (!title) continue;
    items.push({
      title,
      link: /^https?:\/\//i.test(link) ? link : null,
      description,
      published_at: Number.isFinite(pubMs) ? new Date(pubMs).toISOString() : null,
      source_name: sourceTag || fuenteDefecto
    });
  }
  return items;
}

function clasificarDeterminista(titulo, descripcion = '') {
  const texto = `${titulo} ${descripcion}`;
  const norm = limpiarTexto(texto);
  if (!norm || RUIDO_DESCARTABLE.test(norm)) return null;
  for (const [category, regex] of PALABRAS_URBANAS) {
    if (regex.test(norm)) {
      const esProgramado = /\b(programado|programados|manana|del \d+ al \d+|este domingo|este lunes|este martes|este miercoles|este jueves|este viernes|este sabado|cronograma|mantenimiento)\b/i.test(norm);
      const esResuelto = /\b(ya fue restablecid|superada la emergencia|se restablecio|habilitado el paso|controlado el incendio)\b/i.test(norm);
      return {
        category,
        ui_category: mapearCategoriaUi(category),
        operational_status: esResuelto ? ESTADO_OPERATIVO.RESUELTO : (esProgramado ? ESTADO_OPERATIVO.PROGRAMADO : ESTADO_OPERATIVO.ACTIVO)
      };
    }
  }
  return null;
}

function esRelevanteBogota(titulo, descripcion = '', permitirSoacha = true) {
  const texto = `${titulo} ${descripcion}`;
  const norm = limpiarTexto(texto);
  if (/\bbogota\b|\btransmilenio\b|\bacueducto de bogota\b|\bidiger\b|\bid[uv]\b|\benel\b|\bmovilidad bogota\b|\bnqs\b|\bavenida boyaca\b|\bcalle 80\b|\bautopista norte\b|\bcaracas\b|\bseptima\b/.test(norm)) return true;
  if (permitirSoacha && /\bsoacha\b/.test(norm)) return true;
  const geo = resolveGeographicEntity(texto);
  return geo.status === 'resolved' || (permitirSoacha && geo.status === 'metropolitan_municipality');
}

const ESQUEMA_EXTRACCION_GEMINI = {
  type: 'OBJECT',
  properties: {
    is_urban_incident: { type: 'BOOLEAN' },
    category: {
      type: 'STRING',
      enum: [
        'water_outage', 'power_outage', 'electrical_hazard', 'gas_leak', 'pipe_damage', 'water_leak',
        'flood', 'fire', 'traffic_accident', 'road_damage', 'roadworks', 'pothole', 'traffic_light',
        'fallen_tree', 'sewer_blocked', 'landslide', 'road_closure', 'transit_disruption',
        'infrastructure_damage', 'emergency'
      ]
    },
    subcategory: { type: 'STRING' },
    title: { type: 'STRING' },
    description: { type: 'STRING' },
    municipality: { type: 'STRING' },
    locality: { type: 'STRING', nullable: true },
    neighborhood: { type: 'STRING', nullable: true },
    address: { type: 'STRING', nullable: true },
    event_started_at: { type: 'STRING', nullable: true },
    expected_resolution_at: { type: 'STRING', nullable: true },
    operational_status: { type: 'STRING', enum: ['active', 'scheduled', 'resolved', 'unknown'] }
  },
  required: ['is_urban_incident', 'category', 'title', 'description', 'operational_status']
};

function crearPuie({
  store,
  ia,
  obtenerCortes,
  diagnostico = null,
  pedir = fetch,
  reloj = Date.now,
  env = process.env
} = {}) {
  const habilitado = env.PUIE_ENABLED !== '0';
  const usarGeminiEnIngesta = env.PUIE_GEMINI_EXTRACTION !== '0';
  const usarEmbeddings = env.PUIE_EMBEDDINGS === '1';
  const maxGeminiPorCiclo = Math.max(1, Number(env.PUIE_MAX_GEMINI_PER_CYCLE || 4));
  const procesadosHash = new Map(); // hash -> { at, resultado }
  const cacheBusquedas = new Map(); // query -> { at, incidents, meta }
  const backoffFuente = new Map(); // id -> { fallos, hasta }
  const timers = [];

  const FUENTES_RSS = [
    {
      id: 'portal_bogota_boletines',
      nombre: 'Portal Bogotá (Boletines oficiales vía RSS)',
      tipo: 'official_bulletin',
      oficial: true,
      url: 'https://news.google.com/rss/search?q=' + encodeURIComponent('site:bogota.gov.co ("cortes de agua" OR "cortes de luz" OR "cierre total" OR "cierre vial" OR emergencia OR obras OR TransMilenio) when:4d') + '&hl=es-419&gl=CO&ceid=CO:es-419'
    },
    {
      id: 'portal_bogota_rss',
      nombre: 'Portal Bogotá RSS',
      tipo: 'official_bulletin',
      oficial: true,
      url: 'https://bogota.gov.co/rss.xml'
    },
    {
      id: 'caracol_bogota_rss',
      nombre: 'Caracol Radio Bogotá',
      tipo: 'news',
      oficial: false,
      url: 'https://caracol.com.co/arc/outboundfeeds/rss/category/ciudades/bogota/?outputType=xml'
    },
    {
      id: 'eltiempo_bogota_rss',
      nombre: 'El Tiempo Bogotá',
      tipo: 'news',
      oficial: false,
      url: 'https://www.eltiempo.com/rss/bogota.xml'
    },
    {
      id: 'elespectador_xml',
      nombre: 'El Espectador',
      tipo: 'news',
      oficial: false,
      url: 'https://www.elespectador.com/arc/outboundfeeds/discover/?outputType=xml'
    },
    {
      id: 'bluradio_bogota_rss',
      nombre: 'Blu Radio Bogotá',
      tipo: 'news',
      oficial: false,
      url: 'https://www.bluradio.com/bogota.rss'
    },
    {
      id: 'canalcapital_rss',
      nombre: 'Canal Capital',
      tipo: 'news',
      oficial: false,
      url: 'https://www.canalcapital.gov.co/feed'
    },
    {
      id: 'infobae_colombia_rss',
      nombre: 'Infobae Colombia',
      tipo: 'news',
      oficial: false,
      url: 'https://www.infobae.com/arc/outboundfeeds/rss/category/colombia/'
    },
    {
      id: 'gnews_bogota_urbano',
      nombre: 'Medios Bogotá (Agregador RSS)',
      tipo: 'news',
      oficial: false,
      url: 'https://news.google.com/rss/search?q=' + encodeURIComponent('("Bogotá") ("corte de agua" OR "corte de luz" OR apagón OR "daño tubería" OR incendio OR inundación OR "cierre vial" OR "árbol caído" OR "semáforo" OR "accidente de tránsito" OR hueco) when:2d') + '&hl=es-419&gl=CO&ceid=CO:es-419'
    }
  ];

  function enBackoff(id) {
    const b = backoffFuente.get(id);
    return b && b.hasta > reloj();
  }

  function registrarExitoFuente(meta, latenciaMs, registros) {
    backoffFuente.delete(meta.id);
    const ahora = new Date(reloj()).toISOString();
    diagnostico?.registrarFuente(meta.id, {
      nombre: meta.nombre,
      tipo: meta.tipo,
      oficial: meta.oficial,
      conectada: true,
      ultimaActualizacion: ahora,
      ultimoError: null,
      latenciaMs: Math.round(latenciaMs),
      registrosUltimoCiclo: registros,
      fallosConsecutivos: 0
    });
    store?.persistencia?.recordSourceHealth(meta.id, {
      name: meta.nombre,
      source_type: meta.tipo,
      official: meta.oficial,
      connected: true,
      last_success_at: ahora,
      last_incident_at: registros > 0 ? ahora : null,
      latency_ms: Math.round(latenciaMs),
      records_acquired: registros,
      consecutive_failures: 0
    });
  }

  function registrarFalloFuente(meta, latenciaMs, error) {
    const prev = backoffFuente.get(meta.id) || { fallos: 0, hasta: 0 };
    const fallos = prev.fallos + 1;
    const esperaMs = Math.min(15 * 60 * 1000, 15_000 * Math.pow(2, fallos - 1));
    backoffFuente.set(meta.id, { fallos, hasta: reloj() + esperaMs });
    const msgErr = String(error?.message || error || 'Error de conexión').slice(0, 180);
    diagnostico?.registrarFuente(meta.id, {
      nombre: meta.nombre,
      tipo: meta.tipo,
      oficial: meta.oficial,
      conectada: false,
      ultimoError: msgErr,
      latenciaMs: Math.round(latenciaMs),
      fallosConsecutivos: fallos
    });
    store?.persistencia?.recordSourceHealth(meta.id, {
      name: meta.nombre,
      source_type: meta.tipo,
      official: meta.oficial,
      connected: false,
      last_error: msgErr,
      latency_ms: Math.round(latenciaMs),
      consecutive_failures: fallos
    });
  }

  function hashItem(item) {
    return crypto.createHash('sha1').update(`${item.title}|${item.published_at || ''}|${item.source_name || ''}`).digest('hex');
  }

  async function procesarItemTexto(item, metaFuente, { permitirGemini = false, geminiQuotaRef = { usadas: 0 } } = {}) {
    const h = hashItem(item);
    const cacheado = procesadosHash.get(h);
    if (cacheado && reloj() - cacheado.at < 6 * 3600 * 1000) {
      return cacheado.incidente || null;
    }

    if (!esRelevanteBogota(item.title, item.description, true)) {
      diagnostico?.incrementar('incidentesDescartados', 1);
      store?.persistencia?.recordRejected(metaFuente.id, item.title, 'non_bogota');
      procesadosHash.set(h, { at: reloj(), incidente: null });
      return null;
    }

    const det = clasificarDeterminista(item.title, item.description);
    if (!det) {
      const esRuido = RUIDO_DESCARTABLE.test(limpiarTexto(`${item.title} ${item.description}`));
      diagnostico?.incrementar('incidentesDescartados', 1);
      store?.persistencia?.recordRejected(metaFuente.id, item.title, esRuido ? 'noise_filter' : 'unclassified');
      procesadosHash.set(h, { at: reloj(), incidente: null });
      return null;
    }

    const textoCompleto = `${item.title}. ${item.description || ''}`.trim();
    const geoDet = geolocalizarTexto(textoCompleto);
    let extra = null;

    // Estrategia de control de costo: solo invocar Gemini si aporta valor semántico
    // (ej. falta localidad/barrio o título complejo) y dentro del cupo por ciclo.
    const necesitaGemini = permitirGemini && usarGeminiEnIngesta && ia?.activa
      && geminiQuotaRef.usadas < maxGeminiPorCiclo
      && (!geoDet.locality || !item.description || item.title.length > 75);

    if (necesitaGemini) {
      geminiQuotaRef.usadas += 1;
      extra = await ia.extraerJson({
        systemInstruction:
          'Extraes incidentes urbanos verificables de Bogotá (y Soacha si se menciona) desde titulares y resúmenes de noticias o comunicados oficiales. '
          + 'NO inventes direcciones, localidades, barrios, fechas ni horarios que no aparezcan en el texto. '
          + 'Si no describe un incidente urbano operativo (ej. solo opinión, encuestas o política), pon is_urban_incident=false. '
          + 'Si menciona fecha futura de cierre/corte usa operational_status="scheduled".',
        data: {
          title: item.title,
          description: (item.description || '').slice(0, 500),
          published_at: item.published_at,
          source: item.source_name,
          current_bogota_date: new Date(reloj()).toISOString()
        },
        schema: ESQUEMA_EXTRACCION_GEMINI,
        fast: true,
        timeoutMs: 8500
      });
      if (extra && extra.is_urban_incident === false) {
        diagnostico?.incrementar('incidentesDescartados', 1);
        store?.persistencia?.recordRejected(metaFuente.id, item.title, 'gemini_non_incident');
        procesadosHash.set(h, { at: reloj(), incidente: null });
        return null;
      }
    }

    const geoFinal = extra?.locality || extra?.neighborhood
      ? geolocalizarTexto(`${extra.neighborhood || ''} ${extra.locality || ''} ${extra.municipality || ''}`.trim())
      : geoDet;

    if (!geoFinal.locality && geoFinal.municipality === 'Bogotá') {
      diagnostico?.incrementar('erroresGeolocalizacion', 1);
    }

    const oficial = Boolean(metaFuente.oficial || /bogota\.gov\.co|alcaldia|acueducto|idiger|movilidad|bomberos|transmilenio/i.test(item.source_name || ''));
    const category = extra?.category || det.category;
    const title = extra?.title || item.title;
    const description = extra?.description || item.description || item.title;

    let embedding = null;
    if (usarEmbeddings && ia?.geminiActiva) {
      embedding = await ia.embed({ text: `${category} ${geoFinal.locality || ''} ${geoFinal.neighborhood || ''} ${title}` });
    }

    const payload = {
      category,
      ui_category: mapearCategoriaUi(category),
      subcategory: extra?.subcategory || category,
      title,
      description,
      location: {
        municipality: extra?.municipality || geoFinal.municipality || 'Bogotá',
        locality_code: geoFinal.locality_code || '',
        locality: geoFinal.locality || null,
        neighborhood: extra?.neighborhood || geoFinal.neighborhood || null,
        address: extra?.address || null,
        latitude: geoFinal.latitude,
        longitude: geoFinal.longitude,
        precision: geoFinal.precision || 'city'
      },
      source: {
        name: item.source_name || metaFuente.nombre,
        type: oficial ? 'official_bulletin' : (metaFuente.tipo || 'news'),
        url: item.link,
        official: oficial
      },
      event_started_at: extra?.event_started_at || item.published_at || null,
      published_at: item.published_at || null,
      retrieved_at: new Date(reloj()).toISOString(),
      last_verified_at: new Date(reloj()).toISOString(),
      expected_resolution_at: extra?.expected_resolution_at || null,
      operational_status: extra?.operational_status || det.operational_status,
      verification_status: oficial ? VERIFICACION.OFICIAL : VERIFICACION.MEDIO,
      is_test_data: false,
      embedding
    };

    const { incident } = store.upsertDynamic(payload);
    procesadosHash.set(h, { at: reloj(), incidente: incident });
    if (procesadosHash.size > 1500) {
      const primera = procesadosHash.keys().next().value;
      procesadosHash.delete(primera);
    }
    return incident;
  }

  async function actualizarElsu() {
    const meta = { id: 'elsu', nombre: 'Elsu (Cortes EAAB / Enel)', tipo: 'elsu', oficial: false };
    if (!obtenerCortes) return { ok: false, count: 0 };
    const t0 = reloj();
    try {
      const datos = await obtenerCortes();
      const valido = datos && ['ok', 'vacio', 'desactualizado'].includes(datos.estado);
      if (valido) {
        store.sincronizarCortesElsu(datos);
        registrarExitoFuente(meta, reloj() - t0, datos.cortes?.length || 0);
        return { ok: true, estado: datos.estado, count: datos.cortes?.length || 0 };
      }
      registrarFalloFuente(meta, reloj() - t0, new Error(`Estado Elsu: ${datos?.estado || 'error'}`));
      return { ok: false, count: 0 };
    } catch (error) {
      registrarFalloFuente(meta, reloj() - t0, error);
      return { ok: false, count: 0 };
    }
  }

  async function actualizarSabLluvias() {
    const meta = { id: 'sab_idiger_lluvias', nombre: 'SAB IDIGER (Lluvias en vivo)', tipo: 'official_api', oficial: true };
    if (enBackoff(meta.id)) return { ok: false, skipped: true };
    const t0 = reloj();
    try {
      const res = await pedir('https://app.sab.gov.co/sab/ServletTipoSensores?idtiposensor=5', {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const estaciones = Array.isArray(json.TipoSensores) ? json.TipoSensores : [];
      let alertas = 0;
      for (const est of estaciones) {
        const lectura = Number(est.VALORLECTURA || 0);
        const acumulado = Number(est.ACUMULADODIA || 0);
        // Solo generar incidente cuando hay lluvia intensa o acumulado alto con riesgo de encharcamiento/inundación.
        if (lectura < 3.0 && acumulado < 30.0) continue;
        const lat = Number(est.LATITUD);
        const lng = Number(est.LONGITUD);
        const geo = geolocalizarTexto(est.LOCALIDAD || '');
        const fechaLectura = est.FECHALECTURA ? new Date(String(est.FECHALECTURA).replace(' ', 'T') + '-05:00') : null;
        const isoLectura = fechaLectura && Number.isFinite(fechaLectura.getTime()) ? fechaLectura.toISOString() : new Date(reloj()).toISOString();
        store.upsertDynamic({
          incident_id: `sab_lluvia_${est.IDESTACION}`,
          category: acumulado >= 45 || lectura >= 8 ? 'flood' : 'heavy_rain_alert',
          ui_category: 'agua',
          subcategory: 'Alerta de lluvia intensa SAB',
          title: `Lluvia intensa en estación ${est.ESTACION} (${est.LOCALIDAD || 'Bogotá'})`,
          description: `Lectura SAB IDIGER: ${lectura} mm/min, acumulado del día ${acumulado} mm.`,
          location: {
            municipality: 'Bogotá',
            locality_code: geo.locality_code || '',
            locality: geo.locality || est.LOCALIDAD || null,
            latitude: Number.isFinite(lat) ? lat : geo.latitude,
            longitude: Number.isFinite(lng) ? lng : geo.longitude,
            precision: Number.isFinite(lat) && Number.isFinite(lng) ? 'exact' : 'locality'
          },
          source: {
            name: 'IDIGER — Sistema de Alerta de Bogotá (SAB)',
            type: 'official_api',
            url: 'https://app.sab.gov.co/sab/lluvias.htm',
            official: true
          },
          event_started_at: isoLectura,
          published_at: isoLectura,
          retrieved_at: new Date(reloj()).toISOString(),
          last_verified_at: isoLectura,
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: VERIFICACION.OFICIAL,
          is_test_data: false
        });
        alertas += 1;
      }
      registrarExitoFuente(meta, reloj() - t0, estaciones.length);
      return { ok: true, stations: estaciones.length, alerts: alertas };
    } catch (error) {
      registrarFalloFuente(meta, reloj() - t0, error);
      return { ok: false, error: error.message };
    }
  }

  async function actualizarSabNiveles() {
    const meta = { id: 'sab_idiger_niveles', nombre: 'SAB IDIGER (Niveles de cauces)', tipo: 'official_api', oficial: true };
    if (enBackoff(meta.id)) return { ok: false, skipped: true };
    const t0 = reloj();
    try {
      const res = await pedir('https://app.sab.gov.co/sab/ServletTipoSensores?idtiposensor=3', {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const estaciones = Array.isArray(json.TipoSensores) ? json.TipoSensores : [];
      let alertas = 0;
      for (const est of estaciones) {
        const valor = Number(est.VALORLECTURA);
        const alto = Number(est.NIVELALTO);
        const desborde = Number(est.NIVELDESBORDAMIENTO);
        if (!Number.isFinite(valor)) continue;
        const superaAlto = Number.isFinite(alto) && alto > 0 && valor >= alto;
        const superaDesborde = Number.isFinite(desborde) && desborde > 0 && valor >= desborde;
        if (!superaAlto && !superaDesborde) continue;
        const geo = geolocalizarTexto(est.LOCALIDAD || '');
        const fechaLectura = est.FECHALECTURA ? new Date(String(est.FECHALECTURA).replace(' ', 'T') + '-05:00') : null;
        const isoLectura = fechaLectura && Number.isFinite(fechaLectura.getTime()) ? fechaLectura.toISOString() : new Date(reloj()).toISOString();
        store.upsertDynamic({
          incident_id: `sab_nivel_${est.IDESTACION}`,
          category: superaDesborde ? 'flood' : 'river_level_alert',
          ui_category: 'agua',
          subcategory: superaDesborde ? 'Alerta de desbordamiento' : 'Nivel alto en cauce',
          title: `Nivel elevado en ${est.TITULO || est.ESTACION} (${est.LOCALIDAD || 'Bogotá'})`,
          description: `Nivel registrado: ${valor} m${superaDesborde ? ` (supera umbral de desbordamiento ${desborde} m)` : ` (supera nivel alto ${alto} m)`}.`,
          location: {
            municipality: 'Bogotá',
            locality_code: geo.locality_code || '',
            locality: geo.locality || est.LOCALIDAD || null,
            latitude: Number.isFinite(Number(est.LATITUD)) ? Number(est.LATITUD) : geo.latitude,
            longitude: Number.isFinite(Number(est.LONGITUD)) ? Number(est.LONGITUD) : geo.longitude,
            precision: 'exact'
          },
          source: {
            name: 'IDIGER — Sistema de Alerta de Bogotá (SAB)',
            type: 'official_api',
            url: 'https://app.sab.gov.co/sab/niveles.htm',
            official: true
          },
          event_started_at: isoLectura,
          published_at: isoLectura,
          retrieved_at: new Date(reloj()).toISOString(),
          last_verified_at: isoLectura,
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: VERIFICACION.OFICIAL,
          is_test_data: false
        });
        alertas += 1;
      }
      registrarExitoFuente(meta, reloj() - t0, estaciones.length);
      return { ok: true, stations: estaciones.length, alerts: alertas };
    } catch (error) {
      registrarFalloFuente(meta, reloj() - t0, error);
      return { ok: false, error: error.message };
    }
  }

  async function actualizarFeedRss(meta, geminiQuotaRef) {
    if (enBackoff(meta.id)) return { ok: false, skipped: true };
    const t0 = reloj();
    try {
      const res = await pedir(meta.url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const items = parsearRss(xml, meta.nombre).slice(0, 25);
      let insertados = 0;
      for (const item of items) {
        const inc = await procesarItemTexto(item, meta, { permitirGemini: true, geminiQuotaRef });
        if (inc) insertados += 1;
      }
      registrarExitoFuente(meta, reloj() - t0, insertados);
      return { ok: true, fetched: items.length, ingested: insertados };
    } catch (error) {
      registrarFalloFuente(meta, reloj() - t0, error);
      return { ok: false, error: error.message };
    }
  }

  const conectores = crearConectoresOficiales({
    store,
    obtenerCortes,
    pedir,
    reloj,
    env,
    registrarSalud: (meta, st) => {
      const m = { id: meta.id, nombre: meta.name, tipo: meta.source_type, oficial: meta.official };
      if (st.connected) registrarExitoFuente(m, st.latency_ms || 0, st.records_acquired || 0);
      else registrarFalloFuente(m, st.latency_ms || 0, new Error(st.last_error || 'Error'));
    }
  });

  async function refrescarOficiales() {
    if (!habilitado) return { disabled: true };
    const [elsu, sab, semaforos, pmtServicios, pmtCierres] = await Promise.all([
      actualizarElsu(),
      conectores.recolectarSabSensores(),
      conectores.recolectarSemaforosFallas(),
      conectores.recolectarPmtServiciosPublicos(),
      conectores.recolectarPmtCierresYMetro()
    ]);
    return { elsu, lluvias: sab.lluvias, niveles: sab.niveles, vientos: sab.vientos, semaforos, pmtServicios, pmtCierres };
  }

  async function refrescarNoticias() {
    if (!habilitado) return { disabled: true };
    const geminiQuotaRef = { usadas: 0 };
    const resultados = {};
    for (const meta of FUENTES_RSS) {
      resultados[meta.id] = await actualizarFeedRss(meta, geminiQuotaRef);
    }
    return resultados;
  }

  async function refrescarTodo() {
    const [oficiales, noticias] = await Promise.all([refrescarOficiales(), refrescarNoticias()]);
    return { oficiales, noticias, consultado: new Date(reloj()).toISOString() };
  }

  /**
   * Búsqueda dinámica bajo demanda (Sección 21): consulta fuentes recientes (Google News Colombia RSS
   * y opcionalmente Google Search Grounding si hay cuota), valida, geolocaliza e inserta en el almacén canónico.
   */
  async function buscarRecientes({ query = '', locality = '', category = '', municipality = 'Bogotá', force = false } = {}) {
    const zona = locality || municipality || 'Bogotá';
    const terminosCat = {
      agua: '("corte de agua" OR "daño tubería" OR "fuga de agua" OR inundación OR acueducto)',
      luz: '("corte de luz" OR apagón OR "sin energía" OR Enel)',
      danos: '("hueco" OR "semáforo" OR "árbol caído" OR "cierre vial" OR hundimiento OR incendio OR emergencia)'
    }[category] || '("corte de agua" OR "corte de luz" OR apagón OR "daño tubería" OR incendio OR inundación OR "cierre vial" OR emergencia)';

    const consultaEfectiva = query
      ? `${query} ${municipality === 'Bogotá' ? 'Bogotá' : municipality} when:3d`
      : `"${zona}" ${municipality === 'Bogotá' && zona !== 'Bogotá' ? 'Bogotá' : ''} ${terminosCat} when:3d`.replace(/\s+/g, ' ').trim();

    const llaveCache = limpiarTexto(consultaEfectiva);
    const cacheado = cacheBusquedas.get(llaveCache);
    if (!force && cacheado && reloj() - cacheado.at < 4 * 60 * 1000) {
      return { ...cacheado.resultado, cached: true };
    }

    const meta = { id: 'on_demand_news', nombre: 'Búsqueda dinámica de medios', tipo: 'news', oficial: false };
    const t0 = reloj();
    const geminiQuotaRef = { usadas: 0 };
    const encontrados = [];
    const fuentesConsultadas = [];
    let groundingSummary = null;

    try {
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(consultaEfectiva)}&hl=es-419&gl=CO&ceid=CO:es-419`;
      const res = await pedir(rssUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml' },
        signal: AbortSignal.timeout(8500)
      });
      if (res.ok) {
        const xml = await res.text();
        const items = parsearRss(xml, 'Noticias Colombia').slice(0, 12);
        fuentesConsultadas.push('Google News Colombia RSS');
        for (const item of items) {
          const inc = await procesarItemTexto(item, meta, { permitirGemini: true, geminiQuotaRef });
          if (inc) encontrados.push(inc);
        }
        registrarExitoFuente(meta, reloj() - t0, encontrados.length);
      } else {
        registrarFalloFuente(meta, reloj() - t0, new Error(`HTTP ${res.status}`));
      }
    } catch (error) {
      registrarFalloFuente(meta, reloj() - t0, error);
    }

    // Si Google News RSS no encontró resultados concretos, intentar Google Search Grounding opcional si hay cuota.
    if (!encontrados.length && ia?.geminiActiva && env.PUIE_WEB_GROUNDING !== '0') {
      const gr = await ia.buscarConGrounding({ query: consultaEfectiva.replace(/\bwhen:\d+d\b/g, '').trim() });
      if (gr.ok && gr.text) {
        fuentesConsultadas.push('Gemini Google Search Grounding');
        groundingSummary = { text: gr.text, sources: gr.sources };
      }
    }

    const resultado = {
      query: consultaEfectiva,
      zona,
      consulted_at: new Date(reloj()).toISOString(),
      sources_checked: fuentesConsultadas,
      incidents_found: encontrados.map((i) => store.vistaPublica(i)),
      grounding: groundingSummary,
      cached: false
    };
    cacheBusquedas.set(llaveCache, { at: reloj(), resultado });
    if (cacheBusquedas.size > 100) cacheBusquedas.delete(cacheBusquedas.keys().next().value);
    return resultado;
  }

  function iniciarPlanificador() {
    if (!habilitado) return;
    // Arranque inicial diferido ligeramente para no bloquear el listen() del servidor.
    const tInit = setTimeout(() => {
      refrescarTodo().catch((e) => diagnostico?.registrarError('puie_init', e.message));
    }, 1500);
    tInit.unref();

    const intOficiales = Math.max(60_000, Number(env.PUIE_OFFICIAL_INTERVAL_MS || 4 * 60 * 1000));
    const intNoticias = Math.max(120_000, Number(env.PUIE_NEWS_INTERVAL_MS || 10 * 60 * 1000));

    timers.push(setInterval(() => {
      refrescarOficiales().catch((e) => diagnostico?.registrarError('puie_oficiales', e.message));
    }, intOficiales).unref());

    timers.push(setInterval(() => {
      refrescarNoticias().catch((e) => diagnostico?.registrarError('puie_noticias', e.message));
    }, intNoticias).unref());
  }

  function detenerPlanificador() {
    while (timers.length) clearInterval(timers.pop());
  }

  return {
    habilitado,
    refrescarOficiales,
    refrescarNoticias,
    refrescarTodo,
    buscarRecientes,
    iniciarPlanificador,
    detenerPlanificador,
    parsearRss,
    clasificarDeterminista,
    procesarItemTexto
  };
}

module.exports = { crearPuie, parsearRss, clasificarDeterminista, esRelevanteBogota };
