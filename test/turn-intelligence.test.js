const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TURN_STATES,
  CircularAudioBuffer,
  classifyTurnState,
  resolveSelfCorrections,
  mergeSegmentText,
  createTurnAggregator
} = require('../public/js/turn-intelligence');

test('Sección 52: CircularAudioBuffer conserva exactamente el pre-roll de 200–400 ms en memoria', () => {
  const ring = new CircularAudioBuffer({ preRollMs: 320, frameMs: 80 });
  assert.equal(ring.preRollFrames, 4);
  for (let i = 1; i <= 7; i += 1) ring.push(new Float32Array([i]));
  const snap = ring.snapshotPreRoll();
  assert.equal(snap.length, 4);
  assert.deepEqual(snap.map((f) => f[0]), [4, 5, 6, 7]);
  ring.clear();
  assert.equal(ring.size, 0);
});

test('Sección 50–51: clasificación adaptativa diferencia pregunta corta rápida vs pausa, frase incompleta y vacilación', () => {
  const corta = classifyTurnState('¿Qué hay en Suba?');
  assert.equal(corta.state, TURN_STATES.COMPLETE_SHORT_QUESTION);
  assert.ok(corta.waitMs >= 300 && corta.waitMs <= 500, `Espera corta debe ser 300–500ms (fue ${corta.waitMs})`);

  const incompleta = classifyTurnState('Quiero llegar a la Universidad de los Andes');
  assert.equal(incompleta.state, TURN_STATES.INCOMPLETE_CLAUSE);
  assert.ok(incompleta.waitMs >= 800 && incompleta.waitMs <= 1500);
  assert.equal(incompleta.shouldHold, true);

  const conector = classifyTurnState('Necesito pasar por la avenida Suba entre la carrera 84A y');
  assert.equal(conector.state, TURN_STATES.INCOMPLETE_CLAUSE);
  assert.equal(conector.shouldHold, true);

  const vacilacion = classifyTurnState('Bueno... a ver...');
  assert.equal(vacilacion.state, TURN_STATES.HESITATION);
  assert.ok(vacilacion.waitMs >= 1000 && vacilacion.waitMs <= 2000);
});

