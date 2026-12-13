// Persistent Urban Incident Store — SQLite WAL multiproceso (`node:sqlite`, nativo en Node 24+).
// Comparte datos de forma ACID entre el recolector autónomo (PAUDC) y el servidor web/SERAPH (server.js),
// conservando todos los incidentes, capa de infraestructura independiente, salud de fuentes,
// registros rechazados, bloqueos del planificador y heartbeats tras reinicios.
// Equivalente PostgreSQL + PostGIS documentado en `sql/postgis_urban_incidents.sql`.

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'pilas_urban.db');

function parseJsonSafe(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function crearAlmacenIncidentesSqlite({ dbPath = DEFAULT_DB_PATH, reloj = Date.now } = {}) {
  const esMemoria = dbPath === ':memory:';
  if (!esMemoria) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (!esMemoria) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS urban_incidents (
      incident_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      ui_category TEXT NOT NULL,
      subcategory TEXT,
      layer TEXT NOT NULL DEFAULT 'incident',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      municipality TEXT NOT NULL DEFAULT 'Bogotá',
      locality_code TEXT NOT NULL DEFAULT '',
      locality TEXT,
      neighborhood TEXT,
      address TEXT,
      latitude REAL,
      longitude REAL,
      geometry_json TEXT,
      geographic_precision TEXT NOT NULL DEFAULT 'city',
      source_name TEXT NOT NULL,
      source_url TEXT,
      source_type TEXT NOT NULL,
      source_official INTEGER NOT NULL DEFAULT 0,
      source_event_id TEXT,
      sources_json TEXT NOT NULL DEFAULT '[]',
      event_started_at TEXT,
      published_at TEXT,
      first_detected_at TEXT NOT NULL,
      last_detected_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL,
      expected_resolution_at TEXT,
      next_review_at TEXT,
      operational_status TEXT NOT NULL DEFAULT 'unknown',
      verification_status TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.5,
      contradiction_detected INTEGER NOT NULL DEFAULT 0,
      is_test_data INTEGER NOT NULL DEFAULT 0,
      confirmations_json TEXT NOT NULL DEFAULT '{"sigue":0,"resuelto":0}',
      legacy_id TEXT,
      has_photo INTEGER NOT NULL DEFAULT 0,
      updated_seq INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_ui_loc_cat ON urban_incidents(locality_code, category, operational_status);
    CREATE INDEX IF NOT EXISTS idx_ui_source_event ON urban_incidents(source_type, source_event_id);
    CREATE INDEX IF NOT EXISTS idx_ui_updated_seq ON urban_incidents(updated_seq);
    CREATE INDEX IF NOT EXISTS idx_ui_detected ON urban_incidents(last_detected_at);

    CREATE TABLE IF NOT EXISTS infrastructure_layer (
      segment_id TEXT PRIMARY KEY,
      locality_code TEXT,
      locality TEXT,
      road_type TEXT,
      surface_condition TEXT NOT NULL,
      pci_index REAL,
      length_km REAL,
      latitude REAL,
      longitude REAL,
      geometry_json TEXT,
      source_name TEXT NOT NULL,
      source_url TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_infra_loc ON infrastructure_layer(locality_code, surface_condition);

    CREATE TABLE IF NOT EXISTS source_health (
      source_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      official INTEGER NOT NULL DEFAULT 0,
      connected INTEGER NOT NULL DEFAULT 0,
      last_success_at TEXT,
      last_attempt_at TEXT,
      last_incident_at TEXT,
      last_error TEXT,
      latency_ms INTEGER,
      records_acquired INTEGER NOT NULL DEFAULT 0,
      records_rejected INTEGER NOT NULL DEFAULT 0,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      next_run_at TEXT,
      interval_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS scheduler_jobs (
      job_name TEXT PRIMARY KEY,
      locked_by TEXT,
      locked_until INTEGER DEFAULT 0,
      last_run_at TEXT,
      next_run_at TEXT,
      last_status TEXT,
      last_summary_json TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      backoff_level INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS rejected_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      reason TEXT NOT NULL,
      detected_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collector_heartbeat (
      worker_id TEXT PRIMARY KEY,
      pid INTEGER,
      mode TEXT,
      started_at TEXT NOT NULL,
      last_heartbeat_at TEXT NOT NULL,
      cycles_completed INTEGER NOT NULL DEFAULT 0,
      last_backfill_at TEXT,
      status TEXT NOT NULL DEFAULT 'running'
    );

    CREATE TABLE IF NOT EXISTS meta_kv (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
  `);

  function nextSeq() {
    const row = db.prepare("SELECT CAST(v AS INTEGER) AS n FROM meta_kv WHERE k = 'seq'").get();
    const next = (row ? row.n : 0) + 1;
    db.prepare("INSERT INTO meta_kv(k, v) VALUES ('seq', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(next));
    return next;
  }

  function currentSeq() {
    const row = db.prepare("SELECT CAST(v AS INTEGER) AS n FROM meta_kv WHERE k = 'seq'").get();
    return row ? row.n : 0;
  }

  function rowToIncident(r) {
    if (!r) return null;
    const sources = parseJsonSafe(r.sources_json, []);
    const primarySource = {
      name: r.source_name,
      type: r.source_type,
      url: r.source_url || null,
      official: Boolean(r.source_official),
      published_at: r.published_at || null,
      retrieved_at: r.last_detected_at || r.first_detected_at
    };
    return {
      incident_id: r.incident_id,
      category: r.category,
      ui_category: r.ui_category,
      subcategory: r.subcategory || r.category,
      layer: r.layer || 'incident',
      title: r.title,
      description: r.description || '',
      location: {
        municipality: r.municipality || 'Bogotá',
        locality_code: r.locality_code || '',
        locality: r.locality || null,
        neighborhood: r.neighborhood || null,
        address: r.address || null,
        latitude: Number.isFinite(r.latitude) ? r.latitude : null,
        longitude: Number.isFinite(r.longitude) ? r.longitude : null,
        geometry: parseJsonSafe(r.geometry_json, null),
        precision: r.geographic_precision || 'city'
      },
      source: primarySource,
      source_event_id: r.source_event_id || null,
      sources: sources.length ? sources : [primarySource],
      event_started_at: r.event_started_at || null,
      published_at: r.published_at || null,
      first_detected_at: r.first_detected_at,
      last_detected_at: r.last_detected_at,
      retrieved_at: r.last_detected_at,
      last_verified_at: r.last_verified_at,
      expected_resolution_at: r.expected_resolution_at || null,
      next_review_at: r.next_review_at || null,
      operational_status: r.operational_status,
      verification_status: r.verification_status,
      confidence: Number.isFinite(r.confidence) ? r.confidence : 0.5,
      contradiction_detected: Boolean(r.contradiction_detected),
      is_test_data: Boolean(r.is_test_data),
      confirmations: parseJsonSafe(r.confirmations_json, { sigue: 0, resuelto: 0 }),
      legacy_id: r.legacy_id || null,
      has_photo: Boolean(r.has_photo),
      updated_seq: r.updated_seq || 0
    };
  }

  const stmtUpsertInc = db.prepare(`
    INSERT INTO urban_incidents (
      incident_id, category, ui_category, subcategory, layer, title, description,
      municipality, locality_code, locality, neighborhood, address,
      latitude, longitude, geometry_json, geographic_precision,
      source_name, source_url, source_type, source_official, source_event_id, sources_json,
      event_started_at, published_at, first_detected_at, last_detected_at, last_verified_at,
      expected_resolution_at, next_review_at, operational_status, verification_status,
      confidence, contradiction_detected, is_test_data, confirmations_json, legacy_id, has_photo, updated_seq
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(incident_id) DO UPDATE SET
      category = excluded.category,
      ui_category = excluded.ui_category,
      subcategory = excluded.subcategory,
      layer = excluded.layer,
      title = excluded.title,
      description = excluded.description,
      municipality = excluded.municipality,
      locality_code = excluded.locality_code,
      locality = excluded.locality,
      neighborhood = excluded.neighborhood,
      address = excluded.address,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      geometry_json = excluded.geometry_json,
      geographic_precision = excluded.geographic_precision,
      source_name = excluded.source_name,
      source_url = excluded.source_url,
      source_type = excluded.source_type,
      source_official = excluded.source_official,
      source_event_id = COALESCE(excluded.source_event_id, urban_incidents.source_event_id),
      sources_json = excluded.sources_json,
      event_started_at = COALESCE(excluded.event_started_at, urban_incidents.event_started_at),
      published_at = COALESCE(excluded.published_at, urban_incidents.published_at),
      last_detected_at = excluded.last_detected_at,
      last_verified_at = excluded.last_verified_at,
      expected_resolution_at = COALESCE(excluded.expected_resolution_at, urban_incidents.expected_resolution_at),
      next_review_at = excluded.next_review_at,
      operational_status = excluded.operational_status,
      verification_status = excluded.verification_status,
      confidence = excluded.confidence,
      contradiction_detected = excluded.contradiction_detected,
      is_test_data = excluded.is_test_data,
      confirmations_json = excluded.confirmations_json,
      legacy_id = COALESCE(excluded.legacy_id, urban_incidents.legacy_id),
      has_photo = excluded.has_photo,
      updated_seq = excluded.updated_seq
  `);

  function saveIncident(inc) {
    const seq = nextSeq();
    const ahora = new Date(reloj()).toISOString();
    const loc = inc.location || {};
    const src = inc.source || {};
    stmtUpsertInc.run(
      inc.incident_id,
      inc.category,
      inc.ui_category,
      inc.subcategory || inc.category,
      inc.layer || 'incident',
      inc.title,
      inc.description || '',
      loc.municipality || 'Bogotá',
      loc.locality_code || '',
      loc.locality || null,
      loc.neighborhood || null,
      loc.address || null,
      Number.isFinite(loc.latitude) ? loc.latitude : null,
      Number.isFinite(loc.longitude) ? loc.longitude : null,
      loc.geometry ? JSON.stringify(loc.geometry) : null,
      loc.precision || 'city',
      src.name || 'Fuente desconocida',
      src.url || null,
      src.type || 'news',
      src.official ? 1 : 0,
      inc.source_event_id || null,
      JSON.stringify(Array.isArray(inc.sources) ? inc.sources : [src]),
      inc.event_started_at || null,
      inc.published_at || null,
      inc.first_detected_at || inc.retrieved_at || ahora,
      inc.last_detected_at || inc.retrieved_at || ahora,
      inc.last_verified_at || ahora,
      inc.expected_resolution_at || null,
      inc.next_review_at || null,
      inc.operational_status || 'unknown',
      inc.verification_status,
      Number.isFinite(inc.confidence) ? inc.confidence : 0.6,
      inc.contradiction_detected ? 1 : 0,
      inc.is_test_data ? 1 : 0,
      JSON.stringify(inc.confirmations || { sigue: 0, resuelto: 0 }),
      inc.legacy_id || null,
      inc.has_photo ? 1 : 0,
      seq
    );
    return seq;
  }

  function loadAllIncidents({ limit = 2500 } = {}) {
    const rows = db.prepare('SELECT * FROM urban_incidents ORDER BY updated_seq DESC LIMIT ?').all(limit);
    return rows.map(rowToIncident);
  }

  function loadIncidentsSinceSeq(seq = 0, limit = 300) {
    const rows = db.prepare('SELECT * FROM urban_incidents WHERE updated_seq > ? ORDER BY updated_seq ASC LIMIT ?').all(Number(seq) || 0, limit);
    return rows.map(rowToIncident);
  }

  function findBySourceEventId(sourceType, sourceEventId) {
    if (!sourceType || !sourceEventId) return null;
    const row = db.prepare('SELECT * FROM urban_incidents WHERE source_type = ? AND source_event_id = ? LIMIT 1').get(sourceType, String(sourceEventId));
    return rowToIncident(row);
  }

  function deleteIncidentsByPrefix(prefix) {
    db.prepare('DELETE FROM urban_incidents WHERE incident_id LIKE ?').run(`${prefix}%`);
    return nextSeq();
  }

  function pruneOldDynamic(maxRows = 1500) {
    const cnt = db.prepare("SELECT COUNT(*) AS n FROM urban_incidents WHERE source_type NOT IN ('citizen_report','demo')").get().n;
    if (cnt <= maxRows) return 0;
    const toDelete = cnt - maxRows;
    db.prepare(`
      DELETE FROM urban_incidents WHERE incident_id IN (
        SELECT incident_id FROM urban_incidents
        WHERE source_type NOT IN ('citizen_report','demo')
        ORDER BY CASE operational_status WHEN 'resolved' THEN 0 WHEN 'expired' THEN 1 WHEN 'stale' THEN 2 ELSE 3 END ASC,
                 last_detected_at ASC
        LIMIT ?
      )
    `).run(toDelete);
    return toDelete;
  }

  // Capa de infraestructura independiente (IDU / UMV estado superficial de la malla vial — Sección 40)
  const stmtInfra = db.prepare(`
    INSERT INTO infrastructure_layer (
      segment_id, locality_code, locality, road_type, surface_condition,
      pci_index, length_km, latitude, longitude, geometry_json, source_name, source_url, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(segment_id) DO UPDATE SET
      locality_code = excluded.locality_code,
      locality = excluded.locality,
      road_type = excluded.road_type,
      surface_condition = excluded.surface_condition,
      pci_index = excluded.pci_index,
      length_km = excluded.length_km,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      geometry_json = excluded.geometry_json,
      updated_at = excluded.updated_at
  `);

  function saveInfrastructureSegments(segments = []) {
    const ahora = new Date(reloj()).toISOString();
    db.exec('BEGIN');
    try {
      for (const s of segments) {
        stmtInfra.run(
          String(s.segment_id),
          s.locality_code || '',
          s.locality || null,
          s.road_type || 'Local',
          s.surface_condition || 'SIN DATO',
          Number.isFinite(s.pci_index) ? s.pci_index : null,
          Number.isFinite(s.length_km) ? s.length_km : null,
          Number.isFinite(s.latitude) ? s.latitude : null,
          Number.isFinite(s.longitude) ? s.longitude : null,
          s.geometry ? JSON.stringify(s.geometry) : null,
          s.source_name || 'IDU — Estado Malla Vial',
          s.source_url || null,
          s.updated_at || ahora
        );
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  function queryInfrastructure({ localityCode = '', condition = '', limit = 300 } = {}) {
    let sql = 'SELECT * FROM infrastructure_layer WHERE 1=1';
    const params = [];
    if (localityCode) { sql += ' AND locality_code = ?'; params.push(localityCode); }
    if (condition) { sql += ' AND UPPER(surface_condition) = UPPER(?)'; params.push(condition); }
    sql += ' ORDER BY pci_index ASC LIMIT ?';
    params.push(limit);
    return db.prepare(sql).all(...params).map((r) => ({
      segment_id: r.segment_id,
      locality_code: r.locality_code,
      locality: r.locality,
      road_type: r.road_type,
      surface_condition: r.surface_condition,
      pci_index: r.pci_index,
      length_km: r.length_km,
      latitude: r.latitude,
      longitude: r.longitude,
      geometry: parseJsonSafe(r.geometry_json, null),
      source_name: r.source_name,
      source_url: r.source_url,
      updated_at: r.updated_at
    }));
  }

  function infrastructureSummaryByLocality() {
    return db.prepare(`
      SELECT locality_code, locality, surface_condition, COUNT(*) AS segments, ROUND(SUM(COALESCE(length_km,0)), 2) AS total_km
      FROM infrastructure_layer
      GROUP BY locality_code, locality, surface_condition
      ORDER BY locality_code, surface_condition
    `).all();
  }

  // Salud persistente de conectores
  const stmtSource = db.prepare(`
    INSERT INTO source_health (
      source_id, name, source_type, official, connected, last_success_at, last_attempt_at,
      last_incident_at, last_error, latency_ms, records_acquired, records_rejected,
      consecutive_failures, next_run_at, interval_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET
      name = excluded.name,
      source_type = excluded.source_type,
      official = excluded.official,
      connected = excluded.connected,
      last_success_at = COALESCE(excluded.last_success_at, source_health.last_success_at),
      last_attempt_at = excluded.last_attempt_at,
      last_incident_at = COALESCE(excluded.last_incident_at, source_health.last_incident_at),
      last_error = excluded.last_error,
      latency_ms = excluded.latency_ms,
      records_acquired = source_health.records_acquired + excluded.records_acquired,
      records_rejected = source_health.records_rejected + excluded.records_rejected,
      consecutive_failures = excluded.consecutive_failures,
      next_run_at = COALESCE(excluded.next_run_at, source_health.next_run_at),
      interval_ms = COALESCE(excluded.interval_ms, source_health.interval_ms)
  `);

  function recordSourceHealth(id, info = {}) {
    const ahora = new Date(reloj()).toISOString();
    stmtSource.run(
      id,
      info.name || id,
      info.source_type || 'news',
      info.official ? 1 : 0,
      info.connected ? 1 : 0,
      info.connected ? (info.last_success_at || ahora) : null,
      ahora,
      info.last_incident_at || null,
      info.connected ? null : String(info.last_error || 'Error de conexión').slice(0, 200),
      Number.isFinite(info.latency_ms) ? Math.round(info.latency_ms) : null,
      Math.max(0, Number(info.records_acquired || 0)),
      Math.max(0, Number(info.records_rejected || 0)),
      Math.max(0, Number(info.consecutive_failures || 0)),
      info.next_run_at || null,
      Number.isFinite(info.interval_ms) ? info.interval_ms : null
    );
  }

  function listSourceHealth() {
    return db.prepare('SELECT * FROM source_health ORDER BY official DESC, source_id ASC').all().map((r) => ({
      id: r.source_id,
      nombre: r.name,
      tipo: r.source_type,
      oficial: Boolean(r.official),
      conectada: Boolean(r.connected),
      ultimaActualizacion: r.last_success_at,
      ultimoIntento: r.last_attempt_at,
      ultimoIncidente: r.last_incident_at,
      ultimoError: r.last_error,
      latenciaMs: r.latency_ms,
      registrosAdquiridos: r.records_acquired,
      registrosRechazados: r.records_rejected,
      fallosConsecutivos: r.consecutive_failures,
      proximaEjecucion: r.next_run_at,
      intervaloMs: r.interval_ms
    }));
  }

  // Registro auditable de descartes y motivos (Sección 43)
  function recordRejected(sourceId, title, reason) {
    const ahora = new Date(reloj()).toISOString();
    db.prepare('INSERT INTO rejected_records(source_id, title, reason, detected_at) VALUES (?, ?, ?, ?)').run(
      String(sourceId || 'unknown'),
      String(title || '').slice(0, 180),
      String(reason || 'unclassified').slice(0, 60),
      ahora
    );
    // Mantener ventana acotada (últimos 400 descartes)
    db.prepare('DELETE FROM rejected_records WHERE id NOT IN (SELECT id FROM rejected_records ORDER BY id DESC LIMIT 400)').run();
  }

  function rejectedSummary() {
    const byReason = db.prepare('SELECT reason, COUNT(*) AS total FROM rejected_records GROUP BY reason ORDER BY total DESC').all();
    const recent = db.prepare('SELECT source_id, title, reason, detected_at FROM rejected_records ORDER BY id DESC LIMIT 15').all();
    return { byReason, recent };
  }

  // Bloqueo persistente de jobs del planificador autónomo (evita ejecuciones concurrentes duplicadas)
  function acquireJobLock(jobName, workerId, ttlMs = 120_000) {
    const now = reloj();
    const until = now + ttlMs;
    const row = db.prepare('SELECT locked_by, locked_until FROM scheduler_jobs WHERE job_name = ?').get(jobName);
    if (row && row.locked_until > now && row.locked_by !== workerId) {
      return false;
    }
    db.prepare(`
      INSERT INTO scheduler_jobs(job_name, locked_by, locked_until)
      VALUES (?, ?, ?)
      ON CONFLICT(job_name) DO UPDATE SET locked_by = excluded.locked_by, locked_until = excluded.locked_until
    `).run(jobName, workerId, until);
    return true;
  }

  function completeJob(jobName, { status = 'ok', summary = {}, nextRunAt = null, backoffLevel = 0 } = {}) {
    const ahora = new Date(reloj()).toISOString();
    db.prepare(`
      INSERT INTO scheduler_jobs(job_name, locked_by, locked_until, last_run_at, next_run_at, last_status, last_summary_json, run_count, backoff_level)
      VALUES (?, NULL, 0, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(job_name) DO UPDATE SET
        locked_by = NULL,
        locked_until = 0,
        last_run_at = excluded.last_run_at,
        next_run_at = excluded.next_run_at,
        last_status = excluded.last_status,
        last_summary_json = excluded.last_summary_json,
        run_count = scheduler_jobs.run_count + 1,
        backoff_level = excluded.backoff_level
    `).run(jobName, ahora, nextRunAt, status, JSON.stringify(summary), backoffLevel);
  }

  function listJobs() {
    return db.prepare('SELECT * FROM scheduler_jobs ORDER BY job_name ASC').all().map((r) => ({
      job_name: r.job_name,
      locked_by: r.locked_until > reloj() ? r.locked_by : null,
      last_run_at: r.last_run_at,
      next_run_at: r.next_run_at,
      last_status: r.last_status,
      last_summary: parseJsonSafe(r.last_summary_json, null),
      run_count: r.run_count,
      backoff_level: r.backoff_level
    }));
  }

  // Heartbeat del recolector autónomo (PAUDC)
  function writeHeartbeat({ workerId, pid = process.pid, mode = 'daemon', startedAt, cyclesCompleted = 0, lastBackfillAt = null, status = 'running' }) {
    const ahora = new Date(reloj()).toISOString();
    db.prepare(`
      INSERT INTO collector_heartbeat(worker_id, pid, mode, started_at, last_heartbeat_at, cycles_completed, last_backfill_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(worker_id) DO UPDATE SET
        pid = excluded.pid,
        mode = excluded.mode,
        last_heartbeat_at = excluded.last_heartbeat_at,
        cycles_completed = excluded.cycles_completed,
        last_backfill_at = COALESCE(excluded.last_backfill_at, collector_heartbeat.last_backfill_at),
        status = excluded.status
    `).run(workerId, pid, mode, startedAt || ahora, ahora, cyclesCompleted, lastBackfillAt, status);
  }

  function getCollectorStatus() {
    const rows = db.prepare('SELECT * FROM collector_heartbeat ORDER BY last_heartbeat_at DESC LIMIT 5').all();
    const now = reloj();
    return rows.map((r) => {
      const ageMs = now - Date.parse(r.last_heartbeat_at);
      return {
        worker_id: r.worker_id,
        pid: r.pid,
        mode: r.mode,
        started_at: r.started_at,
        last_heartbeat_at: r.last_heartbeat_at,
        cycles_completed: r.cycles_completed,
        last_backfill_at: r.last_backfill_at,
        status: r.status === 'running' && ageMs > 5 * 60 * 1000 ? 'stale' : r.status,
        alive: r.status === 'running' && ageMs <= 5 * 60 * 1000
      };
    });
  }

  function close() {
    try { db.close(); } catch {}
  }

  return {
    dbPath,
    persistent: !esMemoria,
    saveIncident,
    loadAllIncidents,
    loadIncidentsSinceSeq,
    findBySourceEventId,
    deleteIncidentsByPrefix,
    pruneOldDynamic,
    currentSeq,
    saveInfrastructureSegments,
    queryInfrastructure,
    infrastructureSummaryByLocality,
    recordSourceHealth,
    listSourceHealth,
    recordRejected,
    rejectedSummary,
    acquireJobLock,
    completeJob,
    listJobs,
    writeHeartbeat,
    getCollectorStatus,
    close
  };
}

module.exports = { crearAlmacenIncidentesSqlite, DEFAULT_DB_PATH };
