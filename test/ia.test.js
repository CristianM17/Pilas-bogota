const test = require('node:test');
const assert = require('node:assert');
const { crearIa } = require('../services/ia');
const { canalDe } = require('../services/canales');
const { clave } = require('../services/categorias');

const SUBS = [{ id: 1, categoria: 'danos', nombre: 'Hueco', clave: clave('Hueco') }];
const responde = (objeto, llamadas = []) => async (url, opciones) => {
  llamadas.push(opciones.body);
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(objeto) } }] }) };
};
const ia = (pedir, env = {}) => crearIa({ env: { OPENAI_API_KEY: 'prueba', ...env }, pedir });

test('sin clave no llama a la API', async () => {
  const sinClave = crearIa({ env: {}, pedir: async () => { throw new Error('no debía llamar'); } });
  assert.strictEqual(sinClave.activa, false);
  assert.strictEqual(await sinClave.clasificar('Hueco en la vía', SUBS), null);
});

test('reutiliza un tipo existente aunque la IA lo escriba en plural', async () => {
  const r = await ia(responde({ categoria: 'danos', tipo: 'Baches' })).clasificar('Calle rota', SUBS);
  assert.strictEqual(r.subcategoriaId, 1);
});

test('propone un tipo nuevo válido y descarta respuestas raras', async () => {
  const nuevo = await ia(responde({ categoria: 'danos', tipo: 'Semáforo dañado' })).clasificar('Semáforo apagado', SUBS);
  assert.strictEqual(nuevo.nueva, 'Semáforo dañado');
  assert.strictEqual(await ia(responde({ categoria: 'otra', tipo: 'x' })).clasificar('Algo', SUBS), null);
  assert.strictEqual(await ia(responde({ categoria: 'danos', tipo: '<script>' })).clasificar('Algo', SUBS), null);
});

test('no envía datos personales a la API', async () => {
  const llamadas = [];
  await ia(responde({ categoria: 'danos', tipo: 'Hueco' }, llamadas)).clasificar('Llamar al 3001234567', SUBS);
  assert.strictEqual(llamadas.length, 0);
});

test('el resumen se guarda, respeta el tope y rechaza enlaces', async () => {
  const llamadas = [];
  const corte = [{ servicio: 'luz', estado: 'en curso', barrios: ['Lusitania'] }];
  const servicio = ia(responde({ resumen: 'Hay un corte de luz.' }, llamadas), { IA_LIMITE_DIARIO: '1' });
  assert.strictEqual(await servicio.resumir('Kennedy', corte, []), 'Hay un corte de luz.');
  assert.strictEqual(await servicio.resumir('Kennedy', corte, []), 'Hay un corte de luz.');
  assert.strictEqual(await servicio.resumir('Suba', corte, []), null);
  assert.strictEqual(llamadas.length, 1);
  assert.strictEqual(await ia(responde({ resumen: 'Visita www.falso.com' })).resumir('Suba', corte, []), null);
});

test('cada tipo lleva a su canal', () => {
  assert.match(canalDe('danos', 'Alumbrado público').texto, /EPM/);
  assert.match(canalDe('danos', 'Árbol caído').texto, /123/);
  assert.match(canalDe('agua', 'Sin agua').texto, /116/);
  assert.match(canalDe('luz', 'Sin luz').texto, /115/);
  assert.match(canalDe('danos', 'Semáforo dañado').texto, /195/);
});
