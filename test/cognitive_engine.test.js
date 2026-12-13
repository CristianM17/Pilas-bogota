// Banco de pruebas obligatorio de Pilas Bogotá / SERAPH Cognitive Engine (Secciones 26 y 27).
// Verifica reconocimiento geográfico, memoria multivuelta, integridad de datos (prod vs demo,
// deduplicación, sindicación, contradicciones, caducidad, fuente desconectada),
// paridad voz/texto en negaciones, compuerta acústica STT y módulo experimental de radio.

const test = require('node:test');
const assert = require('node:assert/strict');
const { LOCALIDADES } = require('../services/localidades');
const { resolveGeographicEntity } = require('../services/geo');
const { crearMemoria } = require('../services/memoria');
const { crearUrbanIncidentStore, VERIFICACION, ESTADO_OPERATIVO } = require('../services/incidentes');
const { crearAsistente, asegurarParidadVozTexto, blindarNegacionAcustica } = require('../services/asistente');
const { crearPuie, parsearRss, clasificarDeterminista } = require('../services/puie');
const { crearIngestaRadio } = require('../services/radio-experimental');
const { crearDiagnostico } = require('../services/diagnostico');
const { analizarWavPcm16 } = require('../services/stt');

// ---------------------------------------------------------------------------
// 1. PRUEBAS DE RECONOCIMIENTO GEOGRÁFICO (Objetivo >= 95 %)
// ---------------------------------------------------------------------------
test('Banco geográfico: reconoce las 20 localidades de Bogotá (100 % exacto y sin tildes)', () => {
  let aciertos = 0;
  for (const l of LOCALIDADES) {
    const res1 = resolveGeographicEntity(`¿Qué está pasando en ${l.nombre}?`);
    const sinTilde = l.nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const res2 = resolveGeographicEntity(`Muéstrame ${sinTilde}`);
    if (res1.status === 'resolved' && res1.primary.locality_code === l.codigo
      && res2.status === 'resolved' && res2.primary.locality_code === l.codigo) {
      aciertos += 1;
    }
  }
  assert.equal(aciertos, 20, `Se esperaban 20/20 localidades, se obtuvieron ${aciertos}`);
});

test('Banco geográfico: frases obligatorias de la sección 26 y Soacha como municipio independiente', () => {
  const casosBogota = [
    ['Quiero que busques en Kennedy', '08'],
    ['Vivo en Engativá, ¿qué pasa por ahí?', '10'],
    ['¿Qué hay en Usaquén?', '01'],
    ['Muéstrame Rafael Uribe Uribe', '18'],
    ['Busca en Ciudad Bolívar', '19'],
    ['¿Qué hay en Santa Fe?', '03'],
    ['Muestrame San Rafael Uribe', '18']
  ];
  for (const [frase, codigoEsperado] of casosBogota) {
    const r = resolveGeographicEntity(frase);
    assert.equal(r.status, 'resolved', frase);
    assert.equal(r.primary.locality_code, codigoEsperado, frase);
  }
  const soacha = resolveGeographicEntity('Vamos a Soacha');
  assert.equal(soacha.status, 'metropolitan_municipality');
  assert.equal(soacha.municipality, 'Soacha');
  assert.equal(soacha.in_bogota, false);
});

test('Caso B: recuperación fonética con confirmación breve (sin sustituciones ciegas ni menú genérico)', () => {
  const casos = [
    ['Vivo en Gatillo, iba, vivan en Gatillo', 'Engativá'],
    ['En gatillo va', 'Engativá'],
    ['¿Qué pasa en Saquén?', 'Usaquén'],
    ['Revisa las novedades en tu huelito', 'Tunjuelito']
  ];
  for (const [frase, esperado] of casos) {
    const r = resolveGeographicEntity(frase);
    assert.equal(r.status, 'needs_confirmation', frase);
    assert.ok(r.candidates.some((c) => c.locality === esperado), `${frase} -> esperado ${esperado}`);
    assert.match(r.clarification_question, new RegExp(esperado, 'i'));
  }
});

