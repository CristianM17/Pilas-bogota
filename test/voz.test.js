const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { crearVoz, narrar } = require('../services/voz');
const { crearAsistente } = require('../services/asistente');

function respuesta() {
  return {
    codigo: 200, partes: [],
    set() {}, type() {}, status(codigo) { this.codigo = codigo; return this; },
    write(b) { this.partes.push(b); }, end(b) { if (b) this.write(b); }
  };
}

test('Lorenzo conserva la prosodia clara (-4% para negaciones), transmite bloques y reutiliza frases cortas', async () => {
  const llamadas = [];
  const voz = crearVoz({ crearCliente: () => ({
    setMetadata: async (nombre) => llamadas.push(nombre),
    toStream: (texto, opciones) => {
      llamadas.push([texto, opciones]);
      return { audioStream: Readable.from([Buffer.alloc(300), Buffer.alloc(250)]) };
    },
    close() {}
  }) });
  const r = { pregunta: 'Texto completo', voz: 'Hola <Bogotá>' };
  const res = respuesta();
  const id = voz.autorizar(r);
  await voz.reproducir(id, res);
  assert.equal(res.partes.length, 2);
  assert.deepEqual(llamadas, ['es-CL-LorenzoNeural', ['Hola &lt;Bogotá&gt;', { rate: '-4%', volume: '+20%', pitch: '+0Hz' }]]);
  const segundo = respuesta();
  await voz.reproducir(voz.autorizar(r), segundo);
  assert.equal(llamadas.length, 2);
  assert.equal(segundo.partes[0].length, 550);
  await voz.reproducir(id, segundo);
  assert.equal(segundo.codigo, 404);
});

test('la voz no lee descripciones de borradores, datos personales o permisos vencidos', async () => {
  let ahora = 1;
  const voz = crearVoz({ reloj: () => ahora });
  assert.doesNotMatch(narrar({ borrador: { descripcion: 'privado' }, voz: 'privado' }), /privado/);
  assert.equal(voz.autorizar({ pregunta: 'Escribe a prueba@example.com' }), null);
  const id = voz.autorizar({ pregunta: 'Hola' });
  ahora += 61000;
  const res = respuesta();
  await voz.reproducir(id, res);
  assert.equal(res.codigo, 404);
});

test('una caída de Edge permite usar el respaldo del navegador', async () => {
  const voz = crearVoz({ crearCliente: () => ({
    async setMetadata() { throw new Error('sin red'); }, close() {}
  }) });
  const res = respuesta();
  await voz.reproducir(voz.autorizar({ pregunta: 'Hola' }), res);
  assert.equal(res.codigo, 503);
});

test('la unión fonética de un informe se resuelve como informe', async () => {
  const asistente = crearAsistente({}, {
    obtenerCortes: async () => ({ estado: 'vacio', cortes: [] }), obtenerReportes: async () => []
  });
  const r = await asistente(['genera uniforme de los incidentes registrados'], []);
  assert.equal(r.herramienta, 'informe');
});

test('responde a saludos sin perder la zona activa ni el contexto', async () => {
  const asistente = crearAsistente({});
  const contexto = { localidad: '11', nombre: 'Suba', categoria: 'agua' };
  const r1 = await asistente(['Hola Seraf'], [], { contexto });
  assert.equal(r1.herramienta, 'conversacion');
  assert.equal(r1.contexto.active_locality, '11');
  assert.match(r1.display_response, /Suba/);
  const r2 = await asistente(['¿Cómo estás?'], [], { contexto: r1.contexto });
  assert.equal(r2.herramienta, 'conversacion');
  assert.equal(r2.contexto.active_locality, '11');
});

test('un saludo al inicio de una orden no se come la consulta', async () => {
  const asistente = crearAsistente({});
  const r = await asistente(['Hola Seraf, acércame el mapa a Kennedy'], [], { contexto: {} });
  assert.equal(r.herramienta, 'mapa');
  assert.equal(r.mapa.localidad, '08');
});

test('cada respuesta inmediata de Lorenzo tiene audio local', () => {
  const { frases } = require('../public/js/conversacion');
  const fs = require('node:fs');
  const path = require('node:path');
  for (const nombre of Object.keys(frases)) {
    const mp3 = fs.readFileSync(path.join(__dirname, '../public/voz', nombre + '.mp3'));
    assert.ok(mp3.length > 1000 && mp3[0] === 255 && (mp3[1] & 224) === 224, nombre);
  }
});

test('si Lorenzo corta la conexión sin enviar audio, se reconecta dentro del mismo turno una sola vez', async () => {
  let conexiones = 0;
  const voz = crearVoz({ crearCliente: () => {
    const primera = ++conexiones === 1;
    return {
      async setMetadata() {},
      toStream() {
        if (primera) throw new Error('Stream closed before the synthesis completed');
        return { audioStream: Readable.from([Buffer.alloc(512)]) };
      },
      close() {}
    };
  } });
  const res = respuesta();
  await voz.reproducir(voz.autorizar({ pregunta: 'Hola, Bogotá.' }), res);
  assert.equal(conexiones, 2);
  assert.equal(res.codigo, 200);
  assert.equal(res.partes.length, 1);
  voz.cerrar();
});
