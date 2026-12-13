// Fuente canónica única de incidentes urbanos de Pilas Bogotá (Persistent Urban Incident Store).
// Mapa Leaflet, contadores, paneles, alertas, PAUDC y SERAPH consultan exactamente este almacén
// con respaldo SQLite WAL persistente (compatible con PostgreSQL/PostGIS), políticas temporales
// por categoría, diferenciación de capas y matriz de cobertura 20 localidades × categorías.

const crypto = require('crypto');
const { LOCALIDADES } = require('./localidades');
const { metros } = require('./ubicacion');
const { getLocalityMeta, limpiarTexto } = require('./geo');

const VERIFICACION = {
  OFICIAL: 'CONFIRMADO POR FUENTE OFICIAL',
  CORROBORADO: 'CORROBORADO POR FUENTES INDEPENDIENTES',
  MEDIO: 'REPORTADO POR MEDIO DE COMUNICACIÓN',
  CIUDADANO: 'REPORTADO POR CIUDADANO',
  PENDIENTE: 'PENDIENTE DE VERIFICACIÓN',
  CONTRADICTORIO: 'INFORMACIÓN CONTRADICTORIA',
  PRUEBA: 'DATO DE PRUEBA'
};

const ESTADO_OPERATIVO = {
  ACTIVO: 'active',
  PROGRAMADO: 'scheduled',
  DESACTUALIZADO: 'stale',
  RESUELTO: 'resolved',
  CADUCADO: 'expired',
  DESCONOCIDO: 'unknown'
};

// Políticas temporales diferenciadas por categoría (Sección 39).
// reviewMinutes: frecuencia prioritaria de reverificación.
// staleHours: ventana tras la cual sin nueva evidencia pasa a `expired`/`stale` (NUNCA a `resolved`).
// persistent: true para daños persistentes de infraestructura (huecos, hundimientos, obras).
const POLITICAS_TEMPORALES = {
  traffic_accident:      { reviewMinutes: 20,   staleHours: 6,   persistent: false, bucket: 'movilidad' },
  fire:                  { reviewMinutes: 20,   staleHours: 10,  persistent: false, bucket: 'emergencias' },
  emergency:             { reviewMinutes: 25,   staleHours: 12,  persistent: false, bucket: 'emergencias' },
  gas_leak:              { reviewMinutes: 25,   staleHours: 10,  persistent: false, bucket: 'emergencias' },
  flood:                 { reviewMinutes: 45,   staleHours: 14,  persistent: false, bucket: 'ambiente' },
  heavy_rain_alert:      { reviewMinutes: 15,   staleHours: 3,   persistent: false, bucket: 'ambiente' },
  river_level_alert:     { reviewMinutes: 20,   staleHours: 4,   persistent: false, bucket: 'ambiente' },
  wind_alert:            { reviewMinutes: 20,   staleHours: 3,   persistent: false, bucket: 'ambiente' },
  transit_disruption:    { reviewMinutes: 25,   staleHours: 8,   persistent: false, bucket: 'movilidad' },
  power_outage:          { reviewMinutes: 40,   staleHours: 18,  persistent: false, bucket: 'luz' },
  electrical_hazard:     { reviewMinutes: 40,   staleHours: 24,  persistent: false, bucket: 'luz' },
  water_outage:          { reviewMinutes: 45,   staleHours: 24,  persistent: false, bucket: 'agua' },
  pipe_damage:           { reviewMinutes: 90,   staleHours: 48,  persistent: false, bucket: 'agua' },
  water_leak:            { reviewMinutes: 180,  staleHours: 72,  persistent: true,  bucket: 'agua' },
  sewer_blocked:         { reviewMinutes: 180,  staleHours: 72,  persistent: true,  bucket: 'agua' },
  traffic_light:         { reviewMinutes: 120,  staleHours: 24,  persistent: false, bucket: 'movilidad' },
  fallen_tree:           { reviewMinutes: 120,  staleHours: 36,  persistent: false, bucket: 'ambiente' },
  landslide:             { reviewMinutes: 180,  staleHours: 72,  persistent: true,  bucket: 'emergencias' },
  road_closure:          { reviewMinutes: 240,  staleHours: 72,  persistent: false, bucket: 'movilidad' },
  roadworks:             { reviewMinutes: 720,  staleHours: 168, persistent: true,  bucket: 'infraestructura' },
  pothole:               { reviewMinutes: 1440, staleHours: 168, persistent: true,  bucket: 'infraestructura' },
  road_damage:           { reviewMinutes: 1440, staleHours: 168, persistent: true,  bucket: 'infraestructura' },
  infrastructure_damage: { reviewMinutes: 720,  staleHours: 144, persistent: true,  bucket: 'infraestructura' }
};

// Compatibilidad con constantes previas
const CADUCIDAD_HORAS = Object.fromEntries(
  Object.entries(POLITICAS_TEMPORALES).map(([k, v]) => [k, v.staleHours])
);

const GRUPOS_SINDICACION = new Map([
  ['el tiempo', 'casa_editorial_el_tiempo'],
  ['citytv', 'casa_editorial_el_tiempo'],
  ['city tv', 'casa_editorial_el_tiempo'],
  ['caracol radio', 'prisa_colombia'],
  ['w radio', 'prisa_colombia'],
  ['noticias caracol', 'grupo_valorem'],
  ['blu radio', 'grupo_valorem'],
  ['el espectador', 'grupo_valorem'],
  ['noticias rcn', 'organizacion_ardila_lulle'],
  ['rcn radio', 'organizacion_ardila_lulle'],
  ['la fm', 'organizacion_ardila_lulle'],
  ['alerta bogota', 'organizacion_ardila_lulle'],
  ['bogota.gov.co', 'alcaldia_bogota'],
  ['portal bogota', 'alcaldia_bogota'],
  ['alcaldia mayor de bogota', 'alcaldia_bogota'],
  ['secretaria distrital de movilidad', 'sdm_bogota'],
  ['simur', 'sdm_bogota'],
  ['idu', 'idu_bogota']
]);

function grupoSindicacion(nombreFuente = '') {
  const norm = limpiarTexto(nombreFuente);
  for (const [clave, grupo] of GRUPOS_SINDICACION) {
    if (norm.includes(clave)) return grupo;
  }
  return norm || 'desconocido';
}

function mapearCategoriaUi(category = '') {
  const c = String(category || '').toLowerCase();
  if (['agua', 'water_outage', 'pipe_damage', 'water_leak', 'flood', 'heavy_rain_alert', 'river_level_alert', 'sewer_blocked'].includes(c)) return 'agua';
  if (['luz', 'power_outage', 'electrical_hazard', 'cable_down'].includes(c)) return 'luz';
  return 'danos';
}

