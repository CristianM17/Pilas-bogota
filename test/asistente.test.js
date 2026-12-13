const test = require('node:test');
const assert = require('node:assert/strict');
const { crearIa } = require('../services/ia');
const { crearAsistente } = require('../services/asistente');
const { LOCALIDADES } = require('../services/localidades');
const { buscarZonas } = require('../services/herramientas');

const tipos = [{ id: 5, categoria: 'danos', nombre: 'Hueco', clave: 'hueco' }];
const datos = {
  obtenerCortes: async () => ({ estado: 'ok', cortes: [
    { id: 'c1', servicio: 'agua', estado: 'en curso', localidad: '11', nombreLocalidad: 'Suba', barrios: [] },
    { id: 'c2', servicio: 'luz', estado: 'programado', localidad: '08', nombreLocalidad: 'Kennedy', barrios: ['Castilla'] }
  ] }),
  obtenerReportes: async () => [
    { id: 1, categoria: 'danos', subcategoriaId: 5, estado: 'activo', localidad: '08', barrio: 'Castilla', descripcion: 'Hueco en Castilla', nombreAutor: 'Privado', lat: 4.64, lng: -74.14, creado: new Date().toISOString() },
    { id: 2, categoria: 'danos', subcategoriaId: 5, estado: 'activo', localidad: '11', descripcion: 'Ejemplo demo Suba', prueba: true, lat: 4.74, lng: -74.08, creado: new Date().toISOString() },
    { id: 3, categoria: 'agua', estado: 'solucionado', localidad: '11', descripcion: 'Fuga ya cerrada', lat: 4.74, lng: -74.08, creado: new Date().toISOString() }
  ]
};
const local = crearIa({ env: {} });
const servicio = crearAsistente(local, datos);
const pedir = (texto, contexto = {}) => servicio([texto], tipos, { contexto });

test('consulta, filtra por fuente, cambia de zona y oculta datos de prueba en producción', async () => {
  const a = await pedir('¿Qué está pasando en Suba?');
  assert.equal(a.mapa.localidad, '11');
  assert.match(a.display_response, /Corte de agua en Suba/i);
  assert.doesNotMatch(a.display_response, /Ejemplo demo Suba/);

  const b = await pedir('Muéstrame únicamente los cortes de agua', a.contexto);
  assert.equal(b.mapa.fuente, 'cortes');
  assert.equal(b.mapa.categoria, 'agua');

  const c = await pedir('Acércame el mapa a Kennedy', b.contexto);
  assert.equal(c.mapa.localidad, '08');

  const d = await pedir('Limpiar filtros', c.contexto);
  assert.equal(d.mapa.categoria, '');
  assert.equal(d.mapa.localidad, '');
});

test('compara sin sumar ejemplos y produce un informe sin datos de autor', async () => {
  const a = await pedir('Compara las novedades de Kennedy con las de Suba');
  assert.match(a.display_response, /Kennedy tiene 1 registro\(s\) más/);
  assert.doesNotMatch(JSON.stringify(a), /Privado/);

  const b = await pedir('Genera un informe de los incidentes registrados');
  assert.equal(b.herramienta, 'informe');
  assert.match(b.display_response, /Informe de novedades/);
  assert.match(b.display_response, /Registros vigentes\/programados: 3/);
  assert.match(b.display_response, /Registros resueltos: 1/);
});

test('borrador, canal oficial y protección de datos antes de invocar al modelo', async () => {
  const r = await pedir('Hay un hueco enorme en mi barrio');
  assert.equal(r.borrador.subcategoriaId, 5);
  assert.equal(r.borrador.descripcion, 'Hay un hueco enorme en mi barrio');
  assert.match((await pedir('¿Dónde reportar un hueco?')).enlace, /^https:\/\/bogota.gov.co/);
  let externo = false;
  const protegido = crearAsistente({ geminiActiva: true, chatConHerramientas: () => { externo = true; } }, datos);
  await assert.rejects(protegido(['correo@example.org', 'Hola'], tipos), /datos personales/);
  assert.equal(externo, false);
});

test('alertas requiere zona y solo propone preferencias para el formulario autenticado', async () => {
  const r = await pedir('Quiero recibir alertas de cortes de electricidad');
  assert.equal(r.alerta, undefined);
  const siguiente = await pedir('En Kennedy', r.contexto);
  assert.deepEqual(siguiente.alerta, { localidad: '08', barrio: '', categoria: 'luz' });
  assert.match(siguiente.display_response, /confírmala|confirma/i);
  const falso = await pedir('Quiero alertas de agua', { localidad: '99', barrio: '<script>', confirmado: true });
  assert.equal(falso.alerta, undefined);
});

