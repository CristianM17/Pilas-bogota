// Canales para radicar cada tipo de problema. Consultados el 2026-12-12.
// Las páginas de huecos (2022) y árboles (2024) son antiguas: conviene revisarlas.
const HABITAT = 'https://bogota.gov.co/mi-ciudad/habitat';

const CANALES = {
  agua: {
    texto: 'Acueducto de Bogotá, Acualínea 116.',
    fuente: `${HABITAT}/lineas-del-acueducto-de-bogota-para-reportar-fugas-o-fallas-en-tubos`
  },
  luz: {
    texto: 'Enel Colombia, línea de emergencias 115 o WhatsApp 316 890 6003.',
    fuente: 'https://www.enel.com.co/content/enel-co/es/megamenu/ponte-en-contacto-con-nosotros.html'
  },
  alumbrado: {
    texto: 'Alumbrado público (EPM desde diciembre de 2026): #376 desde Tigo o Claro, o 01 8000 415 115.',
    fuente: `${HABITAT}/2026-12/canales-de-epm-para-reportar-luminarias-danadas-en-bogota-en-2026`
  },
  hueco: {
    texto: 'Huecos: línea 195 o la opción "Reporta un hueco" de Gobierno Abierto Bogotá.',
    fuente: 'https://bogota.gov.co/mi-ciudad/movilidad/como-reportar-los-huecos-en-bogota-para-que-la-alcaldia-los-tape'
  },
  arbol: {
    texto: 'Árbol caído o a punto de caer: Línea de Emergencias 123.',
    fuente: 'https://bogota.gov.co/mi-ciudad/ambiente/como-reportar-un-arbol-en-bogota-punto-de-caer-o-en-mal-estado'
  },
  otros: {
    texto: 'Línea 195 de atención ciudadana o el portal Bogotá te escucha.',
    fuente: 'https://bogota.gov.co/'
  }
};

function canalDe(categoria, nombreTipo) {
  if (categoria === 'agua') return CANALES.agua;
  const nombre = String(nombreTipo || '').toLowerCase();
  if (nombre.includes('alumbrado')) return CANALES.alumbrado;
  if (categoria === 'luz') return CANALES.luz;
  if (nombre.includes('hueco')) return CANALES.hueco;
  if (nombre.includes('árbol')) return CANALES.arbol;
  return CANALES.otros;
}

module.exports = { canalDe };
