// Road Segment Intelligence + Institutional POI Catalog + Strict Road Verification (Secciones 54–57).
// Resuelve tramos viales (vía principal + intersección inicial/final + geometría + intersección espacial)
// y puntos de interés (universidades, hospitales, estaciones, parques, centros comerciales) con prioridad
// institucional para evitar falsos positivos con barrios homónimos (ej. Universidad de los Andes vs barrio Los Andes).

const { metros, localidadDe } = require('./ubicacion');
const { LOCALIDADES } = require('./localidades');

const NUMEROS_PALABRA = new Map([
  ['primero', '1'], ['primera', '1'], ['uno', '1'], ['dos', '2'], ['tres', '3'], ['cuatro', '4'],
  ['cinco', '5'], ['seis', '6'], ['siete', '7'], ['septima', '7'], ['ocho', '8'], ['octava', '8'],
  ['nueve', '9'], ['novena', '9'], ['diez', '10'], ['decima', '10'], ['once', '11'], ['doce', '12'],
  ['trece', '13'], ['catorce', '14'], ['quince', '15'], ['dieciseis', '16'], ['diecisiete', '17'],
  ['dieciocho', '18'], ['diecinueve', '19'], ['veinte', '20'], ['veintiseis', '26'], ['treinta', '30'],
  ['cuarenta y cinco', '45'], ['cincuenta', '50'], ['cincuenta y tres', '53'], ['sesenta y ocho', '68'],
  ['setenta y dos', '72'], ['ochenta', '80'], ['cien', '100'], ['ciento dieciseis', '116'],
  ['ciento veintisiete', '127'], ['ciento setenta', '170']
]);

