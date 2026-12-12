// Reglas de los reportes ciudadanos.
const crypto = require('crypto');
const { CATEGORIAS, SEMILLAS, clave, validarNombreNuevo, datosPersonales, ofensivo } = require('./categorias');
const { localidadDe, barrioDe, metros } = require('./ubicacion');
const { leerFoto } = require('./foto');

const UMBRAL = 3;
const RADIO_DUPLICADO_M = 80;
const MAXIMO_POR_VENTANA = 5;
const VENTANA_MS = 10 * 60 * 1000;

class Rechazo extends Error {}

// El identificador del dispositivo es aleatorio y se guarda solo como huella.
const huella = (texto) => crypto.createHash('sha256').update(`${process.env.DEVICE_HASH_SALT || 'qp'}|${texto}`).digest('hex');

// Permite reconocer a quien creó un reporte desde el mismo navegador, aunque cambie de red.
const huellaAutor = (id) => (id ? huella(`autor|${id}`) : '');
const esAutor = (reporte, id) => Boolean(reporte.autor) && reporte.autor === huellaAutor(id);

// Lo que se entrega al navegador: nunca salen las huellas.
function publico({ autor, dispositivo, ...reporte }, autorId) {
  return { ...reporte, mio: esAutor({ autor }, autorId) };
}

function limpiarTexto(valor, etiqueta, minimo) {
  const texto = String(valor || '').replace(/\s+/g, ' ').trim();
  if (texto.length < minimo || texto.length > 300) throw new Rechazo(`${etiqueta} debe tener de ${minimo} a 300 letras.`);
  const personal = datosPersonales(texto);
  if (personal) throw new Rechazo(`Quita ${personal}: no publicamos datos personales.`);
  if (ofensivo(texto)) throw new Rechazo('Escribe sin palabras ofensivas.');
  return texto;
}

const EJEMPLOS = [
  ['danos', 'Hueco', 4.6297, -74.1538, 'Hueco grande en el carril derecho.'],
  ['danos', 'Alumbrado público', 4.6486, -74.0628, 'Luminaria apagada hace varias noches.'],
  ['danos', 'Árbol caído', 4.7411, -74.0840, 'Árbol caído que tapa parte del andén.'],
  ['agua', 'Fuga de agua', 4.5772, -74.0907, 'Sale agua de la calzada.'],
  ['luz', 'Cable caído', 4.6764, -74.1120, 'Cable colgando cerca del paradero.'],
  ['danos', 'Hueco', 4.6109, -74.0700, 'Hundimiento junto a la esquina.'],
  ['danos', 'Alumbrado público', 4.6190, -74.1910, 'Dos postes sin luz en la misma cuadra.'],
  ['danos', 'Hueco', 4.7110, -74.0720, 'Varios huecos seguidos sobre la vía principal.'],
  ['danos', 'Árbol caído', 4.6965, -74.0330, 'Rama grande caída sobre el andén.'],
  ['agua', 'Sin agua', 4.5560, -74.1420, 'No llega agua desde la madrugada.'],
  ['luz', 'Sin luz', 4.6750, -74.1430, 'Varias casas sin energía.'],
  ['danos', 'Alumbrado público', 4.5720, -74.1100, 'Parque a oscuras por luminarias dañadas.']
];

async function sembrar(almacen, { conEjemplos }) {
  for (const [categoria, nombre] of SEMILLAS) {
    await almacen.crearSubcategoria({ categoria, nombre, clave: clave(nombre), origen: 'semilla' });
  }
  if (!conEjemplos || (await almacen.reportes()).length) return;
  const subcategorias = await almacen.subcategorias();
  for (const [categoria, nombre, lat, lng, descripcion] of EJEMPLOS) {
    await almacen.crearReporte({
      categoria,
      subcategoriaId: subcategorias.find((s) => s.clave === clave(nombre)).id,
      descripcion,
      lat,
      lng,
      localidad: localidadDe(lat, lng),
      barrio: barrioDe(lat, lng),
      foto: null,
      prueba: true,
      creado: new Date().toISOString(),
      dispositivo: huella('ejemplo')
    });
  }
}

