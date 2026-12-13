// Catálogo de herramientas ejecutables de SERAPH para Pilas Bogotá (Function Calling).
// Todas las herramientas validan argumentos, consultan la fuente canónica (Urban Incident Store)
// y devuelven resultados estructurados, verificables y trazables.

const { LOCALIDADES } = require('./localidades');
const { limitesBarrio, metros } = require('./ubicacion');
const { canalDe } = require('./canales');
const { resolveGeographicEntity, getLocalityMeta } = require('./geo');
const { crearUrbanIncidentStore, formatearHoraBogota } = require('./incidentes');
const {
  resolvePoi,
  parseRoadSegmentQuery,
  evaluarInterseccionIncidente,
  clasificarVerificacionVial,
  evaluarRecorridoHaciaDestino
} = require('./vias-poi');

const ciudad = { localidad: '', barrio: '', nombre: 'Bogotá' };

// Compatibilidad con código/pruebas que importan buscarZonas directamente.
function buscarZonas(texto, opciones = {}) {
  const res = resolveGeographicEntity(texto, opciones);
  if (res.status === 'resolved') {
    return {
      zonas: res.entities.map((e) => ({
        localidad: e.locality_code || '',
        barrio: e.neighborhood || '',
        nombre: e.display_name || 'Bogotá'
      }))
    };
  }
  if (res.status === 'needs_confirmation') {
    return { zonas: [], error: res.clarification_question, candidates: res.candidates };
  }
  return { zonas: [], metropolitan: res.status === 'metropolitan_municipality' ? res : null };
}

function accionMapaDesdeEntidad(locCode = '', barrio = '', categoria = '', fuente = '') {
  const limpioCat = ['', 'agua', 'luz', 'danos'].includes(categoria) ? categoria : '';
  const limpioFuente = ['', 'cortes', 'reportes', 'noticias', 'oficial'].includes(fuente) ? fuente : '';
  return {
    localidad: locCode || '',
    barrio: barrio || '',
    categoria: limpioCat,
    fuente: limpioFuente,
    limites: barrio && locCode ? limitesBarrio(barrio, locCode) : null
  };
}

