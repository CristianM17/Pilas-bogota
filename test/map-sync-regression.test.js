// Pruebas obligatorias de regresión — Secciones 84–100 (Map-First, Spatial Sync, Semántica y Recorridos).
const test = require('node:test');
const assert = require('node:assert/strict');

const { createSpatialStateManager } = require('../public/js/spatial-state');
const {
  crearUrbanIncidentStore,
  ESTADO_OPERATIVO,
  VERIFICACION,
  clasificarIntervencionServicios,
  clasificarEtapaProyecto,
  formatearResumenCiudadano
} = require('../services/incidentes');
const { crearMemoria } = require('../services/memoria');
const { crearAsistente } = require('../services/asistente');
const { evaluarRecorridoHaciaDestino } = require('../services/vias-poi');

test('Pruebas 1, 2 y 5 (Sección 100): SpatialStateManager sustituye tarjetas manuales, protege pines y descarta respuestas asíncronas obsoletas', () => {
  const sm = createSpatialStateManager();

  // Prueba 1: Seleccionar manualmente marcador A
  sm.selectManualMarker({ incident_id: 'inc_A', title: 'Cierre Calle 80' });
  assert.equal(sm.snapshot().manualSelectedIncidentId, 'inc_A');
  assert.deepEqual(sm.snapshot().openCardIds, ['inc_A']);

  // Prueba 2: Seleccionar manualmente marcador B sustituye al A
  sm.selectManualMarker({ incident_id: 'inc_B', title: 'Semáforo Kennedy' });
  assert.equal(sm.snapshot().manualSelectedIncidentId, 'inc_B');
  assert.deepEqual(sm.snapshot().openCardIds, ['inc_B']);

  // Fijar manualmente B y verificar que se conserva si se limpia con preservePinned
  assert.equal(sm.togglePin('inc_B'), true);
  sm.clearHighlights({ preservePinned: true });
  assert.deepEqual(sm.snapshot().openCardIds, ['inc_B']);
  sm.togglePin('inc_B');

  // Prueba 5: Dos consultas consecutivas -> la respuesta lenta de la Consulta 1 NO puede sobrescribir la Consulta 2
  const q1 = sm.beginQuery();
  const q2 = sm.beginQuery();
  assert.equal(sm.canApplyResponse(q1.queryId, q1.turnSeq), false);
  assert.equal(sm.canApplyResponse(q2.queryId, q2.turnSeq), true);

  const resObsoleta = sm.applySeraphTurn({
    queryId: q1.queryId,
    turnSeq: q1.turnSeq,
    events: [{ type: 'map.focus.locality', locality_code: '10', locality: 'Engativá' }],
    incidents: [{ incident_id: 'old_calle80' }]
  });
  assert.equal(resObsoleta.applied, false);
  assert.equal(sm.snapshot().activeLocality, '');

  const resVigente = sm.applySeraphTurn({
    queryId: q2.queryId,
    turnSeq: q2.turnSeq,
    replacesPrevious: true,
    events: [
      { type: 'map.clear.highlights', preserve_pinned: true },
      { type: 'map.focus.locality', locality_code: '08', locality: 'Kennedy' },
      { type: 'map.show.incident_cards', incident_ids: ['inc_ken_1', 'inc_ken_2'] }
    ],
    incidents: [{ incident_id: 'inc_ken_1' }, { incident_id: 'inc_ken_2' }]
  });
  assert.equal(resVigente.applied, true);
  assert.equal(sm.snapshot().activeLocality, '08');
  assert.deepEqual(sm.snapshot().seraphHighlightedIds, ['inc_ken_1', 'inc_ken_2']);
  assert.deepEqual(sm.snapshot().openCardIds, ['inc_ken_1']);
});

