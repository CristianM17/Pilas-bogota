const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = readFileSync(require.resolve('../public/js/microfono.js'), 'utf8');

const esperar = () => new Promise((resolve) => setImmediate(resolve));
function navegador({ permiso, salud, frecuencia = 48000 }) {
  const eventos = [];
  const pista = { stop() { eventos.push('cerrado'); } };
  const stream = { getTracks: () => [pista], getAudioTracks: () => [pista] };
  let procesador;
  let enviado;
  class AudioContext {
    constructor() { this.sampleRate = frecuencia; }
    async resume() { eventos.push('audio'); this.state = 'running'; }
    async close() {}
    createScriptProcessor() {
      procesador = { connect() {}, disconnect() {} };
      return procesador;
    }
    createMediaStreamSource() { return { connect: (p) => p, disconnect() {} }; }
  }
  const window = { AudioContext, isSecureContext: true, addEventListener() {} };
  const navigator = {
    userAgent: 'iPhone CriOS',
    mediaDevices: {
      async getUserMedia() {
        eventos.push('permiso');
        if (permiso) await permiso();
        return stream;
      }
    }
  };
  async function fetch(url, opciones) {
    if (url === 'api/salud') {
      eventos.push('salud');
      if (salud) await salud;
      return { json: async () => ({ stt: { geminiDisponible: true } }) };
    }
    enviado = Buffer.from(JSON.parse(opciones.body).audioBase64, 'base64');
    return { ok: true, json: async () => ({ ok: true, text: 'Kennedy' }) };
  }
  vm.runInNewContext(script, { window, navigator, fetch, AbortSignal, clearTimeout, setTimeout, btoa });
  const mic = window.crearMicrofono({ cambio() {}, dictado(t) { eventos.push(t); } });
  function audio(voz) {
    const canal = Float32Array.from({ length: 4096 }, (_, i) => voz ? Math.sin(i * 2 * Math.PI * 320 / frecuencia) * 0.3 : 0);
    procesador.onaudioprocess({ inputBuffer: { getChannelData: () => canal }, outputBuffer: { getChannelData: () => new Float32Array(4096) } });
  }
  return { mic, eventos, audio, wav: () => enviado };
}

test('el toque inicia el audio y pide permiso antes de esperar al servidor, incluso con red lenta', async () => {
  let fin;
  const { mic, eventos } = navegador({ salud: new Promise((resolver) => { fin = resolver; }) });
  mic.alternar();
  assert.deepEqual(eventos, ['audio', 'permiso', 'salud']);
  await esperar();
  mic.apagar();
  fin();
  await esperar();
  assert.equal(mic.estado, 'apagado');
  assert.ok(eventos.includes('cerrado'));
});

test('si se deniega el permiso en iPhone, informa del ajuste y permite reintentar sin recargar', async () => {
  let negar = true;
  const { mic } = navegador({ permiso() { if (negar) throw new DOMException('Permiso', 'NotAllowedError'); } });
  mic.alternar();
  await esperar();
  assert.equal(mic.estado, 'bloqueado');
  assert.match(mic.aviso, /iPhone.*Chrome/);
  negar = false;
  mic.alternar();
  await esperar();
  assert.equal(mic.activo, true);
  mic.apagar();
});

for (const frecuencia of [44100, 48000]) {
  test('respaldo sin AudioWorklet a ' + frecuencia + ' Hz conserva la voz y envía PCM a 16 kHz', async () => {
    const { mic, eventos, audio, wav } = navegador({ frecuencia });
    mic.alternar();
    await esperar();
    for (let i = 0; i < 20; i++) audio(i < 6);
    await esperar();
    assert.equal(wav().readUInt32LE(24), 16000);
    assert.equal((wav().length - 44) % (1280 * 2), 0);
    assert.ok(eventos.includes('Kennedy'));
    mic.apagar();
  });
}
