const test = require('node:test');
const assert = require('node:assert');
const { crearReglas, sembrar, publico, Rechazo } = require('../services/reportes');
const { crearAlmacenMemoria } = require('../services/almacen-memoria');
const { localidadDe } = require('../services/ubicacion');
const { limpiarJpeg } = require('../services/foto');
const { sugerir, clave } = require('../services/categorias');

// JPEG mínimo con un bloque EXIF (FFE1) que debe desaparecer.
const EXIF = Buffer.from([0xff, 0xe1, 0x00, 0x06, 0x47, 0x50, 0x53, 0x21]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), EXIF, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])]);
const FOTO = `data:image/jpeg;base64,${JPEG.toString('base64')}`;
const KENNEDY = { lat: 4.6297, lng: -74.1538 };

async function preparar() {
  const almacen = crearAlmacenMemoria();
  await sembrar(almacen, { conEjemplos: false });
  const subs = await almacen.subcategorias();
  const hueco = subs.find((s) => s.nombre === 'Hueco');
  const base = { ...KENNEDY, categoria: 'danos', subcategoriaId: hueco.id, descripcion: 'Hueco grande en la esquina', foto: FOTO };
  return { almacen, reglas: crearReglas(almacen), base };
}

test('ubica el punto en su localidad y rechaza puntos fuera de Bogotá', () => {
  assert.strictEqual(localidadDe(KENNEDY.lat, KENNEDY.lng), '08');
  assert.strictEqual(localidadDe(6.2442, -75.5812), null);
});

test('quita los metadatos de la foto', () => {
  assert.ok(!limpiarJpeg(JPEG).includes('GPS!'));
});

test('los daños exigen foto y agua o luz no', async () => {
  const { almacen, reglas, base } = await preparar();
  await assert.rejects(reglas.crear({ ...base, foto: null }, 'a'), Rechazo);
  const sinAgua = (await almacen.subcategorias()).find((s) => s.nombre === 'Sin agua');
  const reporte = await reglas.crear({ ...base, foto: null, categoria: 'agua', subcategoriaId: sinAgua.id }, 'a');
  assert.strictEqual(reporte.localidad, '08');
});

test('rechaza datos personales en la descripción', async () => {
  const { reglas, base } = await preparar();
  await assert.rejects(reglas.crear({ ...base, descripcion: 'Llamen al 300 123 4567' }, 'a'), Rechazo);
});

test('una categoría nueva se crea una vez y luego se reutiliza', async () => {
  const { almacen, reglas, base } = await preparar();
  const nuevo = { ...base, subcategoriaId: null, nuevaSubcategoria: 'Semáforo dañado' };
  const uno = await reglas.crear(nuevo, 'a');
  const dos = await reglas.crear({ ...nuevo, nuevaSubcategoria: 'semaforos dañados' }, 'b');
  assert.strictEqual(uno.subcategoriaId, dos.subcategoriaId);
  const bache = await reglas.crear({ ...nuevo, nuevaSubcategoria: 'Baches' }, 'c');
  assert.strictEqual(bache.subcategoriaId, base.subcategoriaId);
  assert.strictEqual((await almacen.subcategorias()).filter((s) => s.clave === clave('Semáforo dañado')).length, 1);
});

test('detecta reportes parecidos cercanos', async () => {
  const { reglas, base } = await preparar();
  await reglas.crear(base, 'a');
  assert.strictEqual((await reglas.parecidos({ ...base, lat: base.lat + 0.0003 })).length, 1);
  assert.strictEqual((await reglas.parecidos({ ...base, lat: base.lat + 0.01 })).length, 0);
});

test('cada dispositivo confirma una vez y tres cierran el reporte', async () => {
  const { reglas, base } = await preparar();
  const { id } = await reglas.crear(base, 'a');
  await reglas.confirmar(id, 'resuelto', 'b');
  assert.strictEqual((await reglas.confirmar(id, 'resuelto', 'b')).resuelto, 1);
  await reglas.confirmar(id, 'resuelto', 'c');
  assert.strictEqual((await reglas.confirmar(id, 'resuelto', 'd')).estado, 'solucionado');
});

test('limita los envíos seguidos', async () => {
  const { reglas, base } = await preparar();
  for (let i = 0; i < 5; i += 1) await reglas.crear(base, 'a');
  await assert.rejects(reglas.crear(base, 'a'), Rechazo);
});

test('sugiere la categoría por palabras clave', () => {
  assert.deepStrictEqual(sugerir('Hay un árbol en la vía'), { categoria: 'danos', nombre: 'Árbol caído' });
  assert.strictEqual(sugerir('No sé qué es esto'), null);
});

test('quien reporta cierra de inmediato; los demás necesitan tres', async () => {
  const { reglas, base } = await preparar();
  const uno = await reglas.crear(base, 'a', 'mio');
  assert.strictEqual((await reglas.confirmar(uno.id, 'resuelto', 'b', 'otro')).estado, 'activo');
  assert.strictEqual((await reglas.confirmar(uno.id, 'resuelto', 'a', 'mio')).estado, 'solucionado');
});

test('cualquiera agrega una novedad, pero solo el autor corrige', async () => {
  const { almacen, reglas, base } = await preparar();
  const { id } = await reglas.crear(base, 'a', 'mio');
  const ajeno = await reglas.actualizar(id, { nota: 'Ya pusieron una valla', descripcion: 'Texto cambiado por otro' }, 'b', 'otro');
  assert.strictEqual(ajeno.descripcion, base.descripcion);
  assert.strictEqual(ajeno.novedades[0].texto, 'Ya pusieron una valla');
  const arbol = (await almacen.subcategorias()).find((s) => s.nombre === 'Árbol caído');
  const propio = await reglas.actualizar(id, { subcategoriaId: arbol.id, descripcion: 'Era un árbol sobre la vía' }, 'a', 'mio');
  assert.strictEqual(propio.subcategoriaId, arbol.id);
  assert.strictEqual(propio.novedades.length, 2);
  await assert.rejects(reglas.actualizar(id, { nota: '' }, 'b', 'otro'), Rechazo);
  await assert.rejects(reglas.actualizar(id, { nota: 'Llamen al 300 123 4567' }, 'b', 'otro'), Rechazo);
  const entregado = publico(propio, 'otro');
  assert.strictEqual(entregado.autor, undefined);
  assert.strictEqual(entregado.mio, false);
  assert.strictEqual(publico(propio, 'mio').mio, true);
});
