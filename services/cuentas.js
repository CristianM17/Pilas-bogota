// Acceso con código al correo, preferencias de alertas y envío de avisos.
const crypto = require('crypto');
const { Rechazo } = require('./reportes');
const { LOCALIDADES, normalizar } = require('./localidades');
const { correoCodigo, correoNovedades } = require('./plantillas-correo');
const { ofensivo, datosPersonales, CATEGORIAS } = require('./categorias');

const VIGENCIA_CODIGO_MS = 10 * 60 * 1000;
const VIGENCIA_SESION_MS = 30 * 24 * 60 * 60 * 1000;
const PEDIDOS_POR_VENTANA = 3;
const VENTANA_MS = 15 * 60 * 1000;
const INTENTOS = 5;
const MAXIMO_ALERTAS = 5;
const RESERVADOS = /alcald|oficial|acueducto|enel|bogot|admin|anonim|gobierno|policia/;

const huella = (texto) => crypto.createHash('sha256').update(`${process.env.DEVICE_HASH_SALT || 'qp'}|${texto}`).digest('hex');
const sinArticulo = (t) => normalizar(String(t || '')).replace(/^(el|la|los|las)\s+/, '');

function validarCorreo(valor) {
  const correo = String(valor || '').trim().toLowerCase();
  if (correo.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) throw new Rechazo('Escribe un correo válido.');
  return correo;
}

function validarNombre(valor) {
  const nombre = String(valor || '').replace(/\s+/g, ' ').trim();
  if (!/^[\p{L}0-9 ._-]{2,30}$/u.test(nombre)) throw new Rechazo('El nombre visible debe tener de 2 a 30 letras.');
  if (ofensivo(nombre) || datosPersonales(nombre)) throw new Rechazo('Elige otro nombre.');
  if (RESERVADOS.test(normalizar(nombre))) throw new Rechazo('Ese nombre parece de una entidad. Elige otro.');
  return nombre;
}

function validarAlertas(lista) {
  if (!Array.isArray(lista) || lista.length > MAXIMO_ALERTAS) throw new Rechazo(`Puedes tener hasta ${MAXIMO_ALERTAS} alertas.`);
  return lista.map((a) => {
    const categoria = String((a && a.categoria) || '');
    const localidad = String((a && a.localidad) || '');
    const barrio = String((a && a.barrio) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (categoria && !CATEGORIAS.some((c) => c.codigo === categoria)) throw new Rechazo('Categoría no válida.');
    if (!LOCALIDADES.some((l) => l.codigo === localidad)) throw new Rechazo('Elige una localidad.');
    if (datosPersonales(barrio)) throw new Rechazo('Escribe solo el nombre del barrio.');
    return { categoria, localidad, barrio };
  });
}

// Un aviso coincide por categoría, localidad y, si se pidió, barrio.
function coincide(alerta, evento) {
  if (alerta.categoria && alerta.categoria !== evento.categoria) return false;
  if (alerta.localidad !== evento.localidad) return false;
  if (!alerta.barrio || !evento.barrios.length) return true;
  const buscado = sinArticulo(alerta.barrio);
  return evento.barrios.some((b) => {
    const nombre = sinArticulo(b);
    return Boolean(nombre) && (nombre.includes(buscado) || buscado.includes(nombre));
  });
}

const publica = ({ correo, nombre, alertas }) => ({ correo, nombre, alertas });

function crearCuentas(almacen, correo, { reloj = Date.now, azar = () => crypto.randomInt(0, 1000000) } = {}) {
  const pedidos = new Map();

  function frenar(llave) {
    const ahora = reloj();
    const recientes = (pedidos.get(llave) || []).filter((t) => ahora - t < VENTANA_MS);
    if (recientes.length >= PEDIDOS_POR_VENTANA) throw new Rechazo('Pediste varios códigos. Espera unos minutos.');
    recientes.push(ahora);
    pedidos.set(llave, recientes);
  }

  async function pedirCodigo(valor, ip) {
    if (correo.modo === 'apagado') throw new Rechazo('El envío de correos no está configurado todavía.');
    const destino = validarCorreo(valor);
    frenar(`correo|${destino}`);
    frenar(`ip|${ip}`);
    const codigo = String(azar()).padStart(6, '0');
    await almacen.guardarCodigo(destino, { huella: huella(`${destino}|${codigo}`), expira: reloj() + VIGENCIA_CODIGO_MS, intentos: 0 });
    const enviado = await correo.enviar(destino, 'Tu código para entrar',
      `Tu código es ${codigo}. Vence en 10 minutos. Si no lo pediste, ignora este mensaje.`, correoCodigo(codigo));
    if (!enviado) throw new Rechazo('No se pudo enviar el correo. Intenta más tarde.');
    // Solo en modo de demostración se devuelve el código.
    return correo.modo === 'demo' ? { codigoDemo: codigo } : {};
  }

  async function entrar(valor, codigo, nombre) {
    const destino = validarCorreo(valor);
    const guardado = await almacen.codigo(destino);
    if (!guardado || guardado.expira < reloj() || guardado.intentos >= INTENTOS) throw new Rechazo('El código venció. Pide uno nuevo.');
    if (guardado.huella !== huella(`${destino}|${String(codigo || '').trim()}`)) {
      await almacen.guardarCodigo(destino, { ...guardado, intentos: guardado.intentos + 1 });
      throw new Rechazo('El código no coincide.');
    }
    let cuenta = await almacen.porCorreo(destino);
    if (!cuenta) cuenta = await almacen.crear(destino, validarNombre(nombre));
    await almacen.borrarCodigo(destino);
    const token = crypto.randomBytes(32).toString('hex');
    await almacen.crearSesion(huella(token), cuenta.id, reloj() + VIGENCIA_SESION_MS);
    return { token, cuenta: publica(cuenta) };
  }

  async function deSesion(token) {
    if (!/^[0-9a-f]{64}$/.test(String(token || ''))) return null;
    const sesion = await almacen.sesion(huella(token));
    return sesion && sesion.expira > reloj() ? almacen.porId(sesion.cuentaId) : null;
  }

  async function guardar(cuenta, datos) {
    const nueva = { nombre: validarNombre(datos.nombre || cuenta.nombre), alertas: validarAlertas(datos.alertas || []) };
    await almacen.guardar(cuenta.id, nueva);
    return publica({ ...cuenta, ...nueva });
  }

  // Cada persona recibe un solo correo por evento.
  async function notificar(eventos) {
    if (correo.modo === 'apagado' || !eventos.length) return 0;
    let enviados = 0;
    for (const cuenta of await almacen.todas()) {
      const nuevos = [];
      for (const evento of eventos) {
        if (cuenta.alertas.some((a) => coincide(a, evento)) && await almacen.marcarAviso(cuenta.id, evento.clave)) nuevos.push(evento);
      }
      if (!nuevos.length) continue;
      if (await correo.enviar(cuenta.correo, 'Hay novedades en tus zonas', nuevos.map((e) => `- ${e.texto}`).join('\n'), correoNovedades(nuevos))) enviados += 1;
      // Si no salió, se olvida la marca para reintentarlo después.
      else for (const evento of nuevos) await almacen.desmarcarAviso(cuenta.id, evento.clave);
    }
    return enviados;
  }

  return {
    pedirCodigo, entrar, deSesion, guardar, notificar, publica,
    salir: (token) => almacen.borrarSesion(huella(String(token || ''))),
    borrar: (cuenta) => almacen.borrar(cuenta.id)
  };
}

module.exports = { crearCuentas, coincide };
