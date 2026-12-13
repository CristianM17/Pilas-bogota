const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const { WebSocketServer } = require('ws');
const { LOCALIDADES } = require('./services/localidades');
const { listaBarrios, localidadDe, barrioDe } = require('./services/ubicacion');
const { resolveGeographicEntity } = require('./services/geo');
const { parseRoadSegmentQuery, resolvePoi } = require('./services/vias-poi');
const { crearServicio } = require('./services/cortes');
const { CATEGORIAS, sugerir } = require('./services/categorias');
const { crearReglas, sembrar, publico, Rechazo } = require('./services/reportes');
const { crearDiagnostico } = require('./services/diagnostico');
const { crearIa } = require('./services/ia');
const { crearAlmacenIncidentesSqlite, DEFAULT_DB_PATH } = require('./services/almacen-incidentes');
const { crearUrbanIncidentStore } = require('./services/incidentes');
const { crearPuie } = require('./services/puie');
const { crearMemoria } = require('./services/memoria');
const { crearStt } = require('./services/stt');
const { crearSuvePilas } = require('./services/suve-pilas');
const { crearIngestaRadio } = require('./services/radio-experimental');
const { canalDe } = require('./services/canales');
const { crearCorreo } = require('./services/correo');
const { crearCuentas } = require('./services/cuentas');
const { cuentasMemoria, cuentasMysql } = require('./services/almacen-cuentas');
const { eventoReporte, eventosVigentes } = require('./services/avisos');
const { crearVoz } = require('./services/voz');
const { crearAsistente } = require('./services/asistente');
const { crearAlmacenMemoria } = require('./services/almacen-memoria');
const { crearAlmacenMysql, configDesdeEntorno } = require('./services/almacen-mysql');

// En local la clave se lee de .env; en la plataforma, de sus variables secretas.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') console.warn('No se pudo leer .env:', error.message);
}