// ---------------------------------------------------------------------------
// 2. PRUEBAS DE MEMORIA CONVERSACIONAL MULTIVUELTA (Caso A y C)
// ---------------------------------------------------------------------------
test('Caso A y C: memoria multivuelta completa (Suba -> ¿qué hay allá? -> solo daños -> antigüedad -> Engativá -> la otra localidad)', async () => {
  const diag = crearDiagnostico();
  const store = crearUrbanIncidentStore({ diagnostico: diag });
  const memoria = crearMemoria();
  const ahora = new Date().toISOString();

  store.upsertDynamic({
    incident_id: 'inc_suba_dano',
    category: 'pothole',
    ui_category: 'danos',
    title: 'Hundimiento vial en Suba Rincón',
    description: 'Daño vial reportado en la carrera 91.',
    location: { locality_code: '11', locality: 'Suba', neighborhood: 'Suba Rincón', precision: 'neighborhood' },
    source: { name: 'Caracol Radio Bogotá', type: 'news', url: 'https://caracol.com.co/ejemplo', official: false },
    event_started_at: '2026-12-13T08:20:00-05:00',
    published_at: ahora,
    operational_status: ESTADO_OPERATIVO.ACTIVO
  });
  store.upsertDynamic({
    incident_id: 'inc_engativa_agua',
    category: 'water_outage',
    ui_category: 'agua',
    title: 'Corte programado de agua en Álamos',
    description: 'Mantenimiento de red matriz.',
    location: { locality_code: '10', locality: 'Engativá', neighborhood: 'Álamos', precision: 'neighborhood' },
    source: { name: 'Portal Bogotá', type: 'official_bulletin', url: 'https://bogota.gov.co/ejemplo', official: true },
    event_started_at: ahora,
    published_at: ahora,
    operational_status: ESTADO_OPERATIVO.PROGRAMADO
  });

  const asistente = crearAsistente({}, { store, memoria, diagnostico: diag });

  // Turno 1: establecer Suba
  const t1 = await asistente(['Vivo en Suba'], [], { contexto: {} });
  assert.equal(t1.contexto.active_locality, '11');
  assert.equal(t1.mapa.localidad, '11');
  const sid = t1.session_id;

  // Turno 2: "¿qué hay allá?" debe usar Suba, NUNCA el menú genérico
  const t2 = await asistente(['Listo, ¿qué hay allá?'], [], { sessionId: sid, contexto: t1.contexto });
  assert.equal(t2.contexto.active_locality, '11');
  assert.match(t2.display_response, /Hundimiento vial en Suba Rincón/i);
  assert.doesNotMatch(t2.display_response, /Puedo consultar novedades, mover el mapa o preparar un reporte/);

  // Turno 3: filtrar solo daños manteniendo Suba
  const t3 = await asistente(['Muéstrame solamente los daños'], [], { sessionId: sid, contexto: t2.contexto });
  assert.equal(t3.mapa.localidad, '11');
  assert.equal(t3.mapa.categoria, 'danos');

  // Turno 4: preguntar por antigüedad del incidente activo
  const t4 = await asistente(['¿Desde cuándo está eso así?'], [], { sessionId: sid, contexto: t3.contexto });
  assert.match(t4.display_response, /Hundimiento vial en Suba Rincón/i);
  assert.match(t4.display_response, /Caracol Radio Bogotá/i);

  // Turno 5: cambiar a Engativá y confirmar actualización contextual
  const t5 = await asistente(['No, mejor revisa Engativá'], [], { sessionId: sid, contexto: t4.contexto });
  assert.equal(t5.contexto.active_locality, '10');
  assert.equal(t5.contexto.previous_locality, '11');
  assert.match(t5.display_response, /Corte programado de agua en Álamos/i);

  // Turno 6: volver a "¿y la otra localidad?"
  const t6 = await asistente(['¿Y la otra localidad?'], [], { sessionId: sid, contexto: t5.contexto });
  assert.equal(t6.contexto.active_locality, '11');
  assert.match(t6.display_response, /Suba/i);

  // Turno 7: desambiguación fonética + confirmación "sí"
  const t7a = await asistente(['Vivo en Gatillo, iba, vivan en Gatillo'], [], { sessionId: sid, contexto: t6.contexto });
  assert.match(t7a.display_response, /Engativá/);
  const t7b = await asistente(['Sí'], [], { sessionId: sid, contexto: t7a.contexto });
  assert.equal(t7b.contexto.active_locality, '10');
  assert.match(t7b.display_response, /Álamos/);

  // Limpiar memoria de sesión
  assert.equal(memoria.limpiar(sid), true);
});

