#!/usr/bin/env node
// PILAS Autonomous Urban Data Collector — PAUDC (Secciones 34, 37, 44 y 45).
// Servicio autónomo independiente del navegador, la interfaz gráfica, las sesiones de SERAPH y server.js.
// Adquiere, clasifica, geolocaliza, verifica, deduplica y almacena incidentes urbanos de Bogotá en SQLite WAL
// (compartido en tiempo real con server.js y listo para PostgreSQL/PostGIS vía sql/postgis_urban_incidents.sql).
//
// Uso:
//   node paudc/collector.js              -> demonio autónomo persistente con planificador y recuperación tras reinicios
//   node paudc/collector.js --backfill   -> ejecuta backfill inicial autorizado (24–72h) + infraestructura y sale
//   node paudc/collector.js --once       -> ejecuta un ciclo completo una vez y sale

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch {}

const { crearAlmacenIncidentesSqlite, DEFAULT_DB_PATH } = require('../services/almacen-incidentes');
const { crearUrbanIncidentStore } = require('../services/incidentes');
const { crearIa } = require('../services/ia');
const { crearServicio } = require('../services/cortes');
const { crearPuie } = require('../services/puie');
const { crearConectoresOficiales } = require('./connectors');
const { crearMotorBusquedaUrbana } = require('./search-engine');

const LOG_PATH = path.join(__dirname, '..', 'data', 'paudc.log');

