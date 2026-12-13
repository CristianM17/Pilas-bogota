// Memoria conversacional de sesión efímera y conciencia contextual de la interfaz.
// Privacidad: nunca guarda domicilios permanentes, datos personales ni grabaciones de voz.
// La memoria se puede limpiar en cualquier momento y expira por inactividad.

const crypto = require('crypto');

const TTL_MS = 45 * 60 * 1000;
const MAX_SESIONES = 500;
const MAX_HISTORIAL = 14;

function estadoInicial(id, ahora) {
  return {
    session_id: id,
    created_at: ahora,
    updated_at: ahora,
    active_locality: null,          // Código oficial ('01'..'20')
    active_locality_name: null,     // Nombre legible ('Suba', 'Kennedy', ...)
    active_neighborhood: null,      // Barrio activo
    active_municipality: 'Bogotá',  // 'Bogotá' o municipio vecino (ej. 'Soacha')
    previous_locality: null,        // Permite resolver "¿y la otra localidad?"
    previous_locality_name: null,
    active_road: null,              // { road_id, road_name, start_intersection, end_intersection }
    active_destination: null,       // { id, name, locality, lat, lng }
    active_origin: null,
    selected_incident_id: null,
    manual_selected_incident_id: null,
    highlighted_incident_ids: [],
    last_discussed_incident_ids: [],
    active_query_id: null,
    turn_counter: 0,
    last_intent: null,
    active_filters: {
      category: '',
      source: '',
      status: '',
      include_demo: false
    },
    last_successful_action: null,
    last_search_query: null,
    pending_disambiguation: null,   // { reason, candidates, original_text }
    pending_action: null,           // 'alerta' | 'borrador' | 'comparar' | null
    ui_state: {
      selected_locality: '',
      selected_neighborhood: '',
      selected_marker_id: null,
      active_filters: { category: '', source: '' },
      visible_categories: ['agua', 'luz', 'danos'],
      zoom: null,
      visible_incident_ids: [],
      open_panels: [],
      active_form: null,
      last_search: null,
      sources_updated_at: null,
      last_visit_at: null,
      demo_mode: false
    },
    history: []
  };
}

