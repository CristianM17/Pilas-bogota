const test = require('node:test');
const assert = require('node:assert');
const { crearCuentas, coincide } = require('../services/cuentas');
const { cuentasMemoria } = require('../services/almacen-cuentas');
const { crearCorreo } = require('../services/correo');
const { crearAsistente } = require('../services/asistente');
const { clave } = require('../services/categorias');
const { correoCodigo, correoNovedades } = require('../services/plantillas-correo');
const { eventosVigentes } = require('../services/avisos');

function montar(env = { CORREO_DEMO: '1' }) {
  let ahora = 1000;
  const enviados = [];
  const demo = crearCorreo({ env });
  const correo = { modo: demo.modo, enviar: async (para, asunto, texto) => { enviados.push({ para, texto }); return true; } };
  const cuentas = crearCuentas(cuentasMemoria(), correo, { reloj: () => ahora, azar: () => 123456 });
  return { cuentas, enviados, avanzar: (ms) => { ahora += ms; } };
}

test('entra con el código correcto y no con otro', async () => {
  const { cuentas } = montar();
  await cuentas.pedirCodigo('prueba@example.com', 'ip');
  await assert.rejects(cuentas.entrar('prueba@example.com', '000000', 'Vecina'), /no coincide/);
  const { token } = await cuentas.entrar('prueba@example.com', '123456', 'Vecina');
  assert.strictEqual((await cuentas.deSesion(token)).nombre, 'Vecina');
  assert.strictEqual(await cuentas.deSesion('x'), null);
  await assert.rejects(cuentas.entrar('prueba@example.com', '123456', 'Vecina'), /venció/);
});

test('el código vence, se limita y rechaza nombres de entidades', async () => {
  const { cuentas, avanzar } = montar();
  await cuentas.pedirCodigo('a@example.com', 'ip');
  await assert.rejects(cuentas.entrar('a@example.com', '123456', 'Alcaldía Bogotá'), /entidad/);
  avanzar(11 * 60 * 1000);
  await assert.rejects(cuentas.entrar('a@example.com', '123456', 'Vecino'), /venció/);
  await cuentas.pedirCodigo('b@example.com', 'ip2');
  await cuentas.pedirCodigo('b@example.com', 'ip2');
  await cuentas.pedirCodigo('b@example.com', 'ip2');
  await assert.rejects(cuentas.pedirCodigo('b@example.com', 'ip2'), /varios códigos/);
});

test('sin proveedor de correo no se entregan códigos', async () => {
  const { cuentas } = montar({});
  await assert.rejects(cuentas.pedirCodigo('a@example.com', 'ip'), /no está configurado/);
});

test('avisa una sola vez y solo por la zona elegida', async () => {
  const { cuentas, enviados } = montar();
  await cuentas.pedirCodigo('a@example.com', 'ip');
  const { token } = await cuentas.entrar('a@example.com', '123456', 'Vecina');
  await cuentas.guardar(await cuentas.deSesion(token), { alertas: [{ categoria: 'agua', localidad: '08', barrio: 'Timiza' }] });
  const evento = { clave: 'corte-1', categoria: 'agua', localidad: '08', barrios: ['Timiza B'], texto: 'Corte' };
  enviados.length = 0;
  await cuentas.notificar([evento, { ...evento, clave: 'corte-2', localidad: '11' }]);
  await cuentas.notificar([evento]);
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(coincide({ categoria: 'luz', localidad: '08', barrio: '' }, evento), false);
});

test('el asistente arma el borrador sin IA y pregunta si no entiende', async () => {
  const conversar = crearAsistente({ clasificar: async () => null });
  const subs = [{ id: 5, categoria: 'danos', nombre: 'Hueco', clave: clave('Hueco') }];
  assert.strictEqual((await conversar(['Hay un hueco enorme en la vía'], subs)).borrador.subcategoriaId, 5);
  assert.ok((await conversar(['Algo muy raro pasa aquí'], subs)).pregunta);
  await assert.rejects(conversar(['Llamen al 3001234567 por el hueco'], subs), /datos personales/);
});

test('si el correo no sale, el aviso se reintenta', async () => {
  let falla = true;
  const correo = { modo: 'real', enviar: async (para, asunto) => !(falla && asunto.startsWith('Hay')) };
  const cuentas = crearCuentas(cuentasMemoria(), { ...correo, modo: 'demo' }, { azar: () => 123456 });
  await cuentas.pedirCodigo('a@example.com', 'ip');
  const { token } = await cuentas.entrar('a@example.com', '123456', 'Vecina');
  await cuentas.guardar(await cuentas.deSesion(token), { alertas: [{ categoria: '', localidad: '14', barrio: '' }] });
  const evento = { clave: 'reporte-1', categoria: 'danos', localidad: '14', barrios: ['Ricaurte'], texto: 'Reporte' };
  assert.strictEqual(await cuentas.notificar([evento]), 0);
  falla = false;
  assert.strictEqual(await cuentas.notificar([evento]), 1);
});

test('el correo con diseño escapa lo que escriben las personas', () => {
  const html = correoNovedades([{ clave: 'reporte-1', categoria: 'danos', localidad: '12', texto: '<img src=x> en "A & B"' }]);
  assert.ok(html.includes('&lt;img src=x&gt; en &quot;A &amp; B&quot;'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('Barrios Unidos'));
  assert.ok(correoCodigo('123456').includes('123456'));
});

test('los reportes vigentes avisan por el barrio escrito o por el del mapa', () => {
  const base = { categoria: 'danos', localidad: '14', subcategoriaId: 5, estado: 'activo', lat: 4.608260190109255, lng: -74.08995 };
  const eventos = eventosVigentes([], [
    { ...base, id: 1, barrio: 'Otro nombre' },
    { ...base, id: 2, barrio: '', prueba: true },
    { ...base, id: 3, barrio: '', estado: 'solucionado' }
  ], [{ id: 5, nombre: 'Hueco' }]);
  assert.deepStrictEqual(eventos.map((e) => e.clave), ['reporte-1']);
  assert.strictEqual(coincide({ categoria: '', localidad: '14', barrio: 'Ricaurte' }, eventos[0]), true);
});
