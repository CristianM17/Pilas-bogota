// PAUDC — Conectores oficiales y verificados para Bogotá (Sección 35).
// Todos los endpoints fueron sondeados y verificados en vivo (accesibilidad, campos, vigencia temporal y licencia).
// Nunca presenta capas históricas vencidas (ej. espejo Waze SIMUR sep-2026 o Bomberos oct-2026) como incidentes activos.

const { reverseGeocode, geolocalizarTexto, getLocalityMeta } = require('../services/geo');
const {
  VERIFICACION,
  ESTADO_OPERATIVO,
  mapearCategoriaUi,
  clasificarEtapaProyecto,
  clasificarIntervencionServicios
} = require('../services/incidentes');
const { LOCALIDADES } = require('../services/localidades');

const USER_AGENT = 'PilasBogota-PAUDC/2.0 (monitoreo-urbano-civico)';

function fechaHoyBogota(reloj = Date.now) {
  const d = new Date(reloj() - 5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function puntoMedioGeometria(geom) {
  if (!geom) return { lat: null, lng: null, geojson: null };
  if (Number.isFinite(geom.x) && Number.isFinite(geom.y)) {
    return { lat: geom.y, lng: geom.x, geojson: { type: 'Point', coordinates: [geom.x, geom.y] } };
  }
  if (Array.isArray(geom.paths) && geom.paths[0]?.length) {
    const line = geom.paths[0];
    const mid = line[Math.floor(line.length / 2)];
    return { lat: mid[1], lng: mid[0], geojson: { type: 'LineString', coordinates: line.slice(0, 40) } };
  }
  if (Array.isArray(geom.rings) && geom.rings[0]?.length) {
    const ring = geom.rings[0];
    let sx = 0; let sy = 0;
    for (const pt of ring) { sx += pt[0]; sy += pt[1]; }
    return { lat: sy / ring.length, lng: sx / ring.length, geojson: { type: 'Polygon', coordinates: [ring.slice(0, 40)] } };
  }
  return { lat: null, lng: null, geojson: null };
}

function resolverUbicacionOficial(lat, lng, localidadTexto = '', direccion = '') {
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    const rev = reverseGeocode(lat, lng);
    if (rev) {
      return {
        municipality: 'Bogotá',
        locality_code: rev.locality_code,
        locality: rev.locality,
        neighborhood: rev.neighborhood,
        address: direccion || null,
        latitude: lat,
        longitude: lng,
        precision: 'exact'
      };
    }
  }
  const meta = getLocalityMeta(localidadTexto) || geolocalizarTexto(`${direccion} ${localidadTexto}`);
  return {
    municipality: 'Bogotá',
    locality_code: meta?.locality_code || '',
    locality: meta?.locality || (localidadTexto || null),
    neighborhood: meta?.neighborhood || null,
    address: direccion || null,
    latitude: Number.isFinite(lat) ? lat : (meta?.latitude ?? null),
    longitude: Number.isFinite(lng) ? lng : (meta?.longitude ?? null),
    precision: Number.isFinite(lat) && Number.isFinite(lng) ? 'exact' : (meta?.locality_code ? 'locality' : 'city')
  };
}

function isoDesdeEpoch(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1_000_000_000_000) return null;
  return new Date(n).toISOString();
}

function balancearPorLocalidad(features, getLoc, maxTotal = 60, maxPorLocalidad = 4) {
  const cuentas = new Map();
  const elegidos = [];
  for (const f of features) {
    const key = String(getLoc(f) || 'OTRA').toUpperCase();
    const cur = cuentas.get(key) || 0;
    if (cur >= maxPorLocalidad) continue;
    cuentas.set(key, cur + 1);
    elegidos.push(f);
    if (elegidos.length >= maxTotal) break;
  }
  return elegidos;
}

