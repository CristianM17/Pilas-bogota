const test = require('node:test');
const assert = require('node:assert');
const { transformar, crearServicio } = require('../services/cortes');

const AHORA = Date.parse('2026-12-12T12:00:00-05:00');
const corte = (cambios) => ({
  id: 'x',
  district: 'Chapinero',
  utility: 'power',
  startsAt: '2026-12-12T08:00:00-05:00',
  endsAt: '2026-12-12T17:00:00-05:00',
  sourceUrl: 'https://bogota.gov.co/nota',
  neighbourhoods: [{ name: 'El Chicó' }],
  ...cambios
});

test('excluye municipios vecinos y cortes terminados', () => {
  const salida = transformar({
    outages: [
      corte({ id: 'a' }),
      corte({ id: 'b', district: 'Soacha' }),
      corte({ id: 'c', endsAt: '2026-12-12T11:00:00-05:00' })
    ]
  }, AHORA);
  assert.deepStrictEqual(salida.map((c) => c.id), ['a']);
  assert.strictEqual(salida[0].localidad, '02');
  assert.strictEqual(salida[0].estado, 'en curso');
});

test('reconoce nombres con y sin tildes o artículo', () => {
  const salida = transformar({
    outages: [corte({ district: 'La Candelaria' }), corte({ district: 'ENGATIVA', utility: 'water' })]
  }, AHORA);
  assert.deepStrictEqual(salida.map((c) => [c.localidad, c.servicio]), [['17', 'luz'], ['10', 'agua']]);
});

test('descarta enlaces que no son https', () => {
  const [salida] = transformar({ outages: [corte({ sourceUrl: 'javascript:alert(1)' })] }, AHORA);
  assert.strictEqual(salida.enlace, null);
});

test('si la fuente falla responde error y no una lista vacía válida', async () => {
  const obtener = crearServicio({ pedir: async () => { throw new Error('sin red'); }, reloj: () => AHORA, pausa: 0 });
  const resultado = await obtener();
  assert.strictEqual(resultado.estado, 'error');
});

test('si falla después de haber leído, conserva los datos como desactualizados', async () => {
  let hora = AHORA;
  let falla = false;
  const obtener = crearServicio({
    pausa: 0,
    reloj: () => hora,
    pedir: async () => {
      if (falla) throw new Error('sin red');
      return { ok: true, json: async () => ({ outages: [corte({})] }) };
    }
  });
  assert.strictEqual((await obtener()).estado, 'ok');
  falla = true;
  hora += 6 * 60 * 1000;
  const resultado = await obtener();
  assert.strictEqual(resultado.estado, 'desactualizado');
  assert.strictEqual(resultado.cortes.length, 1);
});

test('un fallo pasajero se supera reintentando', async () => {
  let intentos = 0;
  const obtener = crearServicio({
    pausa: 0,
    reloj: () => AHORA,
    pedir: async () => {
      intentos += 1;
      if (intentos < 3) throw new Error('ENOTFOUND');
      return { ok: true, json: async () => ({ outages: [corte({})] }) };
    }
  });
  assert.strictEqual((await obtener()).estado, 'ok');
  assert.strictEqual(intentos, 3);
});

test('pide los cortes por MCP y, si falla, por la API', async () => {
  const cuerpo = { outages: [corte({})] };
  const porMcp = crearServicio({
    usarMcp: true,
    reloj: () => AHORA,
    pedir: async () => ({ ok: true, json: async () => ({ result: { structuredContent: cuerpo } }) })
  });
  assert.strictEqual((await porMcp()).via, 'mcp');

  const respaldo = crearServicio({
    usarMcp: true,
    reloj: () => AHORA,
    pedir: async (url) => (url.endsWith('/mcp') ? { ok: false, status: 500 } : { ok: true, json: async () => cuerpo })
  });
  const resultado = await respaldo();
  assert.strictEqual(resultado.via, 'api');
  assert.strictEqual(resultado.cortes.length, 1);
});