test('una nueva orden explícita sustituye la pregunta de zona pendiente', async () => {
  const r = await pedir('Quiero recibir alertas de cortes de electricidad');
  const siguiente = await pedir('Acércame a Fontibón', r.contexto);
  assert.equal(siguiente.mapa.localidad, '09');
  assert.equal(siguiente.mapa.categoria, '');
  assert.equal(siguiente.alerta, undefined);
});

test('el catálogo admite 20 localidades y barrios, y reconoce Soacha como municipio independiente', async () => {
  for (const l of LOCALIDADES) assert.equal(buscarZonas(l.nombre).zonas[0].localidad, l.codigo);
  const r = await pedir('Busca el barrio Castilla');
  assert.equal(r.mapa.localidad, '08');
  assert.equal(r.mapa.limites.length, 2);
  assert.match((await pedir('¿Y los cortes de luz?', r.contexto)).display_response, /Corte de luz en Kennedy/i);
  const soacha = await pedir('Muéstrame los cortes en Soacha', r.contexto);
  assert.equal(soacha.mapa, undefined);
  assert.match(soacha.display_response, /Soacha.*municipio independiente/i);
});

test('red caída o caché vencida se indican sin presentar falsos ceros', async () => {
  const error = async () => { throw new Error('privado'); };
  const caida = crearAsistente(local, { obtenerCortes: error, obtenerReportes: error });
  const r = await caida(['¿Qué pasa en Suba?'], tipos);
  assert.match(r.display_response, /Elsu no respondió/);
  assert.match(r.display_response, /no descarta/);
  assert.doesNotMatch(r.display_response, /privado/);
  const cache = crearAsistente(local, { ...datos, obtenerCortes: async () => ({
    ...await datos.obtenerCortes(), estado: 'desactualizado', fuentesCaidas: true
  }) });
  assert.match((await cache(['Cortes de agua en Suba'], tipos)).display_response, /desactualizados.*incompleta/s);
});

test('Gemini Function Calling nativo, respaldo y límite diario con proveedores simulados', async () => {
  const llamadas = [];
  const ia = crearIa({
    env: { GEMINI_API_KEY: 'secreto1', GEMINI_MODEL: 'gemini-3.5-flash-lite', GEMINI_FAST_MODEL: 'gemini-3.1-flash-lite', OPENAI_API_KEY: 'secreto2', IA_LIMITE_DIARIO: '4' },
    pedir: async (url, opts) => {
      llamadas.push([url, JSON.parse(opts.body)]);
      if (llamadas.length === 1) {
        return {
          ok: true,
          json: async () => ({
            candidates: [{
              content: {
                role: 'model',
                parts: [{
                  functionCall: { name: 'get_locality_incidents', args: { locality: 'Suba' }, id: 'call_1' },
                  thoughtSignature: 'sig_abc'
                }]
              }
            }]
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              role: 'model',
              parts: [{ text: JSON.stringify({ spoken_response: 'Encontré un corte de agua en Suba.', display_response: 'En Suba figura 1 corte de agua en curso según Elsu.', warnings: [] }) }]
            }
          }]
        })
      };
    }
  });
  const chat = crearAsistente(ia, datos);
  const r = await chat(['¿Qué está pasando en Suba?'], tipos, { contexto: {} });
  assert.equal(llamadas.length, 2);
  assert.match(llamadas[0][0], /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent/);
  // Verifica que se preservó thoughtSignature en el historial del turno 2 (requisito Gemini 3.x)
  assert.equal(llamadas[1][1].contents[1].parts[0].thoughtSignature, 'sig_abc');
  assert.equal(r.mapa.localidad, '11');
  assert.match(r.spoken_response, /corte de agua en Suba/i);
  assert.doesNotMatch(JSON.stringify(llamadas), /secreto1/);
});

test('el modelo no puede ejecutar herramientas no autorizadas', async () => {
  let llamadas = 0;
  const ia = crearIa({
    env: { GEMINI_API_KEY: 'prueba' },
    pedir: async () => {
      llamadas += 1;
      if (llamadas === 1) {
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'delete_database', args: {} } }] } }]
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { role: 'model', parts: [{ text: '{"spoken_response":"No tengo permiso para esa acción.","display_response":"No tengo permiso para esa acción.","warnings":[]}' }] } }]
        })
      };
    }
  });
  const r = await crearAsistente(ia, datos)(['Hazlo ya'], tipos, { contexto: {} });
  assert.equal(r.executed_actions[0].ok, false);
  assert.match(r.executed_actions[0].error, /no autorizada/i);
  assert.equal(r.mapa, undefined);
  assert.equal(r.alerta, undefined);
});