function log(level, msg, data = null) {
  const line = `${new Date().toISOString()} [PAUDC:${level}] ${msg}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, line + '\n', 'utf8');
  } catch {}
}

function crearRecolectorAutonomo({
  dbPath = process.env.PAUDC_DB_PATH || DEFAULT_DB_PATH,
  env = process.env,
  pedir = fetch,
  reloj = Date.now
} = {}) {
  const workerId = `paudc_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  const startedAt = new Date(reloj()).toISOString();
  let cyclesCompleted = 0;
  let lastBackfillAt = null;
  let stopped = false;
  const timers = [];

  const persistencia = crearAlmacenIncidentesSqlite({ dbPath, reloj });
  const store = crearUrbanIncidentStore({ persistencia, reloj });
  const ia = crearIa({ env, pedir });
  const { obtenerCortes } = crearServicio({ pedir, reloj });

  function registrarSalud(meta, st) {
    persistencia.recordSourceHealth(meta.id, {
      name: meta.name,
      source_type: meta.source_type,
      official: meta.official,
      connected: st.connected,
      last_success_at: st.connected ? new Date(reloj()).toISOString() : null,
      last_incident_at: st.last_incident_at || null,
      last_error: st.last_error || null,
      latency_ms: st.latency_ms,
      records_acquired: st.records_acquired || 0,
      records_rejected: st.records_rejected || 0,
      consecutive_failures: st.connected ? 0 : 1,
      interval_ms: meta.interval_ms || null,
      next_run_at: meta.interval_ms ? new Date(reloj() + meta.interval_ms).toISOString() : null
    });
  }

  const puie = crearPuie({ store, ia, obtenerCortes, pedir, reloj, env });
  const conectores = crearConectoresOficiales({ store, obtenerCortes, pedir, reloj, env, registrarSalud });
  const buscador = crearMotorBusquedaUrbana({ puie, store, pedir, reloj, registrarSalud });

  // Catálogo de tareas programadas autónomas (Sección 37) con bloqueo persistente y backoff exponencial
  const JOBS = [
    {
      name: 'mobility_realtime',
      intervalMs: Math.max(60_000, Number(env.PAUDC_MOBILITY_MS || 3 * 60_000)),
      run: async () => ({
        semaforos: await conectores.recolectarSemaforosFallas(),
        waze: await conectores.recolectarWazeForCities()
      })
    },
    {
      name: 'emergencies_sensors',
      intervalMs: Math.max(120_000, Number(env.PAUDC_SENSORS_MS || 5 * 60_000)),
      run: async () => conectores.recolectarSabSensores()
    },
    {
      name: 'news_rss',
      intervalMs: Math.max(180_000, Number(env.PAUDC_RSS_MS || 10 * 60_000)),
      run: async () => puie.refrescarNoticias()
    },
    {
      name: 'utilities_closures',
      intervalMs: Math.max(300_000, Number(env.PAUDC_UTILITIES_MS || 30 * 60_000)),
      run: async () => ({
        elsu: await conectores.recolectarElsu(),
        pmt_servicios: await conectores.recolectarPmtServiciosPublicos(),
        pmt_cierres_metro: await conectores.recolectarPmtCierresYMetro()
      })
    },
    {
      name: 'urban_topic_search',
      intervalMs: Math.max(600_000, Number(env.PAUDC_TOPIC_SEARCH_MS || 40 * 60_000)),
      run: async () => buscador.ejecutarBarridoTematico({ permitirGemini: env.PAUDC_GEMINI_EXTRACTION !== '0' })
    },
    {
      name: 'locality_rotation',
      intervalMs: Math.max(600_000, Number(env.PAUDC_LOCALITY_ROTATION_MS || 45 * 60_000)),
      run: async () => buscador.ejecutarBarridoLocalidades({ lote: 5, dias: 4, permitirGemini: false })
    },
    {
      name: 'active_review',
      intervalMs: Math.max(300_000, Number(env.PAUDC_REVIEW_MS || 15 * 60_000)),
      run: async () => {
        // Reevalúa políticas temporales por categoría (sin marcar jamás un daño como resuelto solo por antigüedad)
        const resumen = store.resumenDiagnostico();
        const cov = store.coverageMatrix({ includeDemo: false });
        return { resumen, localities_covered: cov.localities_covered, total_visible: cov.total_visible };
      }
    },
    {
      name: 'infrastructure_inventory',
      intervalMs: Math.max(1800_000, Number(env.PAUDC_INFRA_MS || 6 * 3600_000)),
      run: async () => conectores.recolectarIduObrasYEstadoPavimento()
    }
  ];

  async function ejecutarJob(job) {
    if (!persistencia.acquireJobLock(job.name, workerId, Math.min(job.intervalMs, 180_000))) {
      log('INFO', `Job ${job.name} omitido (bloqueo activo por otro worker)`);
      return { skipped: true, reason: 'locked' };
    }
    const prevJob = persistencia.listJobs().find((j) => j.job_name === job.name);
    const t0 = reloj();
    try {
      const summary = await job.run();
      const nextRunAt = new Date(reloj() + job.intervalMs).toISOString();
      persistencia.completeJob(job.name, { status: 'ok', summary, nextRunAt, backoffLevel: 0 });
      cyclesCompleted += 1;
      persistencia.writeHeartbeat({ workerId, mode: 'daemon', startedAt, cyclesCompleted, lastBackfillAt, status: 'running' });
      log('INFO', `Job ${job.name} OK en ${reloj() - t0} ms`);
      return { ok: true, ms: reloj() - t0, summary };
    } catch (err) {
      const nextBackoff = Math.min(5, (prevJob?.backoff_level || 0) + 1);
      const delayMs = Math.min(job.intervalMs * 2, 30_000 * Math.pow(2, nextBackoff));
      const nextRunAt = new Date(reloj() + delayMs).toISOString();
      persistencia.completeJob(job.name, { status: 'error', summary: { error: err.message }, nextRunAt, backoffLevel: nextBackoff });
      log('ERROR', `Job ${job.name} falló: ${err.message} (backoff ${Math.round(delayMs / 1000)}s)`);
      return { ok: false, error: err.message };
    }
  }

  /**
   * Adquisición inicial autorizada (Backfill 24–72 h — Sección 45):
   * Importa fuentes oficiales activas + infraestructura independiente + barrido temático + localidades prioritarias.
   */
  async function ejecutarBackfillInicial() {
    log('INFO', 'Iniciando backfill inicial autorizado (24–72 h)...');
    const t0 = reloj();
    const res = {};
    for (const jobName of ['mobility_realtime', 'emergencies_sensors', 'utilities_closures', 'infrastructure_inventory', 'news_rss', 'urban_topic_search', 'locality_rotation']) {
      const job = JOBS.find((j) => j.name === jobName);
      if (job) res[jobName] = await ejecutarJob(job);
    }
    lastBackfillAt = new Date(reloj()).toISOString();
    persistencia.writeHeartbeat({ workerId, mode: 'backfill', startedAt, cyclesCompleted, lastBackfillAt, status: 'idle' });
    const cov = store.coverageMatrix({ includeDemo: false });
    const summary = {
      ok: true,
      elapsed_ms: reloj() - t0,
      total_visible: cov.total_visible,
      localities_covered: `${cov.localities_covered}/${cov.localities_total}`,
      categories_represented: cov.categories_represented,
      by_category: cov.by_category,
      infrastructure_segments: persistencia.queryInfrastructure({ limit: 500 }).length,
      sources: persistencia.listSourceHealth().length
    };
    log('INFO', 'Backfill inicial completado', summary);
    return { summary, jobs: res };
  }

  async function iniciarDemonio({ backfillAlInicio = true } = {}) {
    persistencia.writeHeartbeat({ workerId, mode: 'daemon', startedAt, cyclesCompleted, lastBackfillAt, status: 'running' });
    log('INFO', `PAUDC demonio iniciado (worker=${workerId}, pid=${process.pid}, db=${dbPath})`);

    if (backfillAlInicio) {
      await ejecutarBackfillInicial();
    }

    // Heartbeat independiente cada 30s (mantiene vivo el proceso demonio hasta SIGINT/SIGTERM)
    const hb = setInterval(() => {
      if (stopped) return;
      persistencia.writeHeartbeat({ workerId, mode: 'daemon', startedAt, cyclesCompleted, lastBackfillAt, status: 'running' });
    }, 30_000);
    timers.push(hb);

    // Planificador persistente por job respetando intervalos y locks
    for (const job of JOBS) {
      const t = setInterval(() => {
        if (stopped) return;
        ejecutarJob(job).catch((e) => log('ERROR', `Excepción no controlada en ${job.name}: ${e.message}`));
      }, job.intervalMs);
      timers.push(t);
    }
  }

  function detener() {
    stopped = true;
    while (timers.length) clearInterval(timers.pop());
    persistencia.writeHeartbeat({ workerId, mode: 'daemon', startedAt, cyclesCompleted, lastBackfillAt, status: 'stopped' });
    persistencia.close();
  }

  return {
    workerId,
    store,
    persistencia,
    conectores,
    buscador,
    JOBS,
    ejecutarJob,
    ejecutarBackfillInicial,
    iniciarDemonio,
    detener
  };
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const collector = crearRecolectorAutonomo();

  const apagar = () => {
    log('INFO', 'Señal de apagado recibida; cerrando PAUDC limpiamente...');
    collector.detener();
    process.exit(0);
  };
  process.on('SIGINT', apagar);
  process.on('SIGTERM', apagar);

  if (args.has('--backfill') || args.has('--once')) {
    collector.ejecutarBackfillInicial()
      .then(({ summary }) => {
        console.log(JSON.stringify(summary, null, 2));
        collector.detener();
        process.exit(0);
      })
      .catch((err) => {
        log('ERROR', `Fallo fatal en backfill: ${err.message}`);
        collector.detener();
        process.exit(1);
      });
  } else {
    collector.iniciarDemonio({ backfillAlInicio: !args.has('--no-backfill') }).catch((err) => {
      log('ERROR', `Fallo iniciando demonio PAUDC: ${err.message}`);
      collector.detener();
      process.exit(1);
    });
  }
}

module.exports = { crearRecolectorAutonomo };