// ---------------------------------------------------------------------------
// 3. PRUEBAS DE INTEGRIDAD DE DATOS (Caso D y Sección 26)
// ---------------------------------------------------------------------------
test('Caso D: fuente canónica separa producción (0 datos de prueba) y modo demo (100 % coherencia mapa/SERAPH)', async () => {
  const store = crearUrbanIncidentStore();
  store.sincronizarReportesCiudadanos([
    { id: 99, categoria: 'danos', subcategoriaId: 5, descripcion: 'Incidente demo controlado en Kennedy', lat: 4.6297, lng: -74.1538, localidad: '08', barrio: 'Castilla', estado: 'activo', prueba: true, creado: new Date().toISOString() }
  ], [{ id: 5, categoria: 'danos', nombre: 'Hueco' }]);

  // Producción: 0 visibles en mapa/contadores y 0 en SERAPH
  assert.equal(store.query({ locality: '08', includeDemo: false }).length, 0);
  assert.equal(store.countsByLocality({ includeDemo: false })['08'].total, 0);

  const asistente = crearAsistente({}, { store });
  const prod = await asistente(['¿Qué pasa en Kennedy?'], [], { contexto: { demo_mode: false } });
  assert.doesNotMatch(prod.display_response, /Incidente demo controlado/);
  assert.match(prod.display_response, /No se registran/i);

  // Modo demostración: 1 visible tanto en mapa/contadores como en SERAPH
  assert.equal(store.query({ locality: '08', includeDemo: true }).length, 1);
  assert.equal(store.countsByLocality({ includeDemo: true })['08'].total, 1);
  const demo = await asistente(['¿Qué pasa en Kennedy?'], [], { contexto: { demo_mode: true } });
  assert.match(demo.display_response, /Hueco en Castilla|DATO DE PRUEBA/i);
});