// Categoría de 6 grupos para el panel lateral compacto Map-First (Sección 86)
function mapearCategoriaPanel(category = '', uiCategory = '') {
  const c = String(category || '').toLowerCase();
  if (['water_outage', 'pipe_damage', 'water_leak', 'sewer_blocked'].includes(c)) return 'agua';
  if (['power_outage', 'electrical_hazard', 'cable_down'].includes(c)) return 'electricidad';
  if (['road_closure', 'traffic_light', 'traffic_accident', 'transit_disruption'].includes(c)) return 'movilidad';
  if (['fire', 'gas_leak', 'emergency', 'landslide', 'flood', 'heavy_rain_alert', 'river_level_alert', 'wind_alert'].includes(c)) return 'emergencias';
  if (['pothole', 'road_damage', 'infrastructure_damage', 'fallen_tree', 'roadworks'].includes(c)) return 'danos';
  if (uiCategory === 'agua') return 'agua';
  if (uiCategory === 'luz') return 'electricidad';
  if (uiCategory === 'danos') return 'danos';
  return 'otras';
}

// Clasificación semántica de etapa de proyecto de infraestructura (Sección 95):
// Distingue estudios, diseños y factibilidad de obras físicas activas.
function clasificarEtapaProyecto(etapa = '', descripcion = '') {
  const texto = `${etapa || ''} ${descripcion || ''}`;
  if (/\b(estudios?\s+y\s+dise[ñn]os?|factibilidad|prefactibilidad|planeaci[oó]n|estructuraci[oó]n|en\s+liquidaci[oó]n|contrataci[oó]n|precontractual)\b/i.test(texto)) {
    return 'study_or_design';
  }
  if (/\b(obras?\s*\(?en\s+ejecuci[oó]n\)?|construcci[oó]n|mantenimiento\s+vial|rehabilitaci[oó]n|frente\s+de\s+obra|cierre\s+(total|parcial|de\s+un\s+carril|de\s+calzada|de\s+and[eé]n))\b/i.test(texto)) {
    return 'construction';
  }
  return 'unknown';
}

// Clasificación semántica de obras PMT de servicios públicos (Sección 95):
// Una obra vial de Enel o del Acueducto NO es automáticamente un apagón ni un corte de agua.
function clasificarIntervencionServicios({ econ = '', contratista = '', tipoAfectacion = '', descripcion = '' } = {}) {
  const textoEntidad = `${econ} ${contratista}`;
  const textoEvento = `${tipoAfectacion} ${descripcion}`;

  let responsibleEntity = String(econ || contratista || 'Servicios públicos').trim();
  let secondaryTag = 'utility_civil_work';
  if (/\b(ENEL|CODENSA|ELECTR)\b/i.test(textoEntidad)) {
    responsibleEntity = 'Enel Colombia';
    secondaryTag = 'electrical_network_work';
  } else if (/\b(EAAB|ACUEDUCTO|AGUAS)\b/i.test(textoEntidad)) {
    responsibleEntity = 'Acueducto de Bogotá (EAAB)';
    secondaryTag = 'water_network_work';
  } else if (/\b(VANTI|GAS\s+NATURAL)\b/i.test(textoEntidad)) {
    responsibleEntity = 'Vanti / Gas Natural';
    secondaryTag = 'gas_network_work';
  } else if (/\b(ETB|TELECOM|CLARO|MOVISTAR)\b/i.test(textoEntidad)) {
    responsibleEntity = 'Telecomunicaciones';
    secondaryTag = 'telecom_network_work';
  }

  const evidenciaApagon = /\b(apag[oó]n|sin\s+(luz|energ[ií]a|servicio\s+el[eé]ctrico)|corte\s+de\s+(luz|energ[ií]a)|suspensi[oó]n\s+del?\s+servicio\s+el[eé]ctrico|falla\s+el[eé]ctrica)\b/i.test(textoEvento);
  const evidenciaCorteAgua = /\b(sin\s+agua|corte\s+de\s+agua|suspensi[oó]n\s+del?\s+servicio\s+de\s+agua|ruptura\s+de\s+tuber[ií]a|tubo\s+roto|fuga\s+de\s+agua)\b/i.test(textoEvento);

  if (evidenciaApagon) {
    return {
      category: 'power_outage',
      ui_category: 'luz',
      panel_category: 'electricidad',
      responsible_entity: responsibleEntity,
      supply_impact: 'power_interruption_reported',
      road_impact: /\bcierre\b/i.test(textoEvento),
      secondary_categories: ['road_closure', secondaryTag]
    };
  }
  if (evidenciaCorteAgua) {
    return {
      category: /ruptura|tubo|fuga/i.test(textoEvento) ? 'pipe_damage' : 'water_outage',
      ui_category: 'agua',
      panel_category: 'agua',
      responsible_entity: responsibleEntity,
      supply_impact: 'water_interruption_reported',
      road_impact: /\bcierre\b/i.test(textoEvento),
      secondary_categories: ['road_closure', secondaryTag]
    };
  }

  return {
    category: 'road_closure',
    ui_category: 'danos',
    panel_category: 'movilidad',
    responsible_entity: responsibleEntity,
    supply_impact: 'no_outage_reported',
    road_impact: true,
    secondary_categories: [secondaryTag]
  };
}

