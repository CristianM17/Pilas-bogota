// Categorías fijas, subcategorías que crecen con el uso y sugerencia por palabras clave.
// La sugerencia no usa IA: es el respaldo que mantiene la app funcionando sin ella.
const { normalizar } = require('./localidades');

const CATEGORIAS = [
  { codigo: 'agua', nombre: 'Agua' },
  { codigo: 'luz', nombre: 'Luz' },
  { codigo: 'danos', nombre: 'Daños' }
];

const SEMILLAS = [
  ['agua', 'Sin agua', ['sin agua', 'no hay agua', 'no llega el agua', 'corte de agua']],
  ['agua', 'Fuga de agua', ['fuga', 'tubo roto', 'escape de agua', 'se esta botando']],
  ['luz', 'Sin luz', ['sin luz', 'no hay luz', 'apagon', 'corte de luz', 'sin energia']],
  ['luz', 'Cable caído', ['cable', 'cables']],
  ['danos', 'Hueco', ['hueco', 'crater', 'bache', 'hundimiento']],
  ['danos', 'Alumbrado público', ['alumbrado', 'poste', 'luminaria', 'lampara', 'farol', 'bombillo']],
  ['danos', 'Árbol caído', ['arbol', 'rama']]
];

const SINONIMOS = new Map([
  ['bache', 'hueco'], ['crater', 'hueco'], ['luminaria', 'alumbrado publico'],
  ['alumbrado', 'alumbrado publico'], ['poste', 'alumbrado publico'], ['arbol', 'arbol caido'],
  ['fuga', 'fuga de agua'], ['apagon', 'sin luz']
]);

const PROHIBIDAS = ['mierda', 'puta', 'puto', 'gonorrea', 'hijueputa', 'idiota', 'malparido', 'marica'];

// Raíz de una palabra: igual para singular y plural (bache/baches, árbol/árboles).
function raiz(palabra) {
  let p = palabra;
  if (p.length > 3 && p.endsWith('s')) p = p.slice(0, -1);
  if (p.length > 3 && p.endsWith('e')) p = p.slice(0, -1);
  return p;
}

const raices = (nombre) => normalizar(nombre).split(' ').map(raiz).join(' ');
const equivalencias = new Map([...SINONIMOS].map(([a, b]) => [raices(a), raices(b)]));

// Clave para no duplicar: sin tildes, sin plurales y con sinónimos unificados.
function clave(nombre) {
  const base = raices(nombre);
  return equivalencias.get(base) || base;
}

// Devuelve el nombre limpio o lanza un error con el motivo.
function validarNombreNuevo(nombre) {
  const limpio = String(nombre || '').replace(/\s+/g, ' ').trim();
  if (limpio.length < 3 || limpio.length > 30) throw new Error('El nombre debe tener entre 3 y 30 letras.');
  if (!/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ ]+$/.test(limpio)) throw new Error('El nombre solo puede tener letras.');
  if (limpio.split(' ').length > 4) throw new Error('Usa un nombre corto y genérico.');
  const partes = normalizar(limpio).split(' ');
  if (partes.some((p) => PROHIBIDAS.includes(p))) throw new Error('Ese nombre no está permitido.');
  return limpio.charAt(0).toUpperCase() + limpio.slice(1).toLowerCase();
}

function sugerir(descripcion) {
  const texto = ` ${normalizar(descripcion)} `;
  for (const [categoria, nombre, palabras] of SEMILLAS) {
    if (palabras.some((p) => texto.includes(` ${p} `) || texto.includes(` ${p}s `))) return { categoria, nombre };
  }
  return null;
}

// Evita publicar datos personales en la descripción.
function datosPersonales(texto) {
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(texto)) return 'un correo';
  if (/(\d[\s.-]?){7,}/.test(texto)) return 'un teléfono o número de documento';
  if (/\b[A-Z]{3}[\s-]?\d{3}\b/i.test(texto) && /placa/i.test(texto)) return 'una placa';
  return null;
}

const ofensivo = (texto) => normalizar(texto).split(' ').some((p) => PROHIBIDAS.includes(p));

module.exports = { CATEGORIAS, SEMILLAS, clave, validarNombreNuevo, sugerir, datosPersonales, ofensivo };