function crearReglas(almacen, { reloj = Date.now } = {}) {
  const envios = new Map();

  function punto(datos) {
    const lat = Number(datos.lat);
    const lng = Number(datos.lng);
    const localidad = Number.isFinite(lat) && Number.isFinite(lng) ? localidadDe(lat, lng) : null;
    if (!localidad) throw new Rechazo('El punto debe estar dentro de Bogotá.');
    return { lat, lng, localidad };
  }

  function frenar(origen) {
    const ahora = reloj();
    const recientes = (envios.get(origen) || []).filter((t) => ahora - t < VENTANA_MS);
    if (recientes.length >= MAXIMO_POR_VENTANA) throw new Rechazo('Has enviado varios reportes seguidos. Espera unos minutos.');
    recientes.push(ahora);
    envios.set(origen, recientes);
  }

  async function parecidos(datos) {
    const aqui = punto(datos);
    return (await almacen.reportes()).filter((r) =>
      r.estado === 'activo' && r.subcategoriaId === Number(datos.subcategoriaId) && metros(aqui, r) <= RADIO_DUPLICADO_M);
  }

  async function crear(datos, origen, autorId, nombreAutor = '') {
    const aqui = punto(datos);
    const descripcion = String(datos.descripcion || '').replace(/\s+/g, ' ').trim();
    if (descripcion.length < 8 || descripcion.length > 300) throw new Rechazo('Describe lo que pasa en 8 a 300 letras.');
    const personal = datosPersonales(descripcion);
    if (personal) throw new Rechazo(`Quita ${personal} de la descripción: no publicamos datos personales.`);
    const barrio = String(datos.barrio || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (datosPersonales(barrio)) throw new Rechazo('Escribe solo el nombre del barrio.');
    if (!CATEGORIAS.some((c) => c.codigo === datos.categoria)) throw new Rechazo('Elige una categoría.');

    let foto = null;
    try {
      if (datos.foto) foto = leerFoto(datos.foto);
    } catch (error) {
      throw new Rechazo(error.message);
    }
    if (datos.categoria === 'danos' && !foto) throw new Rechazo('Los reportes de daños necesitan una foto.');

    const subcategorias = await almacen.subcategorias();
    let subcategoria = subcategorias.find((s) => s.id === Number(datos.subcategoriaId) && s.categoria === datos.categoria);
    let nombreNuevo = null;
    if (!subcategoria) {
      try {
        nombreNuevo = validarNombreNuevo(datos.nuevaSubcategoria);
      } catch (error) {
        throw new Rechazo(datos.nuevaSubcategoria ? error.message : 'Elige el tipo de problema.');
      }
      // Si ya existe con otro nombre parecido, se usa esa.
      subcategoria = subcategorias.find((s) => s.clave === clave(nombreNuevo));
    }

    frenar(origen);
    subcategoria = subcategoria || await almacen.crearSubcategoria({
      categoria: datos.categoria, nombre: nombreNuevo, clave: clave(nombreNuevo), origen: 'persona'
    });
    return almacen.crearReporte({
      categoria: subcategoria.categoria,
      subcategoriaId: subcategoria.id,
      descripcion,
      ...aqui,
      barrio: barrio || barrioDe(aqui.lat, aqui.lng),
      foto,
      prueba: false,
      creado: new Date(reloj()).toISOString(),
      dispositivo: huella(origen),
      autor: huellaAutor(autorId),
      nombreAutor
    });
  }

  async function confirmar(id, tipo, origen, autorId) {
    if (!['sigue', 'resuelto', 'inapropiado'].includes(tipo)) throw new Rechazo('Acción no válida.');
    let umbral = UMBRAL;
    // Quien lo reportó puede darlo por solucionado sin esperar a otras personas.
    if (tipo === 'resuelto') {
      const actual = await almacen.reporte(Number(id));
      if (actual && esAutor(actual, autorId)) umbral = 1;
    }
    const reporte = await almacen.confirmar(Number(id), tipo, huella(origen), umbral);
    if (!reporte) throw new Rechazo('Ese reporte ya no está disponible.');
    return reporte;
  }

  // Cualquiera puede contar qué cambió; solo quien lo creó corrige el tipo o la descripción.
  async function actualizar(id, datos, origen, autorId) {
    const actual = await almacen.reporte(Number(id));
    if (!actual) throw new Rechazo('Ese reporte ya no está disponible.');
    const nota = String(datos.nota || '').trim() ? limpiarTexto(datos.nota, 'La novedad', 4) : '';
    const cambios = {};
    if (esAutor(actual, autorId)) {
      if (datos.descripcion !== undefined) {
        const descripcion = limpiarTexto(datos.descripcion, 'La descripción', 8);
        if (descripcion !== actual.descripcion) cambios.descripcion = descripcion;
      }
      if (datos.subcategoriaId && Number(datos.subcategoriaId) !== actual.subcategoriaId) {
        const tipo = (await almacen.subcategorias()).find((s) => s.id === Number(datos.subcategoriaId));
        if (!tipo) throw new Rechazo('Elige el tipo de problema.');
        if (tipo.categoria === 'danos' && !actual.tieneFoto) throw new Rechazo('Un reporte de daños necesita foto: crea uno nuevo.');
        Object.assign(cambios, { categoria: tipo.categoria, subcategoriaId: tipo.id });
      }
    }
    if (!nota && !Object.keys(cambios).length) throw new Rechazo('Escribe qué cambió.');
    frenar(origen);
    if (Object.keys(cambios).length) await almacen.editarReporte(actual.id, cambios);
    await almacen.agregarNovedad(actual.id, {
      texto: nota || 'Quien lo reportó corrigió la información.',
      creado: new Date(reloj()).toISOString(),
      dispositivo: huella(origen)
    });
    return almacen.reporte(actual.id);
  }

  return { crear, confirmar, actualizar, parecidos };
}

module.exports = { crearReglas, sembrar, publico, Rechazo };
