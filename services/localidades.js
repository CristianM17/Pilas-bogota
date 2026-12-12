// Catálogo de las 20 localidades. El código coincide con LocCodigo de Datos Abiertos Bogotá.
const LOCALIDADES = [
  ['01', 'Usaquén'], ['02', 'Chapinero'], ['03', 'Santa Fe'], ['04', 'San Cristóbal'],
  ['05', 'Usme'], ['06', 'Tunjuelito'], ['07', 'Bosa'], ['08', 'Kennedy'],
  ['09', 'Fontibón'], ['10', 'Engativá'], ['11', 'Suba'], ['12', 'Barrios Unidos'],
  ['13', 'Teusaquillo'], ['14', 'Los Mártires'], ['15', 'Antonio Nariño'], ['16', 'Puente Aranda'],
  ['17', 'La Candelaria'], ['18', 'Rafael Uribe Uribe'], ['19', 'Ciudad Bolívar'], ['20', 'Sumapaz']
].map(([codigo, nombre]) => ({ codigo, nombre }));

function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^la\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const porNombre = new Map(LOCALIDADES.map((l) => [normalizar(l.nombre), l]));

// Devuelve null para municipios vecinos (Soacha, Funza, etc.).
function buscarPorNombre(nombre) {
  return porNombre.get(normalizar(nombre)) || null;
}

module.exports = { LOCALIDADES, buscarPorNombre, normalizar };
