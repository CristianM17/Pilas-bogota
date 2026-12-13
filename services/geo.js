// Motor de resolución geográfica de Bogotá D.C. y cobertura metropolitana (Soacha y sabana).
// Combina catálogo oficial (20 localidades GeoJSON + 1.229 sectores catastrales/barrios),
// normalización de tildes, codificación fonética del español colombiano, distancia de edición,
// alias coloquiales y desambiguación controlada con niveles de confianza explícitos.

const fs = require('fs');
const path = require('path');
const { LOCALIDADES, normalizar } = require('./localidades');
const { listaBarrios, limitesBarrio, localidadDe, barrioDe } = require('./ubicacion');
const { resolvePoi } = require('./vias-poi');

const geoLocalidades = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'localidades.geojson'), 'utf8')
);
let rawBarrios = [];
try {
  rawBarrios = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'barrios.json'), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

// Municipios vecinos independientes (NO son localidades de Bogotá).
const MUNICIPIOS_VECINOS = [
  { codigo: 'soacha', nombre: 'Soacha', departamento: 'Cundinamarca', alias: ['suacha', 'socha', 'soacha cundinamarca', 'municipio de soacha'] },
  { codigo: 'chia', nombre: 'Chía', departamento: 'Cundinamarca', alias: ['chia'] },
  { codigo: 'cota', nombre: 'Cota', departamento: 'Cundinamarca', alias: ['cota cundinamarca'] },
  { codigo: 'funza', nombre: 'Funza', departamento: 'Cundinamarca', alias: ['funza'] },
  { codigo: 'mosquera', nombre: 'Mosquera', departamento: 'Cundinamarca', alias: ['mosquera'] },
  { codigo: 'madrid', nombre: 'Madrid', departamento: 'Cundinamarca', alias: ['madrid cundinamarca'] },
  { codigo: 'cajica', nombre: 'Cajicá', departamento: 'Cundinamarca', alias: ['cajica'] },
  { codigo: 'la_calera', nombre: 'La Calera', departamento: 'Cundinamarca', alias: ['calera', 'la calera'] },
  { codigo: 'zipaquira', nombre: 'Zipaquirá', departamento: 'Cundinamarca', alias: ['zipaquira', 'zipa'] },
  { codigo: 'facatativa', nombre: 'Facatativá', departamento: 'Cundinamarca', alias: ['facatativa', 'faca'] },
  { codigo: 'sopo', nombre: 'Sopó', departamento: 'Cundinamarca', alias: ['sopo'] },
  { codigo: 'sibate', nombre: 'Sibaté', departamento: 'Cundinamarca', alias: ['sibate'] }
];

// Alias coloquiales y variantes fonéticas/de dictado verificadas para las 20 localidades.
// `directo`: alta confianza (variantes ortográficas o abreviaciones claras).
// `aproximado`: requiere confirmación breve del usuario («¿Te refieres a Engativá?») si no hay certeza total.
const ALIAS_LOCALIDADES = {
  '01': { directo: ['usaquen', 'usa quem', 'usa ken'], aproximado: ['saquen', 'usaken', 'usequen', 'usaquin', 'osaken', 'saquin'] },
  '02': { directo: ['chapinero', 'chapi'], aproximado: ['chapineros', 'chapinera'] },
  '03': { directo: ['santa fe', 'santafe', 'santa fee'], aproximado: ['santa fue'] },
  '04': { directo: ['san cristobal', 'san cristobal sur'], aproximado: ['cristobal'] },
  '05': { directo: ['usme', 'usme pueblo'], aproximado: ['usmes', 'husme'] },
  '06': { directo: ['tunjuelito'], aproximado: ['tunjuelo', 'tunguelito', 'tunhuelito', 'tunjuelitos', 'tu huelito', 'tuhuelito', 'tu julito'] },
  '07': { directo: ['bosa', 'bosa centro', 'bosa recreo', 'bosa porvenir'], aproximado: ['boza', 'posa'] },
  '08': { directo: ['kennedy', 'kenedy', 'ciudad kennedy', 'kenedi'], aproximado: ['quenedi', 'quenedy', 'kene di', 'quene'] },
  '09': { directo: ['fontibon', 'fontivon'], aproximado: ['fontibom', 'fontigon', 'pontibon', 'fonti bon', 'fonteon'] },
  '10': { directo: ['engativa', 'engatiba', 'engati va'], aproximado: ['en gatillo', 'en gatillo va', 'gatillo', 'gatillo iba', 'en gatiba', 'enga tiba', 'en gativa', 'en creativa', 'negativa'] },
  '11': { directo: ['suba', 'suba centro', 'suba rincon', 'suba tibabuyes'], aproximado: ['suva', 'zuba', 'suban'] },
  '12': { directo: ['barrios unidos'], aproximado: ['barrio unido'] },
  '13': { directo: ['teusaquillo', 'teusaquiyo'], aproximado: ['teusa quillo', 'tusaquillo', 'teusadillo', 'teusaquio'] },
  '14': { directo: ['los martires', 'martires'], aproximado: ['martirez'] },
  '15': { directo: ['antonio narino', 'narino'], aproximado: ['antonio marinos', 'antonio narinos'] },
  '16': { directo: ['puente aranda', 'puentearanda'], aproximado: ['puente granda', 'puente arunda'] },
  '17': { directo: ['la candelaria', 'candelaria'], aproximado: ['candelarias'] },
  '18': { directo: ['rafael uribe uribe', 'rafael uribe'], aproximado: ['san rafael uribe', 'uribe uribe', 'san rafael uribe uribe', 'rafael uribe riber'] },
  '19': { directo: ['ciudad bolivar', 'cd bolivar', 'ciudad bolibar'], aproximado: ['siudad bolivar', 'ciudad olivar', 'ciudad boliva', 'su aboliva'] },
  '20': { directo: ['sumapaz', 'sumapas'], aproximado: ['suma paz'] }
};

