const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildSuveConfig } = require('../suve/config');
const { geolocalizarTexto } = require('../services/geo');
const { clasificarDeterminista } = require('../services/puie');
const { crearAlmacenIncidentesSqlite } = require('../services/almacen-incidentes');
const { crearUrbanIncidentStore, ESTADO_OPERATIVO, POLITICAS_TEMPORALES } = require('../services/incidentes');
const { crearConectoresOficiales } = require('../paudc/connectors');
const { crearEjecutorHerramientas } = require('../services/herramientas');
const { crearMemoria } = require('../services/memoria');

test('Sección 32: feature flag SERAPH_ELEVENLABS_ENABLED=0 aísla ElevenLabs sin desestabilizar Gemini + Lorenzo', () => {
  const cfgOff = buildSuveConfig({
    SERAPH_ELEVENLABS_ENABLED: '0',
    ELEVENLABS_API_KEY: 'sk_should_be_ignored',
    ELEVENLABS_VOICE_ID: 'voice_123'
  });
  assert.equal(cfgOff.elevenlabs.apiKey, '');
  assert.equal(cfgOff.providers.sttPrimary, 'gemini');
  assert.equal(cfgOff.providers.ttsPrimary, 'lorenzo');

  const cfgOn = buildSuveConfig({
    SERAPH_ELEVENLABS_ENABLED: '1',
    ELEVENLABS_API_KEY: 'sk_active',
    ELEVENLABS_VOICE_ID: 'voice_123'
  });
  assert.equal(cfgOn.elevenlabs.apiKey, 'sk_active');
  assert.equal(cfgOn.providers.sttPrimary, 'elevenlabs');
  assert.equal(cfgOn.providers.ttsPrimary, 'elevenlabs');
});

test('Sección 33 y 36: geolocalización por corredores viales + clasificador ampliado (accidentes, huecos, obras, incendios)', () => {
  const geoNqs = geolocalizarTexto('Cierre total de la av. NQS entre la av. Primero de Mayo y la calle 8 sur');
  assert.equal(geoNqs.locality, 'Puente Aranda');
  assert.equal(geoNqs.precision, 'corridor');

  const geoDorado = geolocalizarTexto('Fuerte congestión cerca al Aeropuerto El Dorado por accidente');
  assert.equal(geoDorado.locality, 'Fontibón');
  assert.equal(geoDorado.precision, 'corridor');

  assert.equal(clasificarDeterminista('Grave accidente de tránsito en la Autopista Norte con calle 170')?.category, 'traffic_accident');
  assert.equal(clasificarDeterminista('Reportan enorme hueco y hundimiento en la vía en Kennedy')?.category, 'pothole');
  assert.equal(clasificarDeterminista('Inician nuevos frentes de obra del IDU en la Avenida 68')?.category, 'roadworks');
  assert.equal(clasificarDeterminista('Bomberos controlan incendio estructural en Suba')?.category, 'fire');
  assert.equal(clasificarDeterminista('Reportan fuga de gas en edificio de Chapinero')?.category, 'gas_leak');
  assert.equal(clasificarDeterminista('Especial: Bogotá celebra temporada navideña con obras teatrales'), null);
  assert.equal(clasificarDeterminista('Bomberos destruyeron 1.600 kilos de pólvora incautada en Bogotá'), null);
});