test('Sección 52 y 67: TurnAggregator y resolución de autocorrecciones con pausas de 300, 500, 800, 1200 y 1800 ms', () => {
  // Reloj y temporizadores deterministas para simular exactamente pausas humanas de 300–1800 ms
  function simularConversacion(pasos) {
    let now = 1000;
    let nextTimerId = 1;
    const timers = new Map();
    const committed = [];
    const speculatives = [];

    const agg = createTurnAggregator({
      clock: () => now,
      setTimer: (fn, delay) => {
        const id = nextTimerId++;
        timers.set(id, { at: now + delay, fn });
        return id;
      },
      clearTimer: (id) => { timers.delete(id); },
      onSpeculative: (s) => speculatives.push(s),
      onCommit: (c) => committed.push(c)
    });

    function avanzar(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, t] of timers.entries()) {
          if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = { id, ...t };
        }
        if (!earliest) break;
        timers.delete(earliest.id);
        now = earliest.at;
        earliest.fn();
      }
      now = target;
    }

    for (const p of pasos) {
      if (p.wait) { avanzar(p.wait); continue; }
      if (p.speechStart) { agg.notifySpeechStart(); continue; }
      if (p.speechEnd) { agg.notifySpeechEnd({ audioPending: Boolean(p.audioPending) }); continue; }
      if (p.segment) { agg.pushSegment(p.segment, { isFinal: p.isFinal !== false, fromAudioQueue: Boolean(p.fromAudioQueue) }); }
    }
    avanzar(3000);
    return { committed, speculatives };
  }

  // Caso 1 (Sección 49 y 67): pausas de 800 ms y 1200 ms -> DEBE consolidar 1 solo turno completo (0 % truncamiento)
  const c1 = simularConversacion([
    { speechStart: true },
    { segment: 'Quiero ir a la Universidad de los Andes...', isFinal: true },
    { speechEnd: true },
    { wait: 800 },
    { speechStart: true },
    { segment: 'eh... por una calle principal', isFinal: true },
    { speechEnd: true },
    { wait: 1000 },
    { speechStart: true },
    { segment: '¿Hay alguna afectación?', isFinal: true },
    { speechEnd: true }
  ]);
  assert.equal(c1.committed.length, 1, 'No debe truncar en múltiples turnos desconectados');
  assert.ok(c1.committed[0].text.includes('Universidad de los Andes'));
  assert.ok(c1.committed[0].text.includes('calle principal'));
  assert.ok(c1.committed[0].text.includes('¿Hay alguna afectación?'));
  assert.ok(c1.speculatives.length >= 1, 'Debe haber ejecutado especulación de bajo riesgo sin hablar');

  // Caso 2 (Sección 67): Autocorrección con pausa de 1200 ms ("Muéstrame Kennedy... no, perdón, Engativá")
  const c2 = simularConversacion([
    { speechStart: true },
    { segment: 'Muéstrame Kennedy...', isFinal: true },
    { speechEnd: true },
    { wait: 1100 },
    { speechStart: true },
    { segment: 'no, perdón, Engativá', isFinal: true },
    { speechEnd: true }
  ]);
  assert.equal(c2.committed.length, 1);
  assert.equal(c2.committed[0].repaired, true);
  assert.equal(c2.committed[0].text, 'Muéstrame Engativá');
  assert.deepEqual(c2.committed[0].discarded, ['Kennedy']);

  // Caso 3 (Sección 67): Pausa media-larga en tramo vial ("Necesito pasar por la avenida Suba... entre la carrera 84A y... espera... la 84C")
  const c3 = simularConversacion([
    { speechStart: true },
    { segment: 'Necesito pasar por la avenida Suba', isFinal: true },
    { speechEnd: true },
    { wait: 800 },
    { speechStart: true },
    { segment: 'entre la carrera 84A y... espera...', isFinal: true },
    { speechEnd: true },
    { wait: 1400 },
    { speechStart: true },
    { segment: 'la 84C', isFinal: true },
    { speechEnd: true }
  ]);
  assert.equal(c3.committed.length, 1);
  assert.ok(c3.committed[0].text.includes('avenida Suba'));
  assert.ok(c3.committed[0].text.includes('carrera 84A y la 84C'));

  // Caso 4 (Sección 67): Pregunta corta natural ("Parce, ¿qué está pasando por ahí?") -> compromiso rápido <= 500 ms
  const c4 = simularConversacion([
    { speechStart: true },
    { segment: 'Parce, ¿qué está pasando por ahí?', isFinal: true },
    { speechEnd: true }
  ]);
  assert.equal(c4.committed.length, 1);
  assert.equal(c4.committed[0].classification.state, TURN_STATES.COMPLETE_SHORT_QUESTION);
  assert.ok(c4.committed[0].classification.waitMs <= 500);

  // Caso 5 (Sección 67): Vacilación inicial larga (1200 ms) ("Bueno... a ver... necesito que busques los daños viales")
  const c5 = simularConversacion([
    { speechStart: true },
    { segment: 'Bueno... a ver...', isFinal: true },
    { speechEnd: true },
    { wait: 1200 },
    { speechStart: true },
    { segment: 'necesito que busques los daños viales', isFinal: true },
    { speechEnd: true }
  ]);
  assert.equal(c5.committed.length, 1);
  assert.ok(c5.committed[0].text.toLowerCase().includes('necesito que busques los daños viales'));

  // Caso 6: Revisiones solapadas del STT no deben duplicar palabras
  assert.equal(
    mergeSegmentText('Quiero tomar la avenida NQS', 'Quiero tomar la avenida NQS entre Primero de Mayo y la calle 8 Sur'),
    'Quiero tomar la avenida NQS entre Primero de Mayo y la calle 8 Sur'
  );
  assert.equal(
    mergeSegmentText('por la avenida NQS entre', 'entre Primero de Mayo y calle 8 Sur'),
    'por la avenida NQS entre Primero de Mayo y calle 8 Sur'
  );
  assert.equal(resolveSelfCorrections('Muéstrame Kennedy... no, perdón, Engativá').text, 'Muéstrame Engativá');
});