async function crearAplicacion() {
  const isVercel = process.env.VERCEL === '1';
  const config = configDesdeEntorno();
  const almacen = config ? crearAlmacenMysql(config) : crearAlmacenMemoria();
  await almacen.iniciar();
  // Los ejemplos de demostración solo se siembran como registros `prueba: true` y permanecen
  // OCULTOS en producción (solo accesibles explícitamente mediante ?demo=1 / Modo Demostración).
  await sembrar(almacen, { conEjemplos: process.env.DATOS_DE_PRUEBA !== '0' });
  if (almacen.tipo === 'memoria') console.warn('Sin base de datos: los reportes se perderán al reiniciar.');

  // En Vercel Serverless el bundle (/var/task) es de solo lectura: copiamos la instantánea SQLite a /tmp una vez por instancia.
  let dbPath = process.env.PAUDC_DB_PATH || DEFAULT_DB_PATH;
  if (isVercel && !process.env.PAUDC_DB_PATH) {
    const tmpDb = path.join(os.tmpdir(), 'pilas_urban.db');
    if (!fs.existsSync(tmpDb) && fs.existsSync(DEFAULT_DB_PATH)) {
      try { fs.copyFileSync(DEFAULT_DB_PATH, tmpDb); } catch {}
    }
    dbPath = tmpDb;
  }

  const app = express();
  const diagnostico = crearDiagnostico();
  const obtenerCortes = crearServicio({
    archivo: isVercel ? path.join(os.tmpdir(), 'cortes-ultimo.json') : path.join(__dirname, 'data', 'cortes-ultimo.json'),
    usarMcp: process.env.CORTES_MCP !== '0'
  });
  const reglas = crearReglas(almacen);
  const ia = crearIa({ diagnostico });
  const persistenciaIncidentes = crearAlmacenIncidentesSqlite({ dbPath });
  const store = crearUrbanIncidentStore({ diagnostico, persistencia: persistenciaIncidentes });
  const memoria = crearMemoria();
  const puie = crearPuie({ store, ia, obtenerCortes, diagnostico });
  const stt = crearStt({ ia, diagnostico });
  const radioExp = crearIngestaRadio({ store, ia, diagnostico });
  const voz = crearVoz({ diagnostico });

  function fuentesUnificadas() {
    const mapa = new Map();
    for (const f of persistenciaIncidentes.listSourceHealth()) mapa.set(f.id, f);
    for (const f of diagnostico.estadoFuentes()) {
      const prev = mapa.get(f.id);
      if (!prev || (f.ultimaActualizacion && (!prev.ultimaActualizacion || f.ultimaActualizacion >= prev.ultimaActualizacion))) {
        mapa.set(f.id, { ...prev, ...f });
      }
    }
    return [...mapa.values()];
  }

  // Sincronización incremental automática con el recolector autónomo PAUDC cada 3 s en servidor persistente
  if (!isVercel) {
    const syncTimer = setInterval(() => {
      try { store.sincronizarDesdeDb(); } catch {}
    }, 3000);
    syncTimer.unref();
  }

  async function sincronizarReportesEnStore() {
    const [reportes, subcategorias] = await Promise.all([almacen.reportes(), almacen.subcategorias()]);
    store.sincronizarReportesCiudadanos(reportes, subcategorias);
    return { reportes, subcategorias };
  }
  await sincronizarReportesEnStore();

  const asistente = crearAsistente(ia, {
    store,
    puie,
    memoria,
    diagnostico,
    obtenerCortes,
    obtenerReportes: () => almacen.reportes()
  });

  // SERAPH Universal Voice Engine (SUVE): ElevenLabs Realtime STT + TTS Streaming + failover intercambiable
  const suve = crearSuvePilas({
    ia,
    sttLegacy: stt,
    asistente,
    obtenerSubcategorias: () => almacen.subcategorias(),
    sincronizarReportes: sincronizarReportesEnStore,
    diagnostico
  });

  const almacenCuentas = config ? cuentasMysql(almacen.pool) : cuentasMemoria();
  await almacenCuentas.iniciar();
  const correo = crearCorreo();
  const cuentas = crearCuentas(almacenCuentas, correo);

  // Rate limiting ligero por IP para endpoints cognitivos/STT/refresco
  const ventanasRate = new Map();
  function rateLimit(nombre, maxPorMinuto) {
    return (req, res, next) => {
      const ahora = Date.now();
      const clave = `${nombre}|${req.ip}`;
      const lista = (ventanasRate.get(clave) || []).filter((t) => ahora - t < 60_000);
      if (lista.length >= maxPorMinuto) {
        return res.status(429).json({ error: 'Demasiadas solicitudes seguidas. Espera un momento.' });
      }
      lista.push(ahora);
      ventanasRate.set(clave, lista);
      if (ventanasRate.size > 1000) ventanasRate.clear();
      next();
    };
  }

  function esAdminDiagnostico(req) {
    const tokenConfig = String(process.env.ADMIN_DIAGNOSTICS_TOKEN || '').trim();
    const tokenReq = String(req.get('x-admin-token') || req.query.token || '').trim();
    if (tokenConfig && tokenReq === tokenConfig) return true;
    const ip = String(req.ip || '');
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  const autor = (req) => String(req.get('x-dispositivo') || '').slice(0, 64);
  const origen = (req) => `${req.ip}|${autor(req)}`;
  const entregar = (req, lista) => lista.map((r) => publico(r, autor(req)));
  const ruta = (fn) => (req, res, next) => fn(req, res).catch(next);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Seguridad para acceso público (Sección 66): CORS restrictivo + cabeceras de endurecimiento
  const origenesPermitidos = String(process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const origin = req.get('origin');
    if (origin) {
      const host = req.get('host');
      // Detrás de la plataforma el host interno no coincide con el público: se acepta lo que el
      // navegador marca como mismo origen, que una página ajena no puede falsificar.
      const publico = String(req.get('x-forwarded-host') || '').split(',')[0].trim();
      const permitido = req.get('sec-fetch-site') === 'same-origin' || origenesPermitidos.includes(origin)
        || [host, publico].filter(Boolean).some((h) => origin === `https://${h}` || origin === `http://${h}`);
      if (permitido) {
        res.set('Access-Control-Allow-Origin', origin);
        res.set('Vary', 'Origin');
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, X-Dispositivo, X-Sesion, X-Admin-Token');
      } else if (req.path.startsWith('/api/')) {
        return res.status(403).json({ error: 'Origen CORS no autorizado.' });
      }
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    next();
  });

  // Compresión gzip ligera integrada (sin dependencias externas) para acelerar carga móvil y JSON grandes
  app.use((req, res, next) => {
    const accept = String(req.get('accept-encoding') || '');
    if (!/\bgzip\b/i.test(accept) || req.path === '/api/incidentes/stream') return next();
    const origJson = res.json.bind(res);
    res.json = (body) => {
      try {
        const raw = Buffer.from(JSON.stringify(body));
        if (raw.length < 1024) return origJson(body);
        const gz = zlib.gzipSync(raw, { level: 6 });
        res.set('Content-Type', 'application/json; charset=utf-8');
        res.set('Content-Encoding', 'gzip');
        res.set('Vary', 'Accept-Encoding');
        return res.send(gz);
      } catch {
        return origJson(body);
      }
    };
    next();
  });
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/salud', (req, res) => res.json({
    ok: true,
    almacen: almacen.tipo,
    ia: ia.activa,
    gemini: ia.geminiActiva,
    correo: correo.modo,
    puie: puie.habilitado,
    stt: stt.estado(),
    suve: {
      active: suve.status().active,
      elevenlabsConfigured: suve.status().configured.elevenlabsKeyConfigured
    }
  }));

  app.get('/api/localidades', (req, res) => res.json({ localidades: LOCALIDADES }));
  app.get('/api/barrios', (req, res) => res.json({ barrios: listaBarrios() }));
  app.get('/api/localidades.geojson', (req, res) => {
    res.type('application/geo+json');
    res.sendFile(path.join(__dirname, 'data', 'localidades.geojson'), { maxAge: '1d' });
  });

  app.get('/api/cortes', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const datos = await obtenerCortes();
    if (datos && Array.isArray(datos.cortes)) store.sincronizarCortesElsu(datos);
    res.json(datos);
  }));

  // Fuente canónica única (Sección 11 & 38): Mapa, contadores, listas, PAUDC y SERAPH consultan exactamente esto.
  app.get('/api/incidentes', rateLimit('incidentes-read', 120), ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    await sincronizarReportesEnStore();
    const includeDemo = req.query.demo === '1' || req.query.demo === 'true';
    const includeResolved = req.query.incluir_resueltos === '1' || req.query.incluir_resueltos === 'true';
    const includeExpired = req.query.incluir_caducados === '1';
    const layer = String(req.query.capa || '');
    const items = store.query({
      locality: String(req.query.localidad || ''),
      neighborhood: String(req.query.barrio || ''),
      ui_category: String(req.query.categoria || ''),
      category: String(req.query.tipo || ''),
      source_type: String(req.query.fuente || ''),
      layer,
      sinceIso: String(req.query.desde || ''),
      includeDemo,
      includeResolved,
      includeExpired
    });
    const counts = store.countsByLocality({
      ui_category: String(req.query.categoria || ''),
      source_type: String(req.query.fuente || ''),
      layer,
      includeDemo
    });
    res.json({
      incidents: items.map(store.vistaPublica),
      counts_by_locality: counts,
      total: items.length,
      demo_mode: includeDemo,
      db_persistent: persistenciaIncidentes.persistent,
      sources: fuentesUnificadas(),
      updated_at: new Date().toISOString()
    });
  }));

  // Sincronización automática en tiempo real hacia clientes del mapa vía SSE (Sección 41)
  app.get('/api/incidentes/stream', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();
    // En entornos serverless (Vercel Fluid), evitamos conexiones SSE infinitas y pasamos a polling ligero.
    if (isVercel) {
      res.write(`event: poll_mode\ndata: ${JSON.stringify({ mode: 'poll', interval_ms: 180000, at: new Date().toISOString() })}\n\n`);
      return res.end();
    }
    let cerrado = false;
    let off = () => {};
    let ping = null;
    const limpiar = () => {
      if (cerrado) return;
      cerrado = true;
      if (ping) clearInterval(ping);
      off();
    };
    const escribirSeguro = (chunk) => {
      if (cerrado || res.destroyed || res.writableEnded) { limpiar(); return; }
      try { res.write(chunk); } catch { limpiar(); }
    };

    res.on('close', limpiar);
    res.on('error', limpiar);
    req.on('close', limpiar);

    escribirSeguro(`event: connected\ndata: ${JSON.stringify({ seq: persistenciaIncidentes.currentSeq(), at: new Date().toISOString() })}\n\n`);

    off = store.onChange((ev) => {
      let seq = 0;
      try { seq = persistenciaIncidentes.currentSeq(); } catch {}
      escribirSeguro(`event: incident_update\ndata: ${JSON.stringify({
        type: ev.type,
        count: ev.count || 1,
        incident_id: ev.incident?.incident_id || null,
        seq,
        at: new Date().toISOString()
      })}\n\n`);
    });
    ping = setInterval(() => escribirSeguro(': ping\n\n'), 25_000);
  });

  // Capa de infraestructura independiente (IDU estado superficial del pavimento — Sección 40)
  app.get('/api/infraestructura', rateLimit('infra-read', 90), (req, res) => {
    res.set('Cache-Control', 'no-store');
    const localityCode = String(req.query.localidad || '');
    const condition = String(req.query.estado || '');
    const segments = persistenciaIncidentes.queryInfrastructure({ localityCode, condition, limit: 200 });
    const summary = persistenciaIncidentes.infrastructureSummaryByLocality();
    res.json({
      note: 'Capa independiente de diagnóstico estructural del pavimento (IDU). No equivale a reportes individuales de huecos activos.',
      total: segments.length,
      segments,
      summary,
      updated_at: new Date().toISOString()
    });
  });

  // Matriz de cobertura urbana 20 localidades × 6 dominios + estado del recolector PAUDC (Sección 43)
  app.get('/api/cobertura', rateLimit('cobertura-read', 90), (req, res) => {
    res.set('Cache-Control', 'no-store');
    const includeDemo = req.query.demo === '1' || req.query.demo === 'true';
    res.json({
      coverage: store.coverageMatrix({ includeDemo }),
      infrastructure: persistenciaIncidentes.infrastructureSummaryByLocality(),
      sources: fuentesUnificadas(),
      collector: persistenciaIncidentes.getCollectorStatus(),
      jobs: persistenciaIncidentes.listJobs(),
      rejected: persistenciaIncidentes.rejectedSummary(),
      updated_at: new Date().toISOString()
    });
  });

  app.get('/api/incidentes/:id', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    await sincronizarReportesEnStore();
    const includeDemo = req.query.demo === '1' || req.query.demo === 'true';
    const inc = store.getById(req.params.id, { includeDemo });
    if (!inc) return res.status(404).json({ error: 'Incidente no encontrado.' });
    res.json({ incident: store.vistaPublica(inc) });
  }));

  app.get('/api/fuentes', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      sources: diagnostico.estadoFuentes(),
      summary: store.resumenDiagnostico(),
      updated_at: new Date().toISOString()
    });
  });

  // Centro de transparencia y Onboarding en vivo (Secciones 75, 78, 79, 80 y 82):
  // Lee frecuencias reales, estado vivo del recolector PAUDC y fuentes conectadas SIN cifras ni promesas inventadas.
  app.get('/api/transparencia', rateLimit('transparencia-read', 90), (req, res) => {
    res.set('Cache-Control', 'no-store');
    const todasFuentes = fuentesUnificadas();
    const collectors = persistenciaIncidentes.getCollectorStatus();
    const jobs = persistenciaIncidentes.listJobs();
    const cov = store.coverageMatrix({ includeDemo: false });
    const summary = store.resumenDiagnostico();
    const activeWorker = collectors.find((c) => c.alive) || null;
    const embeddedActive = process.env.PAUDC_EMBEDDED_SCHEDULER !== '0';
    const collectorOnline = Boolean(activeWorker) || embeddedActive;

    const deploymentMode = String(process.env.PAUDC_DEPLOYMENT_MODE || (isVercel ? 'vercel_fluid' : 'local')).toLowerCase();
    const isExternalCloud = deploymentMode === 'cloud' || deploymentMode === 'production_24x7';
    const isVercelFluid = deploymentMode === 'vercel_fluid' || (isVercel && !isExternalCloud);

    const conectadas = todasFuentes.filter((f) => f.conectada);
    const desconectadas = todasFuentes.filter((f) => !f.conectada);
    const ultimaExitosa = todasFuentes
      .map((f) => f.ultimaActualizacion)
      .filter(Boolean)
      .sort()
      .pop() || activeWorker?.last_heartbeat_at || null;
    const edadUltimaMin = ultimaExitosa
      ? Math.max(0, Math.round((Date.now() - Date.parse(ultimaExitosa)) / 60_000))
      : null;

    let systemStatus = 'Monitoreo activo';
    let statusCode = 'ok';
    if (!collectorOnline) {
      systemStatus = 'Recolector desconectado';
      statusCode = 'offline';
    } else if (edadUltimaMin != null && edadUltimaMin > 90) {
      systemStatus = 'Información desactualizada';
      statusCode = 'stale';
    } else if (desconectadas.length > 0) {
      systemStatus = 'Algunas fuentes no disponibles';
      statusCode = 'partial';
    }

    const mins = (envVar, defMin) => Math.max(1, Math.round(Number(process.env[envVar] || defMin * 60_000) / 60_000));
    const frecuencias = [
      {
        id: 'mobility_realtime',
        categoria: 'Movilidad y semáforos',
        fuentes: 'SIMUR / Secretaría Distrital de Movilidad',
        cada_minutos: mins('PAUDC_MOBILITY_MS', 3),
        etiqueta: `Cada ${mins('PAUDC_MOBILITY_MS', 3)} min`,
        job: jobs.find((j) => j.job_name === 'mobility_realtime') || null
      },
      {
        id: 'emergencies_sensors',
        categoria: 'Lluvias y niveles (emergencias)',
        fuentes: 'Sistema de Alerta de Bogotá (SAB — IDIGER)',
        cada_minutos: mins('PAUDC_SENSORS_MS', 5),
        etiqueta: `Cada ${mins('PAUDC_SENSORS_MS', 5)} min`,
        job: jobs.find((j) => j.job_name === 'emergencies_sensors') || null
      },
      {
        id: 'news_rss',
        categoria: 'Noticias y medios locales',
        fuentes: 'RSS públicos y noticias urbanas de Bogotá',
        cada_minutos: mins('PAUDC_RSS_MS', 10),
        etiqueta: `Cada ${mins('PAUDC_RSS_MS', 10)} min`,
        job: jobs.find((j) => j.job_name === 'news_rss') || null
      },
      {
        id: 'utilities_closures',
        categoria: 'Cortes de agua, luz y cierres PMT',
        fuentes: 'Portal Bogotá, Elsu y SIMUR PMT',
        cada_minutos: mins('PAUDC_UTILITIES_MS', 30),
        etiqueta: `Cada ${mins('PAUDC_UTILITIES_MS', 30)} min`,
        job: jobs.find((j) => j.job_name === 'utilities_closures') || null
      },
      {
        id: 'active_review',
        categoria: 'Revisión de vigencia de incidentes',
        fuentes: 'Políticas temporales del almacén canónico',
        cada_minutos: mins('PAUDC_REVIEW_MS', 15),
        etiqueta: `Cada ${mins('PAUDC_REVIEW_MS', 15)} min`,
        job: jobs.find((j) => j.job_name === 'active_review') || null
      },
      {
        id: 'infrastructure_inventory',
        categoria: 'Obras e inventario de pavimento',
        fuentes: 'IDU (capa estructural separada)',
        cada_minutos: mins('PAUDC_INFRA_MS', 360),
        etiqueta: `Cada ${Math.round(mins('PAUDC_INFRA_MS', 360) / 60)} horas`,
        job: jobs.find((j) => j.job_name === 'infrastructure_inventory') || null
      }
    ];

    res.json({
      system_status: systemStatus,
      status_code: statusCode,
      deployment: {
        mode: isExternalCloud ? 'cloud_24x7' : (isVercelFluid ? 'vercel_fluid' : 'local'),
        is_external_24x7: isExternalCloud,
        collector_alive: collectorOnline || isVercelFluid,
        collector_kind: activeWorker ? 'standalone_paudc' : (isVercelFluid ? 'vercel_on_demand_schedule' : (embeddedActive ? 'embedded_scheduler' : 'stopped')),
        pid: activeWorker?.pid || null,
        honest_notice: isExternalCloud
          ? 'El recolector autónomo PAUDC opera en infraestructura externa continua.'
          : (isVercelFluid
            ? 'Desplegado en Vercel Fluid Compute con HTTPS público. Los datos se actualizan bajo demanda y por ejecuciones programadas sobre almacenamiento temporal; para persistencia 24/7 permanente conecta una base de datos externa (Neon Postgres o Turso).'
            : 'Actualmente el recolector autónomo PAUDC corre en el entorno local del servidor: actualiza automáticamente mientras este equipo permanezca encendido y en línea (aún no está desplegado en un servidor externo 24/7).')
      },
      freshness: {
        last_successful_update_at: ultimaExitosa,
        age_minutes: edadUltimaMin,
        sources_connected: conectadas.length,
        sources_disconnected: desconectadas.length,
        sources_total: todasFuentes.length
      },
      coverage: {
        active_incidents: summary.activos ?? 0,
        scheduled_incidents: summary.programados ?? 0,
        persistent_damage: summary.danosPersistentes ?? 0,
        localities_with_records: cov.localities_covered,
        localities_total: cov.localities_total,
        categories_represented: cov.categories_represented
      },
      frequencies: frecuencias,
      source_categories: [
        { id: 'movilidad', nombre: 'Movilidad y vías', descripcion: 'Cierres programados PMT, obras y estado semafórico reportado por SIMUR / Secretaría de Movilidad.' },
        { id: 'infraestructura', nombre: 'Infraestructura y pavimento', descripcion: 'Obras del IDU y diagnóstico superficial del pavimento en capa independiente.' },
        { id: 'emergencias', nombre: 'Emergencias y lluvias', descripcion: 'Sensores hidrometeorológicos del SAB — IDIGER y reportes públicos de emergencias.' },
        { id: 'servicios', nombre: 'Servicios públicos', descripcion: 'Cortes de agua y energía consultados en Portal Bogotá, Elsu y comunicados distritales.' },
        { id: 'noticias', nombre: 'Medios locales', descripcion: 'Feeds RSS públicos de medios de Bogotá contrastados y deduplicados antes de mostrarse.' },
        { id: 'ciudadania', nombre: 'Reportes ciudadanos', descripcion: 'Novedades publicadas por habitantes de Bogotá, siempre etiquetadas como sin verificación oficial.' }
      ],
      verification_levels: [
        {
          id: 'official',
          titulo: 'Fuente oficial',
          etiqueta: 'CONFIRMADO POR FUENTE OFICIAL',
          descripcion: 'Proviene directamente de una entidad distrital o sensor oficial (SIMUR, IDU, SAB-IDIGER, Portal Bogotá).'
        },
        {
          id: 'media',
          titulo: 'Reporte informativo',
          etiqueta: 'REPORTADO POR MEDIO DE COMUNICACIÓN',
          descripcion: 'Proviene de un medio de comunicación o se corrobora entre varias fuentes independientes; incluye enlace directo a la noticia.'
        },
        {
          id: 'citizen',
          titulo: 'Reporte ciudadano',
          etiqueta: 'REPORTADO POR CIUDADANO',
          descripcion: 'Aportado por usuarios de la comunidad. No tiene validación oficial y se distingue visualmente hasta que la comunidad o una fuente oficial lo confirme.'
        }
      ],
      temporal_policy: {
        appears: 'Un marcador aparece cuando el recolector detecta un reporte nuevo válido y comprueba que no sea un duplicado.',
        updates: 'Si surgen nuevas fuentes o cambios de horario, el registro se actualiza y conserva todas las referencias.',
        expires_vs_resolved: 'Un incidente solo se marca como resuelto cuando la fuente confirma su cierre o la comunidad lo verifica. Cuando deja de actualizarse sin confirmación, pasa a «Desactualizado» o «Estado por confirmar»: caducar nunca equivale a asumir que el daño ya fue reparado.'
      },
      limitations: [
        'La ausencia de marcadores en una localidad o vía significa que no hay registros en las fuentes consultadas, no garantiza que el lugar esté libre de problemas.',
        'Waze for Cities requiere un acuerdo institucional oficial (no está conectado sin autorización) y la localidad rural de Sumapaz tiene cobertura limitada en fuentes digitales.',
        'Pilas Bogotá es una herramienta informativa y no sustituye a la Línea 123 ni a los canales oficiales (Acueducto 116, Enel 115, Línea 195).'
      ],
      sources: todasFuentes.map((f) => ({
        id: f.id,
        nombre: f.nombre,
        tipo: f.tipo,
        oficial: Boolean(f.oficial),
        conectada: Boolean(f.conectada),
        ultimaActualizacion: f.ultimaActualizacion || null,
        ultimoError: f.ultimoError || null
      })),
      generated_at: new Date().toISOString()
    });
  });

  app.post('/api/puie/refrescar', rateLimit('puie-refresh', 6), ruta(async (req, res) => {
    const scope = req.body?.scope === 'official' ? 'official' : 'all';
    const result = scope === 'official' ? await puie.refrescarOficiales() : await puie.refrescarTodo();
    res.json({ ok: true, scope, result, sources: diagnostico.estadoFuentes() });
  }));

  // Endpoint seguro para Vercel Schedules / Cron Jobs (ejecuta un ciclo rápido de fuentes oficiales + noticias)
  app.get('/api/cron/paudc', ruta(async (req, res) => {
    const cronSecret = String(process.env.CRON_SECRET || '').trim();
    const auth = String(req.get('authorization') || '');
    if (cronSecret && auth !== `Bearer ${cronSecret}` && !esAdminDiagnostico(req)) {
      return res.status(401).json({ error: 'No autorizado.' });
    }
    const result = await puie.refrescarTodo();
    res.json({ ok: true, result, updated_at: new Date().toISOString() });
  }));

  app.get('/api/categorias', ruta(async (req, res) => {
    res.json({ categorias: CATEGORIAS, subcategorias: await almacen.subcategorias() });
  }));

  app.post('/api/sugerencia', ruta(async (req, res) => {
    const descripcion = String(req.body.descripcion || '').slice(0, 300);
    const subcategorias = await almacen.subcategorias();
    const conIa = await ia.clasificar(descripcion, subcategorias);
    if (conIa) return res.json({ sugerencia: conIa, origen: 'ia' });
    const simple = sugerir(descripcion);
    const tipo = simple && subcategorias.find((s) => s.categoria === simple.categoria && s.nombre === simple.nombre);
    res.json({ sugerencia: tipo ? { categoria: tipo.categoria, subcategoriaId: tipo.id, nombre: tipo.nombre } : null, origen: 'palabras' });
  }));

  app.get('/api/resumen', ruta(async (req, res) => {
    const localidad = LOCALIDADES.find((l) => l.codigo === req.query.localidad);
    if (!localidad || !ia.activa) return res.json({ resumen: null });
    const [{ cortes }, reportes, subcategorias] = await Promise.all([obtenerCortes(), almacen.reportes(), almacen.subcategorias()]);
    const delLugar = reportes
      .filter((r) => r.localidad === localidad.codigo && r.estado === 'activo' && !r.prueba)
      .map((r) => ({ ...r, tipo: (subcategorias.find((s) => s.id === r.subcategoriaId) || {}).nombre }));
    res.json({ resumen: await ia.resumir(localidad.nombre, cortes.filter((c) => c.localidad === localidad.codigo), delLugar) });
  }));

  // Reportes ciudadanos: en producción (sin ?demo=1) SIEMPRE se ocultan los datos de prueba (`prueba: true`).
  app.get('/api/reportes', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const includeDemo = req.query.demo === '1' || req.query.demo === 'true';
    const todos = await almacen.reportes();
    const visibles = includeDemo ? todos : todos.filter((r) => !r.prueba);
    res.json({ reportes: entregar(req, visibles), persistente: almacen.tipo !== 'memoria', demo_mode: includeDemo });
  }));

  app.post('/api/reportes/parecidos', ruta(async (req, res) => {
    const parecidos = (await reglas.parecidos(req.body)).filter((r) => !r.prueba);
    res.json({ reportes: entregar(req, parecidos) });
  }));

  app.post('/api/reportes', ruta(async (req, res) => {
    const cuenta = await cuentas.deSesion(req.get('x-sesion'));
    const nombreAutor = cuenta && !req.body.anonimo ? cuenta.nombre : '';
    const reporte = await reglas.crear(req.body, origen(req), autor(req), nombreAutor);
    const subcategorias = await almacen.subcategorias();
    await sincronizarReportesEnStore();
    const tipo = subcategorias.find((s) => s.id === reporte.subcategoriaId);
    // Los reportes simulados nunca generan alertas ciudadanas reales.
    if (!reporte.prueba) {
      cuentas.notificar([eventoReporte(reporte, subcategorias)]).catch((error) => console.error(error));
    }
    res.status(201).json({ reporte: publico(reporte, autor(req)), canal: canalDe(reporte.categoria, tipo && tipo.nombre) });
  }));

  app.post('/api/reportes/:id/confirmar', ruta(async (req, res) => {
    const reporte = await reglas.confirmar(req.params.id, req.body.tipo, origen(req), autor(req));
    await sincronizarReportesEnStore();
    res.json({ reporte: publico(reporte, autor(req)) });
  }));

  app.post('/api/reportes/:id/actualizar', ruta(async (req, res) => {
    const reporte = await reglas.actualizar(req.params.id, req.body, origen(req), autor(req));
    await sincronizarReportesEnStore();
    res.json({ reporte: publico(reporte, autor(req)) });
  }));

  app.get('/api/reportes/:id/foto', ruta(async (req, res) => {
    const foto = await almacen.foto(Number(req.params.id));
    if (!foto) return res.status(404).end();
    res.type('image/jpeg').send(foto);
  }));

  app.post('/api/zona', (req, res) => {
    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng);
    const localidad = Number.isFinite(lat) && Number.isFinite(lng) ? localidadDe(lat, lng) : null;
    res.json({ localidad: localidad || null, barrio: localidad ? barrioDe(lat, lng) : '' });
  });

  // Voz TTS (Lorenzo / ElevenLabs vía SUVE) y STT híbrido del servidor (ElevenLabs -> Gemini Audio -> Whisper -> Google)
  app.get('/api/voz/:id', ruta((req, res) => voz.reproducir(req.params.id, res)));
  app.post('/api/stt', rateLimit('stt', 35), ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { audioBase64, mimeType = 'audio/wav', promptExtra = '', provider = 'auto', contexto = {}, session_id = null } = req.body || {};
    if (typeof audioBase64 !== 'string' || !audioBase64.length) {
      return res.status(400).json({ ok: false, error: 'Falta el audio en base64.' });
    }
    const buffer = Buffer.from(audioBase64, 'base64');
    const gate = stt.analizarWavPcm16(buffer);
    if (gate.isWav && !gate.hasSpeech) {
      return res.json({ ok: true, provider: 'acoustic-gate', ms: 1, text: '', silence: true });
    }
    const resultado = await suve.transcribeOneShot(buffer, {
      mimeType,
      preferredProvider: provider,
      context: { ...contexto, promptExtra },
      sessionId: session_id,
      durationSecs: gate.durationSec || 3
    });
    res.status(resultado.ok ? 200 : 503).json(resultado);
  }));

  // Endpoints públicos y de administración de SERAPH Universal Voice Engine (SUVE)
  app.get('/api/suve/status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(suve.status());
  });
  app.get('/api/suve/voices', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await suve.listAvailableVoices());
  }));
  app.post('/api/suve/token', rateLimit('suve-token', 15), ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!suve.elevenStt.isAvailable()) {
      return res.status(503).json({ ok: false, error: 'ELEVENLABS_API_KEY no configurada en el backend.' });
    }
    const token = await suve.createClientSttToken({ context: req.body?.contexto || {} });
    res.json({ ok: true, ...token });
  }));
  app.post('/api/suve/tts', rateLimit('suve-tts', 40), ruta(async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
    const { text = '', provider = 'auto', audioEnabled = true, sessionId = null, voiceId = null, voiceSettings = null } = req.body || {};
    if (!audioEnabled) return res.status(204).end();
    const limpio = String(text || '').replace(/\s+/g, ' ').trim();
    if (!limpio || limpio.length > 800) return res.status(400).json({ error: 'Texto inválido para síntesis.' });

    const ctrl = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ctrl.abort('client_closed'); });

    let headersSent = false;
    const out = await suve.streamSpeech(limpio, {
      preferredProvider: provider,
      audioEnabled: true,
      sessionId,
      voiceId,
      voiceSettings,
      signal: ctrl.signal,
      onStart: ({ provider: pName, contentType }) => {
        if (!res.headersSent) {
          headersSent = true;
          res.set('X-SUVE-TTS-Provider', pName);
          res.type(contentType || 'audio/mpeg');
        }
      },
      onChunk: (buf) => {
        if (!res.destroyed) res.write(buf);
      }
    });
    if (ctrl.signal.aborted) return;
    if (headersSent) return res.end();
    if (out.fallbackToClientSpeech) return res.status(200).json(out);
    res.status(503).json({ error: out.error || 'No se pudo sintetizar audio.' });
  }));
  app.post('/api/suve/voice-settings', ruta(async (req, res) => {
    if (!esAdminDiagnostico(req)) return res.status(403).json({ error: 'Acceso restringido.' });
    res.json({ ok: true, voiceSettings: suve.updateVoiceSettings(req.body || {}) });
  }));

  app.get('/js/vosk.js', (req, res) => res.sendFile(require.resolve('vosk-browser'), { maxAge: '1d' }));
  app.get('/modelos/es-0.42.tar.gz', (req, res) => {
    res.sendFile(path.join(__dirname, 'data', 'voz-es.tar.gz'), { maxAge: '1d' }, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });

  // Endpoint principal del SERAPH Cognitive Engine con cancelación de turnos obsoletos y NDJSON streaming.
  app.post('/api/asistente', rateLimit('asistente', 45), ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const flujo = req.get('accept') === 'application/x-ndjson';
    const emitir = (evento) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(evento) + '\n'); };
    const ctrl = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });

    const progreso = flujo ? (herramienta) => {
      if (!res.headersSent) res.type('application/x-ndjson');
      const estado = herramienta === 'search_recent_urban_news' || herramienta === 'refresh_urban_sources' ? 'buscando' : 'ejecutando';
      emitir({ estado, herramienta });
    } : null;

    await sincronizarReportesEnStore();
    const resultado = await asistente(req.body.mensajes, await almacen.subcategorias(), {
      contexto: req.body.contexto,
      sessionId: req.body.session_id || req.body.contexto?.session_id,
      queryId: req.body.query_id || req.body.contexto?.active_query_id,
      reporte: req.body.reporte === true,
      progreso,
      signal: ctrl.signal
    });
    if (ctrl.signal.aborted) return;
    if (req.body.voz === true && process.env.VOZ_LORENZO !== '0') resultado.audio = voz.autorizar(resultado);
    if (!flujo) return res.json(resultado);
    if (!res.headersSent) res.type('application/x-ndjson');
    emitir({ resultado });
    res.end();
  }));

  app.post('/api/asistente/limpiar', (req, res) => {
    const ok = memoria.limpiar(req.body?.session_id);
    res.json({ ok });
  });

  // Procesamiento anticipado de bajo riesgo (Sección 53): pre-resuelve entidades/vías/POIs en <5ms sin ejecutar acciones ni hablar.
  app.post('/api/asistente/especular', rateLimit('especular', 120), (req, res) => {
    const texto = String(req.body?.texto || '').slice(0, 300).trim();
    if (!texto) return res.json({ ok: true, poi: null, road_segment: null, geo: null });
    const poi = resolvePoi(texto);
    const seg = parseRoadSegmentQuery(texto);
    const geo = !poi ? resolveGeographicEntity(texto, { activeLocality: req.body?.contexto?.localidad || '' }) : null;
    res.json({
      ok: true,
      poi: poi ? { display_name: poi.display_name, locality: poi.locality, locality_code: poi.locality_code } : null,
      road_segment: seg ? { road_name: seg.road_name, start_intersection: seg.start_intersection, end_intersection: seg.end_intersection, crossed_localities: seg.crossed_localities } : null,
      geo: geo?.status === 'resolved' ? { locality: geo.primary?.locality, locality_code: geo.primary?.locality_code } : null
    });
  });

  // Panel técnico de diagnóstico y dashboard de cobertura urbana (Sección 25 y 43)
  app.get('/api/diagnostico', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!esAdminDiagnostico(req)) return res.status(403).json({ error: 'Acceso restringido al panel de diagnóstico.' });
    await sincronizarReportesEnStore();
    const base = diagnostico.resumen({
      storeResumen: store.resumenDiagnostico(),
      iaEstado: { ...ia.estado(), stt: stt.estado(), suve: suve.status(), radioExperimental: radioExp.habilitado }
    });
    const todasFuentes = fuentesUnificadas();
    res.json({
      ...base,
      fuentes: todasFuentes,
      fuentesConectadas: todasFuentes.filter((f) => f.conectada).map((f) => f.id),
      fuentesDesconectadas: todasFuentes.filter((f) => !f.conectada).map((f) => f.id),
      cobertura: store.coverageMatrix({ includeDemo: false }),
      infraestructura: persistenciaIncidentes.infrastructureSummaryByLocality(),
      rechazados: persistenciaIncidentes.rejectedSummary(),
      jobs: persistenciaIncidentes.listJobs(),
      collector: persistenciaIncidentes.getCollectorStatus()
    });
  }));

  // Ingesta experimental de radio (desactivada por defecto, requiere token admin + PUIE_RADIO_EXPERIMENTAL=1)
  app.post('/api/experimental/radio', ruta(async (req, res) => {
    if (!esAdminDiagnostico(req)) return res.status(403).json({ error: 'Acceso restringido.' });
    const out = await radioExp.procesarSegmento(req.body || {});
    res.status(out.ok ? 200 : 400).json(out);
  }));

  // Alertas ciudadanas: jamás envían datos de prueba.
  async function avisarVigentes() {
    const [{ cortes }, reportes, subcategorias] = await Promise.all([obtenerCortes(), almacen.reportes(), almacen.subcategorias()]);
    await cuentas.notificar(eventosVigentes(cortes, reportes, subcategorias));
  }
  const exigir = (fn) => ruta(async (req, res) => {
    const cuenta = await cuentas.deSesion(req.get('x-sesion'));
    if (!cuenta) return res.status(401).json({ error: 'Vuelve a entrar con tu correo.' });
    return fn(req, res, cuenta);
  });
  app.post('/api/cuenta/codigo', rateLimit('cuenta-codigo', 10), ruta(async (req, res) => res.json(await cuentas.pedirCodigo(req.body.correo, req.ip))));
  app.post('/api/cuenta/entrar', ruta(async (req, res) => res.json(await cuentas.entrar(req.body.correo, req.body.codigo, req.body.nombre))));
  app.get('/api/cuenta', exigir(async (req, res, cuenta) => res.json({ cuenta: cuentas.publica(cuenta) })));
  app.post('/api/cuenta/alertas', exigir(async (req, res, cuenta) => {
    res.json({ cuenta: await cuentas.guardar(cuenta, req.body) });
    avisarVigentes().catch((error) => console.error(error));
  }));
  app.post('/api/cuenta/salir', ruta(async (req, res) => {
    await cuentas.salir(req.get('x-sesion'));
    res.json({});
  }));
  app.post('/api/cuenta/borrar', exigir(async (req, res, cuenta) => {
    await cuentas.borrar(cuenta);
    res.json({});
  }));
  if (!isVercel) {
    setInterval(() => avisarVigentes().catch((error) => console.error(error)), 5 * 60 * 1000).unref();
    // Planificador continuo embebido (desactivable con PAUDC_EMBEDDED_SCHEDULER=0 cuando corre el demonio independiente PAUDC)
    if (process.env.PAUDC_EMBEDDED_SCHEDULER !== '0') {
      puie.iniciarPlanificador();
    }
  }

  app.use(express.static(path.join(__dirname, 'public')));

  app.use((error, req, res, next) => {
    if (res.headersSent) return res.end(JSON.stringify({ error: 'No pude completar la consulta.' }) + '\n');
    if (error instanceof Rechazo) return res.status(400).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'El archivo o audio enviado es demasiado grande.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON no válido.' });
    console.error(error.name, error.message);
    res.status(500).json({ error: 'No se pudo completar la solicitud.' });
  });

  return { app, almacen, ia, puie, suve, store };
}

