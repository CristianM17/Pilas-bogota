const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveGeographicEntity } = require('../services/geo');
const {
  resolvePoi,
  parseRoadSegmentQuery,
  evaluarInterseccionIncidente,
  ESTADO_VERIFICACION_VIA
} = require('../services/vias-poi');
const { crearUrbanIncidentStore, ESTADO_OPERATIVO, VERIFICACION } = require('../services/incidentes');
const { crearEjecutorHerramientas } = require('../services/herramientas');
const { crearMemoria } = require('../services/memoria');

test('Sección 56: Universidad de los Andes se resuelve como POI institucional (nunca confundida con barrios Los Andes)', () => {
  const poi = resolvePoi('Quiero llegar a la Universidad de los Andes');
  assert.ok(poi);
  assert.equal(poi.display_name, 'Universidad de los Andes');
  assert.equal(poi.locality, 'Santa Fe');
  assert.ok(poi.access_roads.includes('Carrera Séptima'));

  const geo = resolveGeographicEntity('Quiero ir a la Universidad de los Andes por una calle principal');
  assert.equal(geo.status, 'resolved');
  assert.equal(geo.primary.type, 'poi');
  assert.equal(geo.primary.display_name, 'Universidad de los Andes');
});

test('Sección 54 y 55: Caso de regresión histórico NQS (12–14 dic 2026) detecta cierre en tramo y excluye obras lejanas en Bosa', async () => {
  // Reloj fijado dentro del periodo de vigencia (13 dic 2026 02:00 -05:00 = 07:00 UTC)
  const relojPrueba = () => Date.parse('2026-12-13T07:00:00Z');
  const store = crearUrbanIncidentStore({ reloj: relojPrueba });
  const memoria = crearMemoria({ reloj: relojPrueba });

  // Incidente 1: cierre total publicado por Portal Bogotá para el tramo consultado
  store.upsertDynamic({
    incident_id: 'reg_nqs_primero_mayo',
    category: 'road_closure',
    title: 'Cierre total de la av. NQS entre av. Primero de Mayo y la calle 8 sur',
    description: 'Cierre total programado desde el 12 de diciembre a las 10:00 p. m. hasta el 14 de diciembre a las 4:00 a. m.',
    location: { municipality: 'Bogotá', locality_code: '16', locality: 'Puente Aranda', precision: 'corridor' },
    source: {
      name: 'Bogota.gov.co',
      type: 'official_bulletin',
      url: 'https://bogota.gov.co/mi-ciudad/movilidad/2026-12/cierre-total-de-la-av-nqs-entre-av-primero-de-mayo-y-la-calle-8-sur',
      official: true
    },
    event_started_at: '2026-12-12T22:00:00-05:00',
    expected_resolution_at: '2026-12-14T04:00:00-05:00',
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });

  // Incidente 2: obra en la MISMA avenida NQS pero en otro sector lejano (Bosa) -> NO debe contaminar el tramo
  store.upsertDynamic({
    incident_id: 'reg_nqs_bosa',
    category: 'roadworks',
    title: 'Intersección Autopista Sur (NQS) con Av. Bosa',
    description: 'Obra vial en ejecución en Bosa.',
    location: { municipality: 'Bogotá', locality_code: '07', locality: 'Bosa', latitude: 4.5930, longitude: -74.1650, precision: 'exact' },
    source: { name: 'IDU', type: 'official_api', official: true },
    operational_status: ESTADO_OPERATIVO.ACTIVO,
    verification_status: VERIFICACION.OFICIAL
  });

  const ejecutor = crearEjecutorHerramientas({ store, reloj: relojPrueba });
  const sesion = memoria.obtener('sess_nqs_reg');
  const efectos = { ui_actions: [], map_events: [], incidents: [] };

  const res = await ejecutor.ejecutar('check_road_segment', {
    query: 'Quiero pasar por la avenida NQS entre la avenida Primero de Mayo y la calle Ocho Sur',
    search_if_empty: false
  }, { sesion, efectos, memoria });

  assert.equal(res.ok, true);
  assert.equal(res.road_segment.road_name, 'Avenida NQS');
  assert.equal(res.road_segment.start_intersection, 'Avenida Primero de Mayo');
  assert.equal(res.road_segment.end_intersection, 'Calle 8 Sur');
  assert.equal(res.road_verification_status, ESTADO_VERIFICACION_VIA.CIERRE_VIGENTE_CRONOGRAMA);
  assert.equal(res.direct_count, 1, 'Debe detectar el cierre del tramo y excluir la obra de Bosa');
  assert.equal(res.direct_incidents[0].incident_id, 'reg_nqs_primero_mayo');
  assert.equal(res.excluded_other_sector_count, 1, 'Debe reportar la exclusión de la obra en Bosa');
  assert.ok(efectos.map_events.some((e) => e.type === 'map.focus.road_segment'));
  assert.ok(efectos.map_events.some((e) => e.type === 'map.show.incident_cards'));
});

test('Sección 55 y 57: Avenida Suba entre 84A y 84C sin incidentes NO se declara habilitada', async () => {
  const store = crearUrbanIncidentStore();
  const memoria = crearMemoria();
  const ejecutor = crearEjecutorHerramientas({ store });
  const sesion = memoria.obtener('sess_suba_seg');
  const efectos = { ui_actions: [], map_events: [], incidents: [] };

  const seg = parseRoadSegmentQuery('Necesito pasar por la avenida Suba entre la carrera 84A y la 84C');
  assert.equal(seg.road_name, 'Avenida Suba');
  assert.equal(seg.start_intersection, 'Carrera 84A');
  assert.equal(seg.end_intersection, 'Carrera 84C');
  assert.equal(evaluarInterseccionIncidente(seg, {
    title: 'Obra en Calle 80',
    location: { locality_code: '12', precision: 'exact', latitude: 4.673, longitude: -74.072 }
  }).relation, 'unrelated');

  const res = await ejecutor.ejecutar('check_road_segment', {
    query: 'Necesito pasar por la avenida Suba entre la carrera 84A y la 84C',
    search_if_empty: false
  }, { sesion, efectos, memoria });

  assert.equal(res.ok, true);
  assert.equal(res.direct_count, 0);
  assert.equal(res.road_verification_status, ESTADO_VERIFICACION_VIA.SIN_AFECTACIONES_REGISTRADAS);
  assert.notEqual(res.road_verification_status, ESTADO_VERIFICACION_VIA.HABILITADA_VERIFICADA);
  assert.ok(res.negative_result_disclaimer.includes('NO confirma'));
});
