// El audio se puede interrumpir sin abortar el turno que ejecuta las herramientas.
window.crearLocucion = function crearLocucion({ cambio, bloqueado, obtenerContexto = () => null, preparando = () => {}, repetible = () => {} }) {
  const sintetizador = window.speechSynthesis;
  const movil = navigator.maxTouchPoints > 0 || /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent);
  // Conservar en esta pestaña solo los clips públicos, nunca las consultas.
  const clips = new Map();
  for (const clave of Object.keys(window.conversacionPilas.frases)) {
    const url = 'voz/' + clave + '.mp3';
    clips.set(clave, url);
    fetch(url).then(async (r) => {
      if (r.ok && r.headers.get('content-type')?.includes('audio/mpeg')) {
        clips.set(clave, URL.createObjectURL(await r.blob()));
      }
    }).catch(() => {}); // Si falta un clip se reintentará al hablar.
  }
  let actual;
  let timer;
  const eco = window.ecoPilas.crearFiltroEco();

  // Elemento <audio> y AudioContext persistentes para reproducción automática sin NotAllowedError en iOS/Android.
  const WAV_SILENCIO = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
  const AudioCtxCtor = window.AudioContext || window.webkitAudioContext;
  let ctxPropio = null;
  const reproductor = window.Audio ? new Audio() : null;
  if (reproductor) {
    reproductor.playsInline = true;
    reproductor.preload = 'auto';
  }
  let audioDesbloqueado = false;

  function desbloquear() {
    try { sintetizador?.getVoices?.(); } catch {}
    if (AudioCtxCtor) {
      try {
        if (!ctxPropio || ctxPropio.state === 'closed') ctxPropio = new AudioCtxCtor();
        if (ctxPropio.state !== 'running') {
          ctxPropio.resume().catch(() => {});
          const silencio = ctxPropio.createBuffer(1, 1, 22050);
          const srcSilencio = ctxPropio.createBufferSource();
          srcSilencio.buffer = silencio;
          srcSilencio.connect(ctxPropio.destination);
          srcSilencio.start(0);
        }
      } catch {}
    }
    if (!reproductor || audioDesbloqueado || actual) return;
    try {
      // El WAV ya es silencioso. Un play silenciado no habilita la voz en iOS.
      reproductor.muted = false;
      reproductor.src = WAV_SILENCIO;
      const p = reproductor.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          audioDesbloqueado = true;
          if (!actual) {
            reproductor.pause();
            reproductor.muted = false;
          }
        }).catch(() => {
          reproductor.muted = false;
        });
      } else {
        reproductor.muted = false;
      }
    } catch {
      reproductor.muted = false;
    }
  }

  function detener() {
    const anterior = actual;
    if (!anterior) return;
    actual = null;
    clearTimeout(timer);
    anterior.peticion?.abort();
    if (anterior.fuente) {
      anterior.fuente.onended = null;
      try { anterior.fuente.stop(); } catch {}
      anterior.fuente.disconnect();
      anterior.fuente = null;
      clearInterval(anterior.pulsos);
    }
    if (anterior.sono) eco.terminar();
    if (anterior.audio) {
      anterior.audio.onplaying = anterior.audio.ontimeupdate = anterior.audio.onerror = anterior.audio.onended = null;
      anterior.audio.pause();
      try { anterior.audio.currentTime = 0; } catch {}
    }
    if (anterior.url) URL.revokeObjectURL(anterior.url);
    if (anterior.frase) sintetizador.cancel();
    cambio('');
  }
  function hablar(texto, id, clip, guardado = null) {
    detener();
    const turno = actual = { mp3: guardado };
    function empezar(nombre) {
      if (actual !== turno) return;
      clearTimeout(timer);
      if (!turno.sono) eco.iniciar(texto);
      turno.sono = true;
      cambio(nombre);
    }
    function pulso() {
      if (turno === actual) document.dispatchEvent(new Event('qp-palabra'));
    }
    const repetir = () => hablar(texto, id, clip, turno.mp3);
    function terminar() {
      if (actual !== turno) return;
      const disponible = turno.sono && movil;
      detener();
      if (disponible) repetible(turno.mp3 ? repetir : () => hablar(texto));
    }
    function falloLocal() {
      if (turno !== actual) return;
      if (movil && turno.frase) {
        detener();
        bloqueado(() => hablar(texto));
        return;
      }
      if (clip || !window.Audio || !clips.get('sinVoz')?.startsWith('blob:')) return terminar();
      hablar(window.conversacionPilas.frases.sinVoz, null, 'sinVoz');
    }
    function local() {
      if (actual !== turno || turno.frase) return;
      clearTimeout(timer);
      if (turno.audio) {
        turno.audio.onplaying = turno.audio.onerror = turno.audio.onended = null;
        turno.audio.pause();
      }
      if (!sintetizador || !window.SpeechSynthesisUtterance) return falloLocal();
      const frase = turno.frase = new SpeechSynthesisUtterance(texto);
      const voces = sintetizador.getVoices();
      const lorenzo = voces.find((v) => /Lorenzo/i.test(v.name) && /^es-CL/i.test(v.lang));
      frase.voice = lorenzo || voces.find((v) => v.lang === 'es-CO' && v.localService)
        || voces.find((v) => v.localService && /^es[-_]/i.test(v.lang)) || null;
      frase.lang = frase.voice?.lang || 'es-CO';
      if (movil) preparando('Usando la voz del dispositivo…');
      frase.onstart = () => empezar(lorenzo ? 'Lorenzo' : 'Voz del navegador');
      frase.onboundary = pulso;
      frase.onend = () => turno.sono ? terminar() : falloLocal();
      frase.onerror = falloLocal;
      timer = setTimeout(falloLocal, 3500);
      try { sintetizador.speak(frase); } catch { falloLocal(); }
    }

    function reproducirElemento(src) {
      if (turno !== actual || turno.frase) return;
      const audio = turno.audio = reproductor;
      audio.onplaying = audio.ontimeupdate = audio.onerror = audio.onended = null;
      audio.muted = false;
      audio.preload = 'none';
      audio.src = src;
      audio.onplaying = () => empezar('Lorenzo');
      audio.ontimeupdate = pulso;
      audio.onended = terminar;
      audio.onerror = () => turno.sono ? terminar() : local();
      timer = setTimeout(local, 9500);
      audio.play().catch((e) => {
        if (turno !== actual || turno.frase) return;
        if (e.name !== 'NotAllowedError') return local();
        detener();
        bloqueado(repetir);
      });
    }

    // iOS puede solicitar varios rangos del mismo MP3. El permiso de /api/voz
    // sirve una vez, por lo que se descarga íntegro y se conserva solo este turno.
    async function reproducirMovil(src) {
      preparando();
      turno.peticion = new AbortController();
      timer = setTimeout(() => turno.peticion.abort(), 12000);
      try {
        const r = await fetch(src, { signal: turno.peticion.signal });
        if (!r.ok) throw new Error('No se pudo descargar la voz.');
        const mp3 = await r.blob();
        if (!mp3.size) throw new Error('Audio vacío.');
        if (turno !== actual) return;
        turno.mp3 = mp3;
        clearTimeout(timer);
      } catch {
        if (turno === actual) local();
        return;
      }

      // Usar primero el AudioContext propio desbloqueado o el del micrófono para reproducción 100% automática en móvil.
      let ctx = obtenerContexto();
      if (!ctx || ctx.state !== 'running') ctx = ctxPropio || ctx;
      if (ctx && ['suspended', 'interrupted'].includes(ctx.state)) {
        try { await ctx.resume(); } catch {}
      }
      if (ctx?.state === 'running' && ctx.decodeAudioData) {
        try {
          const datos = await ctx.decodeAudioData(await turno.mp3.arrayBuffer());
          if (turno !== actual) return;
          if (ctx.state === 'running' && datos.duration > 0) {
            const fuente = turno.fuente = ctx.createBufferSource();
            fuente.buffer = datos;
            fuente.connect(ctx.destination);
            fuente.onended = terminar;
            fuente.start();
            empezar('Lorenzo');
            turno.pulsos = setInterval(pulso, 160);
            return;
          }
        } catch {
          // Si no hay decodificador Web Audio, usar el reproductor nativo.
          if (turno !== actual) return;
          turno.fuente?.disconnect();
          turno.fuente = null;
        }
      }
      reproducirElemento(turno.url = URL.createObjectURL(turno.mp3));
    }

    const src = clips.get(clip) || (id && 'api/voz/' + encodeURIComponent(id));
    if (!src || !reproductor) return local();
    // En la repetición, play() ocurre dentro del toque y sin consumir otra consulta.
    if (guardado) return reproducirElemento(turno.url = URL.createObjectURL(guardado));
    if (movil) return reproducirMovil(src);
    reproducirElemento(src);
  }

  return {
    hablar, detener, desbloquear, filtrarEco: eco.filtrar,
    get activa() { return Boolean(actual); }
  };
};