function normTexto(texto) {
  return String(texto || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizarNumerosViales(texto) {
  let s = normTexto(texto);
  for (const [pal, num] of NUMEROS_PALABRA) {
    s = s.replace(new RegExp(`\\b(calle|carrera|avenida|transversal|diagonal|cl|kr|ak|ac|tv|dg)\\s+${pal}\\b`, 'g'), `$1 ${num}`);
  }
  return s;
}

// Catálogo verificado de corredores arteria de Bogotá con nodos de intersección reales (WGS84).
const VIAS_CATALOGO = [
  {
    id: 'av_nqs',
    nombre: 'Avenida NQS',
    orientacion: 'NS',
    aliases: ['avenida nqs', 'av nqs', 'nqs', 'avenida norte quito sur', 'norte quito sur', 'carrera 30', 'kr 30', 'ak 30', 'cra 30'],
    nota_alias: 'Carrera 30 equivale a la Avenida NQS únicamente entre la Autopista Sur y la Calle 92.',
    nodos: [
      { nombre: 'Avenida Bosa / Autopista Sur', keys: ['avenida bosa', 'av bosa', 'bosa', 'portal sur'], lat: 4.5930, lng: -74.1650, loc: '07' },
      { nombre: 'Avenida 68 / Venecia', keys: ['avenida 68', 'av 68', 'venecia'], lat: 4.5964, lng: -74.1320, loc: '06' },
      { nombre: 'Avenida Primero de Mayo', keys: ['primero de mayo', '1 de mayo', 'calle 26 sur', 'ac 26 sur'], lat: 4.6022, lng: -74.1185, loc: '16' },
      { nombre: 'Estación SENA', keys: ['sena', 'estacion sena', 'calle 17 sur'], lat: 4.6038, lng: -74.1145, loc: '15' },
      { nombre: 'Calle 8 Sur', keys: ['calle 8 sur', 'cl 8 sur', 'calle 8a sur'], lat: 4.6056, lng: -74.1105, loc: '16' },
      { nombre: 'Calle 6 / Santa Isabel', keys: ['calle 6', 'cl 6', 'santa isabel'], lat: 4.6095, lng: -74.0990, loc: '14' },
      { nombre: 'Calle 13 / Ricaurte', keys: ['calle 13', 'cl 13', 'ricaurte', 'palogemao', 'paloquemao'], lat: 4.6145, lng: -74.0942, loc: '14' },
      { nombre: 'Calle 26 / Av. El Dorado', keys: ['calle 26', 'cl 26', 'el dorado'], lat: 4.6285, lng: -74.0835, loc: '13' },
      { nombre: 'Calle 45 / Universidad Nacional', keys: ['calle 45', 'cl 45', 'universidad nacional'], lat: 4.6365, lng: -74.0802, loc: '13' },
      { nombre: 'Calle 53 / El Campín', keys: ['calle 53', 'cl 53', 'el campin', 'campin'], lat: 4.6442, lng: -74.0790, loc: '13' },
      { nombre: 'Calle 68', keys: ['calle 68', 'cl 68'], lat: 4.6590, lng: -74.0760, loc: '12' },
      { nombre: 'Calle 72', keys: ['calle 72', 'cl 72'], lat: 4.6640, lng: -74.0748, loc: '12' },
      { nombre: 'Calle 80', keys: ['calle 80', 'cl 80'], lat: 4.6712, lng: -74.0725, loc: '12' },
      { nombre: 'Calle 92 / Autopista Norte', keys: ['calle 92', 'cl 92', 'autopista norte'], lat: 4.6820, lng: -74.0605, loc: '02' }
    ]
  },
  {
    id: 'av_suba',
    nombre: 'Avenida Suba',
    orientacion: 'NS',
    aliases: ['avenida suba', 'av suba', 'transversal 60', 'tv 60', 'calle 145'],
    nodos: [
      { nombre: 'Calle 80 / Escuela Militar', keys: ['calle 80', 'escuela militar'], lat: 4.6730, lng: -74.0720, loc: '12' },
      { nombre: 'Calle 100', keys: ['calle 100', 'cl 100'], lat: 4.6895, lng: -74.0652, loc: '11' },
      { nombre: 'Calle 116', keys: ['calle 116', 'cl 116', 'pepe sierra'], lat: 4.7005, lng: -74.0725, loc: '11' },
      { nombre: 'Calle 127', keys: ['calle 127', 'cl 127', 'niza'], lat: 4.7118, lng: -74.0772, loc: '11' },
      { nombre: 'Avenida Boyacá', keys: ['avenida boyaca', 'av boyaca', 'boyaca'], lat: 4.7215, lng: -74.0825, loc: '11' },
      { nombre: 'Carrera 84A', keys: ['carrera 84a', 'kr 84a', '84a'], lat: 4.7330, lng: -74.0870, loc: '11' },
      { nombre: 'Carrera 84C', keys: ['carrera 84c', 'kr 84c', '84c'], lat: 4.7355, lng: -74.0882, loc: '11' },
      { nombre: 'Avenida Ciudad de Cali / Portal Suba', keys: ['ciudad de cali', 'portal suba', 'carrera 104', 'calle 145'], lat: 4.7468, lng: -74.0950, loc: '11' }
    ]
  },
  {
    id: 'calle_26',
    nombre: 'Avenida El Dorado (Calle 26)',
    orientacion: 'EO',
    aliases: ['calle 26', 'ac 26', 'cl 26', 'avenida el dorado', 'av el dorado', 'avenida dorado'],
    nodos: [
      { nombre: 'Carrera 7 / Centro Internacional', keys: ['carrera 7', 'septima', 'centro internacional'], lat: 4.6145, lng: -74.0695, loc: '03' },
      { nombre: 'Avenida Caracas', keys: ['caracas', 'avenida caracas'], lat: 4.6185, lng: -74.0735, loc: '03' },
      { nombre: 'Avenida NQS / Carrera 30', keys: ['nqs', 'carrera 30'], lat: 4.6285, lng: -74.0835, loc: '13' },
      { nombre: 'Avenida 68', keys: ['avenida 68', 'av 68', 'carrera 68'], lat: 4.6515, lng: -74.1012, loc: '13' },
      { nombre: 'Avenida Boyacá', keys: ['avenida boyaca', 'boyaca'], lat: 4.6632, lng: -74.1112, loc: '09' },
      { nombre: 'Avenida Ciudad de Cali / Portal El Dorado', keys: ['ciudad de cali', 'portal el dorado', 'calle 26 cali'], lat: 4.6778, lng: -74.1240, loc: '09' },
      { nombre: 'Aeropuerto El Dorado', keys: ['aeropuerto', 'el dorado aeropuerto'], lat: 4.6960, lng: -74.1410, loc: '09' }
    ]
  },
  {
    id: 'av_boyaca',
    nombre: 'Avenida Boyacá',
    orientacion: 'NS',
    aliases: ['avenida boyaca', 'av boyaca', 'boyaca', 'ak 72', 'carrera 72'],
    nodos: [
      { nombre: 'El Tunal / Caracas Sur', keys: ['tunal', 'meissen'], lat: 4.5680, lng: -74.1380, loc: '06' },
      { nombre: 'Autopista Sur / Venecia', keys: ['autopista sur', 'venecia'], lat: 4.5960, lng: -74.1390, loc: '06' },
      { nombre: 'Avenida Primero de Mayo', keys: ['primero de mayo', 'mundo aventura'], lat: 4.6185, lng: -74.1393, loc: '08' },
      { nombre: 'Avenida Américas', keys: ['americas', 'banderas'], lat: 4.6307, lng: -74.1379, loc: '08' },
      { nombre: 'Calle 13', keys: ['calle 13', 'centenario'], lat: 4.6493, lng: -74.1268, loc: '09' },
      { nombre: 'Calle 26 / El Dorado', keys: ['calle 26', 'el dorado'], lat: 4.6632, lng: -74.1112, loc: '09' },
      { nombre: 'Calle 80', keys: ['calle 80', 'titan plaza'], lat: 4.6948, lng: -74.0868, loc: '10' },
      { nombre: 'Calle 127 / El Rincón', keys: ['calle 127', 'el rincon', 'suba'], lat: 4.7110, lng: -74.0794, loc: '11' },
      { nombre: 'Calle 170', keys: ['calle 170', 'colina'], lat: 4.7565, lng: -74.0630, loc: '11' }
    ]
  },
  {
    id: 'av_caracas',
    nombre: 'Avenida Caracas',
    orientacion: 'NS',
    aliases: ['avenida caracas', 'av caracas', 'caracas', 'ak 14', 'carrera 14'],
    nodos: [
      { nombre: 'Portal Usme / Molinos', keys: ['usme', 'molinos', 'calle 51 sur'], lat: 4.5520, lng: -74.1155, loc: '18' },
      { nombre: 'Calle 40 Sur / Quiroga', keys: ['calle 40 sur', 'quiroga'], lat: 4.5720, lng: -74.1100, loc: '18' },
      { nombre: 'Calle 1 Sur / Hortúa', keys: ['calle 1 sur', 'hortua', 'restrepo'], lat: 4.5880, lng: -74.0890, loc: '15' },
      { nombre: 'Calle 13 / Jiménez', keys: ['calle 13', 'jimenez', 'san victorino'], lat: 4.6050, lng: -74.0775, loc: '14' },
      { nombre: 'Calle 26', keys: ['calle 26'], lat: 4.6185, lng: -74.0735, loc: '03' },
      { nombre: 'Calle 45', keys: ['calle 45'], lat: 4.6328, lng: -74.0680, loc: '02' },
      { nombre: 'Calle 72', keys: ['calle 72', 'heroes'], lat: 4.6585, lng: -74.0628, loc: '02' }
    ]
  },
  {
    id: 'autopista_norte',
    nombre: 'Autopista Norte',
    orientacion: 'NS',
    aliases: ['autopista norte', 'autonorte', 'ak 45', 'carrera 45'],
    nodos: [
      { nombre: 'Calle 80 / Héroes', keys: ['calle 80', 'heroes'], lat: 4.6685, lng: -74.0605, loc: '02' },
      { nombre: 'Calle 100', keys: ['calle 100'], lat: 4.6860, lng: -74.0575, loc: '01' },
      { nombre: 'Calle 127', keys: ['calle 127'], lat: 4.7068, lng: -74.0545, loc: '01' },
      { nombre: 'Calle 170 / Portal Norte', keys: ['calle 170', 'portal norte'], lat: 4.7540, lng: -74.0462, loc: '01' },
      { nombre: 'Calle 200', keys: ['calle 200', 'calle 193'], lat: 4.7795, lng: -74.0425, loc: '01' }
    ]
  },
  {
    id: 'calle_80',
    nombre: 'Calle 80 (Avenida Medellín)',
    orientacion: 'EO',
    aliases: ['calle 80', 'ac 80', 'cl 80', 'avenida medellin'],
    nodos: [
      { nombre: 'Héroes / Autopista Norte', keys: ['heroes', 'autopista norte'], lat: 4.6685, lng: -74.0605, loc: '12' },
      { nombre: 'Avenida 68', keys: ['avenida 68', 'av 68'], lat: 4.6820, lng: -74.0790, loc: '10' },
      { nombre: 'Avenida Boyacá', keys: ['boyaca', 'titan'], lat: 4.6948, lng: -74.0868, loc: '10' },
      { nombre: 'Portal 80 / Carrera 100', keys: ['portal 80', 'carrera 100', 'calle 80'], lat: 4.7098, lng: -74.1105, loc: '10' },
      { nombre: 'Puente de Guadua', keys: ['puente de guadua', 'siberia'], lat: 4.7215, lng: -74.1290, loc: '10' }
    ]
  },
  {
    id: 'carrera_7',
    nombre: 'Carrera Séptima',
    orientacion: 'NS',
    aliases: ['carrera septima', 'carrera 7', 'kr 7', 'ak 7', 'cra 7', 'la septima'],
    nodos: [
      { nombre: 'Plaza de Bolívar / Calle 11', keys: ['plaza de bolivar', 'calle 11', 'candelaria'], lat: 4.5981, lng: -74.0758, loc: '17' },
      { nombre: 'Calle 19 / Eje Ambiental', keys: ['calle 19', 'las aguas', 'andes'], lat: 4.6042, lng: -74.0715, loc: '03' },
      { nombre: 'Calle 32 / Parque Nacional', keys: ['calle 32', 'parque nacional'], lat: 4.6218, lng: -74.0655, loc: '03' },
      { nombre: 'Calle 72', keys: ['calle 72'], lat: 4.6558, lng: -74.0558, loc: '02' },
      { nombre: 'Calle 100', keys: ['calle 100'], lat: 4.6825, lng: -74.0412, loc: '01' },
      { nombre: 'Calle 170', keys: ['calle 170'], lat: 4.7490, lng: -74.0278, loc: '01' }
    ]
  },
  {
    id: 'av_primero_de_mayo',
    nombre: 'Avenida Primero de Mayo',
    orientacion: 'EO',
    aliases: ['avenida primero de mayo', 'av primero de mayo', 'primero de mayo', 'ac 26 sur'],
    nodos: [
      { nombre: 'Avenida Caracas / Restrepo', keys: ['caracas', 'restrepo'], lat: 4.5888, lng: -74.1010, loc: '15' },
      { nombre: 'Avenida NQS / Carrera 30', keys: ['nqs', 'carrera 30'], lat: 4.6022, lng: -74.1185, loc: '16' },
      { nombre: 'Carrera 50 / Batallón Caldas', keys: ['carrera 50', 'batallon caldas', 'ak 50'], lat: 4.6028, lng: -74.1217, loc: '16' },
      { nombre: 'Avenida 68', keys: ['avenida 68', 'av 68'], lat: 4.6115, lng: -74.1325, loc: '08' },
      { nombre: 'Avenida Boyacá', keys: ['boyaca', 'plaza de las americas'], lat: 4.6185, lng: -74.1393, loc: '08' },
      { nombre: 'Avenida Villavicencio / Kennedy', keys: ['villavicencio', 'kennedy'], lat: 4.6225, lng: -74.1560, loc: '08' }
    ]
  },
  {
    id: 'calle_13',
    nombre: 'Calle 13 (Avenida Centenario)',
    orientacion: 'EO',
    aliases: ['calle 13', 'ac 13', 'cl 13', 'avenida centenario', 'av centenario'],
    nodos: [
      { nombre: 'Avenida Caracas / San Victorino', keys: ['caracas', 'san victorino'], lat: 4.6050, lng: -74.0775, loc: '14' },
      { nombre: 'Carrera 30 / NQS', keys: ['nqs', 'carrera 30'], lat: 4.6145, lng: -74.0942, loc: '16' },
      { nombre: 'Carrera 50', keys: ['carrera 50'], lat: 4.6265, lng: -74.1085, loc: '16' },
      { nombre: 'Avenida Boyacá', keys: ['boyaca'], lat: 4.6493, lng: -74.1268, loc: '09' },
      { nombre: 'Fontibón / Río Bogotá', keys: ['fontibon', 'zona franca', 'rio bogota'], lat: 4.6710, lng: -74.1580, loc: '09' }
    ]
  },
  {
    id: 'av_americas',
    nombre: 'Avenida Las Américas',
    orientacion: 'EO',
    aliases: ['avenida las americas', 'av las americas', 'avenida americas', 'av americas', 'las americas'],
    nodos: [
      { nombre: 'Carrera 30 / NQS', keys: ['nqs', 'carrera 30'], lat: 4.6215, lng: -74.0920, loc: '16' },
      { nombre: 'Avenida 68 / Pradera', keys: ['avenida 68', 'pradera'], lat: 4.6290, lng: -74.1170, loc: '16' },
      { nombre: 'Avenida Boyacá / Banderas', keys: ['boyaca', 'banderas', 'mundo aventura'], lat: 4.6307, lng: -74.1379, loc: '08' },
      { nombre: 'Portal Américas', keys: ['portal americas', 'ciudad de cali'], lat: 4.6305, lng: -74.1722, loc: '08' }
    ]
  },
  {
    id: 'av_68',
    nombre: 'Avenida Carrera 68',
    orientacion: 'NS',
    aliases: ['avenida 68', 'av 68', 'carrera 68', 'ak 68', 'cra 68'],
    nodos: [
      { nombre: 'Venecia / Autopista Sur', keys: ['venecia', 'autopista sur'], lat: 4.5964, lng: -74.1320, loc: '06' },
      { nombre: 'Avenida Primero de Mayo', keys: ['primero de mayo'], lat: 4.6115, lng: -74.1325, loc: '08' },
      { nombre: 'Avenida Américas', keys: ['americas'], lat: 4.6290, lng: -74.1170, loc: '16' },
      { nombre: 'Calle 26 / Parque Simón Bolívar', keys: ['calle 26', 'simon bolivar'], lat: 4.6515, lng: -74.1012, loc: '13' },
      { nombre: 'Calle 80 / Floresta', keys: ['calle 80', 'floresta'], lat: 4.6820, lng: -74.0790, loc: '12' },
      { nombre: 'Calle 100', keys: ['calle 100'], lat: 4.6885, lng: -74.0655, loc: '11' }
    ]
  },
  {
    id: 'av_circunvalar',
    nombre: 'Avenida Circunvalar',
    orientacion: 'NS',
    aliases: ['avenida circunvalar', 'av circunvalar', 'circunvalar'],
    nodos: [
      { nombre: 'Eje Ambiental / Universidad de los Andes', keys: ['andes', 'universidad de los andes', 'calle 19', 'candelaria'], lat: 4.6015, lng: -74.0645, loc: '03' },
      { nombre: 'Parque Nacional / Calle 36', keys: ['parque nacional', 'calle 36'], lat: 4.6225, lng: -74.0615, loc: '03' },
      { nombre: 'Chapinero Alto / Calle 67', keys: ['chapinero', 'calle 67', 'calle 72'], lat: 4.6500, lng: -74.0510, loc: '02' }
    ]
  }
];

// Catálogo verificado de Puntos de Interés (POIs) institucionales y urbanos de Bogotá (Sección 56).
// Se resuelven ANTES que los barrios homónimos (ej. Universidad de los Andes != barrio Los Andes).
const POIS_CATALOGO = [
  { id: 'poi_uniandes', nombre: 'Universidad de los Andes', tipo: 'university', locality_code: '03', locality: 'Santa Fe', neighborhood: 'Las Aguas', address: 'Cra 1 # 18A-12', lat: 4.6015, lng: -74.0659, access_roads: ['carrera_7', 'av_circunvalar', 'calle_26'], aliases: ['universidad de los andes', 'u de los andes', 'uniandes', 'la de los andes'] },
  { id: 'poi_unal', nombre: 'Universidad Nacional de Colombia', tipo: 'university', locality_code: '13', locality: 'Teusaquillo', neighborhood: 'Ciudad Universitaria', address: 'Cra 45 # 26-85', lat: 4.6368, lng: -74.0836, access_roads: ['av_nqs', 'calle_26'], aliases: ['universidad nacional', 'la nacional', 'unal', 'ciudad universitaria'] },
  { id: 'poi_javeriana', nombre: 'Pontificia Universidad Javeriana', tipo: 'university', locality_code: '02', locality: 'Chapinero', neighborhood: 'Sucre', address: 'Cra 7 # 40-62', lat: 4.6285, lng: -74.0647, access_roads: ['carrera_7', 'av_caracas', 'av_circunvalar'], aliases: ['universidad javeriana', 'la javeriana', 'pontificia universidad javeriana'] },
  { id: 'poi_externado', nombre: 'Universidad Externado de Colombia', tipo: 'university', locality_code: '17', locality: 'La Candelaria', neighborhood: 'Egipto', address: 'Calle 12 # 1-17 Este', lat: 4.5956, lng: -74.0688, access_roads: ['av_circunvalar', 'carrera_7'], aliases: ['universidad externado', 'el externado', 'externado de colombia'] },
  { id: 'poi_rosario', nombre: 'Universidad del Rosario (Claustro)', tipo: 'university', locality_code: '17', locality: 'La Candelaria', neighborhood: 'La Catedral', address: 'Calle 12C # 6-25', lat: 4.6001, lng: -74.0731, access_roads: ['carrera_7', 'calle_13'], aliases: ['universidad del rosario', 'el rosario claustro'] },
  { id: 'poi_tadeo', nombre: 'Universidad Jorge Tadeo Lozano', tipo: 'university', locality_code: '03', locality: 'Santa Fe', neighborhood: 'Las Nieves', address: 'Cra 4 # 22-61', lat: 4.6068, lng: -74.0676, access_roads: ['carrera_7', 'calle_26'], aliases: ['universidad tadeo', 'jorge tadeo lozano', 'la tadeo'] },
  { id: 'poi_distrital', nombre: 'Universidad Distrital (Sede Macarena / Aduanilla)', tipo: 'university', locality_code: '03', locality: 'Santa Fe', neighborhood: 'La Macarena', address: 'Cra 3 # 26A-40', lat: 4.6130, lng: -74.0642, access_roads: ['av_circunvalar', 'carrera_7', 'calle_26'], aliases: ['universidad distrital', 'la distrital'] },
  { id: 'poi_hosp_san_ignacio', nombre: 'Hospital Universitario San Ignacio', tipo: 'hospital', locality_code: '02', locality: 'Chapinero', neighborhood: 'Sucre', address: 'Cra 7 # 40-62', lat: 4.6279, lng: -74.0646, access_roads: ['carrera_7', 'av_caracas'], aliases: ['hospital san ignacio', 'san ignacio'] },
  { id: 'poi_fundacion_sf', nombre: 'Fundación Santa Fe de Bogotá', tipo: 'hospital', locality_code: '01', locality: 'Usaquén', neighborhood: 'Santa Bárbara', address: 'Calle 119 # 7-75', lat: 4.6946, lng: -74.0327, access_roads: ['carrera_7', 'autopista_norte'], aliases: ['fundacion santa fe', 'hospital santa fe', 'clinica santa fe'] },
  { id: 'poi_hosp_kennedy', nombre: 'Hospital Occidente de Kennedy', tipo: 'hospital', locality_code: '08', locality: 'Kennedy', neighborhood: 'Kennedy Central', address: 'Tv 74F # 40B-54 Sur', lat: 4.6197, lng: -74.1512, access_roads: ['av_primero_de_mayo', 'av_boyaca'], aliases: ['hospital de kennedy', 'hospital occidente de kennedy'] },
  { id: 'poi_hosp_tunal', nombre: 'Hospital El Tunal', tipo: 'hospital', locality_code: '06', locality: 'Tunjuelito', neighborhood: 'El Tunal', address: 'Cra 20 # 47B-35 Sur', lat: 4.5733, lng: -74.1322, access_roads: ['av_boyaca', 'av_caracas'], aliases: ['hospital el tunal', 'hospital del tunal'] },
  { id: 'poi_aeropuerto', nombre: 'Aeropuerto Internacional El Dorado', tipo: 'transport_hub', locality_code: '09', locality: 'Fontibón', neighborhood: 'Aeropuerto El Dorado', address: 'Calle 26 # 103-9', lat: 4.7016, lng: -74.1469, access_roads: ['calle_26'], aliases: ['aeropuerto el dorado', 'aeropuerto internacional el dorado', 'el aeropuerto'] },
  { id: 'poi_terminal_salitre', nombre: 'Terminal de Transporte Salitre', tipo: 'transport_hub', locality_code: '09', locality: 'Fontibón', neighborhood: 'Ciudad Salitre', address: 'Diag 23 # 69-60', lat: 4.6531, lng: -74.1147, access_roads: ['calle_26', 'av_boyaca', 'av_68'], aliases: ['terminal salitre', 'terminal de transporte', 'terminal del salitre'] },
  { id: 'poi_campin', nombre: 'Estadio Nemesio Camacho El Campín', tipo: 'landmark', locality_code: '13', locality: 'Teusaquillo', neighborhood: 'El Campín', address: 'Cra 30 y Calle 57', lat: 4.6459, lng: -74.0775, access_roads: ['av_nqs'], aliases: ['estadio el campin', 'el campin', 'movistar arena'] },
  { id: 'poi_simon_bolivar', nombre: 'Parque Metropolitano Simón Bolívar', tipo: 'park', locality_code: '13', locality: 'Teusaquillo', neighborhood: 'Parque Simón Bolívar', address: 'Calle 63 y Av. 68', lat: 4.6581, lng: -74.0939, access_roads: ['av_68', 'calle_26'], aliases: ['parque simon bolivar', 'simon bolivar'] },
  { id: 'poi_corferias', nombre: 'Corferias', tipo: 'landmark', locality_code: '13', locality: 'Teusaquillo', neighborhood: 'Quinta Paredes', address: 'Cra 37 # 24-67', lat: 4.6301, lng: -74.0902, access_roads: ['calle_26', 'av_nqs'], aliases: ['corferias'] },
  { id: 'poi_plaza_bolivar', nombre: 'Plaza de Bolívar', tipo: 'public_building', locality_code: '17', locality: 'La Candelaria', neighborhood: 'La Catedral', address: 'Cra 7 # 11-10', lat: 4.5981, lng: -74.0758, access_roads: ['carrera_7', 'calle_13'], aliases: ['plaza de bolivar', 'alcaldia mayor', 'palacio lievano'] },
  { id: 'poi_virgilio_barco', nombre: 'Biblioteca Pública Virgilio Barco', tipo: 'library', locality_code: '13', locality: 'Teusaquillo', neighborhood: 'La Esmeralda', address: 'Av. Cra 60 # 57-60', lat: 4.6563, lng: -74.0887, access_roads: ['av_68', 'calle_26'], aliases: ['biblioteca virgilio barco', 'virgilio barco'] },
  { id: 'poi_unicentro', nombre: 'Centro Comercial Unicentro', tipo: 'mall', locality_code: '01', locality: 'Usaquén', neighborhood: 'Santa Bárbara', address: 'Cra 15 # 124-30', lat: 4.7021, lng: -74.0412, access_roads: ['autopista_norte', 'carrera_7'], aliases: ['unicentro', 'centro comercial unicentro'] },
  { id: 'poi_andino', nombre: 'Centro Comercial Andino', tipo: 'mall', locality_code: '02', locality: 'Chapinero', neighborhood: 'El Retiro', address: 'Cra 11 # 82-71', lat: 4.6669, lng: -74.0528, access_roads: ['carrera_7', 'av_caracas'], aliases: ['centro comercial andino', 'cc andino', 'zona t'] },
  { id: 'poi_titan', nombre: 'Centro Comercial Titán Plaza', tipo: 'mall', locality_code: '10', locality: 'Engativá', neighborhood: 'Las Ferias', address: 'Av. Boyacá # 80-94', lat: 4.6946, lng: -74.0861, access_roads: ['av_boyaca', 'calle_80'], aliases: ['titan plaza', 'centro comercial titan'] },
  { id: 'poi_centro_mayor', nombre: 'Centro Comercial Centro Mayor', tipo: 'mall', locality_code: '15', locality: 'Antonio Nariño', neighborhood: 'Villa Mayor', address: 'Calle 38A Sur # 34D-51', lat: 4.5919, lng: -74.1241, access_roads: ['av_nqs', 'av_primero_de_mayo'], aliases: ['centro mayor', 'centro comercial centro mayor'] },
  { id: 'poi_portal_norte', nombre: 'Portal del Norte (TransMilenio)', tipo: 'transit_station', locality_code: '01', locality: 'Usaquén', neighborhood: 'Toberín', address: 'Autopista Norte # 174A', lat: 4.7546, lng: -74.0460, access_roads: ['autopista_norte'], aliases: ['portal norte', 'portal del norte'] },
  { id: 'poi_portal_suba', nombre: 'Portal de Suba (TransMilenio)', tipo: 'transit_station', locality_code: '11', locality: 'Suba', neighborhood: 'Suba Centro', address: 'Av. Suba # 145', lat: 4.7468, lng: -74.0950, access_roads: ['av_suba'], aliases: ['portal suba', 'portal de suba'] },
  { id: 'poi_portal_americas', nombre: 'Portal de las Américas (TransMilenio)', tipo: 'transit_station', locality_code: '08', locality: 'Kennedy', neighborhood: 'Tintal', address: 'Av. Ciudad de Cali y Av. Villavicencio', lat: 4.6305, lng: -74.1722, access_roads: ['av_americas'], aliases: ['portal americas', 'portal de las americas'] },
  { id: 'poi_portal_sur', nombre: 'Portal del Sur (TransMilenio)', tipo: 'transit_station', locality_code: '07', locality: 'Bosa', neighborhood: 'Perdomo', address: 'Autopista Sur # 73', lat: 4.5966, lng: -74.1695, access_roads: ['av_nqs'], aliases: ['portal sur', 'portal del sur'] },
  { id: 'poi_portal_80', nombre: 'Portal de la 80 (TransMilenio)', tipo: 'transit_station', locality_code: '10', locality: 'Engativá', neighborhood: 'Quirigua', address: 'Calle 80 # 100', lat: 4.7098, lng: -74.1105, access_roads: ['calle_80'], aliases: ['portal 80', 'portal de la 80'] }
];

const ESTADO_VERIFICACION_VIA = Object.freeze({
  HABILITADA_VERIFICADA: 'VIA_HABILITADA_SEGUN_FUENTE_VERIFICABLE',
  SIN_AFECTACIONES_REGISTRADAS: 'SIN_AFECTACIONES_REGISTRADAS_EN_FUENTES',
  INFO_INSUFICIENTE: 'INFORMACION_INSUFICIENTE',
  INFO_DESACTUALIZADA: 'INFORMACION_DESACTUALIZADA',
  CIERRE_PROGRAMADO: 'CIERRE_PROGRAMADO',
  CIERRE_VIGENTE_CRONOGRAMA: 'CIERRE_VIGENTE_SEGUN_CRONOGRAMA',
  CIERRE_CONFIRMADO_ACTUALMENTE: 'CIERRE_CONFIRMADO_ACTUALMENTE',
  CIERRE_RESUELTO: 'CIERRE_RESUELTO',
  INFO_CONTRADICTORIA: 'INFORMACION_CONTRADICTORIA'
});

/**
 * Resuelve un Punto de Interés institucional/urbano (universidad, hospital, estación, parque, centro comercial).
 */
function resolvePoi(rawText) {
  const padded = ` ${normTexto(rawText)} `;
  if (padded.trim().length < 3) return null;

  let best = null;
  for (const poi of POIS_CATALOGO) {
    for (const alias of poi.aliases) {
      const clean = normTexto(alias);
      if (clean && padded.includes(` ${clean} `)) {
        if (!best || clean.length > best.matchLen) {
          best = { poi, alias, matchLen: clean.length };
        }
      }
    }
  }
  if (!best) return null;
  const p = best.poi;
  return {
    type: 'poi',
    poi_id: p.id,
    poi_category: p.tipo,
    municipality: 'Bogotá',
    locality_code: p.locality_code,
    locality: p.locality,
    neighborhood: p.neighborhood,
    address: p.address,
    display_name: p.nombre,
    latitude: p.lat,
    longitude: p.lng,
    access_roads: p.access_roads.map((rid) => VIAS_CATALOGO.find((v) => v.id === rid)?.nombre || rid),
    precision: 'exact',
    confidence: 0.98,
    match_method: 'institutional_poi'
  };
}

function encontrarNodoEnVia(via, textoTramo) {
  const t = normalizarNumerosViales(textoTramo);
  if (!t) return null;
  let best = null;
  for (const n of via.nodos) {
    for (const k of n.keys) {
      const ck = normTexto(k);
      if (t.includes(ck)) {
        if (!best || ck.length > best.len) best = { nodo: n, len: ck.length };
      }
    }
  }
  return best ? best.nodo : null;
}

/**
 * Analiza una consulta vial ("avenida NQS entre la avenida Primero de Mayo y la calle 8 Sur",
 * "avenida Suba entre la carrera 84A y la 84C") devolviendo vía canónica, límites, geometría y localidades cruzadas.
 */
function parseRoadSegmentQuery(rawText) {
  const norm = normalizarNumerosViales(rawText);
  if (!norm) return null;
  const padded = ` ${norm} `;

  let road = null;
  let matchedAlias = '';
  for (const via of VIAS_CATALOGO) {
    for (const al of via.aliases) {
      const cal = normTexto(al);
      if (padded.includes(` ${cal} `) && cal.length > matchedAlias.length) {
        road = via;
        matchedAlias = cal;
      }
    }
  }
  if (!road) return null;

  // Extraer intersecciones "entre X y Y" o "desde X hasta Y" o "con X"
  let startText = '';
  let endText = '';
  const mEntre = norm.match(/\bentre\s+(?:la\s+|el\s+)?(.+?)\s+y\s+(?:la\s+|el\s+)?([^?.!,]{2,45})/);
  const mDesde = norm.match(/\bdesde\s+(?:la\s+|el\s+)?(.+?)\s+hasta\s+(?:la\s+|el\s+)?([^?.!,]{2,45})/);
  const mCon = norm.match(new RegExp(`${matchedAlias}\\s+(?:con|altura|en|frente a)\\s+(?:la\\s+|el\\s+)?([^?.!,]{2,40})`));

  if (mEntre) {
    startText = mEntre[1].trim();
    endText = mEntre[2].trim();
  } else if (mDesde) {
    startText = mDesde[1].trim();
    endText = mDesde[2].trim();
  } else if (mCon) {
    startText = mCon[1].trim();
  }

  // Si endText es solo un código abreviado ("84c") y startText tiene "carrera 84a", heredar prefijo ("carrera 84c")
  if (startText && endText && /^\d+[a-z]?$/.test(endText)) {
    const pref = startText.match(/^(calle|carrera|avenida|transversal|diagonal)\b/);
    if (pref) endText = `${pref[1]} ${endText}`;
  }

  const startNode = encontrarNodoEnVia(road, startText);
  const endNode = encontrarNodoEnVia(road, endText);

  let nodosSegmento = [];
  if (startNode && endNode) {
    const i1 = road.nodos.indexOf(startNode);
    const i2 = road.nodos.indexOf(endNode);
    const lo = Math.min(i1, i2);
    const hi = Math.max(i1, i2);
    nodosSegmento = road.nodos.slice(lo, hi + 1);
  } else if (startNode) {
    nodosSegmento = [startNode];
  } else if (endNode) {
    nodosSegmento = [endNode];
  } else {
    nodosSegmento = road.nodos;
  }

  const coords = nodosSegmento.map((n) => [n.lng, n.lat]);
  const mid = nodosSegmento[Math.floor(nodosSegmento.length / 2)];
  const crossedLocalities = [...new Set(nodosSegmento.map((n) => n.loc).filter(Boolean))];
  // Incluir localidad adyacente cuando el tramo pasa justo por el límite (ej. NQS entre 1 de Mayo y Cll 8 Sur divide Puente Aranda y Antonio Nariño)
  for (const n of nodosSegmento) {
    const c = localidadDe(n.lat, n.lng);
    if (c && !crossedLocalities.includes(c)) crossedLocalities.push(c);
  }

  const dirMatch = norm.match(/\b(norte\s*a?\s*sur|sur\s*a?\s*norte|oriente\s*a?\s*occidente|occidente\s*a?\s*oriente)\b/);

  return {
    road_id: road.id,
    road_name: road.nombre,
    matched_alias: matchedAlias,
    alias_note: road.nota_alias || null,
    start_intersection: startNode?.nombre || startText || null,
    end_intersection: endNode?.nombre || endText || null,
    direction: dirMatch ? dirMatch[1] : null,
    has_specific_segment: Boolean(startText || endText),
    center: mid ? { lat: mid.lat, lng: mid.lng } : null,
    geometry: coords.length >= 2
      ? { type: 'LineString', coordinates: coords }
      : (coords.length === 1 ? { type: 'Point', coordinates: coords[0] } : null),
    nodos: nodosSegmento,
    crossed_locality_codes: crossedLocalities,
    crossed_localities: crossedLocalities.map((c) => LOCALIDADES.find((l) => l.codigo === c)?.nombre || c),
    aliases: road.aliases
  };
}

function distanciaMinimaANodos(lat, lng, nodos = []) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !nodos.length) return Infinity;
  let minD = Infinity;
  for (const n of nodos) {
    const d = metros({ lat, lng }, { lat: n.lat, lng: n.lng });
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Determina si un incidente intersecta directamente un segmento vial consultado,
 * es una afectación cercana que no intersecta directamente, pertenece a otro sector de la misma vía,
 * o no tiene relación.
 */
function evaluarInterseccionIncidente(segmento, inc) {
  if (!segmento || !inc) return { relation: 'unrelated', distance_m: null };
  const textoInc = normalizarNumerosViales(`${inc.title || ''} ${inc.description || ''} ${inc.location?.address || ''}`);
  const mencionaMismaVia = segmento.aliases.some((al) => ` ${textoInc} `.includes(` ${normTexto(al)} `));

  const lat = inc.location?.latitude;
  const lng = inc.location?.longitude;
  const esExacto = inc.location?.precision === 'exact' && Number.isFinite(lat) && Number.isFinite(lng);
  const distNodos = esExacto ? distanciaMinimaANodos(lat, lng, segmento.nodos) : Infinity;

  // Verificar si menciona explícitamente intersecciones del tramo solicitado
  const keysTramo = segmento.nodos.flatMap((n) => n.keys || []).map(normTexto);
  const mencionaInterseccionTramo = keysTramo.some((k) => k.length >= 4 && textoInc.includes(k));
  const enLocalidadCruzada = Boolean(inc.location?.locality_code && segmento.crossed_locality_codes.includes(inc.location.locality_code));

  // Detectar si menciona un nodo LEJANO de la misma vía (para no confundir Bosa con Puente Aranda en la NQS!)
  const viaObj = VIAS_CATALOGO.find((v) => v.id === segmento.road_id);
  let mencionaOtroSectorLejano = false;
  if (viaObj && segmento.has_specific_segment) {
    const nodosAjenos = viaObj.nodos.filter((n) => !segmento.nodos.includes(n));
    mencionaOtroSectorLejano = nodosAjenos.some((n) => (n.keys || []).some((k) => k.length >= 4 && textoInc.includes(normTexto(k))));
  }

  // 1. Intersección directa verificada por geometría o mención explícita del tramo
  if (mencionaMismaVia && mencionaInterseccionTramo) {
    return { relation: 'direct_intersection', reason: 'matched_road_and_intersection', distance_m: Number.isFinite(distNodos) ? Math.round(distNodos) : null };
  }
  if (esExacto && distNodos <= 450 && (mencionaMismaVia || ['road_closure', 'roadworks', 'traffic_accident', 'traffic_light', 'pothole', 'flood'].includes(inc.category))) {
    return { relation: 'direct_intersection', reason: 'spatial_proximity_exact', distance_m: Math.round(distNodos) };
  }
  if (mencionaMismaVia && !mencionaOtroSectorLejano) {
    if (!segmento.has_specific_segment) {
      return { relation: 'direct_intersection', reason: 'matched_road_corridor', distance_m: Number.isFinite(distNodos) ? Math.round(distNodos) : null };
    }
    if (enLocalidadCruzada) {
      return { relation: 'direct_intersection', reason: 'matched_road_and_crossed_locality', distance_m: Number.isFinite(distNodos) ? Math.round(distNodos) : null };
    }
    // Noticia general sobre la misma vía sin localidad ni otro sector lejano (ej. "Cierre total de la avenida NQS por obras del Metro")
    if (!inc.location?.locality_code) {
      return { relation: 'direct_intersection', reason: 'matched_road_citywide_alert', distance_m: null };
    }
  }

  // 2. Misma vía pero sector lejano distinto (ej. NQS en Bosa cuando preguntan por Primero de Mayo – Calle 8 Sur)
  if (mencionaMismaVia && (mencionaOtroSectorLejano || (inc.location?.locality_code && !enLocalidadCruzada))) {
    return { relation: 'same_road_other_sector', reason: 'different_sector_same_avenue', distance_m: Number.isFinite(distNodos) ? Math.round(distNodos) : null };
  }

  // 3. Afectación cercana que no intersecta directamente el trayecto (450 m – 1.400 m)
  if (esExacto && distNodos <= 1400) {
    return { relation: 'nearby_non_intersecting', reason: 'nearby_within_1400m', distance_m: Math.round(distNodos) };
  }

  return { relation: 'unrelated', distance_m: null };
}

/**
 * Clasifica el estado de verificación vial (Sección 57):
 * JAMÁS declara "vía habilitada" solo por tener 0 incidentes registrados.
 */
function clasificarVerificacionVial({ directIncidents = [], sourcesHealthy = true, nowMs = Date.now() }) {
  if (!directIncidents.length) {
    return sourcesHealthy
      ? ESTADO_VERIFICACION_VIA.SIN_AFECTACIONES_REGISTRADAS
      : ESTADO_VERIFICACION_VIA.INFO_INSUFICIENTE;
  }
  if (directIncidents.some((i) => i.contradiction_detected)) {
    return ESTADO_VERIFICACION_VIA.INFO_CONTRADICTORIA;
  }
  const cierres = directIncidents.filter((i) => ['road_closure', 'roadworks', 'traffic_accident', 'flood'].includes(i.category));
  const target = cierres.length ? cierres : directIncidents;

  const oficialActivo = target.find((i) => i.source?.official && i.operational_status === 'active');
  if (oficialActivo) {
    const ini = oficialActivo.event_started_at ? Date.parse(oficialActivo.event_started_at) : NaN;
    const fin = oficialActivo.expected_resolution_at ? Date.parse(oficialActivo.expected_resolution_at) : NaN;
    if (Number.isFinite(ini) && Number.isFinite(fin) && ini <= nowMs && nowMs <= fin) {
      return ESTADO_VERIFICACION_VIA.CIERRE_VIGENTE_CRONOGRAMA;
    }
    return ESTADO_VERIFICACION_VIA.CIERRE_CONFIRMADO_ACTUALMENTE;
  }
  if (target.some((i) => i.operational_status === 'scheduled')) {
    return ESTADO_VERIFICACION_VIA.CIERRE_PROGRAMADO;
  }
  if (target.some((i) => i.operational_status === 'active')) {
    return ESTADO_VERIFICACION_VIA.CIERRE_CONFIRMADO_ACTUALMENTE;
  }
  if (target.every((i) => i.operational_status === 'resolved')) {
    return ESTADO_VERIFICACION_VIA.CIERRE_RESUELTO;
  }
  return ESTADO_VERIFICACION_VIA.INFO_DESACTUALIZADA;
}

/**
 * Evalúa consultas de recorrido hacia un destino usando vía contextual u origen (Sección 96).
 * Jamás inventa el punto de partida del usuario ni presenta obras lejanas como obstáculos inevitables.
 */
function evaluarRecorridoHaciaDestino({
  query = '',
  activeRoad = null,
  originText = '',
  directionText = '',
  incidents = []
} = {}) {
  const destino = resolvePoi(query);
  const segExplicito = parseRoadSegmentQuery(query);
  const usaViaContextual = /\b(esta\s+misma\s+v[ií]a|esa\s+misma\s+v[ií]a|misma\s+avenida|misma\s+calle|m[aá]s\s+adelante|por\s+ah[ií]|por\s+esta\s+v[ií]a|por\s+esa\s+v[ií]a)\b/i.test(query);

  let corredor = segExplicito;
  if (!corredor && usaViaContextual && activeRoad?.road_id) {
    corredor = parseRoadSegmentQuery(activeRoad.road_name || activeRoad.road_id);
  }
  if (!corredor && destino?.access_roads?.length) {
    // No asumimos que el usuario venga por una vía única si hay varias sin especificar
    corredor = null;
  }

  const tieneOrigen = Boolean(
    String(originText || '').trim()
    || /\b(desde|saliendo\s+de|estoy\s+en|voy\s+desde|parto\s+de|a\s+la\s+altura\s+de)\b/i.test(query)
  );
  const tieneSentido = Boolean(
    String(directionText || '').trim()
    || /\b(norte[\s-]+sur|sur[\s-]+norte|oriente[\s-]+occidente|occidente[\s-]+oriente|hacia\s+el\s+(norte|sur|oriente|occidente))\b/i.test(query)
  );

  const missing = [];
  if (!tieneOrigen) missing.push('origin');
  if (!tieneSentido && !tieneOrigen) missing.push('direction');

  const direct = [];
  const nearby = [];
  if (corredor) {
    for (const inc of incidents) {
      const ev = evaluarInterseccionIncidente(corredor, inc);
      if (ev.relation === 'direct_intersection') direct.push({ ...inc, spatial_match: ev });
      else if (ev.relation === 'nearby_non_intersecting') nearby.push({ ...inc, spatial_match: ev });
    }
  } else if (destino) {
    for (const inc of incidents) {
      const lat = inc.location?.latitude;
      const lng = inc.location?.longitude;
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        const d = metros({ lat: destino.latitude, lng: destino.longitude }, { lat, lng });
        if (d <= 900) nearby.push({ ...inc, distance_m: Math.round(d) });
      }
    }
    nearby.sort((a, b) => (a.distance_m ?? 99999) - (b.distance_m ?? 99999));
  }

  return {
    destination: destino,
    corridor: corredor ? {
      road_id: corredor.road_id,
      road_name: corredor.road_name,
      geometry: corredor.geometry,
      center: corredor.center,
      crossed_localities: corredor.crossed_localities
    } : null,
    used_contextual_road: Boolean(usaViaContextual && !segExplicito && corredor),
    routing_mode: 'corridor_only_no_turn_by_turn_router',
    needs_origin_or_direction: missing.length > 0,
    missing_fields: missing,
    direct_corridor_incidents: direct.slice(0, 6),
    nearby_destination_incidents: nearby.slice(0, 4),
    disclaimer: 'Pilas Bogotá consulta afectaciones sobre corredores viales conocidos y el entorno del destino, pero no dispone de un motor de enrutamiento puerta a puerta. No se infiere tu ubicación de partida.'
  };
}

module.exports = {
  VIAS_CATALOGO,
  POIS_CATALOGO,
  ESTADO_VERIFICACION_VIA,
  resolvePoi,
  parseRoadSegmentQuery,
  evaluarInterseccionIncidente,
  clasificarVerificacionVial,
  evaluarRecorridoHaciaDestino,
  normalizarNumerosViales
};