function limpiarHtmlTexto(raw = '') {
  return String(raw || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/<[^>]*$/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizarFraseAfectacion(texto = '') {
  const limpio = limpiarHtmlTexto(texto);
  if (!limpio) return '';
  if (limpio === limpio.toUpperCase() && limpio.length > 6) {
    const low = limpio.toLowerCase();
    return low.charAt(0).toUpperCase() + low.slice(1);
  }
  return limpio;
}

// Extrae explicación ciudadana concisa (qué + por qué) separada de metadatos administrativos para "Ver más" (Sección 89)
function formatearResumenCiudadano(inc) {
  const desc = limpiarHtmlTexto(inc.description || '');
  const admin = {};
  const horarioM = desc.match(/Horario(?: de cierre| cierre)?:\s*([^.]+)\.?/i);
  const contratistaM = desc.match(/Contratista:\s*([^.]+)\.?/i);
  const contratoM = desc.match(/Contrato:\s*([^.]+)\.?/i);
  const radicadoM = desc.match(/Radicado SDM:\s*([^.]+)\.?/i);
  const proyectoM = desc.match(/Proyecto:\s*([^.]+)\.?/i);

  if (horarioM) admin.horario = horarioM[1].trim();
  if (contratistaM && contratistaM[1].trim() !== 'N/D') admin.contratista = contratistaM[1].trim();
  if (contratoM && !/^(N\/D|Sin Dato)$/i.test(contratoM[1].trim())) admin.contrato = contratoM[1].trim();
  if (radicadoM) admin.radicado = radicadoM[1].trim();
  if (proyectoM) admin.proyecto = proyectoM[1].trim();
  if (inc.responsible_entity) admin.entidad_responsable = inc.responsible_entity;
  if (inc.supply_impact === 'no_outage_reported') {
    admin.impacto_servicio = 'Intervención en vía o andén; la fuente no reporta suspensión del servicio domiciliario.';
  }
  if (inc.project_stage && inc.project_stage !== 'unknown') {
    admin.etapa_proyecto = inc.project_stage === 'construction' ? 'Obra física en ejecución' : 'Estudios, diseños o factibilidad (sin evidencia de cierre físico)';
  }

  // Quitar la cola administrativa de la vista inicial para dejar el "qué pasa y por qué"
  let brief = desc
    .replace(/Horario(?: de cierre| cierre)?:\s*[^.]+\.?/gi, '')
    .replace(/Contratista:\s*[^.]+\.?/gi, '')
    .replace(/Contrato:\s*[^.]+\.?/gi, '')
    .replace(/Radicado SDM:\s*[^.]+\.?/gi, '')
    .replace(/Proyecto:\s*[^.]+\.?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  brief = normalizarFraseAfectacion(brief);
  if (!brief || /^obra vial$/i.test(brief)) {
    brief = inc.responsible_entity
      ? `Intervención vial ejecutada por ${inc.responsible_entity}. La fuente no detalla el motivo específico.`
      : 'Afectación urbana reportada. La fuente no detalla el motivo específico.';
  } else if (inc.supply_impact === 'no_outage_reported' && inc.responsible_entity && !brief.toLowerCase().includes(inc.responsible_entity.toLowerCase())) {
    brief = `${brief.replace(/\.$/, '')} por intervención de ${inc.responsible_entity} (sin reporte de corte de servicio).`;
  }
  if (admin.horario && !brief.toLowerCase().includes('horario') && brief.length < 130) {
    brief = `${brief.replace(/\.$/, '')}. Horario: ${admin.horario.toLowerCase()}.`;
  }
  return { summary_brief: brief.slice(0, 220), admin_details: admin };
}

function bucketTematico(category = '') {
  return POLITICAS_TEMPORALES[category]?.bucket || (mapearCategoriaUi(category) === 'agua' ? 'agua' : mapearCategoriaUi(category) === 'luz' ? 'luz' : 'infraestructura');
}

function categoriaDesdeReporteCiudadano(reporte, subcategoriaNombre = '') {
  const nombre = limpiarTexto(subcategoriaNombre);
  if (reporte.categoria === 'agua') {
    if (nombre.includes('fuga') || nombre.includes('tubo')) return 'water_leak';
    return 'water_outage';
  }
  if (reporte.categoria === 'luz') {
    if (nombre.includes('cable')) return 'electrical_hazard';
    return 'power_outage';
  }
  if (nombre.includes('hueco') || nombre.includes('bache')) return 'pothole';
  if (nombre.includes('arbol') || nombre.includes('rama')) return 'fallen_tree';
  if (nombre.includes('semaforo')) return 'traffic_light';
  if (nombre.includes('inundacion')) return 'flood';
  if (nombre.includes('incendio')) return 'fire';
  if (nombre.includes('deslizamiento')) return 'landslide';
  if (nombre.includes('accidente') || nombre.includes('choque')) return 'traffic_accident';
  return 'infrastructure_damage';
}

function formatearHoraBogota(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return null;
  return new Date(iso).toLocaleString('es-CO', {
    timeZone: 'America/Bogota',
    dateStyle: 'short',
    timeStyle: 'short',
    hour12: false
  });
}

function tokensRelevantes(texto) {
  const stop = new Set(['en', 'de', 'la', 'el', 'los', 'las', 'un', 'una', 'por', 'para', 'con', 'sin', 'del', 'al', 'que', 'se', 'bogota', 'hoy', 'reportan', 'presenta', 'ciudad']);
  return new Set(
    limpiarTexto(texto)
      .split(' ')
      .filter((w) => w.length >= 3 && !stop.has(w))
  );
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function similitudCoseno(v1, v2) {
  if (!Array.isArray(v1) || !Array.isArray(v2) || v1.length !== v2.length || !v1.length) return 0;
  let dot = 0;
  let n1 = 0;
  let n2 = 0;
  for (let i = 0; i < v1.length; i += 1) {
    dot += v1[i] * v2[i];
    n1 += v1[i] * v1[i];
    n2 += v2[i] * v2[i];
  }
  const denom = Math.sqrt(n1) * Math.sqrt(n2);
  return denom > 0 ? dot / denom : 0;
}

function validarUrlSegura(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : null;
}

function calcularConfianza(inc) {
  if (inc.is_test_data) return 0.0;
  let base = 0.55;
  if (inc.verification_status === VERIFICACION.OFICIAL) base = 0.95;
  else if (inc.verification_status === VERIFICACION.CORROBORADO) base = 0.85;
  else if (inc.verification_status === VERIFICACION.MEDIO) base = 0.72;
  else if (inc.verification_status === VERIFICACION.CIUDADANO) base = 0.58;
  else if (inc.verification_status === VERIFICACION.CONTRADICTORIO) base = 0.35;
  if (inc.location?.precision === 'exact') base = Math.min(1, base + 0.04);
  if (inc.location?.precision === 'city') base = Math.max(0.25, base - 0.12);
  return Number(base.toFixed(2));
}

function asignarCapa(inc) {
  if (inc.layer && ['incident', 'scheduled', 'persistent_damage', 'historical'].includes(inc.layer)) {
    return inc.layer;
  }
  if (inc.operational_status === ESTADO_OPERATIVO.PROGRAMADO) return 'scheduled';
  if (POLITICAS_TEMPORALES[inc.category]?.persistent) return 'persistent_damage';
  return 'incident';
}

function crearUrbanIncidentStore({ reloj = Date.now, diagnostico = null, persistencia = null } = {}) {
  const dynamicStore = new Map();
  let citizenIncidents = [];
  let elsuIncidents = [];
  let lastSeq = 0;
  const listeners = new Set();

  function notificarCambio(evento) {
    for (const fn of listeners) {
      try { fn(evento); } catch {}
    }
  }

  function evaluarEstadoTemporal(inc, ahoraMs = reloj()) {
    const copia = { ...inc };
    if (copia.operational_status === ESTADO_OPERATIVO.RESUELTO) return copia;

    const inicioMs = copia.event_started_at ? Date.parse(copia.event_started_at) : NaN;
    const finMs = copia.expected_resolution_at ? Date.parse(copia.expected_resolution_at) : NaN;
    const refMs = Date.parse(copia.last_verified_at || copia.published_at || copia.event_started_at || copia.last_detected_at || copia.retrieved_at || '');
    const pol = POLITICAS_TEMPORALES[copia.category] || { reviewMinutes: 180, staleHours: 48, persistent: false };

    // Ventana oficial de cierre/corte concluida -> `expired` (caducado, nunca marcado automáticamente como resuelto sin confirmación)
    if (Number.isFinite(finMs) && finMs <= ahoraMs) {
      copia.operational_status = ESTADO_OPERATIVO.CADUCADO;
      return copia;
    }
    if (Number.isFinite(inicioMs) && inicioMs > ahoraMs) {
      copia.operational_status = ESTADO_OPERATIVO.PROGRAMADO;
      return copia;
    }
    if (Number.isFinite(refMs) && (ahoraMs - refMs) > pol.staleHours * 3600 * 1000 && copia.source?.type !== 'citizen_report') {
      copia.operational_status = ESTADO_OPERATIVO.CADUCADO;
    }
    return copia;
  }

  function calcularVerificacion(inc) {
    if (inc.is_test_data) return VERIFICACION.PRUEBA;
    if (inc.contradiction_detected) return VERIFICACION.CONTRADICTORIO;
    const fuentes = Array.isArray(inc.sources) && inc.sources.length ? inc.sources : [inc.source];
    if (fuentes.some((s) => s?.official)) return VERIFICACION.OFICIAL;
    const gruposIndependientes = new Set(
      fuentes
        .filter((s) => s && s.type !== 'demo')
        .map((s) => s.syndication_group || grupoSindicacion(s.name))
    );
    if (gruposIndependientes.size >= 2) return VERIFICACION.CORROBORADO;
    if (fuentes.some((s) => s?.type === 'news' || s?.type === 'radio_experimental')) return VERIFICACION.MEDIO;
    if (fuentes.some((s) => s?.type === 'citizen_report')) return VERIFICACION.CIUDADANO;
    return VERIFICACION.PENDIENTE;
  }

  function normalizarIncidente(raw) {
    const ahoraMs = reloj();
    const ahoraIso = new Date(ahoraMs).toISOString();
    const locIn = raw.location || {};
    const metaLoc = locIn.locality_code
      ? getLocalityMeta(locIn.locality_code)
      : (locIn.locality ? getLocalityMeta(locIn.locality) : null);

    const localityCode = locIn.locality_code || metaLoc?.locality_code || '';
    const localityName = locIn.locality || metaLoc?.locality || null;
    const hasExactCoords = Number.isFinite(Number(locIn.latitude)) && Number.isFinite(Number(locIn.longitude));
    const precision = locIn.precision
      || (hasExactCoords ? 'exact' : (locIn.neighborhood ? 'neighborhood' : (localityCode ? 'locality' : 'city')));

    const lat = hasExactCoords ? Number(locIn.latitude) : (['locality', 'neighborhood', 'corridor'].includes(precision) ? (metaLoc?.latitude ?? null) : null);
    const lng = hasExactCoords ? Number(locIn.longitude) : (['locality', 'neighborhood', 'corridor'].includes(precision) ? (metaLoc?.longitude ?? null) : null);
    const geometry = locIn.geometry || (Number.isFinite(lat) && Number.isFinite(lng) ? { type: 'Point', coordinates: [lng, lat] } : null);

    const src = raw.source || { name: 'Fuente desconocida', type: 'news', url: null, official: false };
    const fuenteNorm = {
      name: String(src.name || 'Fuente desconocida').slice(0, 100),
      type: src.type || 'news',
      url: validarUrlSegura(src.url),
      official: Boolean(src.official),
      published_at: raw.published_at || null,
      retrieved_at: raw.retrieved_at || ahoraIso,
      syndication_group: grupoSindicacion(src.name)
    };

    const category = String(raw.category || 'infrastructure_damage');
    const uiCategory = raw.ui_category || mapearCategoriaUi(category);
    const projectStage = raw.project_stage || clasificarEtapaProyecto(raw.subcategory || '', raw.description || '');
    const pol = POLITICAS_TEMPORALES[category] || { reviewMinutes: 180, staleHours: 48, persistent: false };
    const id = raw.incident_id || `inc_${crypto.createHash('sha1').update(`${category}|${localityCode}|${locIn.neighborhood || ''}|${raw.source_event_id || fuenteNorm.url || raw.title || ahoraIso}`).digest('hex').slice(0, 12)}`;

    const obj = {
      incident_id: id,
      category,
      ui_category: uiCategory,
      panel_category: raw.panel_category || mapearCategoriaPanel(category, uiCategory),
      subcategory: raw.subcategory || category,
      layer: raw.layer || null,
      responsible_entity: raw.responsible_entity || null,
      supply_impact: raw.supply_impact || null,
      project_stage: projectStage,
      secondary_categories: Array.isArray(raw.secondary_categories) ? raw.secondary_categories : [],
      title: String(raw.title || 'Novedad urbana').trim().slice(0, 180),
      description: limpiarHtmlTexto(raw.description || '').slice(0, 600),
      location: {
        municipality: locIn.municipality || 'Bogotá',
        locality_code: localityCode,
        locality: localityName,
        neighborhood: locIn.neighborhood || null,
        address: locIn.address || null,
        latitude: lat,
        longitude: lng,
        geometry,
        precision
      },
      source: fuenteNorm,
      source_event_id: raw.source_event_id ? String(raw.source_event_id) : null,
      sources: Array.isArray(raw.sources) && raw.sources.length ? raw.sources : [fuenteNorm],
      event_started_at: raw.event_started_at || null,
      published_at: raw.published_at || null,
      first_detected_at: raw.first_detected_at || raw.retrieved_at || ahoraIso,
      last_detected_at: raw.last_detected_at || raw.retrieved_at || ahoraIso,
      retrieved_at: raw.retrieved_at || ahoraIso,
      last_verified_at: raw.last_verified_at || ahoraIso,
      expected_resolution_at: raw.expected_resolution_at || null,
      next_review_at: raw.next_review_at || new Date(ahoraMs + pol.reviewMinutes * 60_000).toISOString(),
      operational_status: Object.values(ESTADO_OPERATIVO).includes(raw.operational_status) ? raw.operational_status : ESTADO_OPERATIVO.DESCONOCIDO,
      contradiction_detected: Boolean(raw.contradiction_detected),
      is_test_data: Boolean(raw.is_test_data),
      confirmations: raw.confirmations || { sigue: 0, resuelto: 0 },
      legacy_id: raw.legacy_id || null,
      has_photo: Boolean(raw.has_photo),
      embedding: Array.isArray(raw.embedding) ? raw.embedding : null
    };
    obj.verification_status = raw.verification_status || calcularVerificacion(obj);
    obj.confidence = Number.isFinite(raw.confidence) ? Number(raw.confidence) : calcularConfianza(obj);
    const evaluated = evaluarEstadoTemporal(obj, ahoraMs);
    evaluated.layer = asignarCapa(evaluated);
    return evaluated;
  }

  function sonMismoIncidente(a, b) {
    if (a.is_test_data !== b.is_test_data) return false;
    if (a.source_event_id && b.source_event_id && a.source.type === b.source.type && a.source_event_id === b.source_event_id) return true;
    if (a.source.url && b.source.url && a.source.url === b.source.url && a.source.type === 'news') return true;

    const mismaCat = a.category === b.category || a.ui_category === b.ui_category;
    if (!mismaCat) return false;

    // Para incidentes con ID oficial distinto (ej. dos semáforos o dos obras PMT distintas), jamás fusionarlos por similitud textual
    if (a.source_event_id && b.source_event_id && a.source_event_id !== b.source_event_id && a.source.official && b.source.official) {
      return false;
    }

    const tA = Date.parse(a.event_started_at || a.published_at || a.retrieved_at || '');
    const tB = Date.parse(b.event_started_at || b.published_at || b.retrieved_at || '');
    if (Number.isFinite(tA) && Number.isFinite(tB) && Math.abs(tA - tB) > 36 * 3600 * 1000) return false;

    const locA = a.location.locality_code;
    const locB = b.location.locality_code;
    if (locA && locB && locA !== locB) return false;

    const barA = limpiarTexto(a.location.neighborhood || '');
    const barB = limpiarTexto(b.location.neighborhood || '');
    const mismoBarrio = Boolean(barA && barB && (barA.includes(barB) || barB.includes(barA)));

    let muyCerca = false;
    if (a.location.precision === 'exact' && b.location.precision === 'exact'
      && Number.isFinite(a.location.latitude) && Number.isFinite(b.location.latitude)) {
      muyCerca = metros(
        { lat: a.location.latitude, lng: a.location.longitude },
        { lat: b.location.latitude, lng: b.location.longitude }
      ) <= 250;
    }

    const tokA = tokensRelevantes(`${a.title} ${a.description}`);
    const tokB = tokensRelevantes(`${b.title} ${b.description}`);
    const simLex = jaccard(tokA, tokB);
    const simEmb = (a.embedding && b.embedding) ? similitudCoseno(a.embedding, b.embedding) : 0;

    if (simEmb >= 0.84) return true;
    if (muyCerca && simLex >= 0.25) return true;
    if (mismoBarrio && a.category === b.category && simLex >= 0.20) return true;
    if (locA && locA === locB && a.category === b.category && simLex >= 0.38) return true;
    if (simLex >= 0.62) return true;
    return false;
  }

  // Cargar estado persistente al arrancar (recuperación automática tras reinicio — Sección 38 & 46)
  function cargarDesdePersistencia() {
    if (!persistencia) return 0;
    const rows = persistencia.loadAllIncidents({ limit: 2500 });
    for (const r of rows) {
      if (r.source?.type === 'citizen_report' || r.source?.type === 'demo') continue;
      if (r.incident_id.startsWith('elsu_')) {
        elsuIncidents = elsuIncidents.filter((e) => e.incident_id !== r.incident_id);
        elsuIncidents.push(r);
      } else {
        dynamicStore.set(r.incident_id, r);
      }
    }
    lastSeq = persistencia.currentSeq();
    return rows.length;
  }

  // Sincronización incremental desde el proceso independiente PAUDC hacia server.js (Sección 41)
  function sincronizarDesdeDb() {
    if (!persistencia) return [];
    const cur = persistencia.currentSeq();
    if (cur <= lastSeq) return [];
    const cambios = persistencia.loadIncidentsSinceSeq(lastSeq, 400);
    lastSeq = cur;
    for (const r of cambios) {
      if (r.source?.type === 'citizen_report' || r.source?.type === 'demo') continue;
      if (r.incident_id.startsWith('elsu_')) {
        elsuIncidents = elsuIncidents.filter((e) => e.incident_id !== r.incident_id);
        elsuIncidents.push(r);
      } else {
        dynamicStore.set(r.incident_id, r);
      }
    }
    if (cambios.length) {
      notificarCambio({ type: 'db_sync', count: cambios.length, seq: cur, incidents: cambios.map(vistaPublica) });
    }
    return cambios;
  }

  if (persistencia) cargarDesdePersistencia();

  function upsertDynamic(raw) {
    const nuevo = normalizarIncidente(raw);

    let existente = dynamicStore.get(nuevo.incident_id) || null;
    if (!existente && nuevo.source_event_id && persistencia) {
      const fromDb = persistencia.findBySourceEventId(nuevo.source.type, nuevo.source_event_id);
      if (fromDb) existente = dynamicStore.get(fromDb.incident_id) || fromDb;
    }
    if (!existente) {
      for (const cand of dynamicStore.values()) {
        if (sonMismoIncidente(cand, nuevo)) {
          existente = cand;
          break;
        }
      }
    }

    if (!existente) {
      dynamicStore.set(nuevo.incident_id, nuevo);
      diagnostico?.incrementar('incidentesAdquiridos', 1);
      if (persistencia) {
        lastSeq = persistencia.saveIncident(nuevo);
        persistencia.pruneOldDynamic(1800);
      } else if (dynamicStore.size > 1200) {
        const ordenados = [...dynamicStore.values()].sort((x, y) => Date.parse(x.retrieved_at) - Date.parse(y.retrieved_at));
        for (const viejo of ordenados.slice(0, dynamicStore.size - 1000)) dynamicStore.delete(viejo.incident_id);
      }
      notificarCambio({ type: 'inserted', incident: vistaPublica(nuevo) });
      return { action: 'inserted', incident: nuevo };
    }

    diagnostico?.incrementar('registrosDuplicados', 1);
    const yaTieneFuente = existente.sources.some((s) =>
      (s.url && nuevo.source.url && s.url === nuevo.source.url)
      || (limpiarTexto(s.name) === limpiarTexto(nuevo.source.name) && s.published_at === nuevo.source.published_at)
    );
    if (!yaTieneFuente) {
      existente.sources.push(nuevo.source);
    }

    const esContradictorio = (
      (existente.operational_status === ESTADO_OPERATIVO.ACTIVO && nuevo.operational_status === ESTADO_OPERATIVO.RESUELTO)
      || (existente.operational_status === ESTADO_OPERATIVO.RESUELTO && nuevo.operational_status === ESTADO_OPERATIVO.ACTIVO)
    );
    if (esContradictorio && !nuevo.source.official) {
      existente.contradiction_detected = true;
    } else if (nuevo.source.official && nuevo.operational_status !== ESTADO_OPERATIVO.DESCONOCIDO) {
      existente.operational_status = nuevo.operational_status;
      existente.contradiction_detected = false;
    }

    const rangoPrecision = { city: 0, municipality: 0, locality: 1, corridor: 1, neighborhood: 2, exact: 3 };
    if ((rangoPrecision[nuevo.location.precision] || 0) > (rangoPrecision[existente.location.precision] || 0)) {
      existente.location = { ...existente.location, ...nuevo.location };
    }
    if (nuevo.source.official && !existente.source.official) {
      existente.source = nuevo.source;
    }
    if (nuevo.description.length > existente.description.length) {
      existente.description = nuevo.description;
    }
    const ahoraIso = new Date(reloj()).toISOString();
    existente.last_detected_at = ahoraIso;
    existente.last_verified_at = ahoraIso;
    existente.next_review_at = nuevo.next_review_at;
    if (!existente.embedding && nuevo.embedding) existente.embedding = nuevo.embedding;
    existente.verification_status = calcularVerificacion(existente);
    existente.confidence = calcularConfianza(existente);
    const actualizado = evaluarEstadoTemporal(existente);
    actualizado.layer = asignarCapa(actualizado);
    dynamicStore.set(actualizado.incident_id, actualizado);
    if (persistencia) lastSeq = persistencia.saveIncident(actualizado);
    notificarCambio({ type: 'merged', incident: vistaPublica(actualizado) });
    return { action: 'merged', incident: actualizado };
  }

  function marcarAusentesComoResueltos(prefix, activeIdsSet, { sourceOfficial = true } = {}) {
    let cerrados = 0;
    const ahoraIso = new Date(reloj()).toISOString();
    for (const [id, inc] of dynamicStore.entries()) {
      if (!id.startsWith(prefix)) continue;
      if (activeIdsSet.has(id)) continue;
      if (inc.operational_status === ESTADO_OPERATIVO.RESUELTO) continue;
      if (sourceOfficial) {
        inc.operational_status = ESTADO_OPERATIVO.RESUELTO;
        inc.last_verified_at = ahoraIso;
        dynamicStore.set(id, inc);
        if (persistencia) lastSeq = persistencia.saveIncident(inc);
        cerrados += 1;
      }
    }
    return cerrados;
  }

  function sincronizarCortesElsu(datosElsu) {
    if (!datosElsu || !Array.isArray(datosElsu.cortes)) return;
    const consultado = datosElsu.consultado || new Date(reloj()).toISOString();
    elsuIncidents = datosElsu.cortes.map((c) => {
      const esAgua = c.servicio === 'agua';
      const estadoOp = c.estado === 'programado' ? ESTADO_OPERATIVO.PROGRAMADO : ESTADO_OPERATIVO.ACTIVO;
      const barrios = Array.isArray(c.barrios) ? c.barrios : [];
      const inc = normalizarIncidente({
        incident_id: `elsu_${c.id}`,
        source_event_id: String(c.id),
        legacy_id: String(c.id),
        category: esAgua ? 'water_outage' : 'power_outage',
        ui_category: c.servicio,
        subcategory: esAgua ? 'Corte programado de agua' : 'Corte programado de luz',
        title: `Corte de ${c.servicio} en ${c.nombreLocalidad}`,
        description: barrios.length
          ? `Sectores informados: ${barrios.slice(0, 8).join(', ')}.${c.proveedor ? ` Proveedor: ${c.proveedor}.` : ''}`
          : `Corte de ${c.servicio} reportado en ${c.nombreLocalidad}.${c.proveedor ? ` Proveedor: ${c.proveedor}.` : ''}`,
        location: {
          municipality: 'Bogotá',
          locality_code: c.localidad,
          locality: c.nombreLocalidad,
          neighborhood: barrios[0] || null,
          precision: barrios.length ? 'neighborhood' : 'locality'
        },
        source: {
          name: c.proveedor ? `Elsu (${c.proveedor})` : 'Elsu (fuente referencial)',
          type: 'elsu',
          url: c.enlace || 'https://elsu.app/co/bogota',
          official: false
        },
        event_started_at: c.inicio || null,
        published_at: c.inicio || consultado,
        retrieved_at: consultado,
        last_verified_at: consultado,
        expected_resolution_at: c.fin || null,
        operational_status: estadoOp,
        verification_status: VERIFICACION.PENDIENTE,
        is_test_data: false
      });
      if (persistencia) lastSeq = persistencia.saveIncident(inc);
      return inc;
    });
  }

  function sincronizarReportesCiudadanos(reportes = [], subcategorias = []) {
    citizenIncidents = reportes
      .filter((r) => r.estado !== 'oculto')
      .map((r) => {
        const sub = subcategorias.find((s) => s.id === r.subcategoriaId);
        const nombreTipo = sub?.nombre || r.categoria;
        const loc = LOCALIDADES.find((l) => l.codigo === r.localidad);
        const esPrueba = Boolean(r.prueba);
        return normalizarIncidente({
          incident_id: `rep_${r.id}`,
          source_event_id: String(r.id),
          legacy_id: String(r.id),
          category: categoriaDesdeReporteCiudadano(r, nombreTipo),
          ui_category: r.categoria,
          subcategory: nombreTipo,
          title: `${nombreTipo}${r.barrio ? ` en ${r.barrio}` : ''}`,
          description: r.descripcion || '',
          location: {
            municipality: 'Bogotá',
            locality_code: r.localidad,
            locality: loc?.nombre || null,
            neighborhood: r.barrio || null,
            latitude: r.lat,
            longitude: r.lng,
            precision: Number.isFinite(r.lat) && Number.isFinite(r.lng) ? 'exact' : 'locality'
          },
          source: {
            name: esPrueba ? 'Dato de demostración Pilas' : 'Reporte ciudadano Pilas',
            type: esPrueba ? 'demo' : 'citizen_report',
            url: null,
            official: false
          },
          event_started_at: r.creado || null,
          published_at: r.creado || null,
          retrieved_at: r.creado || new Date(reloj()).toISOString(),
          last_verified_at: (r.novedades?.at(-1)?.creado) || r.creado || new Date(reloj()).toISOString(),
          operational_status: r.estado === 'solucionado' ? ESTADO_OPERATIVO.RESUELTO : ESTADO_OPERATIVO.ACTIVO,
          verification_status: esPrueba ? VERIFICACION.PRUEBA : VERIFICACION.CIUDADANO,
          is_test_data: esPrueba,
          confirmations: { sigue: r.sigue || 0, resuelto: r.resuelto || 0 },
          has_photo: Boolean(r.tieneFoto)
        });
      });
  }

  function todosLosIncidentes() {
    sincronizarDesdeDb();
    const ahoraMs = reloj();
    const lista = [
      ...elsuIncidents.map((i) => evaluarEstadoTemporal(i, ahoraMs)),
      ...citizenIncidents.map((i) => evaluarEstadoTemporal(i, ahoraMs)),
      ...[...dynamicStore.values()].map((i) => evaluarEstadoTemporal(i, ahoraMs))
    ];
    return lista.sort((a, b) => {
      const rankOp = { active: 0, scheduled: 1, unknown: 2, stale: 3, expired: 4, resolved: 5 };
      const diffOp = (rankOp[a.operational_status] ?? 4) - (rankOp[b.operational_status] ?? 4);
      if (diffOp !== 0) return diffOp;
      const tA = Date.parse(a.published_at || a.event_started_at || a.last_detected_at || a.retrieved_at || 0) || 0;
      const tB = Date.parse(b.published_at || b.event_started_at || b.last_detected_at || b.retrieved_at || 0) || 0;
      return tB - tA;
    });
  }

  function query({
    locality = '',
    neighborhood = '',
    municipality = '',
    category = '',
    categories = null,
    ui_category = '',
    source_type = '',
    layer = '',
    status = '',
    sinceIso = '',
    untilIso = '',
    includeDemo = false,
    includeExpired = false,
    includeResolved = false,
    includePlanning = false
  } = {}) {
    const locMeta = locality ? getLocalityMeta(locality) : null;
    const locCode = locMeta ? locMeta.locality_code : (LOCALIDADES.some((l) => l.codigo === locality) ? locality : '');
    const barNorm = limpiarTexto(neighborhood).replace(/^(el|la|los|las)\s+/, '');
    const munNorm = limpiarTexto(municipality);
    const sinceMs = sinceIso ? Date.parse(sinceIso) : NaN;
    const untilMs = untilIso ? Date.parse(untilIso) : NaN;
    const catSet = Array.isArray(categories) && categories.length ? new Set(categories) : null;

    return todosLosIncidentes().filter((inc) => {
      if (inc.is_test_data && !includeDemo) return false;
      const stage = inc.project_stage || clasificarEtapaProyecto(inc.subcategory || '', inc.description || '');
      if (!includePlanning && stage === 'study_or_design') return false;
      if (!includeExpired && (inc.operational_status === ESTADO_OPERATIVO.CADUCADO || inc.operational_status === ESTADO_OPERATIVO.DESACTUALIZADO)) return false;
      if (!includeResolved && inc.operational_status === ESTADO_OPERATIVO.RESUELTO) return false;
      if (status && inc.operational_status !== status) return false;
      if (layer && inc.layer !== layer) return false;
      if (munNorm && limpiarTexto(inc.location.municipality) !== munNorm) return false;
      if (locCode && inc.location.locality_code !== locCode) return false;
      if (barNorm) {
        const bInc = limpiarTexto(inc.location.neighborhood || '').replace(/^(el|la|los|las)\s+/, '');
        const matchTexto = limpiarTexto(`${inc.title} ${inc.description} ${inc.location.address || ''}`).includes(barNorm);
        if (!(bInc && (bInc.includes(barNorm) || barNorm.includes(bInc))) && !matchTexto) return false;
      }
      const pCat = inc.panel_category || mapearCategoriaPanel(inc.category, inc.ui_category);
      if (category && inc.category !== category && inc.ui_category !== category && pCat !== category && bucketTematico(inc.category) !== category) return false;
      if (catSet && !catSet.has(inc.category)) return false;
      if (ui_category && inc.ui_category !== ui_category && pCat !== ui_category) return false;
      if (Number.isFinite(sinceMs)) {
        const refMs = Date.parse(inc.first_detected_at || inc.published_at || inc.event_started_at || inc.retrieved_at || '');
        if (!Number.isFinite(refMs) || refMs < sinceMs) return false;
      }
      if (Number.isFinite(untilMs)) {
        const refMs = Date.parse(inc.first_detected_at || inc.published_at || inc.event_started_at || inc.retrieved_at || '');
        if (!Number.isFinite(refMs) || refMs > untilMs) return false;
      }
      if (source_type) {
        if (source_type === 'cortes') {
          const esCorte = ['elsu', 'official_api', 'official_bulletin'].includes(inc.source.type)
            || ['water_outage', 'power_outage'].includes(inc.category);
          if (!esCorte) return false;
        } else if (source_type === 'reportes') {
          if (!['citizen_report', 'demo'].includes(inc.source.type)) return false;
        } else if (inc.source.type !== source_type) {
          return false;
        }
      }
      return true;
    });
  }

  function getById(incidentId, { includeDemo = false } = {}) {
    if (!incidentId) return null;
    const found = todosLosIncidentes().find((i) => i.incident_id === String(incidentId) || `reporte-${i.legacy_id}` === String(incidentId) || `corte-${i.legacy_id}` === String(incidentId));
    if (!found) return null;
    if (found.is_test_data && !includeDemo) return null;
    return found;
  }

  function countsByLocality({ ui_category = '', source_type = '', layer = '', includeDemo = false } = {}) {
    const items = query({ ui_category, source_type, layer, includeDemo, includeExpired: false, includeResolved: false });
    const mapa = {};
    for (const l of LOCALIDADES) mapa[l.codigo] = { total: 0, agua: 0, luz: 0, danos: 0, official: 0, news: 0, citizen: 0, demo: 0 };
    for (const inc of items) {
      const c = inc.location.locality_code;
      if (!c || !mapa[c]) continue;
      mapa[c].total += 1;
      if (inc.ui_category in mapa[c]) mapa[c][inc.ui_category] += 1;
      if (inc.is_test_data) mapa[c].demo += 1;
      else if (inc.source.official) mapa[c].official += 1;
      else if (inc.source.type === 'news') mapa[c].news += 1;
      else mapa[c].citizen += 1;
    }
    return mapa;
  }

  // Matriz de cobertura urbana 20 localidades × 6 dominios (Sección 43)
  function coverageMatrix({ includeDemo = false } = {}) {
    const items = query({ includeDemo, includeExpired: false, includeResolved: false });
    const buckets = ['agua', 'luz', 'movilidad', 'infraestructura', 'emergencias', 'ambiente'];
    const byLocality = new Map(LOCALIDADES.map((l) => [l.codigo, {
      code: l.codigo,
      locality: l.nombre,
      total: 0,
      active: 0,
      scheduled: 0,
      persistent_damage: 0,
      buckets: Object.fromEntries(buckets.map((b) => [b, 0])),
      last_detected_at: null
    }]));

    let withoutLocality = 0;
    const byCategory = {};
    for (const inc of items) {
      byCategory[inc.category] = (byCategory[inc.category] || 0) + 1;
      const row = byLocality.get(inc.location.locality_code);
      if (!row) {
        withoutLocality += 1;
        continue;
      }
      row.total += 1;
      if (inc.operational_status === ESTADO_OPERATIVO.ACTIVO) row.active += 1;
      if (inc.operational_status === ESTADO_OPERATIVO.PROGRAMADO) row.scheduled += 1;
      if (inc.layer === 'persistent_damage') row.persistent_damage += 1;
      const b = bucketTematico(inc.category);
      if (b in row.buckets) row.buckets[b] += 1;
      const ts = inc.last_detected_at || inc.published_at || inc.retrieved_at;
      if (ts && (!row.last_detected_at || ts > row.last_detected_at)) row.last_detected_at = ts;
    }

    const rows = [...byLocality.values()];
    const lowCoverage = rows.filter((r) => r.total <= 1).map((r) => ({ code: r.code, locality: r.locality, total: r.total }));
    const coveredCount = rows.filter((r) => r.total > 0).length;

    return {
      total_visible: items.length,
      localities_covered: coveredCount,
      localities_total: LOCALIDADES.length,
      without_locality: withoutLocality,
      categories_represented: Object.keys(byCategory).length,
      by_category: byCategory,
      low_coverage_localities: lowCoverage,
      matrix: rows
    };
  }

  function resumenDiagnostico() {
    const todos = todosLosIncidentes();
    const sinGeoloc = todos.filter((i) => !i.is_test_data && !i.location?.locality_code).length;
    return {
      totalAlmacenados: todos.length,
      activos: todos.filter((i) => !i.is_test_data && i.operational_status === ESTADO_OPERATIVO.ACTIVO).length,
      programados: todos.filter((i) => !i.is_test_data && i.operational_status === ESTADO_OPERATIVO.PROGRAMADO).length,
      danosPersistentes: todos.filter((i) => !i.is_test_data && i.layer === 'persistent_damage' && i.operational_status !== ESTADO_OPERATIVO.RESUELTO).length,
      resueltos: todos.filter((i) => !i.is_test_data && i.operational_status === ESTADO_OPERATIVO.RESUELTO).length,
      caducados: todos.filter((i) => !i.is_test_data && (i.operational_status === ESTADO_OPERATIVO.CADUCADO || i.operational_status === ESTADO_OPERATIVO.DESACTUALIZADO)).length,
      pendientesVerificacion: todos.filter((i) => !i.is_test_data && [VERIFICACION.PENDIENTE, VERIFICACION.MEDIO, VERIFICACION.CIUDADANO].includes(i.verification_status)).length,
      confirmadosOficiales: todos.filter((i) => !i.is_test_data && i.verification_status === VERIFICACION.OFICIAL).length,
      contradictorios: todos.filter((i) => i.verification_status === VERIFICACION.CONTRADICTORIO).length,
      sinGeolocalizacion: sinGeoloc,
      datosDePrueba: todos.filter((i) => i.is_test_data).length,
      dinamicosPuie: dynamicStore.size,
      persistenteSqlite: Boolean(persistencia?.persistent)
    };
  }

  function limpiarDinamicos() {
    dynamicStore.clear();
  }

  function vistaPublica(inc) {
    if (!inc) return null;
    const { embedding, ...limpio } = inc;
    const projectStage = inc.project_stage || clasificarEtapaProyecto(inc.subcategory || '', inc.description || '');
    const panelCategory = inc.panel_category || mapearCategoriaPanel(inc.category, inc.ui_category);
    const { summary_brief, admin_details } = formatearResumenCiudadano({ ...limpio, project_stage: projectStage });
    return {
      ...limpio,
      panel_category: panelCategory,
      project_stage: projectStage,
      summary_brief,
      admin_details,
      bucket: bucketTematico(inc.category),
      hora_bogota: {
        inicio: formatearHoraBogota(inc.event_started_at),
        publicado: formatearHoraBogota(inc.published_at),
        detectado: formatearHoraBogota(inc.first_detected_at),
        consultado: formatearHoraBogota(inc.last_detected_at || inc.retrieved_at),
        verificado: formatearHoraBogota(inc.last_verified_at),
        resolucion_estimada: formatearHoraBogota(inc.expected_resolution_at)
      }
    };
  }

  return {
    upsertDynamic,
    marcarAusentesComoResueltos,
    sincronizarCortesElsu,
    sincronizarReportesCiudadanos,
    sincronizarDesdeDb,
    query,
    getById,
    countsByLocality,
    coverageMatrix,
    resumenDiagnostico,
    limpiarDinamicos,
    vistaPublica,
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    get persistencia() { return persistencia; },
    VERIFICACION,
    ESTADO_OPERATIVO,
    POLITICAS_TEMPORALES,
    mapearCategoriaUi,
    bucketTematico,
    formatearHoraBogota
  };
}

module.exports = {
  crearUrbanIncidentStore,
  VERIFICACION,
  ESTADO_OPERATIVO,
  POLITICAS_TEMPORALES,
  CADUCIDAD_HORAS,
  mapearCategoriaUi,
  mapearCategoriaPanel,
  clasificarEtapaProyecto,
  clasificarIntervencionServicios,
  formatearResumenCiudadano,
  limpiarHtmlTexto,
  bucketTematico,
  formatearHoraBogota,
  grupoSindicacion
};
