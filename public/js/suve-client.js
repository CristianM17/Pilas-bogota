// Cliente bidireccional del SERAPH Universal Voice Engine (SUVE) para navegador.
// Conecta por WebSocket (/api/suve/ws) para:
// - Streaming continuo de audio PCM16 16 kHz (ElevenLabs Scribe Realtime o respaldo bufferizado)
// - Transcripciones parciales y finales en vivo
// - Reproducción de audio en streaming con interrupción coordinada < 200 ms (barge-in)
// - Control de Audio ON/OFF (0 consumo TTS cuando el usuario apaga el audio)
// - Selector de voz para comparación auditiva (Auto / Lorenzo / ElevenLabs).

window.crearClienteSuve = function crearClienteSuve({
  onState = () => {},
  onPartial = () => {},
  onCommitted = () => {},
  onResponse = () => {},
  onAudioState = () => {},
  onWarning = () => {},
  onError = () => {},
  getContext = () => ({})
} = {}) {
  let ws = null;
  let conectado = false;
  let sessionId = '';
  let audioEnabled = true;
  let ttsProvider = 'auto';
  let sttProvider = 'auto';

  // Cola de audio recibida para el turno activo + cancelación instantánea < 200 ms
  let turnoAudioActivo = null;
  let chunksTurno = [];
  let audioEl = null;
  let audioUrl = null;
  let reproduciendo = false;

  // Captura continua de micrófono PCM16 16 kHz
  let micActivo = false;
  let stream = null;
  let audioCtx = null;
  let workletNode = null;
  let sourceNode = null;
  let modoServidor = 'buffered';
  let pisoRuido = 0.012;
  let hablandoUsuario = false;
  let bloquesSilencio = 0;

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = new URL('api/suve/ws', document.baseURI);
    return `${proto}//${base.host}${base.pathname}`;
  }

  function floatToPcm16Base64(float32) {
    const buf = new ArrayBuffer(float32.length * 2);
    const view = new DataView(buf);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function detenerAudioLocal() {
    chunksTurno = [];
    turnoAudioActivo = null;
    if (audioEl) {
      audioEl.onended = audioEl.onerror = audioEl.onplaying = null;
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
      audioEl = null;
    }
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    }
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    if (reproduciendo) {
      reproduciendo = false;
      onAudioState('');
    }
  }

  function reproducirBufferMp3(providerLabel) {
    if (!chunksTurno.length || !audioEnabled) return;
    const blob = new Blob(chunksTurno, { type: 'audio/mpeg' });
    chunksTurno = [];
    audioUrl = URL.createObjectURL(blob);
    const el = audioEl = new Audio(audioUrl);
    el.onplaying = () => {
      reproduciendo = true;
      onAudioState(providerLabel || 'SERAPH');
    };
    el.ontimeupdate = () => document.dispatchEvent(new Event('qp-palabra'));
    el.onended = () => detenerAudioLocal();
    el.onerror = () => detenerAudioLocal();
    el.play().catch(() => detenerAudioLocal());
  }

  function sendJson(obj) {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(obj));
    return true;
  }

  function interrumpir(reason = 'user_barge_in') {
    detenerAudioLocal();
    sendJson({ type: 'barge_in', reason });
  }

  function conectar() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      try {
        const sock = ws = new WebSocket(wsUrl());
        const timer = setTimeout(() => resolve(false), 4000);
        sock.onopen = () => {
          clearTimeout(timer);
          conectado = true;
          sendJson({
            type: 'config',
            session_id: sessionId || undefined,
            context: getContext(),
            audio_enabled: audioEnabled,
            tts_provider: ttsProvider,
            stt_provider: sttProvider
          });
          resolve(true);
        };
        sock.onmessage = (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch { return; }
          switch (msg.type) {
            case 'ready':
              if (msg.session_id && !sessionId) sessionId = msg.session_id;
              break;
            case 'listening_ready':
              modoServidor = msg.mode || 'buffered';
              break;
            case 'state':
              onState(msg.state, msg.detail || '');
              break;
            case 'partial_transcript':
              onPartial(msg.text || '', msg);
              break;
            case 'committed_transcript':
              onCommitted(msg.text || '', msg);
              break;
            case 'assistant_response':
              if (msg.session_id) sessionId = msg.session_id;
              onResponse(msg.result);
              break;
            case 'audio_start':
              detenerAudioLocal();
              turnoAudioActivo = msg.turn_id;
              chunksTurno = [];
              break;
            case 'audio_chunk':
              if (msg.turn_id === turnoAudioActivo && msg.audio_base64) {
                const raw = atob(msg.audio_base64);
                const arr = new Uint8Array(raw.length);
                for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
                chunksTurno.push(arr);
              }
              break;
            case 'audio_end':
              if (msg.turn_id === turnoAudioActivo) {
                if (msg.fallback_client_speech && msg.text && window.speechSynthesis && audioEnabled) {
                  const u = new SpeechSynthesisUtterance(msg.text);
                  u.lang = 'es-CO';
                  u.onstart = () => { reproduciendo = true; onAudioState('Voz navegador'); };
                  u.onend = () => detenerAudioLocal();
                  window.speechSynthesis.speak(u);
                } else {
                  reproducirBufferMp3(msg.provider === 'elevenlabs' ? 'ElevenLabs' : (msg.provider === 'lorenzo' ? 'Lorenzo' : msg.provider));
                }
              }
              break;
            case 'audio_cancel':
              detenerAudioLocal();
              break;
            case 'warning':
              onWarning(msg.message || '');
              break;
            case 'error':
              onError(msg.message || 'Error en sesión de voz SUVE');
              break;
            default:
              break;
          }
        };
        sock.onerror = () => {
          clearTimeout(timer);
          conectado = false;
          resolve(false);
        };
        sock.onclose = () => {
          conectado = false;
          if (ws === sock) ws = null;
        };
      } catch {
        resolve(false);
      }
    });
  }

  async function iniciarMicrofonoContinuo() {
    if (micActivo) return true;
    const okWs = await conectar();
    if (!okWs) return false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      });
      audioCtx = new AudioContext({ sampleRate: 16000 });
      await audioCtx.audioWorklet.addModule('js/captura.js');
      workletNode = new AudioWorkletNode(audioCtx, 'captura-pilas');
      sendJson({ type: 'start_listening' });

      workletNode.port.onmessage = ({ data }) => {
        if (!micActivo || !conectado) return;
        const frame = new Float32Array(data);
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        const rms = Math.sqrt(sum / frame.length);

        if (!reproduciendo && !hablandoUsuario) {
          pisoRuido = Math.max(0.006, Math.min(0.045, pisoRuido * 0.96 + rms * 0.04));
        }
        const umbral = reproduciendo ? Math.max(0.065, pisoRuido * 4.5) : Math.max(0.02, pisoRuido * 2.4);
        const vozDetectada = rms >= umbral;

        // Interrupción (barge-in < 200 ms) si el usuario habla claramente encima del TTS
        if (reproduciendo && vozDetectada) {
          interrumpir('voice_barge_in');
        }

        if (modoServidor === 'realtime') {
          // ElevenLabs Scribe Realtime gestiona VAD/turn_prediction en streaming
          sendJson({ type: 'audio_chunk', audio_base64: floatToPcm16Base64(frame), sample_rate: audioCtx.sampleRate });
        } else {
          // Modo bufferizado de respaldo (Gemini Audio / Whisper / Google)
          if (vozDetectada) {
            hablandoUsuario = true;
            bloquesSilencio = 0;
            sendJson({ type: 'audio_chunk', audio_base64: floatToPcm16Base64(frame), sample_rate: audioCtx.sampleRate });
          } else if (hablandoUsuario) {
            sendJson({ type: 'audio_chunk', audio_base64: floatToPcm16Base64(frame), sample_rate: audioCtx.sampleRate });
            bloquesSilencio++;
            if (bloquesSilencio >= 12) {
              hablandoUsuario = false;
              bloquesSilencio = 0;
              sendJson({ type: 'turn_end', sample_rate: audioCtx.sampleRate });
            }
          }
        }
      };

      sourceNode = audioCtx.createMediaStreamSource(stream);
      sourceNode.connect(workletNode).connect(audioCtx.destination);
      await audioCtx.resume();
      micActivo = true;
      return true;
    } catch (err) {
      detenerMicrofonoContinuo();
      onError(err.name === 'NotAllowedError' ? 'Permite el acceso al micrófono para usar conversación continua.' : err.message);
      return false;
    }
  }

  function detenerMicrofonoContinuo() {
    micActivo = false;
    hablandoUsuario = false;
    bloquesSilencio = 0;
    sendJson({ type: 'stop_listening' });
    if (workletNode) workletNode.port.onmessage = null;
    try { workletNode?.disconnect(); } catch {}
    try { sourceNode?.disconnect(); } catch {}
    stream?.getTracks().forEach((t) => t.stop());
    audioCtx?.close().catch(() => {});
    workletNode = sourceNode = stream = audioCtx = null;
  }

  function configurar(patch = {}) {
    if (typeof patch.audioEnabled === 'boolean') {
      audioEnabled = patch.audioEnabled;
      if (!audioEnabled) detenerAudioLocal();
    }
    if (typeof patch.ttsProvider === 'string') ttsProvider = patch.ttsProvider;
    if (typeof patch.sttProvider === 'string') sttProvider = patch.sttProvider;
    if (typeof patch.sessionId === 'string') sessionId = patch.sessionId;
    sendJson({
      type: 'config',
      session_id: sessionId || undefined,
      context: getContext(),
      audio_enabled: audioEnabled,
      tts_provider: ttsProvider,
      stt_provider: sttProvider
    });
  }

  async function hablarHttp(texto) {
    if (!audioEnabled || !texto) return false;
    detenerAudioLocal();
    const ctrl = new AbortController();
    const res = await fetch('api/suve/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: texto, provider: ttsProvider, audioEnabled: true, sessionId: sessionId || null }),
      signal: ctrl.signal
    });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('audio/')) {
      const prov = res.headers.get('x-suve-tts-provider') || ttsProvider;
      const buf = new Uint8Array(await res.arrayBuffer());
      chunksTurno = [buf];
      reproducirBufferMp3(prov === 'elevenlabs' ? 'ElevenLabs' : (prov === 'lorenzo' ? 'Lorenzo' : prov));
      return true;
    }
    return false;
  }

  return {
    conectar,
    iniciarMicrofonoContinuo,
    detenerMicrofonoContinuo,
    interrumpir,
    detenerAudioLocal,
    configurar,
    hablarHttp,
    get activo() { return micActivo; },
    get conectado() { return conectado; },
    get audioEnabled() { return audioEnabled; },
    get ttsProvider() { return ttsProvider; },
    get hablando() { return reproduciendo; }
  };
};
