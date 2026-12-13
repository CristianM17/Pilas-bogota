const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = readFileSync(require.resolve('../public/js/locucion.js'), 'utf8');

function simular({ decodificar, suspendido = false, sinServicio = false } = {}) {
  const eventos = [];
  let intentos = 0;
  let fuente, repetir;
  class Audio {
    play() {
      eventos.push(this.src.startsWith('blob:') ? 'blob' : 'directo');
      if (suspendido && !intentos++) return Promise.reject(new DOMException('Toca', 'NotAllowedError'));
      this.onplaying?.();
      return Promise.resolve();
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  const window = {
    Audio, conversacionPilas: { frases: {} },
    ecoPilas: { crearFiltroEco: () => ({ iniciar(t) { eventos.push(t); }, terminar() { eventos.push('fin'); } }) }
  };
  if (sinServicio) {
    window.SpeechSynthesisUtterance = class { constructor(texto) { this.text = texto; } };
    window.speechSynthesis = {
      getVoices: () => [], cancel() {},
      speak(frase) {
        if (!intentos++) return frase.onerror();
        eventos.push('dispositivo');
        frase.onstart();
        frase.onend();
      }
    };
  }
  const ctx = {
    state: suspendido ? 'suspended' : 'running',
    destination: {},
    decodeAudioData: decodificar || (async () => ({ duration: 3 })),
    createBufferSource() {
      fuente = {
        connect(destino) { assert.equal(destino, ctx.destination); },
        start() { eventos.push('sonando'); },
        stop() { eventos.push('detenido'); },
        disconnect() {}
      };
      return fuente;
    }
  };
  const fetch = async (ruta, opciones) => {
    eventos.push(ruta);
    assert.ok(opciones.signal);
    if (sinServicio) return new Response(null, { status: 503 });
    return new Response(new Blob(['MP3'], { type: 'audio/mpeg' }));
  };
  vm.runInNewContext(script, {
    window, Audio, SpeechSynthesisUtterance: window.SpeechSynthesisUtterance, navigator: { maxTouchPoints: 5, userAgent: 'iPhone CriOS' },
    URL, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, fetch,
    document: { dispatchEvent() {} }, Event
  });
  const voz = window.crearLocucion({
    cambio() {}, obtenerContexto: () => ctx,
    repetible(fn) { repetir = fn; }, bloqueado(fn) { repetir = fn; }
  });
  return { voz, eventos, terminar: () => fuente.onended(), repetir: () => repetir() };
}

test('la salida móvil usa la sesión del micrófono y repite el audio sin consumir otro permiso', async () => {
  const { voz, eventos, terminar, repetir } = simular();
  try {
    await voz.hablar('Kennedy', 'turno');
    assert.deepEqual(eventos, ['api/voz/turno', 'sonando', 'Kennedy']);
    terminar();
    repetir();
    assert.deepEqual(eventos.slice(-2), ['blob', 'Kennedy']);
    assert.equal(eventos.filter(e => e.startsWith('api/voz')).length, 1);
  } finally { voz.detener(); }
});

test('si iOS impide el inicio automático, un toque usa los bytes ya descargados', async () => {
  const { voz, eventos, repetir } = simular({ suspendido: true });
  try {
    await voz.hablar('Suba', 'unico');
    assert.equal(voz.activa, false);
    repetir();
    assert.deepEqual(eventos, ['api/voz/unico', 'blob', 'blob', 'Suba']);
  } finally { voz.detener(); }
});

test('interrumpir mientras se decodifica la voz evita una respuesta tardía', async () => {
  let fin, inicio;
  const decodificando = new Promise(resolve => { inicio = resolve; });
  const { voz, eventos } = simular({ decodificar: () => new Promise(resolve => { fin = resolve; inicio(); }) });
  const hablando = voz.hablar('Suba', 'anterior');
  await decodificando;
  voz.detener();
  fin({ duration: 2 });
  await hablando;
  assert.deepEqual(eventos, ['api/voz/anterior']);
  assert.equal(voz.activa, false);
});

test('si el servicio falla y el navegador exige tocar, lee el texto sin volver a pedir audio', async () => {
  const { voz, eventos, repetir } = simular({ sinServicio: true });
  await voz.hablar('Suba', 'temporal');
  repetir();
  assert.deepEqual(eventos, ['api/voz/temporal', 'dispositivo', 'Suba', 'fin']);
});
