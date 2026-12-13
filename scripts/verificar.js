// Comprueba la app en marcha: node scripts/verificar.js [url]
// Contra localhost también crea un reporte de prueba y al final lo oculta.
const crypto = require('crypto');

const base = (process.argv[2] || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const esLocal = ['localhost', '127.0.0.1'].includes(new URL(base).hostname);
// JPEG válido de 1x1 píxel.
const FOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z';

let fallos = 0;
let pendientes = 0;
const linea = (estado, texto) => console.log(`[${estado}] ${texto}`);
function revisar(condicion, texto) {
  if (!condicion) fallos += 1;
  linea(condicion ? 'OK' : 'FALLA', texto);
}
function avisar(condicion, bien, falta) {
  if (!condicion) pendientes += 1;
  linea(condicion ? 'OK' : 'PENDIENTE', condicion ? bien : falta);
}

async function pedir(ruta, cuerpo, dispositivo = 'verificador') {
  const res = await fetch(`${base}/${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Dispositivo': dispositivo },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(60000)
  });
  const tipo = res.headers.get('content-type') || '';
  return { estado: res.status, tipo, json: tipo.includes('json') ? await res.json() : null };
}

async function principal() {
  console.log(`Verificando ${base}\n`);

  const inicio = await fetch(`${base}/`);
  const html = await inicio.text();
  revisar(inicio.ok && html.includes('Pilas'), 'La página de inicio abre');
  revisar(html.replace(/<\/?strong>/g, '').includes('Prototipo de hackatón. No es un canal oficial de la Alcaldía de Bogotá ni de ninguna entidad pública. Verifica la información en la fuente oficial.'),
    'Muestra el aviso obligatorio con el texto exacto');

  const salud = (await pedir('api/salud')).json;
  avisar(salud.almacen === 'mysql', 'Base de datos persistente (MySQL)', 'Sin base de datos: los reportes se pierden al reiniciar');
  avisar(salud.ia, 'IA activa (hay clave configurada)', 'IA sin configurar: falta GEMINI_API_KEY u OPENAI_API_KEY');

  revisar((await pedir('api/localidades')).json.localidades.length === 20, 'Están las 20 localidades');
  revisar((await pedir('api/localidades.geojson')).estado === 200, 'El mapa de localidades carga');
  revisar((await pedir('api/barrios')).json.barrios.length > 100, 'El buscador de barrios tiene datos');

  const cortes = (await pedir('api/cortes')).json;
  revisar(['ok', 'vacio'].includes(cortes.estado), `Cortes consultados (estado: ${cortes.estado}, cantidad: ${cortes.cortes.length})`);
  avisar(cortes.via === 'mcp', 'Los cortes llegan por el MCP de Elsu', 'Los cortes llegaron por la API de respaldo');

  const sugerencia = (await pedir('api/sugerencia', { descripcion: 'El semáforo de la esquina no enciende desde ayer' })).json;
  avisar(sugerencia.origen === 'ia' && Boolean(sugerencia.sugerencia), 'La IA sugiere la categoría', 'La categoría no la sugirió la IA');

  if (!esLocal) {
    linea('AVISO', 'No es localhost: se omiten las pruebas que escriben datos.');
    return;
  }

  const yo = `verificador-${crypto.randomBytes(8).toString('hex')}`;
  const tipos = (await pedir('api/categorias')).json.subcategorias;
  const reporte = {
    lat: 4.6297, lng: -74.1538, categoria: 'danos',
    subcategoriaId: tipos.find((s) => s.nombre === 'Hueco').id,
    descripcion: 'Prueba automática de la aplicación', foto: FOTO
  };

  revisar((await pedir('api/reportes', { ...reporte, lat: 6.2442, lng: -75.5812 }, yo)).estado === 400, 'Rechaza puntos fuera de Bogotá');
  revisar((await pedir('api/reportes', { ...reporte, descripcion: 'Llamen al 300 123 4567' }, yo)).estado === 400, 'Rechaza datos personales');
  revisar((await pedir('api/reportes', { ...reporte, foto: null }, yo)).estado === 400, 'Un daño sin foto se rechaza');

  const creado = await pedir('api/reportes', reporte, yo);
  revisar(creado.estado === 201 && creado.json.reporte.localidad === '08', 'Crea un reporte con foto en Kennedy');
  if (creado.estado !== 201) return;
  const { id } = creado.json.reporte;
  revisar(Boolean(creado.json.canal.texto), 'Indica el canal oficial donde radicarlo');
  revisar((await pedir(`api/reportes/${id}/foto`)).tipo.includes('image/jpeg'), 'La foto se guarda y se puede ver');

  const nota = await pedir(`api/reportes/${id}/actualizar`, { nota: 'Ya pusieron una valla' }, yo);
  revisar(nota.json.reporte.novedades.length === 1, 'Permite actualizar la novedad');
  const ajeno = await pedir(`api/reportes/${id}/confirmar`, { tipo: 'resuelto' }, `${yo}-otro`);
  revisar(ajeno.json.reporte.estado === 'activo', 'Otra persona sola no puede cerrarlo');
  const mio = await pedir(`api/reportes/${id}/confirmar`, { tipo: 'resuelto' }, yo);
  revisar(mio.json.reporte.estado === 'solucionado', 'Quien lo creó lo marca solucionado');

  if (salud.ia) {
    const { resumen } = (await pedir('api/resumen?localidad=08')).json;
    avisar(Boolean(resumen), `Resumen generado por IA: ${resumen}`, 'La IA no generó el resumen de la localidad');
  }

  for (const n of [1, 2, 3]) await pedir(`api/reportes/${id}/confirmar`, { tipo: 'inapropiado' }, `${yo}-${n}`);
  const quedan = (await pedir('api/reportes')).json.reportes;
  revisar(!quedan.some((r) => r.id === id), 'Con tres denuncias se oculta (y se limpia la prueba)');
}

principal()
  .catch((error) => {
    fallos += 1;
    linea('FALLA', `No se pudo completar: ${error.message}. ¿Está encendida la app (npm start)?`);
  })
  .finally(() => {
    console.log(`\nFallas: ${fallos}. Pendientes: ${pendientes}.`);
    process.exitCode = fallos ? 1 : 0;
  });
