// Gestor Centralizado de Estado Geoespacial para Pilas Bogotá (Secciones 91, 92, 93 y 97).
// UMD (navegador + Node.js) para garantizar pruebas deterministas de ciclo de vida,
// protección contra condiciones de carrera (respuestas asíncronas fuera de orden) y sincronización SERAPH <-> Mapa.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PilasSpatialState = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function createSpatialStateManager({ onChange = () => {} } = {}) {
    let turnSeq = 0;
    const state = {
      activeLocality: '',
      activeLocalityName: 'Bogotá',
      activeNeighborhood: '',
      activeRoadSegment: null,        // { road_id, road_name, start_intersection, end_intersection, geometry }
      activeDestination: null,        // { name, locality, lat, lng }
      activeOrigin: null,
      manualSelectedIncidentId: null, // Marcador seleccionado manualmente por el usuario
      seraphHighlightedIds: [],       // Incidentes resaltados automáticamente por la consulta vigente
      seraphHighlightedItems: [],
      navigatorIndex: 0,
      openCardIds: [],
      pinnedCardIds: [],              // Tarjetas fijadas explícitamente por el usuario
      activeQueryId: null,
      activeTurnSeq: 0,
      lastSelectionOrigin: null       // 'manual' | 'seraph' | null
    };

    function snapshot() {
      return {
        ...state,
        seraphHighlightedIds: [...state.seraphHighlightedIds],
        seraphHighlightedItems: [...state.seraphHighlightedItems],
        openCardIds: [...state.openCardIds],
        pinnedCardIds: [...state.pinnedCardIds]
      };
    }

    function notify(reason, extra = {}) {
      onChange({ reason, state: snapshot(), ...extra });
    }

    /**
     * Inicia una nueva consulta geográfica/conversacional (Sección 92).
     * Asigna query_id + secuencia monotónica e invalida resaltados automáticos anteriores
     * (conservando tarjetas fijadas por el usuario).
     */
    function beginQuery({ queryId = null, isFollowUpOnSelected = false } = {}) {
      turnSeq += 1;
      const qid = queryId || `q_${Date.now()}_${turnSeq}`;
      state.activeQueryId = qid;
      state.activeTurnSeq = turnSeq;

      if (!isFollowUpOnSelected) {
        state.seraphHighlightedIds = [];
        state.seraphHighlightedItems = [];
        state.navigatorIndex = 0;
        // Cerrar tarjetas automáticas obsoletas manteniendo solo las fijadas manualmente
        state.openCardIds = state.openCardIds.filter((id) => state.pinnedCardIds.includes(id));
      }
      notify('begin_query', { queryId: qid, turnSeq, isFollowUpOnSelected });
      return { queryId: qid, turnSeq };
    }

    /**
     * Verifica que una respuesta asíncrona corresponde a la consulta más reciente (Prueba 5).
     */
    function canApplyResponse(queryId, responseTurnSeq) {
      if (Number.isFinite(responseTurnSeq) && responseTurnSeq < state.activeTurnSeq) return false;
      if (queryId && state.activeQueryId && queryId !== state.activeQueryId) return false;
      return true;
    }

    /**
     * Selección manual de marcador por clic/toque en el mapa o en el listado (Pruebas 1 y 2).
     */
    function selectManualMarker(incident) {
      if (!incident?.incident_id) return snapshot();
      const id = incident.incident_id;
      state.manualSelectedIncidentId = id;
      state.lastSelectionOrigin = 'manual';
      // Sustituir tarjetas no fijadas por la nueva selección manual
      state.openCardIds = [...new Set([...state.pinnedCardIds, id])];
      notify('manual_select', { incident });
      return snapshot();
    }

    /**
     * Cierra la tarjeta abierta (y libera selección manual si coincide).
     */
    function closeCard(incidentId) {
      if (!incidentId) {
        state.openCardIds = [...state.pinnedCardIds];
        state.manualSelectedIncidentId = null;
      } else {
        state.openCardIds = state.openCardIds.filter((x) => x !== incidentId);
        state.pinnedCardIds = state.pinnedCardIds.filter((x) => x !== incidentId);
        if (state.manualSelectedIncidentId === incidentId) {
          state.manualSelectedIncidentId = null;
        }
      }
      notify('close_card', { incidentId });
      return snapshot();
    }

    function togglePin(incidentId) {
      if (!incidentId) return false;
      const ya = state.pinnedCardIds.includes(incidentId);
      if (ya) {
        state.pinnedCardIds = state.pinnedCardIds.filter((x) => x !== incidentId);
      } else {
        state.pinnedCardIds = [...state.pinnedCardIds, incidentId];
        if (!state.openCardIds.includes(incidentId)) state.openCardIds.push(incidentId);
      }
      notify('toggle_pin', { incidentId, pinned: !ya });
      return !ya;
    }

    function setLocality(code, name = 'Bogotá', neighborhood = '') {
      const changed = code !== state.activeLocality;
      state.activeLocality = code || '';
      state.activeLocalityName = name || 'Bogotá';
      state.activeNeighborhood = neighborhood || '';
      if (changed) {
        state.activeRoadSegment = null;
        state.manualSelectedIncidentId = null;
        state.seraphHighlightedIds = [];
        state.seraphHighlightedItems = [];
        state.navigatorIndex = 0;
        state.openCardIds = state.openCardIds.filter((id) => state.pinnedCardIds.includes(id));
      }
      notify('locality_changed', { changed });
      return snapshot();
    }

    function clearHighlights({ preservePinned = true } = {}) {
      state.seraphHighlightedIds = [];
      state.seraphHighlightedItems = [];
      state.navigatorIndex = 0;
      state.activeRoadSegment = null;
      if (!preservePinned) state.pinnedCardIds = [];
      state.openCardIds = preservePinned ? [...state.pinnedCardIds] : [];
      notify('clear_highlights', { preservePinned });
      return snapshot();
    }

    /**
     * Aplica eventos estructurados del backend de SERAPH descartando respuestas obsoletas.
     */
    function applySeraphTurn({ queryId = null, turnSeq: resSeq = null, events = [], incidents = [], replacesPrevious = false } = {}) {
      if (!canApplyResponse(queryId, resSeq)) {
        return { applied: false, reason: 'stale_query_ignored' };
      }

      const debeLimpiar = replacesPrevious || events.some((e) => e?.type === 'map.clear.highlights' || e?.type === 'map.focus.locality' || e?.type === 'map.focus.road_segment');
      if (debeLimpiar) {
        state.manualSelectedIncidentId = null;
        state.seraphHighlightedIds = [];
        state.seraphHighlightedItems = [];
        state.navigatorIndex = 0;
        state.activeRoadSegment = null;
        state.openCardIds = [...state.pinnedCardIds];
      }

      for (const ev of events) {
        if (!ev?.type) continue;
        if (ev.type === 'map.focus.locality') {
          state.activeLocality = ev.locality_code || '';
          state.activeLocalityName = ev.locality || 'Bogotá';
          state.activeNeighborhood = ev.neighborhood || '';
          if (ev.poi) state.activeDestination = ev.poi;
        } else if (ev.type === 'map.focus.road_segment') {
          state.activeRoadSegment = {
            road_id: ev.road_id || null,
            road_name: ev.road_name || '',
            start_intersection: ev.start_intersection || null,
            end_intersection: ev.end_intersection || null,
            geometry: ev.geometry || null,
            center: ev.center || null
          };
        } else if (ev.type === 'map.highlight.incidents' && Array.isArray(ev.incident_ids)) {
          state.seraphHighlightedIds = [...ev.incident_ids];
        } else if (ev.type === 'map.highlight.incident' && ev.incident_id) {
          state.seraphHighlightedIds = [ev.incident_id];
          state.manualSelectedIncidentId = ev.incident_id;
          state.openCardIds = [...new Set([...state.pinnedCardIds, ev.incident_id])];
        } else if (ev.type === 'map.show.incident_cards' && Array.isArray(ev.incident_ids)) {
          const primaryId = ev.incident_ids[0] || null;
          if (primaryId) {
            state.openCardIds = [...new Set([...state.pinnedCardIds, primaryId])];
          }
          if (!state.seraphHighlightedIds.length) {
            state.seraphHighlightedIds = [...ev.incident_ids];
          }
        }
      }

      if (Array.isArray(incidents) && incidents.length) {
        const byId = new Map(incidents.map((i) => [i.incident_id, i]));
        const ordered = state.seraphHighlightedIds.map((id) => byId.get(id)).filter(Boolean);
        state.seraphHighlightedItems = ordered.length ? ordered : incidents;
        if (!state.seraphHighlightedIds.length) {
          state.seraphHighlightedIds = state.seraphHighlightedItems.map((i) => i.incident_id);
        }
      }

      state.lastSelectionOrigin = 'seraph';
      notify('seraph_turn_applied', { queryId, events });
      return { applied: true, state: snapshot() };
    }

    function stepHighlighted(delta = 1) {
      const len = state.seraphHighlightedItems.length;
      if (!len) return null;
      state.navigatorIndex = (state.navigatorIndex + delta + len) % len;
      const current = state.seraphHighlightedItems[state.navigatorIndex];
      if (current?.incident_id) {
        state.openCardIds = [...new Set([...state.pinnedCardIds, current.incident_id])];
      }
      notify('navigate_highlighted', { index: state.navigatorIndex, incident: current });
      return current;
    }

    function toSeraphContext() {
      return {
        selected_marker_id: state.manualSelectedIncidentId || null,
        active_road: state.activeRoadSegment ? {
          road_id: state.activeRoadSegment.road_id,
          road_name: state.activeRoadSegment.road_name
        } : null,
        active_destination: state.activeDestination,
        highlighted_incident_ids: state.seraphHighlightedIds.slice(0, 8),
        active_query_id: state.activeQueryId
      };
    }

    return {
      snapshot,
      beginQuery,
      canApplyResponse,
      selectManualMarker,
      closeCard,
      togglePin,
      setLocality,
      clearHighlights,
      applySeraphTurn,
      stepHighlighted,
      toSeraphContext
    };
  }

  return { createSpatialStateManager };
});
