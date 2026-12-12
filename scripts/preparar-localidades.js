// Convierte los límites de localidades (formato ArcGIS) a GeoJSON simplificado.
// Uso: node scripts/preparar-localidades.js <archivo_descargado.json>
// Fuente: https://datosabiertos.bogota.gov.co/dataset/localidad-bogota-d-c (CC BY 4.0)
const fs = require('fs');
const path = require('path');
const { LOCALIDADES } = require('../services/localidades');

const TOLERANCIA = 0.00012; // grados, unos 13 metros

function distancia(p, a, b) {
  let [x, y] = a;
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx || dy) {
    const t = Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy)));
    x += dx * t;
    y += dy * t;
  }
  return Math.hypot(p[0] - x, p[1] - y);
}

// Douglas-Peucker sin recursión.
function simplificar(puntos) {
  if (puntos.length < 5) return puntos;
  const conservar = new Array(puntos.length).fill(false);
  conservar[0] = conservar[puntos.length - 1] = true;
  const pila = [[0, puntos.length - 1]];
  while (pila.length) {
    const [ini, fin] = pila.pop();
    let max = 0;
    let indice = 0;
    for (let i = ini + 1; i < fin; i += 1) {
      const d = distancia(puntos[i], puntos[ini], puntos[fin]);
      if (d > max) { max = d; indice = i; }
    }
    if (max > TOLERANCIA) {
      conservar[indice] = true;
      pila.push([ini, indice], [indice, fin]);
    }
  }
  return puntos.filter((_, i) => conservar[i]);
}

// Área con signo: en ArcGIS los anillos exteriores van en sentido horario (negativa).
function area(anillo) {
  let suma = 0;
  for (let i = 0; i < anillo.length - 1; i += 1) {
    suma += anillo[i][0] * anillo[i + 1][1] - anillo[i + 1][0] * anillo[i][1];
  }
  return suma / 2;
}

function convertir(rings) {
  const poligonos = [];
  for (const ring of rings) {
    const reducido = simplificar(ring).map(([x, y]) => [Number(x.toFixed(5)), Number(y.toFixed(5))]);
    if (reducido.length < 4) continue;
    // GeoJSON usa el sentido contrario al de ArcGIS.
    const invertido = reducido.slice().reverse();
    if (area(ring) < 0 || !poligonos.length) poligonos.push([invertido]);
    else poligonos[poligonos.length - 1].push(invertido);
  }
  return { type: 'MultiPolygon', coordinates: poligonos };
}

const entrada = process.argv[2];
if (!entrada) {
  console.error('Falta la ruta del archivo descargado.');
  process.exit(1);
}
const origen = JSON.parse(fs.readFileSync(entrada, 'utf8'));
const features = origen.features.map((f) => {
  const localidad = LOCALIDADES.find((l) => l.codigo === f.attributes.LocCodigo);
  if (!localidad) throw new Error(`Código desconocido: ${f.attributes.LocCodigo}`);
  return { type: 'Feature', properties: localidad, geometry: convertir(f.geometry.rings) };
});
features.sort((a, b) => a.properties.codigo.localeCompare(b.properties.codigo));

const salida = path.join(__dirname, '..', 'data', 'localidades.geojson');
fs.mkdirSync(path.dirname(salida), { recursive: true });
fs.writeFileSync(salida, JSON.stringify({ type: 'FeatureCollection', features }));
console.log(`${features.length} localidades, ${(fs.statSync(salida).size / 1024).toFixed(0)} KB`);