// Centroides y límites precalculados para las 20 localidades desde el GeoJSON oficial.
const METADATA_LOCALIDADES = new Map();
for (const feature of geoLocalidades.features || []) {
  const codigo = feature.properties?.codigo;
  const nombre = feature.properties?.nombre;
  if (!codigo) continue;
  const puntos = (feature.geometry?.coordinates || []).flat(2);
  if (!puntos.length) continue;
  const lats = puntos.map((p) => p[1]);
  const lngs = puntos.map((p) => p[0]);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  METADATA_LOCALIDADES.set(codigo, {
    codigo,
    nombre,
    lat: Number(((minLat + maxLat) / 2).toFixed(5)),
    lng: Number(((minLng + maxLng) / 2).toFixed(5)),
    limites: [[minLat, minLng], [maxLat, maxLng]]
  });
}

// Centroides de barrios desde barrios.json.
const CENTROIDE_BARRIO = new Map();
for (const b of rawBarrios) {
  const clave = `${b.localidad}|${normalizar(b.nombre)}`;
  if (CENTROIDE_BARRIO.has(clave)) continue;
  const pts = (b.anillos || []).flat();
  if (!pts.length) continue;
  const lats = pts.map((p) => p[1]);
  const lngs = pts.map((p) => p[0]);
  CENTROIDE_BARRIO.set(clave, {
    lat: Number(((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(5)),
    lng: Number(((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(5))
  });
}

const STOPWORDS_GEO = new Set([
  'en', 'el', 'la', 'los', 'las', 'de', 'del', 'al', 'a', 'por', 'para', 'con', 'sin', 'que',
  'hay', 'pasa', 'pasando', 'esta', 'estan', 'vivo', 'viven', 'vivan', 'voy', 'vamos', 'hacia',
  'hasta', 'desde', 'cerca', 'alla', 'alli', 'ahi', 'aqui', 'listo', 'hola', 'oye', 'parce',
  'seraph', 'seraf', 'muestrame', 'muestra', 'busca', 'buscar', 'busques', 'quiero', 'dime',
  'cuenta', 'cuentame', 'acerca', 'acercame', 'enfoca', 'enfocame', 'llevame', 'mapa', 'zona',
  'localidad', 'barrio', 'sector', 'cortes', 'corte', 'agua', 'luz', 'energia', 'danos', 'dano',
  'huecos', 'reportes', 'reporte', 'novedades', 'incidentes', 'emergencia', 'emergencias',
  'hoy', 'ahora', 'mismo', 'solo', 'solamente', 'unicamente', 'tambien', 'pero', 'como', 'cuando',
  'donde', 'cual', 'cuales', 'ese', 'esa', 'eso', 'este', 'esta', 'punto', 'morado', 'azul',
  'amarillo', 'rojo', 'arriba', 'abajo', 'favor', 'porfa', 'porfavor', 'gracias', 'iba', 'me',
  'te', 'se', 'nos', 'mi', 'tu', 'su', 'un', 'una', 'unos', 'unas', 'y', 'o', 'u', 'si', 'no'
]);

function limpiarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Codificación fonética orientada al español colombiano (seseo, yeísmo, b/v, h muda, g/j, qu/k/c).
function foneticoEs(texto) {
  let s = limpiarTexto(texto).replace(/\s+/g, '');
  if (!s) return '';
  s = s
    .replace(/h/g, '')
    .replace(/ch/g, 'X')
    .replace(/ll/g, 'y')
    .replace(/qu/g, 'k')
    .replace(/c([ei])/g, 's$1')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/v/g, 'b')
    .replace(/g([ei])/g, 'j$1')
    .replace(/gu([ei])/g, 'g$1')
    .replace(/w/g, 'u')
    .replace(/x/g, 'ks')
    .replace(/nn/g, 'n')
    .replace(/rr/g, 'r')
    .replace(/([a-zX])\1+/g, '$1');
  return s;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const fila = new Uint16Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) fila[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let prev = fila[0];
    fila[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = fila[j];
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      fila[j] = Math.min(fila[j] + 1, fila[j - 1] + 1, prev + costo);
      prev = temp;
    }
  }
  return fila[b.length];
}

function similitud(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  return Math.max(0, 1 - levenshtein(a, b) / maxLen);
}

// Catálogos indexados para resolución rápida y precisa.
const LOCALIDADES_INDEX = LOCALIDADES.map((l) => {
  const norm = limpiarTexto(l.nombre);
  const aliases = ALIAS_LOCALIDADES[l.codigo] || { directo: [], aproximado: [] };
  const meta = METADATA_LOCALIDADES.get(l.codigo) || {};
  return {
    codigo: l.codigo,
    nombre: l.nombre,
    norm,
    sinArticulo: norm.replace(/^(la|los|el|las)\s+/, ''),
    fonetico: foneticoEs(norm),
    directos: [...new Set([norm, norm.replace(/^(la|los|el|las)\s+/, ''), ...aliases.directo.map(limpiarTexto)])],
    aproximados: [...new Set(aliases.aproximado.map(limpiarTexto))],
    lat: meta.lat ?? null,
    lng: meta.lng ?? null,
    limites: meta.limites || null
  };
});

const BARRIOS_PALABRAS_COMUNES = new Set([
  'plan', 'cundinamarca', 'colombia', 'bogota', 'centro', 'norte', 'sur', 'oriente', 'occidente',
  'modelo', 'progreso', 'union', 'libertad', 'esperanza', 'victoria', 'primavera', 'paraiso',
  'bosque', 'campo', 'prado', 'jardin', 'palmas', 'puente', 'estacion', 'plaza', 'parque',
  'pueblo', 'ciudad', 'avenida', 'calle', 'carrera', 'portal', 'terminal', 'nacional', 'popular',
  'industrial', 'comercial', 'residencial', 'militar', 'central', 'primero', 'segundo', 'tercero',
  'nuevo', 'nueva', 'viejo', 'alto', 'alta', 'bajo', 'baja', 'grande', 'chico', 'rico', 'pobre',
  'paz', 'sol', 'luna', 'cielo', 'tierra', 'agua', 'luz', 'fuego', 'viento', 'rio', 'lago',
  'san', 'santa', 'santo', 'villa', 'casa', 'torre', 'paso', 'cruce', 'zona', 'sector', 'barrio',
  'primero de mayo'
]);

const BARRIOS_POR_CLAVE = new Map();
const TODOS_BARRIOS = listaBarrios().map((b) => {
  const loc = LOCALIDADES.find((l) => l.codigo === b.localidad);
  const norm = limpiarTexto(b.nombre);
  const sinArt = norm.replace(/^(el|la|los|las)\s+/, '');
  const item = {
    localidad: b.localidad,
    nombreLocalidad: loc ? loc.nombre : '',
    barrio: b.nombre,
    nombre: loc ? `${b.nombre} (${loc.nombre})` : b.nombre,
    norm,
    sinArt,
    fonetico: foneticoEs(sinArt),
    ...(CENTROIDE_BARRIO.get(`${b.localidad}|${normalizar(b.nombre)}`) || { lat: null, lng: null })
  };
  for (const key of new Set([norm, sinArt])) {
    if (!key || key.length < 4) continue;
    // Evitar que palabras genéricas del español o nombres de departamentos ("plan", "cundinamarca", "colombia")
    // se indexen como barrios sueltos cuando no están acompañados del artículo o contexto barrial.
    if (BARRIOS_PALABRAS_COMUNES.has(key)) continue;
    const lista = BARRIOS_POR_CLAVE.get(key) || [];
    if (!lista.some((x) => x.localidad === item.localidad && x.barrio === item.barrio)) lista.push(item);
    BARRIOS_POR_CLAVE.set(key, lista);
  }
  return item;
});

function extraerVentanas(palabras, maxLen = 4) {
  const ventanas = [];
  for (let len = Math.min(maxLen, palabras.length); len >= 1; len -= 1) {
    for (let i = 0; i <= palabras.length - len; i += 1) {
      const slice = palabras.slice(i, i + len);
      // Ignorar ventanas compuestas solo por palabras funcionales.
      if (slice.every((w) => STOPWORDS_GEO.has(w))) continue;
      // No incluir stopwords en los extremos cuando hay más de una palabra salvo preposiciones propias de topónimos ("en gatillo", "la candelaria", "san cristobal", "los martires", "ciudad bolivar", "santa fe").
      const texto = slice.join(' ');
      ventanas.push({ texto, inicio: i, fin: i + len, len });
    }
  }
  return ventanas;
}

function buscarMunicipioVecino(textoLimpio) {
  const padded = ` ${textoLimpio} `;
  for (const m of MUNICIPIOS_VECINOS) {
    const nombres = [limpiarTexto(m.nombre), ...m.alias.map(limpiarTexto)];
    for (const n of nombres) {
      if (padded.includes(` ${n} `)) {
        return {
          status: 'metropolitan_municipality',
          municipality: m.nombre,
          department: m.departamento,
          code: m.codigo,
          confidence: 0.96,
          in_bogota: false,
          message: `${m.nombre} es un municipio independiente de ${m.departamento}, no una localidad de Bogotá.`
        };
      }
    }
  }
  return null;
}

function construirEntidadLocalidad(loc, confianza = 1.0, metodo = 'exact') {
  return {
    type: 'locality',
    municipality: 'Bogotá',
    locality_code: loc.codigo,
    locality: loc.nombre,
    neighborhood: null,
    display_name: loc.nombre,
    latitude: loc.lat,
    longitude: loc.lng,
    bounds: loc.limites,
    precision: 'locality',
    confidence: Number(confianza.toFixed(3)),
    match_method: metodo
  };
}

function construirEntidadBarrio(b, confianza = 0.95, metodo = 'exact') {
  return {
    type: 'neighborhood',
    municipality: 'Bogotá',
    locality_code: b.localidad,
    locality: b.nombreLocalidad,
    neighborhood: b.barrio,
    display_name: b.nombre,
    latitude: b.lat,
    longitude: b.lng,
    bounds: limitesBarrio(b.barrio, b.localidad),
    precision: 'neighborhood',
    confidence: Number(confianza.toFixed(3)),
    match_method: metodo
  };
}

/**
 * Resuelve entidades geográficas desde texto libre (voz o chat).
 * Prioriza:
 * 1) Localidades exactas / alias directos (evita que "San Rafael Uribe" choque con barrios "San Rafael")
 * 2) Municipios vecinos (Soacha, Chía, etc.)
 * 3) Barrios exactos (desambiguados por localidad mencionada o contexto activo)
 * 4) Alias aproximados y coincidencia fonética / distancia de edición con umbral de confianza
 *    -> confianza >= 0.85: resuelto automáticamente
 *    -> confianza 0.58–0.84: `needs_confirmation` con pregunta breve («¿Te refieres a Engativá?»)
 */
function resolveGeographicEntity(rawQuery, { activeLocality = '', allowMultiple = true } = {}) {
  const limpio = limpiarTexto(rawQuery);
  if (!limpio) {
    return { status: 'not_found', query: rawQuery, entities: [], candidates: [] };
  }

  const padded = ` ${limpio} `;
  const entidades = [];
  const candidatos = [];
  const spansUsados = [];
  const palabras = limpio.split(' ');

  // Paso 0 (Sección 56): Priorizar Puntos de Interés institucionales (universidades, hospitales, portales, aeropuertos)
  // ANTES de barrios homónimos (evita confundir "Universidad de los Andes" con barrios "Los Andes" en Barrios Unidos/Usme).
  const poi = resolvePoi(rawQuery);
  if (poi) {
    return {
      status: 'resolved',
      query: rawQuery,
      primary: poi,
      entities: [poi],
      candidates: [poi]
    };
  }

  const agregarLocalidadUnica = (lista, ent) => {
    if (!lista.some((x) => x.locality_code === ent.locality_code && x.neighborhood === ent.neighborhood)) {
      lista.push(ent);
    }
  };

  // Paso 1: Coincidencias exactas y alias directos de las 20 localidades (frases largas primero).
  const paresDirectos = [];
  for (const loc of LOCALIDADES_INDEX) {
    for (const alias of loc.directos) {
      paresDirectos.push({ alias, loc, len: alias.split(' ').length });
    }
  }
  paresDirectos.sort((a, b) => b.alias.length - a.alias.length);

  let textoRestante = padded;
  for (const { alias, loc } of paresDirectos) {
    if (alias.length < 3) continue;
    const aguja = ` ${alias} `;
    if (textoRestante.includes(aguja)) {
      const exacto = alias === loc.norm || alias === loc.sinArticulo;
      agregarLocalidadUnica(entidades, construirEntidadLocalidad(loc, exacto ? 1.0 : 0.94, exacto ? 'exact' : 'direct_alias'));
      textoRestante = textoRestante.split(aguja).join(' ');
      spansUsados.push(alias);
    }
  }

  // Paso 2: Alias aproximados de localidades (ej: "san rafael uribe", "en gatillo", "gatillo iba", "saquen").
  // Se evalúan ANTES de barrios ambiguos como "San Rafael" para evitar falsos choques.
  const paresAprox = [];
  for (const loc of LOCALIDADES_INDEX) {
    for (const alias of loc.aproximados) {
      paresAprox.push({ alias, loc, len: alias.length });
    }
  }
  paresAprox.sort((a, b) => b.len - a.len);

  for (const { alias, loc } of paresAprox) {
    const aguja = ` ${alias} `;
    if (textoRestante.includes(aguja) && !entidades.some((e) => e.locality_code === loc.codigo)) {
      // "san rafael uribe" contiene "rafael uribe" -> alta intención de Rafael Uribe Uribe,
      // pero si es un alias de transcripción muy deformado ("en gatillo", "saquen") pedimos confirmación.
      const esCasiExacto = alias.includes('rafael uribe');
      const ent = construirEntidadLocalidad(loc, esCasiExacto ? 0.88 : 0.72, esCasiExacto ? 'contextual_alias' : 'phonetic_alias');
      if (esCasiExacto) {
        agregarLocalidadUnica(entidades, ent);
      } else {
        agregarLocalidadUnica(candidatos, ent);
      }
      textoRestante = textoRestante.split(aguja).join(' ');
    }
  }

  // Paso 3: Municipios vecinos (Soacha, Chía, Funza, etc.) cuando no se pidió Bogotá explícitamente.
  const vecino = buscarMunicipioVecino(limpio);
  if (vecino && !entidades.length) {
    return {
      ...vecino,
      query: rawQuery,
      entities: [],
      candidates: [],
      suggest_news_search: true
    };
  }

  // Paso 4: Búsqueda exacta de barrios (desambiguando con localidad mencionada o contexto activo).
  const palabrasRestantes = textoRestante.trim().split(' ').filter(Boolean);
  const localidadesEnTexto = new Set(entidades.filter((e) => e.type === 'locality').map((e) => e.locality_code));
  const barriosAmbiguos = [];

  if (palabrasRestantes.length) {
    for (let i = 0; i < palabrasRestantes.length; i += 1) {
      for (let j = Math.min(i + 6, palabrasRestantes.length); j > i; j -= 1) {
        const frag = palabrasRestantes.slice(i, j).join(' ');
        if (frag.length < 4 || STOPWORDS_GEO.has(frag)) continue;
        // Evitar que "san rafael" dispare ambigüedad si ya resolvimos Rafael Uribe Uribe.
        if (frag === 'san rafael' && localidadesEnTexto.has('18')) continue;
        const grupo = BARRIOS_POR_CLAVE.get(frag);
        if (!grupo) continue;

        // No confundir un barrio que tiene el mismo nombre que una localidad ya detectada.
        if (LOCALIDADES_INDEX.some((l) => l.norm === frag || l.sinArticulo === frag)) {
          i = j - 1;
          break;
        }

        let elegido = null;
        if (grupo.length === 1) {
          elegido = grupo[0];
        } else {
          elegido = grupo.find((g) => localidadesEnTexto.has(g.localidad))
            || (activeLocality ? grupo.find((g) => g.localidad === activeLocality) : null);
        }

        if (elegido) {
          // Si ya existía la localidad padre en entidades, reemplazamos o complementamos con el barrio más preciso.
          const idxPadre = entidades.findIndex((e) => e.type === 'locality' && e.locality_code === elegido.localidad);
          const entBarrio = construirEntidadBarrio(elegido, 0.96, 'exact_neighborhood');
          if (idxPadre >= 0) entidades[idxPadre] = entBarrio;
          else agregarLocalidadUnica(entidades, entBarrio);
        } else {
          barriosAmbiguos.push({ query: frag, options: grupo.map((g) => construirEntidadBarrio(g, 0.7, 'ambiguous_neighborhood')) });
        }
        i = j - 1;
        break;
      }
    }
  }

  // Paso 5: Si todavía no resolvemos nada, aplicamos similitud fonética + distancia de edición
  // sobre ventanas de 1–3 palabras contra las 20 localidades y los barrios más relevantes.
  if (!entidades.length && !candidatos.length && !barriosAmbiguos.length) {
    const ventanas = extraerVentanas(palabras, 3);
    const mejores = new Map();

    for (const v of ventanas) {
      const vNorm = v.texto;
      const vFon = foneticoEs(vNorm);
      if (vFon.length < 4) continue;

      for (const loc of LOCALIDADES_INDEX) {
        // Evitar emparejar palabras muy cortas o demasiado disímiles en longitud.
        if (Math.abs(vFon.length - loc.fonetico.length) > Math.max(3, Math.ceil(loc.fonetico.length * 0.45))) continue;
        const simTxt = similitud(vNorm, loc.sinArticulo);
        const simFon = similitud(vFon, loc.fonetico);
        const score = Math.max(simTxt, simFon * 0.97);
        if (score >= 0.64) {
          const prev = mejores.get(loc.codigo);
          if (!prev || score > prev.score) {
            mejores.set(loc.codigo, { loc, score, fragmento: vNorm });
          }
        }
      }
    }

    const ordenados = [...mejores.values()].sort((a, b) => b.score - a.score);
    if (ordenados.length) {
      const top = ordenados[0];
      const segundo = ordenados[1];
      const margen = segundo ? top.score - segundo.score : 1;
      if (top.score >= 0.86 && margen >= 0.08) {
        agregarLocalidadUnica(entidades, construirEntidadLocalidad(top.loc, top.score, 'fuzzy_high_confidence'));
      } else {
        for (const item of ordenados.slice(0, 3)) {
          agregarLocalidadUnica(candidatos, construirEntidadLocalidad(item.loc, item.score, 'fuzzy_candidate'));
        }
      }
    }

    // Búsqueda aproximada de barrios si tampoco hubo candidatos de localidad.
    if (!entidades.length && !candidatos.length) {
      const mejoresBarrios = [];
      for (const v of ventanas.filter((x) => x.texto.length >= 5)) {
        const vFon = foneticoEs(v.texto);
        for (const b of TODOS_BARRIOS) {
          if (Math.abs(b.fonetico.length - vFon.length) > 2) continue;
          const score = Math.max(similitud(v.texto, b.sinArt), similitud(vFon, b.fonetico) * 0.95);
          if (score >= 0.84) {
            mejoresBarrios.push({ b, score });
          }
        }
      }
      mejoresBarrios.sort((a, b) => b.score - a.score);
      if (mejoresBarrios.length) {
        const top = mejoresBarrios[0];
        if (top.score >= 0.92 && (!mejoresBarrios[1] || top.score - mejoresBarrios[1].score >= 0.06)) {
          agregarLocalidadUnica(entidades, construirEntidadBarrio(top.b, top.score, 'fuzzy_neighborhood'));
        } else {
          for (const item of mejoresBarrios.slice(0, 3)) {
            agregarLocalidadUnica(candidatos, construirEntidadBarrio(item.b, item.score, 'fuzzy_neighborhood_candidate'));
          }
        }
      }
    }
  }

  // Decidir resultado final
  if (entidades.length) {
    const seleccion = allowMultiple ? entidades : [entidades[0]];
    return {
      status: 'resolved',
      query: rawQuery,
      entities: seleccion,
      primary: seleccion[0],
      candidates: candidatos,
      in_bogota: true
    };
  }

  if (barriosAmbiguos.length) {
    const opts = barriosAmbiguos[0].options;
    const locs = opts.map((o) => o.locality).slice(0, 4).join(', ');
    return {
      status: 'needs_confirmation',
      reason: 'ambiguous_neighborhood',
      query: rawQuery,
      entities: [],
      candidates: opts,
      clarification_question: `Hay varios sectores llamados ${opts[0].neighborhood} (${locs}). ¿A cuál localidad te refieres?`
    };
  }

  if (candidatos.length) {
    const top = candidatos[0];
    return {
      status: 'needs_confirmation',
      reason: 'low_confidence_phonetic',
      query: rawQuery,
      entities: [],
      candidates: candidatos,
      clarification_question: candidatos.length === 1
        ? `¿Te refieres a ${top.display_name}?`
        : `¿Te refieres a ${candidatos.slice(0, 2).map((c) => c.display_name).join(' o ')}?`
    };
  }

  if (/\bbogota\b/.test(limpio)) {
    return {
      status: 'resolved',
      query: rawQuery,
      entities: [{
        type: 'city',
        municipality: 'Bogotá',
        locality_code: '',
        locality: 'Bogotá',
        neighborhood: null,
        display_name: 'Bogotá',
        latitude: 4.6533,
        longitude: -74.0836,
        bounds: [[4.52, -74.21], [4.80, -74.02]],
        precision: 'city',
        confidence: 1.0,
        match_method: 'city_match'
      }],
      primary: {
        type: 'city',
        municipality: 'Bogotá',
        locality_code: '',
        locality: 'Bogotá',
        neighborhood: null,
        display_name: 'Bogotá',
        latitude: 4.6533,
        longitude: -74.0836,
        bounds: [[4.52, -74.21], [4.80, -74.02]],
        precision: 'city',
        confidence: 1.0,
        match_method: 'city_match'
      },
      candidates: [],
      in_bogota: true
    };
  }

  return { status: 'not_found', query: rawQuery, entities: [], candidates: [] };
}

function getLocalityMeta(codigoONombre) {
  if (!codigoONombre) return null;
  const norm = limpiarTexto(codigoONombre);
  const loc = LOCALIDADES_INDEX.find((l) => l.codigo === codigoONombre || l.norm === norm || l.sinArticulo === norm);
  return loc ? construirEntidadLocalidad(loc, 1.0, 'lookup') : null;
}

// Corredores viales, portales TransMilenio e hitos verificables de Bogotá para geolocalizar noticias
// que no nombran explícitamente la localidad (precisión siempre marcada como `corridor`, jamás `exact`).
const CORREDORES_E_HITOS_BOGOTA = [
  ['16', /\b(nqs.*(?:primero de mayo|calle 8 sur|calle 13|santa isabel|puente aranda)|calle 13.*(?:carrera 50|carrera 68|puente aranda)|zona industrial|san andresito de la 38)\b/i],
  ['15', /\b(restrepo|policarpa|hortua|ciudad jardin sur|calle 8 sur.*caracas|nqs.*calle 8 sur)\b/i],
  ['08', /\b(portal(?: de las)? americas|banderas|corabastos|mundo aventura|tintal|patio bonito|abastos|primero de mayo.*boyaca|avenida ciudad de cali.*americas)\b/i],
  ['07', /\b(portal(?: del)? sur|autopista sur.*(?:bosa|perdomo|estacion bosa)|bosa centro|bosa porvenir|bosa recreo|bosa laureles)\b/i],
  ['10', /\b(portal(?: de la)? 80|calle 80.*(?:carrera 90|boyaca|puente de guadua|engativa|ferias|quirigua)|minuto de dios|alamos norte|normandia|bachue|garces navas)\b/i],
  ['11', /\b(portal(?: de)? suba|avenida suba|subazar|colina campestre|mazuren|tibabuyes|toscana|suba rincon|prado veraniego|calle 170.*boyaca|calle 145)\b/i],
  ['01', /\b(portal(?: del)? norte|calle 170.*autopista norte|autopista norte.*(?:calle 170|calle 183|calle 193|calle 200|calle 127|calle 134|calle 142|tobia)|cedritos|unicentro|santa barbara|tobias|usaque)\b/i],
  ['09', /\b(aeropuerto(?: internacional)? el dorado|avenida el dorado.*(?:boyaca|cali|aeropuerto)|calle 26.*(?:aeropuerto|cali|modelia|fontibon)|hayuelos|zona franca|modelia|capellania|salitre occidental)\b/i],
  ['13', /\b(parque simon bolivar|estadio el campin|el campin|movistar arena|universidad nacional|galerias|ciudad salitre|gran estacion|corferias|nqs.*calle 53|calle 26.*nqs)\b/i],
  ['02', /\b(parque de la 93|zona t|zona rosa|lourdes|calle 72.*(?:septima|caracas|once)|calle 85.*(?:septima|quince)|calle 100.*(?:septima|novena|quince)|chico norte|virrey|chapinero alto)\b/i],
  ['03', /\b(parque nacional|las nieves|la macarena|perseverancia|monserrate|torre colpatria|san diego|centro internacional|calle 26.*caracas|calle 19.*septima)\b/i],
  ['17', /\b(plaza de bolivar|chorro de quevedo|eje ambiental|estacion las aguas|museo del oro|carrera septima.*calle 11)\b/i],
  ['14', /\b(san victorino|estacion de la sabana|paloquemao|ricaurte|santa fe barrio|plaza espana|calle 13.*caracas)\b/i],
  ['04', /\b(portal(?: del)? 20 de julio|20 de julio|veinte de julio|san blas|sosiego|san cristobal sur|la victoria sur|altamira sur)\b/i],
  ['06', /\b(portal(?: del)? tunal|parque el tunal|el tunal|venecia.*(?:autopista sur|boyaca|calle 45a sur)|muzu|san carlos sur|san benito|meissen.*tunal)\b/i],
  ['18', /\b(quiroga|marruecos|molinos sur|chircales|diana turbay|lomas sur|caracas.*(?:calle 40 sur|molinos|consue))\b/i],
  ['19', /\b(meissen|lucero alto|lucero bajo|sierra morena|arborizadora|jerusalen|candelaria la nueva|transmicable|el ensueno|perdomo|vista hermosa)\b/i],
  ['05', /\b(portal(?: de)? usme|usme pueblo|yomasa|santa librada|marichuela|danubio azul|alfonso lopez usme|via al llano.*usme)\b/i],
  ['12', /\b(siete de agosto|7 de agosto|alcazares|doce de octubre|12 de octubre|salitre magico|parque de los novios|nqs.*calle 68|calle 80.*nqs)\b/i],
  ['20', /\b(paramo de sumapaz|san juan de sumapaz|nazareth sumapaz)\b/i]
];

function resolverCorredorBogota(texto) {
  const norm = limpiarTexto(texto);
  if (!norm) return null;
  for (const [code, rx] of CORREDORES_E_HITOS_BOGOTA) {
    if (rx.test(norm)) {
      const meta = getLocalityMeta(code);
      if (meta) {
        return {
          municipality: 'Bogotá',
          locality_code: meta.locality_code,
          locality: meta.locality,
          neighborhood: null,
          latitude: meta.latitude,
          longitude: meta.longitude,
          precision: 'corridor',
          confidence: 0.78
        };
      }
    }
  }
  return null;
}

function geolocalizarTexto(texto, { activeLocality = '' } = {}) {
  const res = resolveGeographicEntity(texto, { activeLocality, allowMultiple: true });
  const corredor = resolverCorredorBogota(texto);
  if (res.status === 'resolved' && res.primary) {
    // Si solo coincidió un barrio homónimo de una avenida (ej. "av. Primero de Mayo" vs barrio Primero de Mayo)
    // y el texto describe un corredor vial explícito, priorizar el corredor verificado.
    if (
      corredor && (
        (res.primary.type === 'neighborhood' && /\b(av\.?|avenida|autopista|nqs|portal|aeropuerto)\b/i.test(texto)) ||
        (res.primary.type === 'poi' && /\b(cerca\s+al?|inmediaciones|alrededor|altura\s+del?|sector\s+del?)\b/i.test(texto))
      )
    ) {
      return corredor;
    }
    return {
      municipality: res.primary.municipality || 'Bogotá',
      locality_code: res.primary.locality_code || '',
      locality: res.primary.locality === 'Bogotá' ? null : res.primary.locality,
      neighborhood: res.primary.neighborhood || null,
      latitude: res.primary.latitude,
      longitude: res.primary.longitude,
      precision: res.primary.precision,
      confidence: res.primary.confidence
    };
  }
  if (res.status === 'metropolitan_municipality') {
    return {
      municipality: res.municipality,
      locality_code: '',
      locality: null,
      neighborhood: null,
      latitude: null,
      longitude: null,
      precision: 'municipality',
      confidence: res.confidence
    };
  }
  if (corredor) return corredor;
  return {
    municipality: 'Bogotá',
    locality_code: '',
    locality: null,
    neighborhood: null,
    latitude: null,
    longitude: null,
    precision: 'city',
    confidence: 0
  };
}

function reverseGeocode(lat, lng) {
  const code = localidadDe(lat, lng);
  if (!code) return null;
  const loc = LOCALIDADES.find((l) => l.codigo === code);
  const barrio = barrioDe(lat, lng) || null;
  return {
    municipality: 'Bogotá',
    locality_code: code,
    locality: loc ? loc.nombre : null,
    neighborhood: barrio,
    latitude: lat,
    longitude: lng,
    precision: 'exact'
  };
}

module.exports = {
  resolveGeographicEntity,
  geolocalizarTexto,
  getLocalityMeta,
  reverseGeocode,
  foneticoEs,
  levenshtein,
  limpiarTexto,
  MUNICIPIOS_VECINOS,
  LOCALIDADES_INDEX
};
