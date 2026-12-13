const path = require('path');
const express = require('express');
const { LOCALIDADES } = require('./services/localidades');
const { listaBarrios, localidadDe, barrioDe } = require('./services/ubicacion');
const { crearServicio } = require('./services/cortes');
const { CATEGORIAS, sugerir } = require('./services/categorias');
const { crearReglas, sembrar, publico, Rechazo } = require('./services/reportes');
const { crearIa } = require('./services/ia');
const { canalDe } = require('./services/canales');
const { crearCorreo } = require('./services/correo');
const { crearCuentas } = require('./services/cuentas');
const { cuentasMemoria, cuentasMysql } = require('./services/almacen-cuentas');
const { crearAsistente } = require('./services/asistente');
const { crearAlmacenMemoria } = require('./services/almacen-memoria');
const { crearAlmacenMysql, configDesdeEntorno } = require('./services/almacen-mysql');

// En local la clave se lee de app/.env; en la plataforma, de sus variables secretas.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') console.warn('No se pudo leer .env:', error.message);
}

async function iniciar() {
  const config = configDesdeEntorno();
  const almacen = config ? crearAlmacenMysql(config) : crearAlmacenMemoria();
  await almacen.iniciar();
  await sembrar(almacen, { conEjemplos: process.env.DATOS_DE_PRUEBA !== '0' });
  if (almacen.tipo === 'memoria') console.warn('Sin base de datos: los reportes se perderán al reiniciar.');

  const app = express();
  const obtenerCortes = crearServicio({
    archivo: path.join(__dirname, 'data', 'cortes-ultimo.json'),
    usarMcp: process.env.CORTES_MCP !== '0'
  });
  const reglas = crearReglas(almacen);
  const ia = crearIa();
  const asistente = crearAsistente(ia);
  const almacenCuentas = config ? cuentasMysql(almacen.pool) : cuentasMemoria();
  await almacenCuentas.iniciar();
  const correo = crearCorreo();
  const cuentas = crearCuentas(almacenCuentas, correo);
  // Huella del origen: dirección y un identificador aleatorio del navegador.
  const autor = (req) => String(req.get('x-dispositivo') || '').slice(0, 64);
  const origen = (req) => `${req.ip}|${autor(req)}`;
  const entregar = (req, lista) => lista.map((r) => publico(r, autor(req)));
  const ruta = (fn) => (req, res, next) => fn(req, res).catch(next);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/salud', (req, res) => res.json({ ok: true, almacen: almacen.tipo, ia: ia.activa, correo: correo.modo }));
  app.get('/api/localidades', (req, res) => res.json({ localidades: LOCALIDADES }));
  app.get('/api/barrios', (req, res) => res.json({ barrios: listaBarrios() }));
  app.get('/api/localidades.geojson', (req, res) => {
    res.type('application/geo+json');
    res.sendFile(path.join(__dirname, 'data', 'localidades.geojson'), { maxAge: '1d' });
  });
  app.get('/api/cortes', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await obtenerCortes());
  }));

  app.get('/api/categorias', ruta(async (req, res) => {
    res.json({ categorias: CATEGORIAS, subcategorias: await almacen.subcategorias() });
  }));
  app.post('/api/sugerencia', ruta(async (req, res) => {
    const descripcion = String(req.body.descripcion || '').slice(0, 300);
    const subcategorias = await almacen.subcategorias();
    const conIa = await ia.clasificar(descripcion, subcategorias);
    if (conIa) return res.json({ sugerencia: conIa, origen: 'ia' });
    // Respaldo sin IA: palabras clave.
    const simple = sugerir(descripcion);
    const tipo = simple && subcategorias.find((s) => s.categoria === simple.categoria && s.nombre === simple.nombre);
    res.json({ sugerencia: tipo ? { categoria: tipo.categoria, subcategoriaId: tipo.id, nombre: tipo.nombre } : null, origen: 'palabras' });
  }));
  app.get('/api/resumen', ruta(async (req, res) => {
    const localidad = LOCALIDADES.find((l) => l.codigo === req.query.localidad);
    if (!localidad || !ia.activa) return res.json({ resumen: null });
    const [{ cortes }, reportes, subcategorias] = await Promise.all([obtenerCortes(), almacen.reportes(), almacen.subcategorias()]);
    const delLugar = reportes
      .filter((r) => r.localidad === localidad.codigo && r.estado === 'activo')
      .map((r) => ({ ...r, tipo: (subcategorias.find((s) => s.id === r.subcategoriaId) || {}).nombre }));
    res.json({ resumen: await ia.resumir(localidad.nombre, cortes.filter((c) => c.localidad === localidad.codigo), delLugar) });
  }));
  app.get('/api/reportes', ruta(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ reportes: entregar(req, await almacen.reportes()), persistente: almacen.tipo !== 'memoria' });
  }));
  app.post('/api/reportes/parecidos', ruta(async (req, res) => {
    res.json({ reportes: entregar(req, await reglas.parecidos(req.body)) });
  }));
  app.post('/api/reportes', ruta(async (req, res) => {
    // El nombre visible sale de la sesión, nunca de lo que envíe el navegador.
    const cuenta = await cuentas.deSesion(req.get('x-sesion'));
    const nombreAutor = cuenta && !req.body.anonimo ? cuenta.nombre : '';
    const reporte = await reglas.crear(req.body, origen(req), autor(req), nombreAutor);
    const tipo = (await almacen.subcategorias()).find((s) => s.id === reporte.subcategoriaId);
    const nombreTipo = (tipo && tipo.nombre) || reporte.categoria;
    cuentas.notificar([{
      clave: `reporte-${reporte.id}`, categoria: reporte.categoria, localidad: reporte.localidad,
      barrios: reporte.barrio ? [reporte.barrio] : [],
      texto: `Reporte sin verificar: ${nombreTipo}${reporte.barrio ? ` en ${reporte.barrio}` : ''}.`
    }], { exceptoId: cuenta && cuenta.id }).catch((error) => console.error(error));
    res.status(201).json({ reporte: publico(reporte, autor(req)), canal: canalDe(reporte.categoria, tipo && tipo.nombre) });
  }));
  app.post('/api/reportes/:id/confirmar', ruta(async (req, res) => {
    const reporte = await reglas.confirmar(req.params.id, req.body.tipo, origen(req), autor(req));
    res.json({ reporte: publico(reporte, autor(req)) });
  }));
  app.post('/api/reportes/:id/actualizar', ruta(async (req, res) => {
    const reporte = await reglas.actualizar(req.params.id, req.body, origen(req), autor(req));
    res.json({ reporte: publico(reporte, autor(req)) });
  }));
  app.get('/api/reportes/:id/foto', ruta(async (req, res) => {
    const foto = await almacen.foto(Number(req.params.id));
    if (!foto) return res.status(404).end();
    res.type('image/jpeg').send(foto);
  }));

  // La ubicación llega en el cuerpo para que no quede en la dirección, y no se guarda.
  app.post('/api/zona', (req, res) => {
    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng);
    const localidad = Number.isFinite(lat) && Number.isFinite(lng) ? localidadDe(lat, lng) : null;
    res.json({ localidad: localidad || null, barrio: localidad ? barrioDe(lat, lng) : '' });
  });
  app.post('/api/asistente', ruta(async (req, res) => {
    res.json(await asistente(req.body.mensajes, await almacen.subcategorias()));
  }));

  async function avisarCortes() {
    const { cortes } = await obtenerCortes();
    await cuentas.notificar(cortes.map((c) => ({
      clave: `corte-${c.id}`, categoria: c.servicio, localidad: c.localidad, barrios: c.barrios,
      texto: `Corte de ${c.servicio} ${c.estado} en ${c.nombreLocalidad}${c.barrios.length ? ` (${c.barrios.slice(0, 6).join(', ')})` : ''}.`
    })));
  }
  const exigir = (fn) => ruta(async (req, res) => {
    const cuenta = await cuentas.deSesion(req.get('x-sesion'));
    if (!cuenta) return res.status(401).json({ error: 'Vuelve a entrar con tu correo.' });
    return fn(req, res, cuenta);
  });
  app.post('/api/cuenta/codigo', ruta(async (req, res) => res.json(await cuentas.pedirCodigo(req.body.correo, req.ip))));
  app.post('/api/cuenta/entrar', ruta(async (req, res) => res.json(await cuentas.entrar(req.body.correo, req.body.codigo, req.body.nombre))));
  app.get('/api/cuenta', exigir(async (req, res, cuenta) => res.json({ cuenta: cuentas.publica(cuenta) })));
  app.post('/api/cuenta/alertas', exigir(async (req, res, cuenta) => {
    res.json({ cuenta: await cuentas.guardar(cuenta, req.body) });
    avisarCortes().catch((error) => console.error(error));
  }));
  app.post('/api/cuenta/salir', ruta(async (req, res) => {
    await cuentas.salir(req.get('x-sesion'));
    res.json({});
  }));
  app.post('/api/cuenta/borrar', exigir(async (req, res, cuenta) => {
    await cuentas.borrar(cuenta);
    res.json({});
  }));
  setInterval(() => avisarCortes().catch((error) => console.error(error)), 15 * 60 * 1000).unref();

  app.use(express.static(path.join(__dirname, 'public')));

  app.use((error, req, res, next) => {
    if (error instanceof Rechazo) return res.status(400).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'La foto es demasiado grande.' });
    console.error(error);
    res.status(500).json({ error: 'No se pudo completar la solicitud.' });
  });

  const puerto = process.env.PORT || 3000;
  app.listen(puerto, () => console.log(`Escuchando en el puerto ${puerto} (almacén: ${almacen.tipo})`));
}

iniciar().catch((error) => {
  console.error('No se pudo iniciar:', error);
  process.exit(1);
});
