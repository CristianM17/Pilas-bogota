// Determina en qué localidad cae un punto y la distancia entre puntos.
const fs = require('fs');
const path = require('path');

const geo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'localidades.geojson'), 'utf8'));

function dentroDeAnillo([x, y], anillo) {
  let dentro = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i, i += 1) {
    const [xi, yi] = anillo[i];
    const [xj, yj] = anillo[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

// Devuelve el código de localidad o null si el punto está fuera de Bogotá.
function localidadDe(lat, lng) {
  const punto = [lng, lat];
  const feature = geo.features.find((f) => f.geometry.coordinates.some(([exterior, ...huecos]) =>
    dentroDeAnillo(punto, exterior) && !huecos.some((h) => dentroDeAnillo(punto, h))));
  return feature ? feature.properties.codigo : null;
}

function metros(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}

// Catálogo de barrios (sectores catastrales). Opcional: sin el archivo la app sigue funcionando.
let barrios = [];
try {
  barrios = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'barrios.json'), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function barrioDe(lat, lng) {
  const punto = [lng, lat];
  const barrio = barrios.find((b) => b.anillos.some((a) => dentroDeAnillo(punto, a)));
  return barrio ? barrio.nombre : '';
}

const listaBarrios = () => barrios.map(({ nombre, localidad }) => ({ nombre, localidad }));

module.exports = { localidadDe, barrioDe, listaBarrios, metros };