test('Pruebas 3 y 4 (Sección 100): Calle 80 -> Kennedy elimina referencias obsoletas; seguimiento de antigüedad conserva incidente seleccionado', async () => {
  const store = crearUrbanIncidentStore();
  store.upsertDynamic({
    incident_id: 'idu_calle80_94',
    category: 'roadworks',
    title: 'Obra IDU Calle 80 con carrera 94',
    description: 'Obra física en ejecución en calzada mixta.',
    location: { municipality: 'Bogotá', locality_code: '10', locality: 'Engativá', address: 'Calle 80 con Cra 94', latitude: 4.705, longitude: -74.104, precision: 'exact' },
    source: { name: 'IDU', type: 'official_api', official: true },
    event_started_at: '2026-12-01T12:00:00Z',
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });
  store.upsertDynamic({
    incident_id: 'ken_dano_01',
    category: 'pothole',
    title: 'Hundimiento vial en Castilla',
    description: 'Hundimiento en el carril derecho de la Av. Boyacá sector Castilla.',
    location: { municipality: 'Bogotá', locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', latitude: 4.641, longitude: -74.142, precision: 'exact' },
    source: { name: 'Secretaría Distrital de Movilidad', type: 'official_api', official: true },
    event_started_at: '2026-12-12T15:00:00Z',
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });

  const memoria = crearMemoria();
  const asistente = crearAsistente(null, { store, memoria });
  const sid = 'test_sync_c80_ken';

  // Turno 1: usuario tiene seleccionado el marcador de Calle 80 y pregunta por su antigüedad (Prueba 4)
  const r1 = await asistente(['¿Desde cuándo está esa obra?'], [], {
    sessionId: sid,
    forzarLocal: true,
    contexto: { selected_marker_id: 'idu_calle80_94', localidad: '10', nombre: 'Engativá' }
  });
  assert.ok(/Calle 80 con carrera 94/i.test(r1.display_response), 'Debe conservar el contexto del marcador en seguimiento');

  // Turno 2: usuario cambia a Kennedy (Prueba 3) -> debe limpiar el marcador obsoleto de Calle 80 y emitir map.clear.highlights
  const r2 = await asistente(['Ahora muéstrame los daños en Kennedy'], [], {
    sessionId: sid,
    forzarLocal: true,
    contexto: { selected_marker_id: 'idu_calle80_94', localidad: '10', nombre: 'Engativá' }
  });
  assert.equal(r2.replaces_previous_highlights, true);
  assert.ok(r2.map_events.some((e) => e.type === 'map.clear.highlights'), 'Debe emitir map.clear.highlights al cambiar de localidad');
  assert.ok(!/Calle 80/i.test(r2.display_response), 'No debe mencionar el marcador obsoleto de Calle 80');
  assert.ok(/Kennedy|Castilla|Hundimiento/i.test(r2.display_response));
  assert.notEqual(r2.contexto.selected_incident_id, 'idu_calle80_94');
});

test('Prueba 8 (Sección 95 y 100): Obra vial de Enel sin evidencia de corte NO se clasifica como apagón; obra EAAB sin corte NO es corte de agua', () => {
  const enelPmt = clasificarIntervencionServicios({
    econ: 'ENEL-COLOMBIA',
    contratista: 'DELTEC S.A.',
    tipoAfectacion: 'CIERRE TOTAL DE ANDEN Y CIERRE EN CALZADA',
    descripcion: 'CIERRE TOTAL DE ANDEN Y CIERRE EN CALZADA. Horario: 24 HORAS.'
  });
  assert.equal(enelPmt.category, 'road_closure');
  assert.equal(enelPmt.panel_category, 'movilidad');
  assert.notEqual(enelPmt.category, 'power_outage');
  assert.notEqual(enelPmt.ui_category, 'luz');
  assert.equal(enelPmt.supply_impact, 'no_outage_reported');

  const eaabPmt = clasificarIntervencionServicios({
    econ: 'EAAB',
    contratista: 'CONSORCIO',
    tipoAfectacion: 'CIERRE DE UN CARRIL',
    descripcion: 'CIERRE DE UN CARRIL. Horario: 24 HORAS.'
  });
  assert.equal(eaabPmt.category, 'road_closure');
  assert.equal(eaabPmt.panel_category, 'movilidad');
  assert.notEqual(eaabPmt.ui_category, 'agua');

  // En cambio, si SÍ hay evidencia explícita de apagón, sí se clasifica como power_outage
  const enelApagonReal = clasificarIntervencionServicios({
    econ: 'ENEL-COLOMBIA',
    tipoAfectacion: 'Suspensión del servicio eléctrico por daño en transformador'
  });
  assert.equal(enelApagonReal.category, 'power_outage');
  assert.equal(enelApagonReal.panel_category, 'electricidad');
});

test('Prueba 9 (Sección 95 y 100): Proyecto IDU en factibilidad o estudios/diseños NO se presenta como cierre vial activo', () => {
  assert.equal(clasificarEtapaProyecto('Factibilidad (en ejecución)'), 'study_or_design');
  assert.equal(clasificarEtapaProyecto('Estudios y diseños (en ejecución)'), 'study_or_design');
  assert.equal(clasificarEtapaProyecto('Prefactibilidad (en ejecución)'), 'study_or_design');
  assert.equal(clasificarEtapaProyecto('Obras (en ejecución)'), 'construction');

  const store = crearUrbanIncidentStore();
  store.upsertDynamic({
    incident_id: 'idu_factibilidad_1',
    category: 'roadworks',
    title: 'Intersección Calle 80 Portal 80',
    description: 'Factibilidad (en ejecución). Contrato: Sin Dato.',
    location: { municipality: 'Bogotá', locality_code: '10', locality: 'Engativá', latitude: 4.71, longitude: -74.11, precision: 'exact' },
    source: { name: 'IDU', type: 'official_api', official: true },
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });
  store.upsertDynamic({
    incident_id: 'idu_obra_fisica_1',
    category: 'roadworks',
    title: 'Reforzamiento puente Av. Boyacá',
    description: 'Obras (en ejecución). Contrato: IDU-1826-2021.',
    location: { municipality: 'Bogotá', locality_code: '10', locality: 'Engativá', latitude: 4.69, longitude: -74.08, precision: 'exact' },
    source: { name: 'IDU', type: 'official_api', official: true },
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });

  const visibles = store.query({ locality: '10' });
  assert.equal(visibles.length, 1, 'El proyecto en factibilidad debe quedar fuera de los obstáculos físicos activos');
  assert.equal(visibles[0].incident_id, 'idu_obra_fisica_1');

  // Sección 89: resumen ciudadano conciso sin contratos/radicados en la vista inicial
  const { summary_brief, admin_details } = formatearResumenCiudadano(visibles[0]);
  assert.ok(!/IDU-1826-2021/.test(summary_brief), 'El número de contrato debe ir en admin_details para "Ver más"');
  assert.equal(admin_details.contrato, 'IDU-1826-2021');
});

test('Sección 96: Consulta de recorrido hacia Universidad Nacional por vía contextual pide origen/sentido sin inventar ubicación', () => {
  const res = evaluarRecorridoHaciaDestino({
    query: 'Voy a la Universidad Nacional por esta misma vía. ¿Qué me encontraré más adelante?',
    activeRoad: { road_id: 'av_nqs', road_name: 'Avenida NQS' },
    incidents: []
  });
  assert.equal(res.destination?.display_name, 'Universidad Nacional de Colombia');
  assert.equal(res.used_contextual_road, true);
  assert.equal(res.corridor?.road_name, 'Avenida NQS');
  assert.equal(res.needs_origin_or_direction, true);
  assert.equal(res.routing_mode, 'corridor_only_no_turn_by_turn_router');
  assert.ok(res.disclaimer.includes('no dispone de un motor de enrutamiento'));
});
