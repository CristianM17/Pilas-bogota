// Genera data/barrios.json desde el GeoJSON de sectores catastrales (CC BY 4.0).
// Uso: node scripts/preparar-barrios.js <SECTOR.geojson>
// Fuente: https://datosabiertos.bogota.gov.co/dataset/sector-catastral
const fs = require('fs');
const path = require('path');
const { localidadDe } = require('../services/ubicacion');

const MENORES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y']);
const titulo = (texto) => texto.toLowerCase().split(/\s+/).map((p, i) => {
  if (i && MENORES.has(p)) return p;
  if (/^(i|ii|iii|iv|v|vi)$/.test(p)) return p.toUpperCase();
  return p.charAt(0).toUpperCase() + p.slice(1);
}).join(' ');

// Basta conservar un vértice cada ~25 metros para saber en qué barrio cae un punto.
function reducir(anillo) {
  const salida = [anillo[0]];
  for (const p of anillo.slice(1, -1)) {
    const u = salida[salida.length - 1];
    if (Math.hypot(p[0] - u[0], p[1] - u[1]) > 0.00025) salida.push(p);
  }
  salida.push(anillo[anillo.length - 1]);
  return salida.map(([x, y]) => [Number(x.toFixed(5)), Number(y.toFixed(5))]);
}

const origen = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
const barrios = [];
for (const f of origen.features) {
  if (!f.geometry || !f.properties.SCANOMBRE) continue;
  const poligonos = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const mayor = poligonos.map((p) => p[0]).sort((a, b) => b.length - a.length)[0];
  const lng = mayor.reduce((s, p) => s + p[0], 0) / mayor.length;
  const lat = mayor.reduce((s, p) => s + p[1], 0) / mayor.length;
  // El centro de una forma irregular puede caer fuera: se usa un vértice como respaldo.
  const localidad = localidadDe(lat, lng) || localidadDe(mayor[0][1], mayor[0][0]);
  if (!localidad) continue;
  barrios.push({ nombre: titulo(f.properties.SCANOMBRE.trim()), localidad, anillos: poligonos.map((p) => reducir(p[0])) });
}
barrios.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
const salida = path.join(__dirname, '..', 'data', 'barrios.json');
fs.writeFileSync(salida, JSON.stringify(barrios));
console.log(`${barrios.length} barrios, ${(fs.statSync(salida).size / 1024).toFixed(0)} KB`);
