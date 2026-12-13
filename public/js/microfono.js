// Pipeline de micrófono híbrido para Pilas Bogotá / SERAPH:
// 1) Modo servidor (preferido): captura PCM 16 kHz vía AudioWorklet + VAD energético en el cliente
//    con pre-roll de 480 ms, supresión de eco/barge-in y transcripción en /api/stt (Gemini Audio / Whisper).
// 2) Respaldo navegador: Web Speech API (es-CO) y Vosk local si el servidor STT no está disponible.
// Nunca envía transcripciones parciales como solicitudes completas.

window.crearMicrofono = function crearMicrofono({
  dictado,
  cambio,
  alTranscribir = () => {},
  estaHablando = () => false,
  alInterrumpir = () => {},
  alInicioHabla = () => {},
  alFinHabla = () => {},
  alDescartarAudio = () => {},
  obtenerContextoStt = () => ''
}) {
  const Nativo = window.SpeechRecognition || window.webkitSpeechRecognition;
  const clave = 'pilas-mic-activo';
  let habilitado = false;
  try { habilitado = localStorage.getItem(clave) === '1'; } catch {}
  let modo = 'auto'; // 'servidor' | 'nativo' | 'vosk'
  let servidorSttOk = null;
  let ciclo = 0;
  let sesion;
  let timer;
  let fallos = 0;
  let cargandoVosk;
  let modeloVosk;
  let contexto;
  let flujo;
  let nodo;
  let reconocedor;
  let fuente;
  let pausado = false;
  let estado = 'apagado';
  let aviso = '';

  function indicar(valor, mensaje = '') {
    estado = valor;
    aviso = mensaje;
    cambio(estado, aviso);
  }

  function liberar() {
    ciclo++;
    clearTimeout(timer);
    const anterior = sesion;
    sesion = null;
    try { anterior?.abort(); } catch {}
    flujo?.getTracks().forEach((t) => t.stop());
    flujo = null;
    if (nodo?.port) nodo.port.onmessage = null;
    if (nodo?.onaudioprocess) nodo.onaudioprocess = null;
    nodo?.disconnect();
    fuente?.disconnect();
    nodo = fuente = null;
    reconocedor?.remove();
    reconocedor = null;
    if (contexto) contexto.onstatechange = null;
    contexto?.close().catch(() => {});
    contexto = null;
  }

  function problema(mensaje) {
    liberar();
    indicar('bloqueado', mensaje);
  }

  function reiniciar(demora, mensaje = '') {
    liberar();
    if (!habilitado || pausado) return;
    if (mensaje) indicar('iniciando', mensaje);
    timer = setTimeout(iniciar, demora);
  }

  function codificarWavPcm16(bloques, sampleRate) {
    let totalMuestras = 0;
    for (const b of bloques) totalMuestras += b.length;
    const dataLen = totalMuestras * 2;
    const buffer = new ArrayBuffer(44 + dataLen);
    const view = new DataView(buffer);
    const escribir = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    escribir(0, 'RIFF');
    view.setUint32(4, 36 + dataLen, true);
    escribir(8, 'WAVE');
    escribir(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    escribir(36, 'data');
    view.setUint32(40, dataLen, true);
    let offset = 44;
    for (const b of bloques) {
      for (let i = 0; i < b.length; i++) {
        const s = Math.max(-1, Math.min(1, b[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        offset += 2;
      }
    }
    return new Uint8Array(buffer);
  }

  function aBase64(bytes) {
    let bin = '';
    const paso = 0x8000;
    for (let i = 0; i < bytes.length; i += paso) {
      bin += String.fromCharCode(...bytes.subarray(i, i + paso));
    }
    return btoa(bin);
  }

  async function comprobarServidorStt() {
    if (servidorSttOk !== null) return servidorSttOk;
    try {
      const res = await fetch('api/salud', { signal: AbortSignal.timeout(4000) });
      const j = await res.json();
      servidorSttOk = Boolean(j?.stt?.geminiDisponible || j?.stt?.whisperLocalDisponible);
    } catch {
      servidorSttOk = false;
    }
    return servidorSttOk;
  }

  // WebKit puede exigir la frecuencia del dispositivo. El VAD siempre recibe
  // 80 ms a 16 kHz, independientemente de que el iPhone entregue 44,1 o 48 kHz.
  function a16k(bloque) {
    if (bloque.length === 1280) return bloque;
    const salida = new Float32Array(1280);
    let inicio = 0;
    for (let i = 0; i < salida.length; i++) {
      const fin = Math.round((i + 1) * bloque.length / salida.length);
      let suma = 0;
      for (let j = inicio; j < fin; j++) suma += bloque[j];
      salida[i] = fin > inicio ? suma / (fin - inicio) : bloque[inicio];
      inicio = fin;
    }
    return salida;
  }

  async function conectarCaptura(id, ctx, stream, recibir) {
    let procesador;
    if (ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        await ctx.audioWorklet.addModule('js/captura.js', { credentials: 'same-origin' });
        if (id !== ciclo) return;
        procesador = new AudioWorkletNode(ctx, 'captura-pilas');
        procesador.port.onmessage = ({ data }) => {
          if (id === ciclo) recibir(a16k(data));
        };
      } catch { /* Algunas versiones móviles no permiten cargar el módulo de audio. */ }
    }
    if (!procesador) {
      const bloque = new Float32Array(Math.round(ctx.sampleRate * 0.08));
      let n = 0;
      procesador = ctx.createScriptProcessor(4096, 1, 1);
      procesador.onaudioprocess = (evento) => {
        evento.outputBuffer.getChannelData(0).fill(0);
        if (id !== ciclo) return;
        for (const muestra of evento.inputBuffer.getChannelData(0)) {
          bloque[n++] = muestra;
          if (n === bloque.length) { recibir(a16k(bloque.slice())); n = 0; }
        }
      };
    }
    nodo = procesador;
    fuente = ctx.createMediaStreamSource(stream);
    fuente.connect(nodo).connect(ctx.destination);
    const actualizar = () => {
      if (id !== ciclo) return;
      if (ctx.state === 'running') indicar('activo', modo === 'servidor' ? 'Dictado en español colombiano.' : 'Dictado local en español.');
      else indicar('suspendido', 'Toca Reanudar mic para habilitar el audio.');
    };
    ctx.onstatechange = actualizar;
    actualizar();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }

  function iniciarServidorVad(id, ctx, stream) {
    // VAD adaptativo con buffer circular en memoria (320 ms pre-roll, configurable 200–400 ms)
    // y cola secuencial sin perder voz mientras se transcribe un segmento anterior (Sección 49 y 52).
    const RingCls = window.SeraphTurnIntelligence?.CircularAudioBuffer;
    const preRollBuf = RingCls
      ? new RingCls({ preRollMs: 320, frameMs: 80 })
      : { _a: [], push(f) { this._a.push(f); if (this._a.length > 4) this._a.shift(); }, snapshotPreRoll() { return this._a.slice(); }, clear() { this._a.length = 0; } };
    const SILENCIO_PAUSA_BLOQUES = 8; // ~640 ms de silencio para enviar cláusula al TurnAggregator sin truncar
    const MAX_BLOQUES = 220;          // ~17.6 s máximo por segmento
    let segmento = null;
    let cuadrosVoz = 0;
    let cuadrosSilencio = 0;
    let pisoRuido = 0.012;
    let colaAudio = [];
    let procesandoCola = false;

    async function procesarColaAudio() {
      if (procesandoCola) return;
      procesandoCola = true;
      alTranscribir(true);
      try {
        while (colaAudio.length && id === ciclo) {
          const bloques = colaAudio.shift();
          if (!bloques || bloques.length < 4) {
            alDescartarAudio();
            continue;
          }
          try {
            const wav = codificarWavPcm16(bloques, 16000);
            const res = await fetch('api/stt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                audioBase64: aBase64(wav),
                mimeType: 'audio/wav',
                promptExtra: obtenerContextoStt()
              }),
              signal: AbortSignal.timeout(15000)
            });
            if (id !== ciclo) return;
            if (!res.ok) throw new Error('STT servidor no disponible');
            const data = await res.json();
            if (data.ok && data.text && !data.silence) {
              dictado(data.text, true, { fromAudioQueue: true });
            } else {
              alDescartarAudio();
            }
          } catch {
            alDescartarAudio();
            if (++fallos >= 3 && id === ciclo) {
              servidorSttOk = false;
              modo = Nativo ? 'nativo' : 'vosk';
              reiniciar(200, 'Cambiando a reconocimiento del navegador…');
              return;
            }
          }
        }
      } finally {
        procesandoCola = false;
        if (id === ciclo) alTranscribir(false);
      }
    }

    return conectarCaptura(id, ctx, stream, (data) => {
      if (id !== ciclo) return;
      const copia = new Float32Array(data);
      let suma = 0;
      let cruces = 0;
      for (let i = 0; i < copia.length; i++) {
        suma += copia[i] * copia[i];
        if (i > 0 && ((copia[i - 1] >= 0) !== (copia[i] >= 0))) cruces++;
      }
      const rms = Math.sqrt(suma / copia.length);
      const zcr = cruces / copia.length;
      const hablandoSeraph = estaHablando();

      if (!segmento && !hablandoSeraph) {
        pisoRuido = Math.max(0.006, Math.min(0.045, pisoRuido * 0.96 + rms * 0.04));
      }

      const umbral = hablandoSeraph ? Math.max(0.06, pisoRuido * 4.2) : Math.max(0.02, pisoRuido * 2.4);
      const esVoz = rms >= umbral && zcr >= 0.01 && zcr <= 0.38;

      if (!segmento) {
        preRollBuf.push(copia);
        // Jamás descartar voz del usuario porque haya una transcripción previa en vuelo
        if (esVoz) {
          cuadrosVoz++;
          if (cuadrosVoz >= (hablandoSeraph ? 3 : 2)) {
            if (hablandoSeraph) alInterrumpir();
            alInicioHabla();
            segmento = preRollBuf.snapshotPreRoll();
            cuadrosSilencio = 0;
          }
        } else {
          cuadrosVoz = 0;
        }
      } else {
        segmento.push(copia);
        if (esVoz) cuadrosSilencio = 0;
        else cuadrosSilencio++;

        if (cuadrosSilencio >= SILENCIO_PAUSA_BLOQUES || segmento.length >= MAX_BLOQUES) {
          const listo = segmento;
          segmento = null;
          cuadrosVoz = 0;
          cuadrosSilencio = 0;
          if (colaAudio.length < 4) {
            alFinHabla({ audioPending: true });
            colaAudio.push(listo);
            procesarColaAudio();
          } else {
            alFinHabla({ audioPending: false });
          }
        }
      }
    });
  }

  function iniciarNativo(id) {
    let r;
    try { r = new Nativo(); } catch { modo = 'vosk'; return reiniciar(0); }
    sesion = r;
    r.lang = 'es-CO';
    r.interimResults = true;
    r.continuous = true;
    const inicio = Date.now();
    r.onstart = () => { if (id === ciclo) indicar('activo', 'Dictado del navegador (es-CO).'); };
    r.onresult = (evento) => {
      if (id !== ciclo) return;
      fallos = 0;
      for (let i = evento.resultIndex || 0; i < evento.results.length; i++) {
        const parte = evento.results[i];
        if (parte[0]?.transcript) dictado(parte[0].transcript, parte.isFinal !== false);
      }
    };
    r.onerror = (e) => {
      if (id !== ciclo) return;
      if (e.error === 'not-allowed') return problema(permisoDenegado());
      if (e.error === 'audio-capture') return problema('No se detectó un micrófono.');
      if (e.error === 'no-speech') return reiniciar(250);
      if (['network', 'service-not-allowed', 'language-not-supported'].includes(e.error) || ++fallos >= 3) {
        modo = 'vosk';
        return reiniciar(150, 'Preparando dictado local sin conexión…');
      }
      reiniciar(500 * fallos, 'Reconectando micrófono…');
    };
    r.onend = () => {
      if (id !== ciclo) return;
      if (Date.now() - inicio < 1000 && ++fallos >= 3) { modo = 'vosk'; return reiniciar(150); }
      reiniciar(180);
    };
    try { r.start(); } catch { modo = 'vosk'; reiniciar(0); }
  }

  async function cargarModeloVosk() {
    if (!window.Vosk) await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'js/vosk.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    const url = new URL('modelos/es-0.42.tar.gz', document.baseURI).href;
    if (!(await fetch(url, { method: 'HEAD' })).ok) throw new Error('Falta modelo local');
    return window.Vosk.createModel(url, -1);
  }

  async function iniciarVosk(id, ctx, stream) {
    indicar('iniciando', 'Preparando dictado local de respaldo…');
    cargandoVosk ||= cargarModeloVosk().catch((e) => { cargandoVosk = null; throw e; });
    const motor = await cargandoVosk;
    if (id !== ciclo) return;
    modeloVosk = motor;
    reconocedor = new motor.KaldiRecognizer(16000);
    reconocedor.on('result', ({ result }) => { if (id === ciclo && result.text) dictado(result.text, true); });
    reconocedor.on('partialresult', ({ result }) => { if (id === ciclo && result.partial) dictado(result.partial, false); });
    await conectarCaptura(id, ctx, stream, (datos) => reconocedor.acceptWaveformFloat(datos, 16000));
  }

  function permisoDenegado() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent)
      ? 'En Ajustes del iPhone, activa el micrófono para Chrome. Permite también el acceso en este sitio y toca Reintentar mic.'
      : 'Permite el micrófono en los ajustes del sitio y toca Reintentar mic.';
  }

  async function iniciar() {
    if (!habilitado || pausado) return;
    const id = ++ciclo;
    if (estado !== 'activo') indicar('iniciando', 'Permite el micrófono para hablar con SERAPH.');
    if (!window.isSecureContext) return problema('Abre el enlace HTTPS de Pilas para usar el micrófono.');
    if (modo === 'nativo' && Nativo) return iniciarNativo(id);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !navigator.mediaDevices?.getUserMedia) {
      if (Nativo) { modo = 'nativo'; return iniciarNativo(id); }
      return problema('Este navegador no ofrece acceso al micrófono. Abre el enlace HTTPS en Chrome o Safari.');
    }
    try {
      // Activar el audio y pedir permiso en el propio toque, antes de esperar a la red.
      const ctx = contexto = new AudioCtx();
      ctx.resume().catch(() => {});
      const permiso = navigator.mediaDevices.getUserMedia({
        video: false, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      });
      const salud = modo === 'auto' ? comprobarServidorStt() : null;
      const stream = await permiso;
      if (id !== ciclo) { stream.getTracks().forEach((t) => t.stop()); return; }
      flujo = stream;
      flujo.getAudioTracks()[0].onended = () => { if (ciclo === id) reiniciar(1200, 'Reconectando micrófono…'); };
      indicar('iniciando', 'Preparando el dictado…');
      if (salud) {
        const ok = await salud;
        if (id !== ciclo) return;
        modo = ok ? 'servidor' : Nativo ? 'nativo' : 'vosk';
      }
      if (modo === 'nativo') { liberar(); return iniciarNativo(ciclo); }
      if (modo === 'servidor') await iniciarServidorVad(id, ctx, stream);
      else await iniciarVosk(id, ctx, stream);
    } catch (error) {
      if (id !== ciclo) return;
      if (['NotAllowedError', 'SecurityError'].includes(error.name)) return problema(permisoDenegado());
      if (error.name === 'NotFoundError') return problema('No se encontró un micrófono. Comprueba el dispositivo.');
      if (error.name === 'NotReadableError') return problema('Cierra otras aplicaciones que estén usando el micrófono y vuelve a intentar.');
      if (modo !== 'vosk' && Nativo) { modo = 'nativo'; return reiniciar(0, 'Activando dictado del navegador…'); }
      problema('No se pudo iniciar el audio. Vuelve a tocar Reintentar mic o abre el enlace en Safari.');
    }
  }

  function activar(valor) {
    habilitado = valor;
    try { localStorage.setItem(clave, valor ? '1' : '0'); } catch {}
    liberar();
    if (valor) { modo = 'auto'; servidorSttOk = null; fallos = 0; iniciar(); }
    else {
      if (modeloVosk) modeloVosk.terminate();
      else cargandoVosk?.then((m) => m.terminate()).catch(() => {});
      modeloVosk = cargandoVosk = null;
      indicar('apagado');
    }
  }

  window.addEventListener('pointerdown', (event) => {
    if (event.target.closest?.('#mic-flotante, #c-voz')) return;
    if (contexto && ['suspended', 'interrupted'].includes(contexto.state)) contexto.resume().catch(() => {});
  });
  window.addEventListener('pagehide', () => { pausado = true; liberar(); });
  window.addEventListener('pageshow', () => { if (pausado) { pausado = false; iniciar(); } });
  window.addEventListener('storage', (e) => { if (e.key === clave && e.newValue === '0') activar(false); });

  return {
    iniciar: () => habilitado ? iniciar() : indicar('apagado'),
    alternar: () => {
      if (estado === 'suspendido' && contexto) {
        // El toque que reanuda el audio no debe apagar el micrófono.
        const ctx = contexto;
        ctx.resume().catch(() => { if (ctx === contexto) problema('Vuelve a activar el micrófono.'); });
      } else activar(!habilitado || estado === 'bloqueado');
    },
    apagar: () => activar(false),
    // La salida de voz puede reutilizar la sesión de audio autorizada en el toque.
    get contextoAudio() { return contexto; },
    get activo() { return estado === 'activo'; },
    get estado() { return estado; },
    get aviso() { return aviso; },
    get modo() { return modo; }
  };
};