function crearMemoria({ reloj = Date.now } = {}) {
  const sesiones = new Map();

  function depurar() {
    const ahora = reloj();
    for (const [id, s] of sesiones) {
      if (ahora - s.updated_at > TTL_MS) sesiones.delete(id);
    }
    while (sesiones.size > MAX_SESIONES) {
      const primera = sesiones.keys().next().value;
      if (!primera) break;
      sesiones.delete(primera);
    }
  }

  function obtener(sessionId) {
    depurar();
    const id = (typeof sessionId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(sessionId))
      ? sessionId
      : crypto.randomUUID();
    let sesion = sesiones.get(id);
    if (!sesion) {
      sesion = estadoInicial(id, reloj());
      sesiones.set(id, sesion);
    }
    sesion.updated_at = reloj();
    return sesion;
  }

  function limpiar(sessionId) {
    if (!sessionId) return false;
    return sesiones.delete(sessionId);
  }

  function sincronizarUi(sesion, uiState = {}) {
    if (!uiState || typeof uiState !== 'object') return;
    const prev = sesion.ui_state;
    sesion.ui_state = {
      selected_locality: typeof uiState.localidad === 'string' ? uiState.localidad : (typeof uiState.selected_locality === 'string' ? uiState.selected_locality : prev.selected_locality),
      selected_neighborhood: typeof uiState.barrio === 'string' ? uiState.barrio : (typeof uiState.selected_neighborhood === 'string' ? uiState.selected_neighborhood : prev.selected_neighborhood),
      selected_marker_id: uiState.selected_marker_id !== undefined ? (uiState.selected_marker_id || null) : prev.selected_marker_id,
      active_filters: {
        category: typeof uiState.categoria === 'string' ? uiState.categoria : (uiState.active_filters?.category ?? prev.active_filters.category),
        source: typeof uiState.fuente === 'string' ? uiState.fuente : (uiState.active_filters?.source ?? prev.active_filters.source)
      },
      visible_categories: Array.isArray(uiState.visible_categories) ? uiState.visible_categories.slice(0, 10) : prev.visible_categories,
      zoom: Number.isFinite(Number(uiState.zoom)) ? Number(uiState.zoom) : prev.zoom,
      visible_incident_ids: Array.isArray(uiState.visible_incident_ids) ? uiState.visible_incident_ids.slice(0, 60).map(String) : prev.visible_incident_ids,
      open_panels: Array.isArray(uiState.open_panels) ? uiState.open_panels.slice(0, 10).map(String) : prev.open_panels,
      active_form: uiState.active_form ? String(uiState.active_form).slice(0, 40) : null,
      last_search: uiState.last_search ? String(uiState.last_search).slice(0, 120) : prev.last_search,
      sources_updated_at: uiState.sources_updated_at || prev.sources_updated_at,
      last_visit_at: uiState.last_visit_at || prev.last_visit_at,
      demo_mode: Boolean(uiState.demo_mode)
    };
    if (uiState.selected_marker_id === null) {
      sesion.manual_selected_incident_id = null;
      if (!uiState.preserve_selected_incident) sesion.selected_incident_id = null;
    } else if (uiState.selected_marker_id) {
      sesion.manual_selected_incident_id = String(uiState.selected_marker_id);
      sesion.selected_incident_id = String(uiState.selected_marker_id);
    }
    if (sesion.ui_state.selected_locality && !sesion.active_locality) {
      sesion.active_locality = sesion.ui_state.selected_locality;
      if (uiState.nombre) sesion.active_locality_name = String(uiState.nombre);
    }
    if (sesion.ui_state.selected_neighborhood && !sesion.active_neighborhood) {
      sesion.active_neighborhood = sesion.ui_state.selected_neighborhood;
    }
    sesion.active_filters.include_demo = Boolean(uiState.demo_mode);
    sesion.updated_at = reloj();
  }

  // Sección 91 y 92: cuando cambia el contexto geográfico (nueva localidad, vía o destino),
  // invalida inmediatamente el marcador/resaltado anterior para no arrastrar tarjetas obsoletas.
  function invalidarSeleccionPorCambioGeografico(sesion, {
    nuevaLocalidad = null,
    nuevaVia = null,
    nuevoDestino = null,
    limpiarVia = false
  } = {}) {
    const cambioLoc = nuevaLocalidad !== null && nuevaLocalidad !== sesion.active_locality;
    const cambioVia = Boolean(nuevaVia && nuevaVia.road_id && nuevaVia.road_id !== sesion.active_road?.road_id);
    const cambioDest = Boolean(nuevoDestino && nuevoDestino.name && nuevoDestino.name !== sesion.active_destination?.name);
    if (cambioLoc || cambioVia || cambioDest) {
      sesion.selected_incident_id = null;
      sesion.manual_selected_incident_id = null;
      sesion.highlighted_incident_ids = [];
      sesion.ui_state.selected_marker_id = null;
    }
    if (nuevaVia) {
      sesion.active_road = {
        road_id: nuevaVia.road_id || null,
        road_name: nuevaVia.road_name || null,
        start_intersection: nuevaVia.start_intersection || null,
        end_intersection: nuevaVia.end_intersection || null
      };
    } else if (limpiarVia && cambioLoc) {
      sesion.active_road = null;
    }
    if (nuevoDestino) {
      sesion.active_destination = nuevoDestino;
    }
    sesion.updated_at = reloj();
  }

  function fijarUbicacion(sesion, { locality_code = null, locality = null, neighborhood = null, municipality = 'Bogotá', preserveSelected = false, clearRoad = false }) {
    const cambioLocalidad = Boolean(locality_code && sesion.active_locality && sesion.active_locality !== locality_code);
    if (cambioLocalidad) {
      sesion.previous_locality = sesion.active_locality;
      sesion.previous_locality_name = sesion.active_locality_name;
    }
    if (!preserveSelected && (cambioLocalidad || (locality_code && !sesion.active_locality))) {
      invalidarSeleccionPorCambioGeografico(sesion, { nuevaLocalidad: locality_code, limpiarVia: clearRoad });
    }
    sesion.active_locality = locality_code || null;
    sesion.active_locality_name = locality || null;
    sesion.active_neighborhood = neighborhood || null;
    sesion.active_municipality = municipality || 'Bogotá';
    sesion.updated_at = reloj();
  }

  function registrarTurno(sesion, { role, text, meta = null }) {
    const limpio = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!limpio) return;
    sesion.history.push({
      role: role === 'assistant' ? 'model' : 'user',
      text: limpio,
      at: new Date(reloj()).toISOString(),
      ...(meta ? { meta } : {})
    });
    while (sesion.history.length > MAX_HISTORIAL) sesion.history.shift();
    sesion.updated_at = reloj();
  }

  function resumenPublico(sesion) {
    return {
      session_id: sesion.session_id,
      active_locality: sesion.active_locality,
      active_locality_name: sesion.active_locality_name,
      active_neighborhood: sesion.active_neighborhood,
      active_municipality: sesion.active_municipality,
      previous_locality: sesion.previous_locality,
      previous_locality_name: sesion.previous_locality_name,
      active_road: sesion.active_road,
      active_destination: sesion.active_destination,
      selected_incident_id: sesion.selected_incident_id,
      highlighted_incident_ids: sesion.highlighted_incident_ids,
      active_query_id: sesion.active_query_id,
      last_discussed_incident_ids: sesion.last_discussed_incident_ids,
      last_intent: sesion.last_intent,
      active_filters: { ...sesion.active_filters },
      last_successful_action: sesion.last_successful_action,
      pending_disambiguation: sesion.pending_disambiguation ? {
        reason: sesion.pending_disambiguation.reason,
        candidates: sesion.pending_disambiguation.candidates.map((c) => c.display_name)
      } : null,
      ui_state: { ...sesion.ui_state },
      // Compatibilidad hacia atrás con el frontend/pruebas previas:
      localidad: sesion.active_locality || '',
      barrio: sesion.active_neighborhood || '',
      nombre: sesion.active_neighborhood && sesion.active_locality_name
        ? `${sesion.active_neighborhood} (${sesion.active_locality_name})`
        : (sesion.active_locality_name || 'Bogotá'),
      categoria: sesion.active_filters.category || '',
      fuente: sesion.active_filters.source || '',
      pendiente: sesion.pending_action || ''
    };
  }

  return { obtener, limpiar, sincronizarUi, invalidarSeleccionPorCambioGeografico, fijarUbicacion, registrarTurno, resumenPublico };
}

module.exports = { crearMemoria };