function crearConectoresOficiales({ store, obtenerCortes = null, pedir = fetch, reloj = Date.now, env = process.env, registrarSalud = () => {} } = {}) {

  async function fetchJson(url, timeoutMs = 10000) {
    const res = await pedir(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json?.error) throw new Error(json.error.message || `ArcGIS error ${json.error.code}`);
    return json;
  }

  /**
   * 1) SDM — Semáforos con fallas en tiempo real (APAGADA / INTERMITENTE / FALLA)
   * Verificado LIVE: sig.simur.gov.co (1,746 intersecciones monitoreadas, actualización continua).
   */
  async function recolectarSemaforosFallas() {
    const meta = { id: 'sdm_semaforos_fallas', name: 'SDM Semáforos en Tiempo Real (SIMUR)', source_type: 'official_api', official: true, interval_ms: 3 * 60_000 };
    const t0 = reloj();
    try {
      const url = "https://sig.simur.gov.co/arcgis/rest/services/Subdireccion_Semaforizacion/SEM_FALLAS_TIEMPO_REAL/FeatureServer/0/query?where=ESTADO_DE_LA_INTERSECCION+%3C%3E+%27EN+SERVICIO%27&outFields=*&outSR=4326&resultRecordCount=120&f=json";
      const json = await fetchJson(url);
      const features = Array.isArray(json.features) ? json.features : [];
      const activosIds = new Set();
      let inserted = 0;

      for (const f of features) {
        const a = f.attributes || {};
        const pt = puntoMedioGeometria(f.geometry);
        const idExt = a.ID || a.EXTERNO || a.OBJECTID;
        const incidentId = `sdm_sem_${idExt}`;
        activosIds.add(incidentId);
        const estadoSem = String(a.ESTADO_DE_LA_INTERSECCION || 'FALLA').trim();
        const direccion = String(a.DIRECCION || '').trim();
        const loc = resolverUbicacionOficial(pt.lat, pt.lng, a.LOCALIDAD, direccion);
        const tiempo = a.TIEMPO_TRANSCURRIDO ? `Tiempo reportado en falla: ${a.TIEMPO_TRANSCURRIDO}.` : '';

        const res = store.upsertDynamic({
          incident_id: incidentId,
          source_event_id: String(idExt),
          category: 'traffic_light',
          ui_category: 'danos',
          subcategory: `Semáforo ${estadoSem.toLowerCase()}`,
          layer: 'incident',
          title: `Semáforo ${estadoSem.toLowerCase()} en ${direccion || loc.locality || 'Bogotá'}`,
          description: `Intersección semafórica reportada en estado ${estadoSem} por la Subdirección de Semaforización (SDM). ${tiempo}`.trim(),
          location: { ...loc, geometry: pt.geojson },
          source: {
            name: 'Secretaría Distrital de Movilidad (SIMUR — Semaforización)',
            type: 'official_api',
            url: 'https://www.movilidadbogota.gov.co/',
            official: true
          },
          retrieved_at: new Date(reloj()).toISOString(),
          last_verified_at: new Date(reloj()).toISOString(),
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: VERIFICACION.OFICIAL,
          confidence: 0.98,
          is_test_data: false
        });
        if (res.action === 'inserted') inserted += 1;
      }

      const resueltos = store.marcarAusentesComoResueltos('sdm_sem_', activosIds, { sourceOfficial: true });
      registrarSalud(meta, {
        connected: true,
        latency_ms: reloj() - t0,
        records_acquired: inserted,
        last_incident_at: features.length ? new Date(reloj()).toISOString() : null
      });
      return { ok: true, total: features.length, inserted, resolved: resueltos };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * 2) SDM PMT — Cierres y Obras de Servicios Públicos Vigentes Hoy (EAAB, Enel, Gas Natural, ETB)
   * Capas 1 (puntual) y 3 (tramo vial) de PMT/Publicacion_Vigentes_Provisional.
   */
  async function recolectarPmtServiciosPublicos() {
    const meta = { id: 'sdm_pmt_servicios', name: 'SDM PMT — Obras Servicios Públicos (EAAB/Enel/Gas)', source_type: 'official_api', official: true, interval_ms: 30 * 60_000 };
    const t0 = reloj();
    try {
      const hoy = fechaHoyBogota(reloj);
      const where = encodeURIComponent(`FINI <= TIMESTAMP '${hoy} 23:59:59' AND FFIN >= TIMESTAMP '${hoy} 00:00:00'`);
      const [p1, p3] = await Promise.all([
        fetchJson(`https://sig.simur.gov.co/arcgis/rest/services/PMT/Publicacion_Vigentes_Provisional/MapServer/1/query?where=${where}&outFields=*&outSR=4326&resultRecordCount=80&f=json`).catch(() => ({ features: [] })),
        fetchJson(`https://sig.simur.gov.co/arcgis/rest/services/PMT/Publicacion_Vigentes_Provisional/MapServer/3/query?where=${where}&outFields=*&outSR=4326&resultRecordCount=80&f=json`).catch(() => ({ features: [] }))
      ]);
      const combined = [...(p1.features || []), ...(p3.features || [])];
      const elegidos = balancearPorLocalidad(combined, (f) => f.attributes?.LOCA, 50, 4);
      let inserted = 0;

      for (const f of elegidos) {
        const a = f.attributes || {};
        const pt = puntoMedioGeometria(f.geometry);
        const econ = String(a.ECON || a.CONT || 'Servicios Públicos').trim();
        let dir = [a.DINI, a.DFIN && a.DFIN !== 'N/A' ? `hasta ${a.DFIN}` : ''].filter(Boolean).join(' ').trim();
        if (/^["']?\s*-?\d+\.\d+\s+-?\d+\.\d+\s*["']?$/.test(dir)) dir = '';
        const tafe = String(a.TAFE || 'Cierre vial por intervención de servicios públicos').trim();
        const loc = resolverUbicacionOficial(pt.lat, pt.lng, a.LOCA, dir);

        // Sección 95: La entidad ejecutora (Enel / EAAB) NO determina automáticamente que exista apagón o corte de agua.
        const sem = clasificarIntervencionServicios({
          econ,
          contratista: a.CONT || '',
          tipoAfectacion: tafe,
          descripcion: `${tafe} ${a.OBSE || ''}`
        });
        const cid = a.CID || a.OBJECTID;
        const lugarTitulo = dir || loc.neighborhood || loc.locality || 'Bogotá';
        const avisoSinCorte = sem.supply_impact === 'no_outage_reported'
          ? ' Sin reporte de suspensión del servicio domiciliario en el PMT.'
          : '';

        const res = store.upsertDynamic({
          incident_id: `sdm_pmt_sp_${cid}`,
          source_event_id: `pmt_sp_${cid}`,
          category: sem.category,
          ui_category: sem.ui_category,
          panel_category: sem.panel_category,
          responsible_entity: sem.responsible_entity,
          supply_impact: sem.supply_impact,
          secondary_categories: sem.secondary_categories,
          subcategory: `Intervención vial (${sem.responsible_entity})`,
          layer: 'scheduled',
          title: `Cierre vial por intervención de ${sem.responsible_entity} en ${lugarTitulo}`,
          description: `${tafe}.${avisoSinCorte} Horario de cierre: ${a.HCIE || a.HTRA || 'según PMT'}. Contratista: ${a.CONT || 'N/D'}. Radicado SDM: ${a.RSDM || 'vigente'}.`,
          location: { ...loc, geometry: pt.geojson },
          source: {
            name: 'Secretaría Distrital de Movilidad (PMT — Servicios Públicos)',
            type: 'official_api',
            url: 'https://www.movilidadbogota.gov.co/cierres-y-programacion-en',
            official: true
          },
          event_started_at: isoDesdeEpoch(a.FINI),
          published_at: isoDesdeEpoch(a.FINI),
          expected_resolution_at: isoDesdeEpoch(a.FFIN),
          retrieved_at: new Date(reloj()).toISOString(),
          last_verified_at: new Date(reloj()).toISOString(),
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: VERIFICACION.OFICIAL,
          confidence: 0.96,
          is_test_data: false
        });
        if (res.action === 'inserted') inserted += 1;
      }

      registrarSalud(meta, {
        connected: true,
        latency_ms: reloj() - t0,
        records_acquired: inserted,
        last_incident_at: elegidos.length ? new Date(reloj()).toISOString() : null
      });
      return { ok: true, fetched: combined.length, stored: elegidos.length, inserted };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * 3) SDM PMT — Cierres Vigentes de Infraestructura Vial y Metro Línea 1 + Desvíos por Obra
   * Prioriza CIERRE TOTAL y contratos públicos (IDU, Metro, UMV) balanceados en las 20 localidades.
   */
  async function recolectarPmtCierresYMetro() {
    const meta = { id: 'sdm_pmt_cierres_metro', name: 'SDM PMT — Cierres Viales, Obras y Metro', source_type: 'official_api', official: true, interval_ms: 45 * 60_000 };
    const t0 = reloj();
    try {
      const hoy = fechaHoyBogota(reloj);
      const whereInfra = encodeURIComponent(`FINI <= TIMESTAMP '${hoy} 23:59:59' AND FFIN >= TIMESTAMP '${hoy} 00:00:00' AND (TAFE LIKE '%CIERRE TOTAL%' OR NCON LIKE 'IDU%' OR NCON LIKE 'UMV%')`);
      const whereMetro = encodeURIComponent(`FINI <= TIMESTAMP '${hoy} 23:59:59' AND FFIN >= TIMESTAMP '${hoy} 00:00:00'`);

      const [infra, metro] = await Promise.all([
        fetchJson(`https://sig.simur.gov.co/arcgis/rest/services/PMT/Publicacion_Vigentes_Provisional/MapServer/0/query?where=${whereInfra}&outFields=*&outSR=4326&resultRecordCount=120&f=json`).catch(() => ({ features: [] })),
        fetchJson(`https://sig.simur.gov.co/arcgis/rest/services/PMT/PMT_Metro_Publicacion_Vigentes_Provisional/MapServer/0/query?where=${whereMetro}&outFields=*&outSR=4326&resultRecordCount=80&f=json`).catch(() => ({ features: [] }))
      ]);

      const elegidosInfra = balancearPorLocalidad(infra.features || [], (f) => f.attributes?.LOCA, 45, 3);
      const elegidosMetro = balancearPorLocalidad(metro.features || [], (f) => f.attributes?.LOCA, 25, 3);
      let inserted = 0;

      const ingerir = (features, prefijo, esMetro) => {
        for (const f of features) {
          const a = f.attributes || {};
          const pt = puntoMedioGeometria(f.geometry);
          const dir = [a.DINI, a.DFIN && a.DFIN !== 'N/A' ? `hasta ${a.DFIN}` : ''].filter(Boolean).join(' ').trim();
          const tafe = String(a.TAFE || 'Cierre vial autorizado por obra').trim();
          const loc = resolverUbicacionOficial(pt.lat, pt.lng, a.LOCA, dir);
          const cid = a.CID || a.OBJECTID;
          const esCierreTotal = /CIERRE TOTAL/i.test(tafe);

          const res = store.upsertDynamic({
            incident_id: `${prefijo}_${cid}`,
            source_event_id: `${prefijo}_${cid}`,
            category: esCierreTotal ? 'road_closure' : 'roadworks',
            ui_category: 'danos',
            subcategory: esMetro ? 'Cierre vigente Metro Línea 1' : (esCierreTotal ? 'Cierre vial total autorizado' : 'Intervención vial autorizada'),
            layer: esCierreTotal ? 'incident' : 'persistent_damage',
            title: `${esMetro ? 'Obra Metro Línea 1' : (esCierreTotal ? 'Cierre total vial' : 'Obra vial vigente')} en ${dir || loc.locality || 'Bogotá'}`,
            description: `${tafe}. Horario cierre: ${a.HCIE || a.HTRA || 'N/D'}. Contrato: ${a.NCON || 'N/D'} (${a.CONT || 'N/D'}).`,
            location: { ...loc, geometry: pt.geojson },
            source: {
              name: esMetro ? 'Secretaría Distrital de Movilidad (PMT Metro)' : 'Secretaría Distrital de Movilidad (PMT Infraestructura)',
              type: 'official_api',
              url: 'https://www.movilidadbogota.gov.co/cierres-y-programacion-en',
              official: true
            },
            event_started_at: isoDesdeEpoch(a.FINI),
            published_at: isoDesdeEpoch(a.FINI),
            expected_resolution_at: isoDesdeEpoch(a.FFIN),
            retrieved_at: new Date(reloj()).toISOString(),
            last_verified_at: new Date(reloj()).toISOString(),
            operational_status: ESTADO_OPERATIVO.ACTIVO,
            verification_status: VERIFICACION.OFICIAL,
            confidence: 0.96,
            is_test_data: false
          });
          if (res.action === 'inserted') inserted += 1;
        }
      };

      ingerir(elegidosInfra, 'sdm_pmt_inf', false);
      ingerir(elegidosMetro, 'sdm_pmt_metro', true);

      registrarSalud(meta, {
        connected: true,
        latency_ms: reloj() - t0,
        records_acquired: inserted,
        last_incident_at: (elegidosInfra.length + elegidosMetro.length) ? new Date(reloj()).toISOString() : null
      });
      return { ok: true, infra: elegidosInfra.length, metro: elegidosMetro.length, inserted };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * 4) IDU SIGIDU — Obras Puntuales en Ejecución (capa 25) + Capa Independiente de Estado de Malla Vial (capa 36)
   * Cumple Sección 40: el estado del pavimento (capa 36) se almacena en `infrastructure_layer` separada,
   * jamás mezclado como hueco individual activo.
   */
  async function recolectarIduObrasYEstadoPavimento() {
    const metaObras = { id: 'idu_obras_ejecucion', name: 'IDU SIGIDU — Obras en Ejecución', source_type: 'official_api', official: true, interval_ms: 6 * 3600_000 };
    const metaPav = { id: 'idu_estado_malla_vial', name: 'IDU SIGIDU — Capa Estado Malla Vial (Infraestructura)', source_type: 'infrastructure_layer', official: true, interval_ms: 12 * 3600_000 };
    const out = { obras: null, pavimento: null };

    // 4a. Obras Puntuales en Ejecución Física (Sección 95: excluir estudios, diseños y factibilidad)
    const t0 = reloj();
    try {
      const url = "https://webidu.idu.gov.co/servergis1/rest/services/DTE/SIGIDU/MapServer/25/query?where=PUBLICAR%3D%27S%27+AND+ETAPA_ACTUAL_PROYECTO+LIKE+%27%25Obra%25%27&outFields=*&outSR=4326&resultRecordCount=60&f=json";
      const json = await fetchJson(url, 12000);
      const features = Array.isArray(json.features) ? json.features : [];
      let inserted = 0;
      let skippedPlanning = 0;

      for (const f of features) {
        const a = f.attributes || {};
        const etapa = String(a.ETAPA_ACTUAL_PROYECTO || '').trim();
        const stageClass = clasificarEtapaProyecto(etapa, a.NOMBRE_OBRA_IDU || '');
        if (stageClass === 'study_or_design') {
          skippedPlanning += 1;
          store.persistencia?.recordRejected?.('idu_obras_ejecucion', 'project_stage_not_physical_work', a.NOMBRE_OBRA_IDU || etapa);
          continue;
        }
        const pt = puntoMedioGeometria(f.geometry);
        const loc = resolverUbicacionOficial(pt.lat, pt.lng, '', a.NOMBRE_OBRA_IDU || '');
        const pid = a.ID_PROYECTO || a.OBJECTID;
        const tipoProy = String(a.TIPO_PROYECTO || 'Infraestructura vial').trim();
        const res = store.upsertDynamic({
          incident_id: `idu_obra_${pid}`,
          source_event_id: String(pid),
          category: 'roadworks',
          ui_category: 'danos',
          panel_category: 'danos',
          responsible_entity: 'Instituto de Desarrollo Urbano (IDU)',
          project_stage: 'construction',
          subcategory: `Obra física IDU (${tipoProy})`,
          layer: 'persistent_damage',
          title: String(a.NOMBRE_OBRA_IDU || 'Obra IDU en ejecución').trim(),
          description: `Obra física de ${tipoProy.toLowerCase()} en ejecución (${etapa || 'construcción'}). Contrato: ${a.NRO_CONTRATO || 'N/D'}. Proyecto: ${a.PROYECTO_PDD || a.SUBSISTEMA_PDD || 'Infraestructura vial'}.`,
          location: { ...loc, geometry: pt.geojson },
          source: {
            name: 'Instituto de Desarrollo Urbano (IDU — SIGIDU)',
            type: 'official_api',
            url: 'https://www.idu.gov.co/',
            official: true
          },
          event_started_at: isoDesdeEpoch(a.FECHA_INICIO),
          expected_resolution_at: isoDesdeEpoch(a.FECHA_FIN),
          retrieved_at: new Date(reloj()).toISOString(),
          last_verified_at: new Date(reloj()).toISOString(),
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: VERIFICACION.OFICIAL,
          confidence: 0.96,
          is_test_data: false
        });
        if (res.action === 'inserted') inserted += 1;
      }
      registrarSalud(metaObras, { connected: true, latency_ms: reloj() - t0, records_acquired: inserted, records_rejected: skippedPlanning, last_incident_at: features.length ? new Date(reloj()).toISOString() : null });
      out.obras = { ok: true, count: features.length, inserted, skippedPlanning };
    } catch (err) {
      registrarSalud(metaObras, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      out.obras = { ok: false, error: err.message };
    }

    // 4b. Capa independiente de Estado de Malla Vial (Sección 40)
    const t1 = reloj();
    try {
      const url = "https://webidu.idu.gov.co/servergis1/rest/services/DTE/SIGIDU/MapServer/36/query?where=ESTAASHTO+IN+(%27MALO%27%2C%27FALLADO%27)+AND+TIPOMALLAEST555%3D%27Arterial%27&outFields=OBJECTID,PK_ID_CALZADA,CIV,LOCEST,TIPOMALLAEST555,KMCAINDEST,INDEST,ESTAASHTO&outSR=4326&resultRecordCount=120&f=json";
      const json = await fetchJson(url, 14000);
      const features = Array.isArray(json.features) ? json.features : [];
      const segments = features.map((f) => {
        const a = f.attributes || {};
        const pt = puntoMedioGeometria(f.geometry);
        const code = a.LOCEST ? String(a.LOCEST).padStart(2, '0') : '';
        const locObj = LOCALIDADES.find((l) => l.codigo === code);
        return {
          segment_id: `idu_calz_${a.PK_ID_CALZADA || a.OBJECTID}`,
          locality_code: code,
          locality: locObj?.nombre || null,
          road_type: a.TIPOMALLAEST555 || 'Arterial',
          surface_condition: a.ESTAASHTO || 'MALO',
          pci_index: Number.isFinite(Number(a.INDEST)) ? Number(a.INDEST) : null,
          length_km: Number.isFinite(Number(a.KMCAINDEST)) ? Number(a.KMCAINDEST) : null,
          latitude: pt.lat,
          longitude: pt.lng,
          geometry: pt.geojson,
          source_name: 'IDU — Estado Superficial Malla Vial (SIGIDU)',
          source_url: 'https://datosabiertos.bogota.gov.co/dataset/estado-superficial-bogota-d-c'
        };
      });
      if (store.persistencia && segments.length) {
        store.persistencia.saveInfrastructureSegments(segments);
      }
      registrarSalud(metaPav, { connected: true, latency_ms: reloj() - t1, records_acquired: segments.length });
      out.pavimento = { ok: true, segments: segments.length };
    } catch (err) {
      registrarSalud(metaPav, { connected: false, latency_ms: reloj() - t1, last_error: err.message });
      out.pavimento = { ok: false, error: err.message };
    }

    return out;
  }

  /**
   * 5) IDIGER — SAB Sensores en Vivo: Lluvias (5), Niveles de Cauces (3) y Vientos Fuertes (8).
   */
  async function recolectarSabSensores() {
    const out = {};

    // Lluvias (tipo 5)
    const metaLl = { id: 'sab_idiger_lluvias', name: 'SAB IDIGER (Lluvias en vivo)', source_type: 'official_api', official: true, interval_ms: 5 * 60_000 };
    const tLl = reloj();
    try {
      const json = await fetchJson('https://app.sab.gov.co/sab/ServletTipoSensores?idtiposensor=5');
      const estaciones = Array.isArray(json.TipoSensores) ? json.TipoSensores : [];
      let alerts = 0;
      for (const est of estaciones) {
        const lectura = Number(est.VALORLECTURA || 0);
        const acumulado = Number(est.ACUMULADODIA || 0);
        if (lectura < 2.5 && acumulado < 25.0) continue;
        const lat = Number(est.LATITUD); const lng = Number(est.LONGITUD);
        const loc = resolverUbicacionOficial(lat, lng, est.LOCALIDAD, est.ESTACION);
        const fLect = est.FECHALECTURA ? new Date(String(est.FECHALECTURA).replace(' ', 'T') + '-05:00') : null;
        const iso = fLect && Number.isFinite(fLect.getTime()) ? fLect.toISOString() : new Date(reloj()).toISOString();
        store.upsertDynamic({
          incident_id: `sab_lluvia_${est.IDESTACION}`,
          source_event_id: `lluvia_${est.IDESTACION}`,
          category: acumulado >= 40 || lectura >= 7 ? 'flood' : 'heavy_rain_alert',
          ui_category: 'agua',
          subcategory: 'Alerta de lluvia intensa SAB',
          title: `Lluvia intensa en estación ${est.ESTACION} (${loc.locality || est.LOCALIDAD || 'Bogotá'})`,
          description: `Lectura SAB IDIGER: ${lectura} mm/min, acumulado del día ${acumulado} mm.`,
          location: loc,
          source: { name: 'IDIGER — Sistema de Alerta de Bogotá (SAB)', type: 'official_api', url: 'https://app.sab.gov.co/sab/lluvias.htm', official: true },
          event_started_at: iso, published_at: iso, last_verified_at: iso,
          operational_status: ESTADO_OPERATIVO.ACTIVO, verification_status: VERIFICACION.OFICIAL, is_test_data: false
        });
        alerts += 1;
      }
      registrarSalud(metaLl, { connected: true, latency_ms: reloj() - tLl, records_acquired: alerts, last_incident_at: alerts ? new Date(reloj()).toISOString() : null });
      out.lluvias = { ok: true, stations: estaciones.length, alerts };
    } catch (err) {
      registrarSalud(metaLl, { connected: false, latency_ms: reloj() - tLl, last_error: err.message });
      out.lluvias = { ok: false, error: err.message };
    }

    // Niveles de cauces (tipo 3)
    const metaNiv = { id: 'sab_idiger_niveles', name: 'SAB IDIGER (Niveles de cauces)', source_type: 'official_api', official: true, interval_ms: 5 * 60_000 };
    const tNiv = reloj();
    try {
      const json = await fetchJson('https://app.sab.gov.co/sab/ServletTipoSensores?idtiposensor=3');
      const estaciones = Array.isArray(json.TipoSensores) ? json.TipoSensores : [];
      let alerts = 0;
      for (const est of estaciones) {
        const valor = Number(est.VALORLECTURA); const alto = Number(est.NIVELALTO); const desborde = Number(est.NIVELDESBORDAMIENTO);
        if (!Number.isFinite(valor)) continue;
        const superaAlto = Number.isFinite(alto) && alto > 0 && valor >= alto;
        const superaDesborde = Number.isFinite(desborde) && desborde > 0 && valor >= desborde;
        if (!superaAlto && !superaDesborde) continue;
        const loc = resolverUbicacionOficial(Number(est.LATITUD), Number(est.LONGITUD), est.LOCALIDAD, est.TITULO || est.ESTACION);
        const fLect = est.FECHALECTURA ? new Date(String(est.FECHALECTURA).replace(' ', 'T') + '-05:00') : null;
        const iso = fLect && Number.isFinite(fLect.getTime()) ? fLect.toISOString() : new Date(reloj()).toISOString();
        store.upsertDynamic({
          incident_id: `sab_nivel_${est.IDESTACION}`,
          source_event_id: `nivel_${est.IDESTACION}`,
          category: superaDesborde ? 'flood' : 'river_level_alert',
          ui_category: 'agua',
          subcategory: superaDesborde ? 'Alerta de desbordamiento' : 'Nivel alto en cauce',
          title: `Nivel elevado en ${est.TITULO || est.ESTACION} (${loc.locality || est.LOCALIDAD || 'Bogotá'})`,
          description: `Nivel registrado: ${valor} m${superaDesborde ? ` (supera desbordamiento ${desborde} m)` : ` (supera nivel alto ${alto} m)`}.`,
          location: loc,
          source: { name: 'IDIGER — Sistema de Alerta de Bogotá (SAB)', type: 'official_api', url: 'https://app.sab.gov.co/sab/niveles.htm', official: true },
          event_started_at: iso, published_at: iso, last_verified_at: iso,
          operational_status: ESTADO_OPERATIVO.ACTIVO, verification_status: VERIFICACION.OFICIAL, is_test_data: false
        });
        alerts += 1;
      }
      registrarSalud(metaNiv, { connected: true, latency_ms: reloj() - tNiv, records_acquired: alerts, last_incident_at: alerts ? new Date(reloj()).toISOString() : null });
      out.niveles = { ok: true, stations: estaciones.length, alerts };
    } catch (err) {
      registrarSalud(metaNiv, { connected: false, latency_ms: reloj() - tNiv, last_error: err.message });
      out.niveles = { ok: false, error: err.message };
    }

    // Vientos fuertes / vendavales (tipo 8)
    const metaVi = { id: 'sab_idiger_vientos', name: 'SAB IDIGER (Vientos / Vendavales)', source_type: 'official_api', official: true, interval_ms: 5 * 60_000 };
    const tVi = reloj();
    try {
      const json = await fetchJson('https://app.sab.gov.co/sab/ServletTipoSensores?idtiposensor=8');
      const estaciones = Array.isArray(json.TipoSensores) ? json.TipoSensores : [];
      let alerts = 0;
      for (const est of estaciones) {
        const velMs = Number(est.VALORLECTURA || 0);
        if (!Number.isFinite(velMs) || velMs < 10.0) continue; // >= 36 km/h (alerta de ráfagas / caída de árboles)
        const loc = resolverUbicacionOficial(Number(est.LATITUD), Number(est.LONGITUD), est.LOCALIDAD, est.ESTACION);
        const fLect = est.FECHALECTURA ? new Date(String(est.FECHALECTURA).replace(' ', 'T') + '-05:00') : null;
        const iso = fLect && Number.isFinite(fLect.getTime()) ? fLect.toISOString() : new Date(reloj()).toISOString();
        store.upsertDynamic({
          incident_id: `sab_viento_${est.IDESTACION}`,
          source_event_id: `viento_${est.IDESTACION}`,
          category: 'wind_alert',
          ui_category: 'danos',
          subcategory: 'Alerta de vientos fuertes SAB',
          title: `Vientos fuertes (${(velMs * 3.6).toFixed(0)} km/h) en ${est.ESTACION} (${loc.locality || 'Bogotá'})`,
          description: `Estación meteorológica SAB IDIGER registra ${velMs} m/s (${(velMs * 3.6).toFixed(1)} km/h); precaución por posible caída de árboles o redes.`,
          location: loc,
          source: { name: 'IDIGER — Sistema de Alerta de Bogotá (SAB)', type: 'official_api', url: 'https://app.sab.gov.co/sab/', official: true },
          event_started_at: iso, published_at: iso, last_verified_at: iso,
          operational_status: ESTADO_OPERATIVO.ACTIVO, verification_status: VERIFICACION.OFICIAL, is_test_data: false
        });
        alerts += 1;
      }
      registrarSalud(metaVi, { connected: true, latency_ms: reloj() - tVi, records_acquired: alerts, last_incident_at: alerts ? new Date(reloj()).toISOString() : null });
      out.vientos = { ok: true, stations: estaciones.length, alerts };
    } catch (err) {
      registrarSalud(metaVi, { connected: false, latency_ms: reloj() - tVi, last_error: err.message });
      out.vientos = { ok: false, error: err.message };
    }

    return out;
  }

  /**
   * 6) Waze for Cities Partner Feed (Opcional y autorizado por convenio institucional — Sección 35).
   * Requiere `WAZE_FOR_CITIES_FEED_URL` de Waze Partner Hub (`format=1` JSON). Nunca usa endpoints no autorizados.
   */
  async function recolectarWazeForCities() {
    const meta = { id: 'waze_for_cities', name: 'Waze for Cities (Partner Feed)', source_type: 'mobility_partner', official: false, interval_ms: 2 * 60_000 };
    const feedUrl = String(env.WAZE_FOR_CITIES_FEED_URL || '').trim();
    if (!feedUrl) {
      registrarSalud(meta, {
        connected: false,
        latency_ms: 0,
        last_error: 'Requiere convenio institucional Waze for Cities (WAZE_FOR_CITIES_FEED_URL no configurada)'
      });
      return { ok: false, unconfigured: true };
    }
    const t0 = reloj();
    try {
      const json = await fetchJson(feedUrl, 9000);
      const alerts = Array.isArray(json.alerts) ? json.alerts : [];
      let inserted = 0;
      const mapTipo = {
        ACCIDENT: 'traffic_accident',
        ROAD_CLOSED: 'road_closure',
        HAZARD_ON_ROAD_POT_HOLE: 'pothole',
        HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT: 'traffic_light',
        HAZARD_ON_ROAD_CONSTRUCTION: 'roadworks',
        HAZARD_WEATHER_FLOOD: 'flood',
        HAZARD_ON_ROAD_OBJECT: 'road_damage'
      };
      for (const al of alerts.slice(0, 80)) {
        const cat = mapTipo[al.subtype] || mapTipo[al.type];
        if (!cat) continue;
        const lat = Number(al.location?.y); const lng = Number(al.location?.x);
        const loc = resolverUbicacionOficial(lat, lng, '', al.street || '');
        const iso = isoDesdeEpoch(al.pubMillis) || new Date(reloj()).toISOString();
        const res = store.upsertDynamic({
          incident_id: `waze_${al.uuid}`,
          source_event_id: String(al.uuid),
          category: cat,
          ui_category: mapearCategoriaUi(cat),
          subcategory: al.subtype || al.type,
          title: `${al.subtype || al.type} en ${al.street || loc.locality || 'Bogotá'}`,
          description: al.reportDescription || `Alerta reportada vía Waze for Cities (confiabilidad ${al.reliability ?? 'N/D'}/10).`,
          location: loc,
          source: { name: 'Waze for Cities (Partner autorizado)', type: 'mobility_partner', url: 'https://www.waze.com/wazeforcities/', official: false },
          event_started_at: iso, published_at: iso, last_verified_at: new Date(reloj()).toISOString(),
          operational_status: ESTADO_OPERATIVO.ACTIVO,
          verification_status: (al.reliability || 0) >= 8 ? VERIFICACION.CORROBORADO : VERIFICACION.PENDIENTE,
          confidence: Math.min(0.92, 0.5 + (Number(al.reliability || 5) / 20)),
          is_test_data: false
        });
        if (res.action === 'inserted') inserted += 1;
      }
      registrarSalud(meta, { connected: true, latency_ms: reloj() - t0, records_acquired: inserted, last_incident_at: alerts.length ? new Date(reloj()).toISOString() : null });
      return { ok: true, fetched: alerts.length, inserted };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * 7) Elsu (referencial cortes EAAB / Enel)
   */
  async function recolectarElsu() {
    const meta = { id: 'elsu', name: 'Elsu (Cortes EAAB / Enel)', source_type: 'elsu', official: false, interval_ms: 30 * 60_000 };
    if (!obtenerCortes) return { ok: false, skipped: true };
    const t0 = reloj();
    try {
      const datos = await obtenerCortes();
      const valido = datos && ['ok', 'vacio', 'desactualizado'].includes(datos.estado);
      if (valido) {
        store.sincronizarCortesElsu(datos);
        const cnt = datos.cortes?.length || 0;
        registrarSalud(meta, { connected: true, latency_ms: reloj() - t0, records_acquired: cnt, last_incident_at: cnt ? new Date(reloj()).toISOString() : null });
        return { ok: true, estado: datos.estado, count: cnt };
      }
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: `Estado Elsu: ${datos?.estado || 'error'}` });
      return { ok: false, count: 0 };
    } catch (err) {
      registrarSalud(meta, { connected: false, latency_ms: reloj() - t0, last_error: err.message });
      return { ok: false, error: err.message };
    }
  }

  return {
    recolectarSemaforosFallas,
    recolectarPmtServiciosPublicos,
    recolectarPmtCierresYMetro,
    recolectarIduObrasYEstadoPavimento,
    recolectarSabSensores,
    recolectarWazeForCities,
    recolectarElsu
  };
}

module.exports = { crearConectoresOficiales, puntoMedioGeometria, resolverUbicacionOficial };