// Declaraciones oficiales para Gemini Function Calling (JSON Schema / OpenAPI subset).
const FUNCTION_DECLARATIONS = [
  {
    name: 'resolve_geographic_entity',
    description: 'Resuelve un nombre de localidad, barrio o municipio vecino (como Soacha) a partir de texto o dictado con posibles errores fonéticos.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Texto o topónimo a resolver (ej. "Engativá", "en gatillo", "Castilla", "Soacha").' }
      },
      required: ['query']
    }
  },
  {
    name: 'get_current_map_state',
    description: 'Devuelve el estado actual del mapa y de la interfaz de Pilas Bogotá (localidad activa, barrio, marcador seleccionado, filtros, zoom, incidentes visibles y modo demo).',
    parameters: { type: 'OBJECT', properties: {} }
  },
  {
    name: 'get_selected_marker',
    description: 'Consulta el detalle del marcador o incidente seleccionado actualmente en el mapa (útil para preguntas como "¿qué significa ese punto morado?").',
    parameters: {
      type: 'OBJECT',
      properties: {
        color_hint: { type: 'STRING', description: 'Color mencionado por el usuario si hay varios visibles: azul (agua), amarillo (luz), morado (daños), rojo (agrupación).' }
      }
    }
  },
  {
    name: 'get_locality_incidents',
    description: 'Consulta en la fuente canónica los incidentes urbanos vigentes o programados en una localidad de Bogotá (o en toda Bogotá).',
    parameters: {
      type: 'OBJECT',
      properties: {
        locality: { type: 'STRING', description: 'Nombre o código de la localidad de Bogotá (ej. "Suba", "11", "Kennedy", o "" para toda Bogotá).' },
        category: { type: 'STRING', description: 'Filtro opcional de categoría: "agua", "luz", "danos", o categoría específica.' },
        source_type: { type: 'STRING', description: 'Filtro opcional de fuente: "cortes", "reportes", "official_api", "official_bulletin", "news".' },
        include_resolved: { type: 'BOOLEAN', description: 'Si true, incluye también incidentes resueltos.' }
      }
    }
  },
  {
    name: 'get_neighborhood_incidents',
    description: 'Consulta incidentes en un barrio o sector específico de Bogotá.',
    parameters: {
      type: 'OBJECT',
      properties: {
        neighborhood: { type: 'STRING', description: 'Nombre del barrio (ej. "Castilla", "Cedritos", "Timiza").' },
        locality: { type: 'STRING', description: 'Localidad opcional para desambiguar.' },
        category: { type: 'STRING', description: 'Categoría opcional: agua, luz o danos.' }
      },
      required: ['neighborhood']
    }
  },
  {
    name: 'get_incident_details',
    description: 'Obtiene todos los detalles temporales, de ubicación, fuentes y verificación de un incidente específico por su ID.',
    parameters: {
      type: 'OBJECT',
      properties: {
        incident_id: { type: 'STRING', description: 'ID del incidente (ej. "inc_...", "rep_1", "elsu_..."). Si se omite, usa el último incidente comentado o seleccionado.' }
      }
    }
  },
  {
    name: 'search_recent_urban_news',
    description: 'Realiza una búsqueda en vivo en medios y boletines recientes de Bogotá (o Soacha) cuando no hay datos suficientes o recientes en el almacén local.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Consulta específica opcional (ej. "daño tubería Castilla Kennedy").' },
        locality: { type: 'STRING', description: 'Localidad de Bogotá (ej. "Engativá", "Suba").' },
        category: { type: 'STRING', description: 'Categoría opcional: "agua", "luz", "danos".' },
        municipality: { type: 'STRING', description: 'Municipio si no es Bogotá (ej. "Soacha").' }
      }
    }
  },
  {
    name: 'refresh_urban_sources',
    description: 'Fuerza la actualización de las fuentes urbanas (Elsu, SAB IDIGER, Portal Bogotá y medios RSS).',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING', description: '"official" para fuentes oficiales o "all" para todas.' }
      }
    }
  },
  {
    name: 'get_source_health',
    description: 'Consulta el estado de salud, conexión y última hora de actualización de cada fuente de datos.',
    parameters: { type: 'OBJECT', properties: {} }
  },
  {
    name: 'compare_localities',
    description: 'Compara el número y tipo de incidentes activos/programados entre dos localidades de Bogotá.',
    parameters: {
      type: 'OBJECT',
      properties: {
        locality_a: { type: 'STRING', description: 'Primera localidad.' },
        locality_b: { type: 'STRING', description: 'Segunda localidad.' },
        category: { type: 'STRING', description: 'Categoría opcional: agua, luz, danos.' }
      },
      required: ['locality_a', 'locality_b']
    }
  },
  {
    name: 'set_map_view',
    description: 'Propone enfocar el mapa de Pilas Bogotá en una localidad o barrio y aplicar filtros opcionales.',
    parameters: {
      type: 'OBJECT',
      properties: {
        locality: { type: 'STRING', description: 'Nombre o código de localidad (o "" para toda Bogotá).' },
        neighborhood: { type: 'STRING', description: 'Nombre del barrio opcional.' },
        category: { type: 'STRING', description: 'Categoría opcional: "", "agua", "luz", "danos".' },
        source_type: { type: 'STRING', description: 'Filtro de fuente opcional: "", "cortes", "reportes".' }
      }
    }
  },
  {
    name: 'highlight_incident',
    description: 'Propone resaltar y abrir en el mapa el marcador correspondiente a un incidente específico.',
    parameters: {
      type: 'OBJECT',
      properties: {
        incident_id: { type: 'STRING', description: 'ID del incidente a resaltar.' }
      },
      required: ['incident_id']
    }
  },
  {
    name: 'set_map_filters',
    description: 'Aplica filtros de categoría o fuente en el mapa conservando la localidad actual.',
    parameters: {
      type: 'OBJECT',
      properties: {
        category: { type: 'STRING', description: '"agua", "luz", "danos" o "".' },
        source_type: { type: 'STRING', description: '"cortes", "reportes" o "".' }
      }
    }
  },
  {
    name: 'clear_map_filters',
    description: 'Limpia los filtros activos y restablece la vista general de toda Bogotá.',
    parameters: { type: 'OBJECT', properties: {} }
  },
  {
    name: 'prepare_citizen_report',
    description: 'Prepara un borrador de reporte ciudadano para que la persona lo revise, marque el punto en el mapa y decida si lo publica. Nunca publica automáticamente.',
    parameters: {
      type: 'OBJECT',
      properties: {
        description: { type: 'STRING', description: 'Descripción del problema sin datos personales.' },
        category: { type: 'STRING', description: 'Categoría sugerida: "agua", "luz" o "danos".' }
      },
      required: ['description']
    }
  },
  {
    name: 'prepare_alert_subscription',
    description: 'Prepara una suscripción de alertas por correo para una localidad, barrio y categoría. Exige revisión y confirmación del usuario.',
    parameters: {
      type: 'OBJECT',
      properties: {
        locality: { type: 'STRING', description: 'Localidad de Bogotá.' },
        neighborhood: { type: 'STRING', description: 'Barrio opcional.' },
        category: { type: 'STRING', description: 'Categoría opcional: "", "agua", "luz", "danos".' }
      },
      required: ['locality']
    }
  },
  {
    name: 'get_official_channels',
    description: 'Devuelve los teléfonos y enlaces oficiales de atención ciudadana en Bogotá (Acualínea 116, Enel 115, Alumbrado #376, Línea 195, Línea 123).',
    parameters: {
      type: 'OBJECT',
      properties: {
        category: { type: 'STRING', description: 'Categoría: "agua", "luz", "danos" o "".' },
        problem_type: { type: 'STRING', description: 'Tipo específico: "hueco", "alumbrado", "árbol", etc.' }
      }
    }
  },
  {
    name: 'get_recent_timeline',
    description: 'Consulta incidentes urbanos detectados en una ventana temporal específica: últimas N horas, hoy, durante la madrugada o desde la última visita del usuario.',
    parameters: {
      type: 'OBJECT',
      properties: {
        hours: { type: 'NUMBER', description: 'Cantidad de horas hacia atrás (ej. 2 para últimas dos horas, 24 para último día).' },
        period: { type: 'STRING', description: 'Periodo semántico opcional: "madrugada" (00:00-06:00 Bogotá), "hoy", "desde_ultima_visita".' },
        since_iso: { type: 'STRING', description: 'Fecha/hora ISO opcional desde la cual consultar.' },
        locality: { type: 'STRING', description: 'Localidad opcional de Bogotá.' },
        category: { type: 'STRING', description: 'Categoría opcional (ej. "pothole", "fire", "traffic_accident", "road_damage", "agua", "luz", "danos").' }
      }
    }
  },
  {
    name: 'get_category_incidents',
    description: 'Consulta incidentes acumulados filtrados por tipo urbano específico (huecos, daños viales, accidentes, incendios, semáforos, cierres, obras, inundaciones, fugas, árboles caídos, cortes de agua o luz) en Bogotá o en una localidad.',
    parameters: {
      type: 'OBJECT',
      properties: {
        category: { type: 'STRING', description: 'Tipo específico: "pothole"/"huecos", "road_damage"/"daños viales", "roadworks"/"obras", "traffic_accident"/"accidentes", "fire"/"incendios", "traffic_light"/"semáforos", "road_closure"/"cierres", "flood"/"inundaciones", "fallen_tree"/"árboles", "water_leak"/"fugas", "power_outage", "water_outage", "emergency".' },
        locality: { type: 'STRING', description: 'Localidad opcional de Bogotá.' },
        include_stale: { type: 'BOOLEAN', description: 'Si true incluye también registros desactualizados.' }
      },
      required: ['category']
    }
  },
  {
    name: 'get_coverage_summary',
    description: 'Devuelve ranking de localidades con más afectaciones, cobertura por categoría, localidades con baja cobertura, salud de fuentes y estado del recolector autónomo PAUDC. Útil para diferenciar ausencia de incidentes, baja cobertura y fallo de fuente.',
    parameters: {
      type: 'OBJECT',
      properties: {
        locality: { type: 'STRING', description: 'Localidad opcional para evaluar su cobertura puntual.' }
      }
    }
  },
  {
    name: 'check_road_segment',
    description: 'Consulta cierres, obras, accidentes o afectaciones sobre un tramo específico de una vía de Bogotá (ej. "avenida NQS entre avenida Primero de Mayo y calle 8 Sur", "avenida Suba entre carrera 84A y 84C"). Distingue intersección directa vs afectaciones cercanas vs otros sectores de la misma vía y devuelve estado de verificación vial estricto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Descripción completa del tramo vial (vía principal e intersecciones si existen).' },
        search_if_empty: { type: 'BOOLEAN', description: 'Si true (defecto), ejecuta búsqueda complementaria en medios/boletines oficiales cuando no hay coincidencias locales.' }
      },
      required: ['query']
    }
  },
  {
    name: 'resolve_poi',
    description: 'Resuelve un Punto de Interés institucional o urbano de Bogotá (universidad, hospital, estación, parque, centro comercial, aeropuerto), devolviendo su ubicación real, vías de acceso cercanas e incidentes en su entorno sin inventar el origen del usuario.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Nombre del punto de interés (ej. "Universidad de los Andes", "Aeropuerto El Dorado", "Hospital San Ignacio").' }
      },
      required: ['query']
    }
  },
  {
    name: 'check_corridor_to_destination',
    description: 'Evalúa consultas de recorrido hacia un destino usando la vía contextual o una avenida mencionada (ej. "Voy a la Universidad Nacional por esta misma vía. ¿Qué me encontraré más adelante?"). Jamás inventa el origen del usuario y aclara si falta origen o sentido.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Frase de desplazamiento del usuario (destino y vía si aplica).' },
        origin: { type: 'STRING', description: 'Origen explícito si el usuario lo indicó (nunca inventar).' },
        direction: { type: 'STRING', description: 'Sentido de circulación si se indicó (ej. norte-sur, sur-norte).' }
      },
      required: ['query']
    }
  }
];

