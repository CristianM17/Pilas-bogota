const test = require('node:test');
const assert = require('node:assert/strict');
const { crearFiltroEco } = require('../public/js/eco');
const { frases } = require('../public/js/conversacion');
const { narrar } = require('../services/voz');

const ayuda = 'Puedo consultar novedades, mover el mapa o preparar un reporte. ¿Qué zona o incidente te interesa?';

test('el eco parcial y el final mal transcrito no detienen la voz ni inician una consulta', () => {
  let ms = 0;
  const eco = crearFiltroEco(() => ms);
  eco.iniciar(ayuda);
  for (const t of ['queda', 'queda o', 'queda o incidente', 'puede consultar novedades mover el mapa o preparar un reporte que son']) {
    assert.equal(eco.filtrar(t, false), '', t);
  }
  eco.terminar();
  ms = 2100;
  for (const t of ['¿Queda o incidente te interesa?', 'incidentes te interesan', 'te interesa', 'interesa', 'interesan', ayuda, ayuda.replace('Puedo', 'Puede')]) {
    assert.equal(eco.filtrar(t, true), '', t);
  }
  ms = 5000;
  assert.equal(eco.filtrar('te interesa', true), 'te interesa');
});

test('el dictado puede unir el final de la voz y la consulta, incluso en mitad de otra respuesta', () => {
  const eco = crearFiltroEco();
  eco.iniciar(ayuda);
  eco.terminar();
  eco.iniciar('Te muestro Kennedy.');
  assert.equal(eco.filtrar('¿Queda o incidente te interesa? Acércame a Suba.', true), 'Acércame a Suba.');
  assert.equal(eco.filtrar('te interesa Bosa', true), 'Bosa');
  assert.equal(eco.filtrar('te interesa silencio', true), 'silencio');
  assert.equal(eco.filtrar('demuestro que', false), '');
  assert.equal(eco.filtrar('Te muestro Kennedy.', true), '');
  assert.equal(eco.filtrar('qué zona o incidente te interesa', true), '');
});

test('se puede interrumpir de inmediato, pedir otro filtro y contestar con pocas palabras', () => {
  const eco = crearFiltroEco();
  eco.iniciar(ayuda);
  for (const t of ['Muéstrame', 'silencio', 'para', 'basta', 'apaga el micrófono']) {
    assert.equal(eco.filtrar(t, false), t);
  }
  for (const t of ['quiero mover el mapa', 'preparar un reporte de agua', 'Suba', 'no', 'me interesa Kennedy']) {
    assert.ok(eco.filtrar(t, true), t);
  }
  eco.terminar();
  eco.iniciar(frases.bien);
  assert.equal(eco.filtrar('Muy bien, gracias.', true), 'Muy bien, gracias.');
  eco.terminar();
  eco.iniciar(frases.gusto);
  assert.equal(eco.filtrar('Y tú qué bueno.', true), '');
});

test('la referencia para el eco es el audio de Lorenzo, que puede diferir del texto del mapa', () => {
  const eco = crearFiltroEco();
  eco.iniciar(narrar({ herramienta: 'mapa', pregunta: 'Suba.', mapa: { categoria: 'agua', fuente: 'cortes' }, contexto: { nombre: 'Suba' } }));
  assert.equal(eco.filtrar('con el filtro de cortes de agua', true), '');
  assert.equal(eco.filtrar('¿Y los de luz?', true), '¿Y los de luz?');
});