// Sin los audios la app funciona igual: un fallo aquí no debe impedir el arranque.
try {
  require('./services/audios').restaurar();
} catch (error) {
  console.warn('No se pudieron restaurar los audios:', error.message);
}

async function iniciar() {
  const { app, almacen, ia, puie, suve } = await crearAplicacion();
  const puerto = process.env.PORT || 3000;
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname !== '/api/suve/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const transport = new suve.WebSocketAudioTransport(ws);
      const voiceSession = suve.attachSession(transport, { userId: req.socket.remoteAddress || 'anon' });
      if (!voiceSession) return;
      transport.sendEvent({ type: 'ready', session_id: voiceSession.sessionId, suve: suve.status().active });
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        voiceSession.handleClientMessage(msg).catch((err) => {
          transport.sendEvent({ type: 'error', message: err.message || 'Error en sesión SUVE' });
        });
      });
      ws.on('close', () => voiceSession.dispose());
      ws.on('error', () => voiceSession.dispose());
    });
  });

  server.listen(puerto, process.env.HOST || undefined, () => {
    const st = suve.status();
    console.log(`Escuchando en el puerto ${puerto} (almacén: ${almacen.tipo}, gemini: ${ia.geminiActiva ? 'si' : 'no'}, puie: ${puie.habilitado ? 'si' : 'no'}, suve-stt: ${st.active.stt}, suve-tts: ${st.active.tts})`);
  });
}

if (require.main === module) {
  process.on('unhandledRejection', (err) => {
    console.error('[server] unhandledRejection:', err?.stack || err);
  });
  process.on('uncaughtException', (err) => {
    console.error('[server] uncaughtException:', err?.stack || err);
  });

  iniciar().catch((error) => {
    console.error('No se pudo iniciar:', error);
    process.exit(1);
  });
}

module.exports = { crearAplicacion };