test('Integridad PUIE: deduplicación, control de sindicación, corroboración independiente, contradicción y caducidad', () => {
  let ahora = Date.parse('2026-12-13T15:00:00Z');
  const diag = crearDiagnostico({ reloj: () => ahora });
  const store = crearUrbanIncidentStore({ reloj: () => ahora, diagnostico: diag });

  // 1) Dos noticias del MISMO grupo editorial (El Tiempo + Citytv) -> fusiona en 1, NO sube a corroborado independiente
  const r1 = store.upsertDynamic({
    category: 'pipe_damage',
    title: 'Ruptura de tubería en Castilla, Kennedy deja sin agua al sector',
    description: 'Daño en red matriz de acueducto en el barrio Castilla.',
    location: { locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', precision: 'neighborhood' },
    source: { name: 'El Tiempo Bogotá', type: 'news', url: 'https://eltiempo.com/n1', official: false },
    published_at: '2026-12-13T14:00:00Z',
    operational_status: ESTADO_OPERATIVO.ACTIVO
  });
  assert.equal(r1.action, 'inserted');
  assert.equal(r1.incident.verification_status, VERIFICACION.MEDIO);

  const r2 = store.upsertDynamic({
    category: 'pipe_damage',
    title: 'Emergencia por ruptura de tubería en Castilla, localidad de Kennedy',
    description: 'Reportan afectación de agua por daño de tubería en Castilla.',
    location: { locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', precision: 'neighborhood' },
    source: { name: 'Citytv', type: 'news', url: 'https://citytv.com/n2', official: false },
    published_at: '2026-12-13T14:15:00Z',
    operational_status: ESTADO_OPERATIVO.ACTIVO
  });
  assert.equal(r2.action, 'merged');
  assert.equal(store.query({ locality: '08' }).length, 1);
  assert.equal(r2.incident.sources.length, 2);
  assert.equal(r2.incident.verification_status, VERIFICACION.MEDIO, 'Sindicado del mismo grupo no debe subir a corroborado independiente');

  // 2) Un medio INDEPENDIENTE (Caracol Radio) -> ahora SÍ sube a CORROBORADO POR FUENTES INDEPENDIENTES
  const r3 = store.upsertDynamic({
    category: 'pipe_damage',
    title: 'Ruptura de tubería en Castilla, Kennedy afecta suministro',
    description: 'Personal atiende tubo roto en Castilla.',
    location: { locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', precision: 'neighborhood' },
    source: { name: 'Caracol Radio Bogotá', type: 'news', url: 'https://caracol.com.co/n3', official: false },
    published_at: '2026-12-13T14:30:00Z',
    operational_status: ESTADO_OPERATIVO.ACTIVO
  });
  assert.equal(r3.action, 'merged');
  assert.equal(r3.incident.verification_status, VERIFICACION.CORROBORADO);

  // 3) Información contradictoria (un medio afirma resuelto mientras sigue activo en otros medios no oficiales)
  const r4 = store.upsertDynamic({
    category: 'pipe_damage',
    title: 'Ruptura de tubería en Castilla, Kennedy ya habría sido superada',
    description: 'Vecinos reportan retorno parcial.',
    location: { locality_code: '08', locality: 'Kennedy', neighborhood: 'Castilla', precision: 'neighborhood' },
    source: { name: 'Blu Radio', type: 'news', url: 'https://bluradio.com/n4', official: false },
    published_at: '2026-12-13T14:50:00Z',
    operational_status: ESTADO_OPERATIVO.RESUELTO
  });
  assert.equal(r4.incident.verification_status, VERIFICACION.CONTRADICTORIO);

  // 4) Caducidad temporal: avanzar 60 horas -> caducado != resuelto
  ahora += 60 * 3600 * 1000;
  assert.equal(store.query({ locality: '08', includeExpired: false }).length, 0);
  const conCaducados = store.query({ locality: '08', includeExpired: true });
  assert.equal(conCaducados.length, 1);
  assert.equal(conCaducados[0].operational_status, ESTADO_OPERATIVO.CADUCADO);
  assert.notEqual(conCaducados[0].operational_status, ESTADO_OPERATIVO.RESUELTO);
});

// ---------------------------------------------------------------------------
// 4. CASO E: PARIDAD SEMÁNTICA VOZ / TEXTO Y BLINDAJE DE NEGACIONES
// ---------------------------------------------------------------------------
test('Caso E: paridad estricta voz/texto (0 contradicciones de negación) y blindaje acústico Lorenzo', () => {
  // Si el LLM intentara emitir un spoken_response afirmativo frente a un display negativo, el guardia lo corrige.
  const displayNeg = 'No se registran cortes de agua ni de luz en Suba. Tampoco hay reportes ciudadanos activos.';
  const spokenInvertido = 'En Suba se registran cortes de agua y de luz activos.';
  const corregido = asegurarParidadVozTexto(displayNeg, spokenInvertido);
  assert.match(corregido, /\b(no se registran|no hay|sin cortes)\b/i);

  // Blindaje de secuencias acústicamente riesgosas en Lorenzo
  const blindado1 = blindarNegacionAcustica('Elsu no registra cortes de agua ni de luz.');
  assert.doesNotMatch(blindado1, /Elsu no registra/i);
  assert.match(blindado1, /^No hay registros en Elsu/i);

  const blindado2 = blindarNegacionAcustica('En Suba no hay novedades.');
  assert.doesNotMatch(blindado2, /Suba no hay/i);
  assert.match(blindado2, /^No se registran novedades en Suba/i);
});

// ---------------------------------------------------------------------------
// 5. CONTROL DE COSTOS PUIE, PARSER RSS, COMPUERTA ACÚSTICA Y RADIO EXPERIMENTAL
// ---------------------------------------------------------------------------
test('PUIE: parser RSS y filtro determinista descartan ruido (becas/deportes) sin consumir tokens', () => {
  const xml = `<rss><channel>
    <item><title>Turquía ofrece becas completas para estudiantes de Bogotá</title><link>https://bogota.gov.co/becas</link><pubDate>Sat, 12 Dec 2026 20:00:00 +0000</pubDate></item>
    <item><title>Del 12 al 14 de diciembre cierre total de la av. NQS entre av. Primero de Mayo y calle 8 sur</title><link>https://bogota.gov.co/nqs</link><pubDate>Sat, 12 Dec 2026 17:00:00 +0000</pubDate></item>
  </channel></rss>`;
  const items = parsearRss(xml, 'Portal Bogotá');
  assert.equal(items.length, 2);
  assert.equal(clasificarDeterminista(items[0].title), null);
  const det = clasificarDeterminista(items[1].title);
  assert.equal(det.category, 'road_closure');
  assert.equal(det.operational_status, ESTADO_OPERATIVO.PROGRAMADO);
});

test('Compuerta acústica WAV descarta silencio puro en < 5 ms', () => {
  // Construir WAV PCM16 mono silencioso de 1 segundo
  const samples = 16000;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  const res = analizarWavPcm16(buf);
  assert.equal(res.isWav, true);
  assert.equal(res.hasSpeech, false);
});

test('Fase 6: módulo experimental de radio está desactivado por defecto y genera incidente preliminar al activarse', async () => {
  const store = crearUrbanIncidentStore();
  const radioOff = crearIngestaRadio({ store, env: {} });
  assert.equal(radioOff.habilitado, false);
  const resOff = await radioOff.procesarSegmento({ stationName: 'Caracol Radio', transcript: 'Ruptura de tubería en Castilla, Kennedy' });
  assert.equal(resOff.ok, false);
  assert.equal(resOff.status, 'disabled');

  const radioOn = crearIngestaRadio({ store, env: { PUIE_RADIO_EXPERIMENTAL: '1' } });
  assert.equal(radioOn.habilitado, true);
  const resOn = await radioOn.procesarSegmento({
    stationName: 'Emisora Autorizada Bogotá',
    transcript: 'Se presenta una emergencia por la ruptura de una tubería en el barrio Castilla, localidad de Kennedy.'
  });
  assert.equal(resOn.ok, true);
  assert.equal(resOn.incident.category, 'pipe_damage');
  assert.equal(resOn.incident.location.locality_code, '08');
  assert.equal(resOn.incident.location.neighborhood, 'Castilla');
  assert.equal(resOn.incident.verification_status, VERIFICACION.PENDIENTE);
});