test('Sección 38, 39, 40 y 41: SQLite WAL persistente multiproceso, recuperación tras reinicio, políticas temporales y capa infraestructura separada', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilas-paudc-'));
  const dbPath = path.join(tmpDir, 'test_urban.db');
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  let now = t0;

  try {
    // Proceso 1 (simula PAUDC escribiendo)
    const dbA = crearAlmacenIncidentesSqlite({ dbPath, reloj: () => now });
    const storeA = crearUrbanIncidentStore({ persistencia: dbA, reloj: () => now });

    // Proceso 2 (simula server.js escuchando cambios)
    const dbB = crearAlmacenIncidentesSqlite({ dbPath, reloj: () => now });
    const storeB = crearUrbanIncidentStore({ persistencia: dbB, reloj: () => now });
    const sseEvents = [];
    storeB.onChange((ev) => sseEvents.push(ev));

    // Insertar un accidente (caduca a las 6h) y un hueco persistente (caduca a las 168h)
    storeA.upsertDynamic({
      incident_id: 'acc_test_1',
      source_event_id: 'evt_acc_1',
      category: 'traffic_accident',
      title: 'Accidente vial en Avenida Boyacá',
      description: 'Choque entre dos vehículos.',
      location: { locality_code: '08', locality: 'Kennedy', latitude: 4.62, longitude: -74.14, precision: 'exact' },
      source: { name: 'Caracol Radio Bogotá', type: 'news', official: false },
      event_started_at: new Date(t0).toISOString(),
      operational_status: ESTADO_OPERATIVO.ACTIVO
    });
    storeA.upsertDynamic({
      incident_id: 'pothole_test_1',
      source_event_id: 'evt_pot_1',
      category: 'pothole',
      title: 'Hueco profundo en Avenida Primero de Mayo',
      description: 'Daño vial reportado.',
      location: { locality_code: '08', locality: 'Kennedy', latitude: 4.618, longitude: -74.139, precision: 'exact' },
      source: { name: 'El Tiempo Bogotá', type: 'news', official: false },
      event_started_at: new Date(t0).toISOString(),
      operational_status: ESTADO_OPERATIVO.ACTIVO
    });

    // Capa independiente de estado de pavimento IDU (NO debe aparecer en incidentes activos)
    dbA.saveInfrastructureSegments([{
      segment_id: 'idu_seg_99',
      locality_code: '08',
      locality: 'Kennedy',
      road_type: 'Arterial',
      surface_condition: 'MALO',
      pci_index: 32,
      length_km: 0.4,
      latitude: 4.625,
      longitude: -74.15
    }]);

    // Sincronización incremental de Proceso 2 (server.js) -> emite evento para SSE
    const synced = storeB.sincronizarDesdeDb();
    assert.equal(synced.length, 2);
    assert.ok(sseEvents.some((e) => e.type === 'db_sync'));

    const activeB = storeB.query({ locality: '08' });
    assert.equal(activeB.length, 2, 'La capa de pavimento IDU jamás debe mezclarse como incidente activo');
    assert.equal(dbB.queryInfrastructure({ localityCode: '08' }).length, 1);

    // Bloqueos de planificador previenen ejecuciones duplicadas concurrentes
    assert.equal(dbA.acquireJobLock('mobility_realtime', 'worker_A', 60_000), true);
    assert.equal(dbB.acquireJobLock('mobility_realtime', 'worker_B', 60_000), false);
    dbA.completeJob('mobility_realtime', { status: 'ok', summary: { n: 2 } });
    assert.equal(dbB.acquireJobLock('mobility_realtime', 'worker_B', 60_000), true);

    dbA.close();
    dbB.close();

    // Proceso 3 (simula reinicio completo 24 horas después)
    now = t0 + 24 * 3600 * 1000;
    const dbC = crearAlmacenIncidentesSqlite({ dbPath, reloj: () => now });
    const storeC = crearUrbanIncidentStore({ persistencia: dbC, reloj: () => now });

    // A las 24h: el accidente (TTL 6h) está CADUCADO (jamás RESUELTO), mientras el hueco (TTL 168h) sigue ACTIVO
    const accAfter24h = storeC.getById('acc_test_1');
    const potAfter24h = storeC.getById('pothole_test_1');
    assert.equal(accAfter24h.operational_status, ESTADO_OPERATIVO.CADUCADO);
    assert.notEqual(accAfter24h.operational_status, ESTADO_OPERATIVO.RESUELTO, 'Caducado nunca equivale a resuelto');
    assert.equal(potAfter24h.operational_status, ESTADO_OPERATIVO.ACTIVO);
    assert.equal(potAfter24h.layer, 'persistent_damage');

    // A los 10 días (240h): incluso el hueco pasa a CADUCADO, jamás se marca automáticamente como RESUELTO
    now = t0 + 240 * 3600 * 1000;
    const potAfter10d = storeC.getById('pothole_test_1');
    assert.equal(potAfter10d.operational_status, ESTADO_OPERATIVO.CADUCADO);
    assert.notEqual(potAfter10d.operational_status, ESTADO_OPERATIVO.RESUELTO);
    assert.equal(POLITICAS_TEMPORALES.pothole.reviewMinutes, 1440);
    dbC.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Sección 35 y 42: conectores SIMUR/Waze y herramientas cognitivas de SERAPH (timeline, categorías, cobertura)', async () => {
  const db = crearAlmacenIncidentesSqlite({ dbPath: ':memory:' });
  const store = crearUrbanIncidentStore({ persistencia: db });
  const memoria = crearMemoria();

  // Simular SIMUR Semáforos con 1 falla y luego 0 fallas (debe cerrarla oficialmente)
  let semCall = 0;
  const mockFetch = async (url) => {
    if (url.includes('SEM_FALLAS_TIEMPO_REAL')) {
      semCall += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          features: semCall === 1 ? [{
            attributes: { OBJECTID: 1, ID: '1946', DIRECCION: 'KR 47 X CL 201', LOCALIDAD: 'SUBA', ESTADO_DE_LA_INTERSECCION: 'APAGADA', TIEMPO_TRANSCURRIDO: '02:15:00' },
            geometry: { x: -74.0448, y: 4.7796 }
          }] : []
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const conectores = crearConectoresOficiales({ store, pedir: mockFetch });
  const r1 = await conectores.recolectarSemaforosFallas();
  assert.equal(r1.ok, true);
  assert.equal(r1.inserted, 1);

  // Waze sin URL configurada reporta requerimiento institucional sin fallar
  const wazeOff = await conectores.recolectarWazeForCities();
  assert.equal(wazeOff.unconfigured, true);

  // Añadir segmento pavimento IDU y un hueco en Kennedy
  db.saveInfrastructureSegments([{
    segment_id: 'idu_k1', locality_code: '08', locality: 'Kennedy', road_type: 'Arterial', surface_condition: 'FALLADO', pci_index: 18
  }]);
  store.upsertDynamic({
    incident_id: 'pot_k1', category: 'pothole', title: 'Hueco en Castilla', description: 'Cráter en calzada',
    location: { locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', precision: 'neighborhood' },
    source: { name: 'Citytv', type: 'news', official: false }, operational_status: ESTADO_OPERATIVO.ACTIVO
  });

  // Probar herramientas ampliadas de SERAPH (Sección 42)
  const ejecutor = crearEjecutorHerramientas({ store });
  const sesion = memoria.obtener('sess_paudc_test');
  const efectos = {};

  const tl = await ejecutor.ejecutar('get_recent_timeline', { hours: 2 }, { sesion, efectos, memoria });
  assert.equal(tl.ok, true);
  assert.equal(tl.total, 2);

  const catRes = await ejecutor.ejecutar('get_category_incidents', { category: 'huecos', locality: 'Kennedy' }, { sesion, efectos, memoria });
  assert.equal(catRes.ok, true);
  assert.equal(catRes.total, 1);
  assert.ok(catRes.infrastructure_layer_note.includes('IDU'), 'Debe diferenciar capa independiente de pavimento IDU');

  const covRes = await ejecutor.ejecutar('get_coverage_summary', { locality: 'Usaquén' }, { sesion, efectos, memoria });
  assert.equal(covRes.ok, true);
  assert.equal(covRes.coverage_status, 'low_coverage_or_no_records');
  assert.equal(covRes.focused_locality.locality, 'Usaquén');
  assert.equal(covRes.focused_locality.total, 0);

  // Segunda lectura SIMUR sin el semáforo fallado -> cierra oficialmente el incidente
  const r2 = await conectores.recolectarSemaforosFallas();
  assert.equal(r2.resolved, 1);
  assert.equal(store.getById('sdm_sem_1946').operational_status, ESTADO_OPERATIVO.RESUELTO);
  db.close();
});