function crearEjecutorHerramientas({
  store,
  puie = null,
  diagnostico = null,
  borrador = null,
  obtenerCortes = null,
  obtenerReportes = null,
  reloj = Date.now
} = {}) {
  const almacenIncidentes = store || crearUrbanIncidentStore({ reloj, diagnostico });
  const saludLocal = {
    elsuError: false,
    elsuDesactualizado: false,
    elsuFuentesCaidas: false,
    reportesError: false
  };

  async function sincronizarBasicos(tipos = []) {
    saludLocal.elsuError = false;
    saludLocal.elsuDesactualizado = false;
    saludLocal.elsuFuentesCaidas = false;
    saludLocal.reportesError = false;
    // Si existen servicios heredados (pruebas unitarias o sin planificador activo), sincronizarlos en el store canónico.
    if (obtenerCortes && !store) {
      try {
        const datos = await Promise.race([
          obtenerCortes(),
          new Promise((r) => setTimeout(() => r(null), 3200))
        ]);
        const valido = datos && ['ok', 'vacio', 'desactualizado'].includes(datos.estado) && Array.isArray(datos.cortes);
        if (!valido) {
          saludLocal.elsuError = true;
        } else {
          almacenIncidentes.sincronizarCortesElsu(datos);
          if (datos.estado === 'desactualizado') saludLocal.elsuDesactualizado = true;
          if (datos.fuentesCaidas) saludLocal.elsuFuentesCaidas = true;
        }
      } catch {
        saludLocal.elsuError = true;
      }
    }
    if (obtenerReportes) {
      try {
        const lista = await Promise.race([
          obtenerReportes(),
          new Promise((r) => setTimeout(() => r(null), 2500))
        ]);
        if (Array.isArray(lista)) almacenIncidentes.sincronizarReportesCiudadanos(lista, tipos);
        else saludLocal.reportesError = true;
      } catch {
        saludLocal.reportesError = true;
      }
    }
  }

  function resolverLocalidadArg(valor, sesion) {
    if (valor === '' || /^toda bogot/i.test(String(valor || ''))) {
      return { ok: true, entity: { locality_code: '', locality: 'Bogotá', neighborhood: null, display_name: 'Bogotá' } };
    }
    if (!valor && sesion?.active_locality) {
      return {
        ok: true,
        entity: {
          locality_code: sesion.active_locality,
          locality: sesion.active_locality_name || LOCALIDADES.find((l) => l.codigo === sesion.active_locality)?.nombre || '',
          neighborhood: sesion.active_neighborhood || null,
          display_name: sesion.active_locality_name || 'Bogotá'
        }
      };
    }
    const directa = getLocalityMeta(valor);
    if (directa) return { ok: true, entity: directa };
    const geo = resolveGeographicEntity(String(valor || ''), { activeLocality: sesion?.active_locality || '' });
    if (geo.status === 'resolved' && geo.primary) return { ok: true, entity: geo.primary };
    return { ok: false, geo };
  }

  async function ejecutar(nombre, args = {}, contextoTurno = {}) {
    const { sesion, tipos = [], efectos, memoria } = contextoTurno;
    const includeDemo = Boolean(sesion?.ui_state?.demo_mode || sesion?.active_filters?.include_demo);

    switch (nombre) {
      case 'resolve_geographic_entity': {
        const q = String(args.query || '').trim();
        if (!q) throw new Error('Falta el parámetro query.');
        const res = resolveGeographicEntity(q, { activeLocality: sesion?.active_locality || '' });
        if (res.status === 'needs_confirmation') {
          sesion.pending_disambiguation = {
            reason: res.reason,
            candidates: res.candidates,
            original_text: q
          };
        }
        return res;
      }

      case 'get_current_map_state': {
        const counts = almacenIncidentes.countsByLocality({
          ui_category: sesion.ui_state.active_filters.category || '',
          source_type: sesion.ui_state.active_filters.source || '',
          includeDemo
        });
        const visibles = almacenIncidentes.query({
          locality: sesion.ui_state.selected_locality || sesion.active_locality || '',
          neighborhood: sesion.ui_state.selected_neighborhood || sesion.active_neighborhood || '',
          ui_category: sesion.ui_state.active_filters.category || '',
          source_type: sesion.ui_state.active_filters.source || '',
          includeDemo
        });
        return {
          ui_state: sesion.ui_state,
          active_locality: sesion.active_locality,
          active_locality_name: sesion.active_locality_name,
          active_neighborhood: sesion.active_neighborhood,
          selected_incident_id: sesion.selected_incident_id,
          demo_mode: includeDemo,
          visible_incidents_count: visibles.length,
          visible_incidents: visibles.slice(0, 12).map(almacenIncidentes.vistaPublica),
          counts_by_locality: counts
        };
      }

      case 'get_selected_marker': {
        const colorMap = { azul: 'agua', amarillo: 'luz', ambar: 'luz', morado: 'danos', purpura: 'danos', violeta: 'danos' };
        const colorHint = String(args.color_hint || '').toLowerCase();
        const catPorColor = Object.entries(colorMap).find(([k]) => colorHint.includes(k))?.[1] || '';

        if (sesion.selected_incident_id) {
          const inc = almacenIncidentes.getById(sesion.selected_incident_id, { includeDemo });
          if (inc) {
            efectos.incidents.push(almacenIncidentes.vistaPublica(inc));
            return { found: true, incident: almacenIncidentes.vistaPublica(inc), color_legend: { azul: 'Agua', amarillo: 'Luz', morado: 'Daños urbanos', rojo: 'Localidad con novedades activas' } };
          }
        }
        const candidatos = almacenIncidentes.query({
          locality: sesion.active_locality || sesion.ui_state.selected_locality || '',
          ui_category: catPorColor,
          includeDemo
        });
        if (candidatos.length === 1) {
          const unico = candidatos[0];
          sesion.selected_incident_id = unico.incident_id;
          sesion.last_discussed_incident_ids = [unico.incident_id];
          efectos.incidents.push(almacenIncidentes.vistaPublica(unico));
          return { found: true, inferred_from_color_and_locality: true, incident: almacenIncidentes.vistaPublica(unico) };
        }
        return {
          found: false,
          color_meaning: catPorColor ? `El color ${colorHint} corresponde a la categoría ${catPorColor}.` : 'Azul = agua, amarillo = luz, morado = daños urbanos, rojo = localidades con novedades activas.',
          candidates: candidatos.slice(0, 5).map(almacenIncidentes.vistaPublica),
          message: candidatos.length > 1
            ? `Hay ${candidatos.length} marcadores visibles de ese tipo${sesion.active_locality_name ? ` en ${sesion.active_locality_name}` : ''}. Pide al usuario seleccionar uno o indicar el barrio.`
            : 'No hay ningún marcador seleccionado ni registros activos de ese color en la vista actual.'
        };
      }

      case 'get_locality_incidents': {
        const resLoc = resolverLocalidadArg(args.locality, sesion);
        if (!resLoc.ok) {
          return { ok: false, resolution: resLoc.geo };
        }
        const ent = resLoc.entity;
        efectos.replaces_previous_highlights = true;
        if (ent.locality_code) {
          memoria?.fijarUbicacion(sesion, {
            locality_code: ent.locality_code,
            locality: ent.locality,
            neighborhood: ent.neighborhood || null,
            municipality: 'Bogotá',
            clearRoad: true
          });
        } else {
          memoria?.invalidarSeleccionPorCambioGeografico(sesion, { nuevaLocalidad: '', limpiarVia: true });
        }
        const cat = String(args.category || '').toLowerCase();
        const src = String(args.source_type || '').toLowerCase();
        const lista = almacenIncidentes.query({
          locality: ent.locality_code || '',
          category: cat,
          source_type: src,
          includeDemo,
          includeResolved: Boolean(args.include_resolved)
        });
        const publicos = lista.slice(0, 15).map(almacenIncidentes.vistaPublica);
        sesion.last_discussed_incident_ids = publicos.map((i) => i.incident_id);
        sesion.highlighted_incident_ids = publicos.slice(0, 6).map((i) => i.incident_id);
        if (publicos.length === 1) sesion.selected_incident_id = publicos[0].incident_id;
        sesion.last_intent = 'query_incidents';
        efectos.incidents = [...publicos];
        if (ent.locality_code) {
          efectos.mapa = accionMapaDesdeEntidad(ent.locality_code, '', ['agua', 'luz', 'danos'].includes(cat) ? cat : '', ['cortes', 'reportes'].includes(src) ? src : '');
        }
        const fuentes = diagnostico ? diagnostico.estadoFuentes() : [];
        const desconectadas = fuentes.filter((f) => !f.conectada).map((f) => f.nombre);
        const advertenciasSalud = [];
        if (saludLocal.elsuError) {
          desconectadas.push('Elsu');
          advertenciasSalud.push('Elsu no respondió a tiempo. No pude verificar los cortes.');
        }
        if (saludLocal.elsuDesactualizado) {
          advertenciasSalud.push('Los datos de Elsu están desactualizados.');
        }
        if (saludLocal.elsuFuentesCaidas) {
          advertenciasSalud.push('Alguna fuente de Elsu no respondió; la información puede estar incompleta.');
        }
        if (saludLocal.reportesError) {
          desconectadas.push('Reportes ciudadanos');
          advertenciasSalud.push('No pude consultar los reportes ciudadanos.');
        }
        return {
          ok: true,
          locality_code: ent.locality_code || '',
          locality: ent.locality || 'Bogotá',
          demo_mode: includeDemo,
          total: lista.length,
          incidents: publicos,
          disconnected_sources: [...new Set(desconectadas)],
          health_warnings: advertenciasSalud,
          sources_summary: fuentes.map((f) => ({ id: f.id, nombre: f.nombre, conectada: f.conectada, ultimaActualizacion: formatearHoraBogota(f.ultimaActualizacion) })),
          note: lista.length === 0
            ? 'No se encontraron registros vigentes en el almacén canónico para estos filtros. La ausencia de registros no descarta afectaciones; puedes usar search_recent_urban_news si conviene contrastar medios recientes.'
            : `${lista.length} incidente(s) encontrados en la fuente canónica.`
        };
      }

      case 'get_neighborhood_incidents': {
        const bar = String(args.neighborhood || '').trim();
        if (!bar) throw new Error('Falta el nombre del barrio.');
        const geo = resolveGeographicEntity(`${bar} ${args.locality || ''}`.trim(), { activeLocality: sesion.active_locality || '' });
        if (geo.status === 'needs_confirmation') {
          sesion.pending_disambiguation = { reason: geo.reason, candidates: geo.candidates, original_text: bar };
          return { ok: false, resolution: geo };
        }
        const locCode = geo.primary?.locality_code || sesion.active_locality || '';
        efectos.replaces_previous_highlights = true;
        const locName = geo.primary?.locality || sesion.active_locality_name || '';
        const barName = geo.primary?.neighborhood || bar;
        if (locCode) {
          memoria?.fijarUbicacion(sesion, { locality_code: locCode, locality: locName, neighborhood: barName, municipality: 'Bogotá' });
        }
        const cat = String(args.category || '').toLowerCase();
        const lista = almacenIncidentes.query({
          locality: locCode,
          neighborhood: barName,
          category: cat,
          includeDemo
        });
        const publicos = lista.slice(0, 12).map(almacenIncidentes.vistaPublica);
        sesion.last_discussed_incident_ids = publicos.map((i) => i.incident_id);
        efectos.incidents.push(...publicos);
        if (locCode) efectos.mapa = accionMapaDesdeEntidad(locCode, barName, ['agua', 'luz', 'danos'].includes(cat) ? cat : '', '');
        return {
          ok: true,
          locality_code: locCode,
          locality: locName,
          neighborhood: barName,
          total: lista.length,
          incidents: publicos
        };
      }

      case 'get_incident_details': {
        const id = String(args.incident_id || sesion.selected_incident_id || sesion.last_discussed_incident_ids?.[0] || '').trim();
        if (!id) {
          return { found: false, message: 'No hay un incidente específico identificado todavía. Pregunta al usuario a cuál se refiere.' };
        }
        const inc = almacenIncidentes.getById(id, { includeDemo });
        if (!inc) return { found: false, message: `No encontré el incidente ${id} en el entorno actual.` };
        const pub = almacenIncidentes.vistaPublica(inc);
        sesion.selected_incident_id = inc.incident_id;
        efectos.incidents.push(pub);
        return { found: true, incident: pub };
      }

      case 'search_recent_urban_news': {
        if (!puie) {
          return { ok: false, message: 'El motor de búsqueda urbana PUIE no está inicializado en este entorno.' };
        }
        const locStr = args.locality || sesion.active_locality_name || '';
        const munStr = args.municipality || (sesion.active_municipality && sesion.active_municipality !== 'Bogotá' ? sesion.active_municipality : 'Bogotá');
        const res = await puie.buscarRecientes({
          query: String(args.query || '').trim(),
          locality: locStr === 'Bogotá' ? '' : locStr,
          category: String(args.category || '').toLowerCase(),
          municipality: munStr
        });
        sesion.last_search_query = res.query;
        const locSolicitada = locStr && locStr !== 'Bogotá' ? getLocalityMeta(locStr)?.locality_code : '';
        const pertinentes = (res.incidents_found || []).filter((i) => {
          if (i.operational_status === 'expired' || i.operational_status === 'resolved') return false;
          if (locSolicitada) return i.location?.locality_code === locSolicitada;
          if (munStr && munStr !== 'Bogotá') return String(i.location?.municipality || '').toLowerCase() === munStr.toLowerCase();
          return true;
        });
        if (pertinentes.length) {
          efectos.incidents.push(...pertinentes.slice(0, 6));
          sesion.last_discussed_incident_ids = pertinentes.map((i) => i.incident_id);
        }
        return {
          ok: true,
          ...res,
          incidents_found: pertinentes,
          summary: pertinentes.length
            ? `Se encontraron ${pertinentes.length} novedad(es) recientes en ${res.sources_checked.join(', ')}.`
            : 'No se encontraron emergencias recientes verificables para esa zona en las fuentes consultadas.'
        };
      }

      case 'refresh_urban_sources': {
        if (!puie) return { ok: false, message: 'Planificador PUIE no disponible.' };
        const scope = String(args.scope || 'all');
        const r = scope === 'official' ? await puie.refrescarOficiales() : await puie.refrescarTodo();
        return { ok: true, scope, result: r, refreshed_at_bogota: formatearHoraBogota(new Date(reloj()).toISOString()) };
      }

      case 'get_source_health': {
        const fuentes = diagnostico ? diagnostico.estadoFuentes() : [];
        return {
          ok: true,
          hora_bogota: formatearHoraBogota(new Date(reloj()).toISOString()),
          connected: fuentes.filter((f) => f.conectada).length,
          disconnected: fuentes.filter((f) => !f.conectada).length,
          sources: fuentes.map((f) => ({
            ...f,
            ultimaActualizacionBogota: formatearHoraBogota(f.ultimaActualizacion)
          })),
          store_summary: almacenIncidentes.resumenDiagnostico()
        };
      }

      case 'compare_localities': {
        const a = resolverLocalidadArg(args.locality_a, sesion);
        const b = resolverLocalidadArg(args.locality_b, sesion);
        if (!a.ok || !b.ok || !a.entity.locality_code || !b.entity.locality_code) {
          return { ok: false, message: 'Necesito dos localidades válidas de Bogotá para comparar.' };
        }
        const cat = String(args.category || '').toLowerCase();
        const incA = almacenIncidentes.query({ locality: a.entity.locality_code, category: cat, includeDemo });
        const incB = almacenIncidentes.query({ locality: b.entity.locality_code, category: cat, includeDemo });
        return {
          ok: true,
          category: cat || 'todas',
          locality_a: { code: a.entity.locality_code, name: a.entity.locality, count: incA.length, incidents: incA.slice(0, 5).map(almacenIncidentes.vistaPublica) },
          locality_b: { code: b.entity.locality_code, name: b.entity.locality, count: incB.length, incidents: incB.slice(0, 5).map(almacenIncidentes.vistaPublica) },
          difference: incA.length - incB.length
        };
      }

      case 'set_map_view': {
        const resLoc = args.locality !== undefined ? resolverLocalidadArg(args.locality, sesion) : { ok: true, entity: { locality_code: sesion.active_locality || '', locality: sesion.active_locality_name || 'Bogotá' } };
        if (!resLoc.ok) return { ok: false, resolution: resLoc.geo };
        const ent = resLoc.entity;
        const barrio = String(args.neighborhood || ent.neighborhood || '').trim();
        const cat = args.category !== undefined ? String(args.category || '').toLowerCase() : (sesion.active_filters.category || '');
        const src = args.source_type !== undefined ? String(args.source_type || '').toLowerCase() : (sesion.active_filters.source || '');
        memoria?.fijarUbicacion(sesion, {
          locality_code: ent.locality_code || null,
          locality: ent.locality || 'Bogotá',
          neighborhood: barrio || null,
          municipality: 'Bogotá',
          clearRoad: true
        });
        efectos.replaces_previous_highlights = true;
        sesion.active_filters.category = ['', 'agua', 'luz', 'danos'].includes(cat) ? cat : '';
        sesion.active_filters.source = ['', 'cortes', 'reportes'].includes(src) ? src : '';
        sesion.last_successful_action = 'set_map_view';
        efectos.mapa = accionMapaDesdeEntidad(ent.locality_code, barrio, sesion.active_filters.category, sesion.active_filters.source);
        efectos.ui_actions.push({ type: 'set_map_view', payload: efectos.mapa });
        return { ok: true, proposed_to_client: true, map_view: efectos.mapa, locality: ent.locality || 'Bogotá', neighborhood: barrio || null };
      }

      case 'highlight_incident': {
        const id = String(args.incident_id || '').trim();
        const inc = almacenIncidentes.getById(id, { includeDemo });
        if (!inc) return { ok: false, message: `No encontré el incidente ${id}.` };
        sesion.selected_incident_id = inc.incident_id;
        sesion.last_successful_action = 'highlight_incident';
        efectos.ui_actions.push({ type: 'highlight_incident', incident_id: inc.incident_id });
        if (inc.location.locality_code) {
          efectos.mapa = accionMapaDesdeEntidad(inc.location.locality_code, inc.location.neighborhood || '', '', '');
        }
        efectos.incidents.push(almacenIncidentes.vistaPublica(inc));
        return { ok: true, proposed_to_client: true, incident: almacenIncidentes.vistaPublica(inc) };
      }

      case 'set_map_filters': {
        const cat = args.category !== undefined ? String(args.category || '').toLowerCase() : sesion.active_filters.category;
        const src = args.source_type !== undefined ? String(args.source_type || '').toLowerCase() : sesion.active_filters.source;
        const catOk = ['', 'agua', 'luz', 'danos'].includes(cat) ? cat : '';
        const srcOk = ['', 'cortes', 'reportes'].includes(src) ? src : '';
        sesion.active_filters.category = catOk;
        sesion.active_filters.source = srcOk;
        sesion.last_successful_action = 'set_map_filters';
        efectos.mapa = accionMapaDesdeEntidad(sesion.active_locality || '', sesion.active_neighborhood || '', catOk, srcOk);
        efectos.ui_actions.push({ type: 'set_map_filters', payload: efectos.mapa });
        const filtrados = almacenIncidentes.query({
          locality: sesion.active_locality || '',
          neighborhood: sesion.active_neighborhood || '',
          ui_category: catOk,
          source_type: srcOk,
          includeDemo
        });
        const pub = filtrados.slice(0, 10).map(almacenIncidentes.vistaPublica);
        sesion.last_discussed_incident_ids = pub.map((i) => i.incident_id);
        efectos.incidents.push(...pub);
        return { ok: true, proposed_to_client: true, filters: { category: catOk, source: srcOk }, locality: sesion.active_locality_name || 'Bogotá', matching_count: filtrados.length, incidents: pub };
      }

      case 'clear_map_filters': {
        sesion.active_filters.category = '';
        sesion.active_filters.source = '';
        memoria?.fijarUbicacion(sesion, { locality_code: null, locality: null, neighborhood: null, municipality: 'Bogotá' });
        sesion.last_successful_action = 'clear_map_filters';
        efectos.mapa = accionMapaDesdeEntidad('', '', '', '');
        efectos.ui_actions.push({ type: 'clear_map_filters', payload: efectos.mapa });
        return { ok: true, proposed_to_client: true, message: 'Filtros restablecidos a toda Bogotá.' };
      }

      case 'prepare_citizen_report': {
        const desc = String(args.description || '').trim();
        if (desc.length < 8) return { ok: false, message: 'Pide al usuario una descripción un poco más detallada (mínimo 8 caracteres, sin datos personales).' };
        if (borrador) {
          const r = await borrador({ textos: [desc], tipos });
          if (r.borrador) {
            efectos.borrador = r.borrador;
            sesion.pending_action = null;
            return { ok: true, requires_user_confirmation: true, draft: r.borrador, message: 'Borrador listo. El usuario debe ubicar el punto en el mapa y confirmar la publicación.' };
          }
          sesion.pending_action = 'borrador';
          return { ok: false, needs_more_info: true, question: r.pregunta };
        }
        const cat = ['agua', 'luz', 'danos'].includes(args.category) ? args.category : 'danos';
        efectos.borrador = { categoria: cat, subcategoriaId: null, nueva: '', nombre: '', descripcion: desc };
        return { ok: true, requires_user_confirmation: true, draft: efectos.borrador };
      }

      case 'prepare_alert_subscription': {
        const resLoc = resolverLocalidadArg(args.locality, sesion);
        if (!resLoc.ok || !resLoc.entity.locality_code) {
          sesion.pending_action = 'alerta';
          return { ok: false, needs_locality: true, message: 'Pide al usuario en qué localidad o barrio de Bogotá desea recibir alertas.' };
        }
        const cat = ['agua', 'luz', 'danos'].includes(String(args.category || '').toLowerCase()) ? String(args.category).toLowerCase() : '';
        const barrio = String(args.neighborhood || resLoc.entity.neighborhood || '').trim();
        efectos.alerta = { categoria: cat, localidad: resLoc.entity.locality_code, barrio };
        sesion.pending_action = null;
        return {
          ok: true,
          requires_user_confirmation: true,
          alert: efectos.alerta,
          locality_name: resLoc.entity.locality,
          message: 'Preferencia de alerta preparada. El usuario debe revisarla y confirmarla en su cuenta para activarla.'
        };
      }

      case 'get_official_channels': {
        const canal = canalDe(String(args.category || '').toLowerCase(), String(args.problem_type || ''));
        efectos.enlace = canal.fuente;
        return {
          ok: true,
          channel: canal.texto,
          url: canal.fuente,
          emergency_notice: 'Pilas Bogotá no sustituye a las entidades oficiales ni a la Línea de Emergencias 123.'
        };
      }

      case 'get_recent_timeline': {
        await sincronizarBasicos(tipos);
        const nowMs = reloj();
        const bogotaOffsetMs = 5 * 3600 * 1000;
        const hoyBogota = new Date(nowMs - bogotaOffsetMs).toISOString().slice(0, 10);
        let sinceIso = '';
        let untilIso = '';
        const period = String(args.period || '').toLowerCase();

        if (args.since_iso && Number.isFinite(Date.parse(args.since_iso))) {
          sinceIso = new Date(args.since_iso).toISOString();
        } else if (period === 'madrugada') {
          sinceIso = `${hoyBogota}T00:00:00-05:00`;
          untilIso = `${hoyBogota}T06:00:00-05:00`;
        } else if (period === 'hoy') {
          sinceIso = `${hoyBogota}T00:00:00-05:00`;
        } else if (period === 'desde_ultima_visita' && sesion?.ui_state?.last_visit_at) {
          sinceIso = sesion.ui_state.last_visit_at;
        } else {
          const hrs = Math.max(0.5, Math.min(168, Number(args.hours || 2)));
          sinceIso = new Date(nowMs - hrs * 3600 * 1000).toISOString();
        }

        let locCode = '';
        let locName = 'Bogotá';
        if (args.locality) {
          const rLoc = resolverLocalidadArg(args.locality, sesion);
          if (rLoc.ok) { locCode = rLoc.entity.locality_code || ''; locName = rLoc.entity.locality || 'Bogotá'; }
        }
        const items = almacenIncidentes.query({
          locality: locCode,
          category: String(args.category || '').toLowerCase(),
          sinceIso,
          untilIso,
          includeDemo
        });
        const resumen = items.slice(0, 15).map((i) => almacenIncidentes.vistaPublica(i));
        if (resumen.length) {
          efectos.incidents = resumen.slice(0, 6);
          sesion.last_discussed_incident_ids = resumen.slice(0, 5).map((i) => i.incident_id);
        }
        return {
          ok: true,
          zone: locName,
          since_bogota: formatearHoraBogota(sinceIso),
          until_bogota: untilIso ? formatearHoraBogota(untilIso) : formatearHoraBogota(new Date(nowMs).toISOString()),
          total: items.length,
          incidents: resumen,
          coverage_note: items.length === 0 ? 'Sin registros nuevos detectados en esa ventana en las fuentes consultadas; esto no garantiza ausencia real de incidentes.' : null
        };
      }

      case 'get_category_incidents': {
        await sincronizarBasicos(tipos);
        const rawCat = String(args.category || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const aliasCat = {
          hueco: ['pothole', 'road_damage'],
          huecos: ['pothole', 'road_damage'],
          bache: ['pothole', 'road_damage'],
          baches: ['pothole', 'road_damage'],
          'danos viales': ['pothole', 'road_damage', 'roadworks', 'road_closure'],
          'dano vial': ['pothole', 'road_damage', 'roadworks', 'road_closure'],
          obras: ['roadworks', 'road_closure'],
          obra: ['roadworks', 'road_closure'],
          accidente: ['traffic_accident'],
          accidentes: ['traffic_accident'],
          siniestros: ['traffic_accident'],
          incendio: ['fire'],
          incendios: ['fire'],
          semaforo: ['traffic_light'],
          semaforos: ['traffic_light'],
          cierre: ['road_closure'],
          cierres: ['road_closure'],
          inundacion: ['flood', 'heavy_rain_alert', 'river_level_alert'],
          inundaciones: ['flood', 'heavy_rain_alert', 'river_level_alert'],
          arbol: ['fallen_tree'],
          arboles: ['fallen_tree'],
          fuga: ['water_leak', 'pipe_damage', 'gas_leak'],
          fugas: ['water_leak', 'pipe_damage', 'gas_leak'],
          emergencias: ['emergency', 'fire', 'landslide', 'gas_leak']
        };
        const categories = aliasCat[rawCat] || [rawCat];
        let locCode = '';
        let locName = 'Bogotá';
        if (args.locality) {
          const rLoc = resolverLocalidadArg(args.locality, sesion);
          if (rLoc.ok) {
            locCode = rLoc.entity.locality_code || '';
            locName = rLoc.entity.locality || 'Bogotá';
            if (locCode) {
              memoria?.fijarUbicacion(sesion, { ...rLoc.entity, clearRoad: true });
              efectos.mapa = accionMapaDesdeEntidad(locCode, '', 'danos', '');
            }
          }
        }
        efectos.replaces_previous_highlights = true;
        const items = almacenIncidentes.query({
          locality: locCode,
          categories: categories.length > 1 ? categories : null,
          category: categories.length === 1 ? categories[0] : '',
          includeExpired: Boolean(args.include_stale),
          includeDemo
        });
        const resumen = items.slice(0, 15).map((i) => almacenIncidentes.vistaPublica(i));
        if (resumen.length) {
          efectos.incidents = resumen.slice(0, 6);
          sesion.last_discussed_incident_ids = resumen.slice(0, 5).map((i) => i.incident_id);
        }
        // Si preguntan por huecos/daños viales, adjuntar referencia separada de capa de pavimento IDU (Sección 40)
        let infraNote = null;
        if (categories.includes('pothole') && almacenIncidentes.persistencia) {
          const segs = almacenIncidentes.persistencia.queryInfrastructure({ localityCode: locCode, limit: 20 });
          if (segs.length) {
            infraNote = `Adicionalmente, en la capa independiente de inventario vial IDU figuran ${segs.length} segmento(s) arterial(es) en estado MALO/FALLADO en ${locName} (diagnóstico estructural de pavimento, distinto de huecos puntuales activos).`;
          }
        }
        return {
          ok: true,
          requested_category: args.category,
          matched_categories: categories,
          zone: locName,
          total: items.length,
          incidents: resumen,
          infrastructure_layer_note: infraNote,
          coverage_note: items.length === 0 ? `No se registran incidentes de ${args.category} en ${locName} en las fuentes consultadas; esto puede reflejar ausencia de reporte o cobertura parcial.` : null
        };
      }

      case 'get_coverage_summary': {
        await sincronizarBasicos(tipos);
        const cov = almacenIncidentes.coverageMatrix({ includeDemo });
        const fuentes = almacenIncidentes.persistencia?.listSourceHealth() || diagnostico?.estadoFuentes() || [];
        const conectadas = fuentes.filter((f) => f.conectada);
        const caidas = fuentes.filter((f) => !f.conectada && f.id !== 'waze_for_cities');
        const ranking = [...cov.matrix].sort((a, b) => b.total - a.total).slice(0, 8);
        let focusLoc = null;
        if (args.locality) {
          const rLoc = resolverLocalidadArg(args.locality, sesion);
          if (rLoc.ok && rLoc.entity.locality_code) {
            focusLoc = cov.matrix.find((m) => m.code === rLoc.entity.locality_code) || null;
          }
        }
        const coverageStatus = caidas.length >= Math.max(2, conectadas.length)
          ? 'degraded_sources'
          : (focusLoc && focusLoc.total === 0 ? 'low_coverage_or_no_records' : 'healthy');
        return {
          ok: true,
          hora_bogota: formatearHoraBogota(new Date(reloj()).toISOString()),
          coverage_status: coverageStatus,
          total_visible: cov.total_visible,
          localities_covered: `${cov.localities_covered}/${cov.localities_total}`,
          categories_represented: cov.categories_represented,
          by_category: cov.by_category,
          top_affected_localities: ranking,
          low_coverage_localities: cov.low_coverage_localities,
          focused_locality: focusLoc,
          sources_connected: conectadas.length,
          sources_failed: caidas.map((f) => ({ id: f.id, name: f.nombre, error: f.ultimoError })),
          collector: almacenIncidentes.persistencia?.getCollectorStatus() || []
        };
      }

      case 'check_road_segment': {
        await sincronizarBasicos(tipos);
        const rawQ = String(args.query || '').trim();
        const seg = parseRoadSegmentQuery(rawQ);
        if (!seg) {
          return {
            ok: false,
            verification_status: 'INFORMACION_INSUFICIENTE',
            message: 'No pude identificar una vía principal de Bogotá en esa descripción. Indica el nombre de la avenida o calle y, si es posible, las intersecciones.'
          };
        }

        const evaluarAlmacen = () => {
          const todos = almacenIncidentes.query({ includeDemo, includeExpired: false, includeResolved: false });
          const direct = [];
          const nearby = [];
          let excludedOtherSector = 0;
          for (const inc of todos) {
            const ev = evaluarInterseccionIncidente(seg, inc);
            if (ev.relation === 'direct_intersection') direct.push({ ...almacenIncidentes.vistaPublica(inc), spatial_match: ev });
            else if (ev.relation === 'nearby_non_intersecting') nearby.push({ ...almacenIncidentes.vistaPublica(inc), spatial_match: ev });
            else if (ev.relation === 'same_road_other_sector') excludedOtherSector += 1;
          }
          return { direct, nearby, excludedOtherSector };
        };

        let { direct, nearby, excludedOtherSector } = evaluarAlmacen();
        let complementarySearchUsed = false;

        if (!direct.length && args.search_if_empty !== false && puie) {
          complementarySearchUsed = true;
          const qNews = `${seg.road_name} ${seg.start_intersection || ''} ${seg.end_intersection || ''} cierre OR obra OR accidente`.replace(/\s+/g, ' ').trim();
          await puie.buscarRecientes({ query: qNews, locality: seg.crossed_localities[0] || '' });
          ({ direct, nearby, excludedOtherSector } = evaluarAlmacen());
        }

        const fuentes = almacenIncidentes.persistencia?.listSourceHealth() || diagnostico?.estadoFuentes() || [];
        const sourcesHealthy = !fuentes.length || fuentes.some((f) => f.conectada);
        const roadStatus = clasificarVerificacionVial({ directIncidents: direct, sourcesHealthy, nowMs: reloj() });

        if (seg.crossed_locality_codes[0]) {
          memoria?.fijarUbicacion(sesion, {
            locality_code: seg.crossed_locality_codes[0],
            locality: seg.crossed_localities[0],
            neighborhood: null,
            municipality: 'Bogotá'
          });
          efectos.mapa = accionMapaDesdeEntidad(seg.crossed_locality_codes[0], '', '', '');
        }
        memoria?.invalidarSeleccionPorCambioGeografico(sesion, {
          nuevaVia: {
            road_id: seg.road_id,
            road_name: seg.road_name,
            start_intersection: seg.start_intersection,
            end_intersection: seg.end_intersection
          }
        });
        efectos.replaces_previous_highlights = true;
        efectos.map_events = efectos.map_events || [];
        efectos.map_events.push({
          type: 'map.focus.road_segment',
          road_id: seg.road_id,
          road_name: seg.road_name,
          start_intersection: seg.start_intersection,
          end_intersection: seg.end_intersection,
          center: seg.center,
          geometry: seg.geometry,
          crossed_localities: seg.crossed_localities
        });

        if (direct.length) {
          efectos.incidents = direct.slice(0, 6);
          sesion.last_discussed_incident_ids = direct.slice(0, 5).map((i) => i.incident_id);
          sesion.highlighted_incident_ids = direct.slice(0, 6).map((i) => i.incident_id);
          efectos.map_events.push({
            type: 'map.highlight.incidents',
            incident_ids: direct.slice(0, 6).map((i) => i.incident_id),
            relation: 'direct_intersection'
          });
          efectos.map_events.push({
            type: 'map.show.incident_cards',
            incident_ids: direct.slice(0, 3).map((i) => i.incident_id),
            total: direct.length
          });
        } else {
          efectos.incidents = [];
        }

        return {
          ok: true,
          road_segment: {
            road_name: seg.road_name,
            alias_note: seg.alias_note,
            start_intersection: seg.start_intersection,
            end_intersection: seg.end_intersection,
            direction: seg.direction,
            crossed_localities: seg.crossed_localities
          },
          road_verification_status: roadStatus,
          direct_count: direct.length,
          direct_incidents: direct.slice(0, 8),
          nearby_non_intersecting_count: nearby.length,
          nearby_incidents: nearby.slice(0, 4),
          excluded_other_sector_count: excludedOtherSector,
          complementary_search_used: complementarySearchUsed,
          negative_result_disclaimer: direct.length === 0
            ? 'No se encontraron cierres ni afectaciones registradas para este tramo en las fuentes consultadas; esto NO confirma positivamente que la vía esté completamente despejada.'
            : null
        };
      }

      case 'resolve_poi': {
        await sincronizarBasicos(tipos);
        const poi = resolvePoi(String(args.query || ''));
        if (!poi) {
          return { ok: false, found: false, message: 'No encontré ese punto de interés en el catálogo verificado de Bogotá.' };
        }
        memoria?.fijarUbicacion(sesion, {
          locality_code: poi.locality_code,
          locality: poi.locality,
          neighborhood: poi.neighborhood,
          municipality: 'Bogotá'
        });
        memoria?.invalidarSeleccionPorCambioGeografico(sesion, {
          nuevoDestino: { id: poi.id, name: poi.display_name, locality: poi.locality, lat: poi.latitude, lng: poi.longitude }
        });
        efectos.replaces_previous_highlights = true;

        const todos = almacenIncidentes.query({ includeDemo, includeExpired: false, includeResolved: false });
        const cercanos = [];
        for (const inc of todos) {
          const lat = inc.location?.latitude;
          const lng = inc.location?.longitude;
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            const d = metros({ lat: poi.latitude, lng: poi.longitude }, { lat, lng });
            if (d <= 1500) {
              cercanos.push({ ...almacenIncidentes.vistaPublica(inc), distance_m: Math.round(d) });
              continue;
            }
          }
          if (inc.location?.locality_code === poi.locality_code && ['road_closure', 'roadworks', 'traffic_accident', 'traffic_light'].includes(inc.category)) {
            cercanos.push({ ...almacenIncidentes.vistaPublica(inc), distance_m: null });
          }
        }
        cercanos.sort((a, b) => (a.distance_m ?? 99999) - (b.distance_m ?? 99999));

        efectos.mapa = accionMapaDesdeEntidad(poi.locality_code, '', '', '');
        efectos.map_events = efectos.map_events || [];
        efectos.map_events.push({
          type: 'map.focus.locality',
          locality_code: poi.locality_code,
          locality: poi.locality,
          poi: { name: poi.display_name, lat: poi.latitude, lng: poi.longitude, address: poi.address }
        });
        if (cercanos.length) {
          efectos.incidents = cercanos.slice(0, 6);
          sesion.last_discussed_incident_ids = cercanos.slice(0, 5).map((i) => i.incident_id);
          efectos.map_events.push({
            type: 'map.highlight.incidents',
            incident_ids: cercanos.slice(0, 6).map((i) => i.incident_id)
          });
          efectos.map_events.push({
            type: 'map.show.incident_cards',
            incident_ids: cercanos.slice(0, 3).map((i) => i.incident_id),
            total: cercanos.length
          });
        }
        return {
          ok: true,
          found: true,
          poi,
          nearby_incidents_count: cercanos.length,
          nearby_incidents: cercanos.slice(0, 6),
          route_note: 'Se consultaron las vías de acceso y afectaciones cercanas al punto de interés. No se asumió ningún punto de origen; si el usuario quiere evaluar una ruta completa, pregúntale brevemente desde qué sector o vía parte.'
        };
      }

      case 'check_corridor_to_destination': {
        await sincronizarBasicos(tipos);
        const todos = almacenIncidentes.query({ includeDemo, includeExpired: false, includeResolved: false })
          .map((i) => almacenIncidentes.vistaPublica(i));
        const evalRec = evaluarRecorridoHaciaDestino({
          query: String(args.query || ''),
          activeRoad: sesion.active_road || sesion.ui_state?.active_road || null,
          originText: String(args.origin || ''),
          directionText: String(args.direction || ''),
          incidents: todos
        });
        efectos.replaces_previous_highlights = true;
        if (evalRec.destination) {
          memoria?.invalidarSeleccionPorCambioGeografico(sesion, {
            nuevoDestino: {
              id: evalRec.destination.id,
              name: evalRec.destination.display_name,
              locality: evalRec.destination.locality,
              lat: evalRec.destination.latitude,
              lng: evalRec.destination.longitude
            },
            nuevaVia: evalRec.corridor || null
          });
        }
        efectos.map_events = efectos.map_events || [];
        if (evalRec.corridor) {
          efectos.map_events.push({
            type: 'map.focus.road_segment',
            road_id: evalRec.corridor.road_id,
            road_name: evalRec.corridor.road_name,
            center: evalRec.corridor.center,
            geometry: evalRec.corridor.geometry,
            crossed_localities: evalRec.corridor.crossed_localities
          });
        } else if (evalRec.destination) {
          efectos.map_events.push({
            type: 'map.focus.locality',
            locality_code: evalRec.destination.locality_code,
            locality: evalRec.destination.locality,
            poi: {
              name: evalRec.destination.display_name,
              lat: evalRec.destination.latitude,
              lng: evalRec.destination.longitude,
              address: evalRec.destination.address
            }
          });
        }
        const relevantes = evalRec.direct_corridor_incidents.length
          ? evalRec.direct_corridor_incidents
          : evalRec.nearby_destination_incidents;
        efectos.incidents = relevantes.slice(0, 6);
        if (relevantes.length) {
          sesion.highlighted_incident_ids = relevantes.slice(0, 6).map((i) => i.incident_id);
          efectos.map_events.push({
            type: 'map.highlight.incidents',
            incident_ids: relevantes.slice(0, 6).map((i) => i.incident_id)
          });
          efectos.map_events.push({
            type: 'map.show.incident_cards',
            incident_ids: relevantes.slice(0, 3).map((i) => i.incident_id),
            total: relevantes.length
          });
        }
        return { ok: true, ...evalRec };
      }

      default:
        throw new Error(`Herramienta no autorizada: ${nombre}`);
    }
  }

  return {
    FUNCTION_DECLARATIONS,
    ejecutar,
    sincronizarBasicos,
    store: almacenIncidentes
  };
}

module.exports = {
  buscarZonas,
  ciudad,
  FUNCTION_DECLARATIONS,
  crearEjecutorHerramientas,
  accionMapaDesdeEntidad
};
