// Interfaz cognitiva de SERAPH para Pilas Bogotá:
// - Panel lateral acoplable no bloqueante (uso simultáneo con el mapa)
// - Memoria multivuelta con session_id y conciencia en vivo del estado del mapa
// - 8 estados reales en avatar Ofanim: IDLE, LISTENING, TRANSCRIBING, THINKING, SEARCHING, EXECUTING, SPEAKING, ERROR
// - Tarjetas dinámicas de incidentes, enlaces a fuentes y desambiguación interactiva
// - Cancelación de turnos obsoletos y sincronización voz/texto sin contradicciones.

document.addEventListener('qp-listo', () => {
  const { $, crear, leer, vista, aplicarVista, resaltarIncidente, actualizarDatos, sesion } = window.QP;
  const panel = $('panel-asistente');
  const slotOfanim = $('seraph-dock-slot');
  const flotante = $('mic-flotante');
  const { frases } = window.conversacionPilas;
  const { normalizar } = window.ecoPilas;

  let sessionId = '';
  let contexto = null;
  let reporte = false;
  let ocupado = false;
  let generacion = 0;
  let abortActual = null;
  let cola = [];
  let pendienteAudio = null;
  let cancelarLectura = false;
  let transcribiendo = false;
  let audioEnabled = true;
  let ttsProvider = 'auto';
  let suveStatus = null;

  const ETIQUETAS_ESTADO = {
    IDLE: 'Listo',
    LISTENING: 'Escuchando…',
    TRANSCRIBING: 'Transcribiendo audio…',
    THINKING: 'Razonando con SERAPH…',
    SEARCHING: 'Consultando fuentes y medios…',
    EXECUTING: 'Ejecutando herramienta…',
    SPEAKING: 'Hablando (puedes interrumpirme)…',
    ERROR: 'Error de consulta'
  };

  function estado(codigo, detalle = '') {
    const clean = codigo in ETIQUETAS_ESTADO ? codigo : 'IDLE';
    $('seraph').dataset.estado = clean;
    const badge = $('c-estado-badge');
    if (badge) {
      badge.dataset.state = clean;
      badge.textContent = clean;
    }
    $('c-estado').textContent = detalle || ETIQUETAS_ESTADO[clean];
  }

  function actualizarChipContexto() {
    const v = vista();
    const nombre = contexto?.nombre && contexto.nombre !== 'Bogotá' ? contexto.nombre : (v.nombre || 'Bogotá');
    const extras = [];
    if (v.categoria) extras.push(v.categoria);
    if (v.demo_mode) extras.push('DEMO');
    $('c-contexto-chip').textContent = extras.length ? `${nombre} · ${extras.join(' · ')}` : nombre;
    if (suve?.conectado) suve.configurar({ sessionId });
  }

  function reposo() {
    if (ocupado || salida.activa || transcribiendo || suve?.hablando) return;
    if (pendienteAudio?.bloqueado) {
      estado('IDLE', 'Toca «Reproducir voz» para escuchar la respuesta.');
      return;
    }
    if (micro.activo || suve?.activo) estado('LISTENING', 'Te escucho…');
    else estado('IDLE', 'Listo para ayudarte con Bogotá.');
  }

  function limpiarLectura() {
    pendienteAudio = null;
    $('c-parar').hidden = true;
    salida.detener();
    suve?.detenerAudioLocal();
  }

  const salida = window.crearLocucion({
    obtenerContexto: () => micro.contextoAudio,
    preparando(aviso = 'Preparando la voz de Lorenzo…') {
      $('c-parar').hidden = false;
      $('c-parar').textContent = 'Detener voz';
      estado('THINKING', aviso);
    },
    repetible(reproducir) {
      pendienteAudio = { reproducir, bloqueado: false };
      $('c-parar').hidden = false;
      $('c-parar').textContent = 'Repetir voz';
    },
    cambio(nombre) {
      $('c-parar').hidden = !nombre;
      $('c-parar').textContent = 'Detener voz';
      if (nombre) estado('SPEAKING', `${nombre} · Puedes interrumpirme.`);
      else reposo();
    },
    bloqueado(reproducir) {
      pendienteAudio = { reproducir, bloqueado: true };
      $('c-parar').hidden = false;
      $('c-parar').textContent = 'Reproducir voz';
      if (panel.hidden) abrir(false, true);
      reposo();
    }
  });
  document.addEventListener('pointerdown', () => salida.desbloquear?.(), { passive: true });
  document.addEventListener('touchstart', () => salida.desbloquear?.(), { passive: true });

  function controlMic(estadoMic, aviso) {
    const activo = estadoMic === 'activo';
    const iniciando = estadoMic === 'iniciando';
    const encendido = activo || iniciando || estadoMic === 'suspendido';
    const ayuda = $('mic-aviso');
    ayuda.textContent = aviso;
    ayuda.hidden = !aviso || activo || estadoMic === 'apagado';
    const reintentar = estadoMic === 'bloqueado';
    const reanudar = estadoMic === 'suspendido';
    for (const boton of [flotante, $('c-voz')]) {
      boton.hidden = false;
      boton.setAttribute('aria-pressed', String(encendido));
      boton.setAttribute('aria-label', reanudar ? 'Reanudar micrófono' : encendido ? 'Apagar micrófono' : 'Activar micrófono');
      boton.title = aviso || (activo ? 'Micrófono activo. Pulsa para apagar.' : 'Activar micrófono');
    }
    flotante.textContent = activo ? 'Mic activo' : iniciando ? 'Iniciando…' : reanudar ? 'Reanudar mic' : reintentar ? 'Reintentar mic' : 'Activar mic';
    $('c-voz').textContent = reanudar ? 'Reanudar mic' : encendido ? 'Apagar mic' : reintentar ? 'Reintentar mic' : 'Activar mic';
    $('c-voz-aviso').textContent = aviso;
    $('c-voz-aviso').hidden = !aviso;
    if (!encendido) {
      cancelarLectura = true;
      cola = [];
      limpiarLectura();
    }
    reposo();
  }

  const adaptiveTurnEnabled = window.SERAPH_ADAPTIVE_TURN !== false && typeof window.SeraphTurnIntelligence?.createTurnAggregator === 'function';
  let speculativeAbort = null;
  let lastSpeculativeHint = null;

  const turnAggregator = adaptiveTurnEnabled ? window.SeraphTurnIntelligence.createTurnAggregator({
    onUpdate({ text, classification }) {
      if (!ocupado && text) {
        const suf = classification?.shouldHold ? ' (escuchando si continúas…)' : '';
        estado('LISTENING', `«${text.slice(0, 72)}»${suf}`);
      }
    },
    onSpeculative({ text }) {
      // Procesamiento anticipado de bajo riesgo (Sección 53): solo pre-resolución geográfica/POI,
      // jamás emite respuesta prematura ni ejecuta acciones persistentes.
      if (speculativeAbort) speculativeAbort.abort();
      speculativeAbort = new AbortController();
      fetch('api/asistente/especular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto: text, contexto: vista() }),
        signal: speculativeAbort.signal
      }).then((r) => r.ok ? r.json() : null).then((j) => {
        if (j) lastSpeculativeHint = j;
      }).catch(() => {});
    },
    onCancelSpeculative() {
      if (speculativeAbort) { speculativeAbort.abort(); speculativeAbort = null; }
      lastSpeculativeHint = null;
    },
    onCommit(payload) {
      if (!payload?.text) return;
      limpiarLectura();
      if (ocupado) {
        // Si el usuario continuó elaborando antes de emitir la respuesta, cancelar generación obsoleta.
        if (abortActual) { abortActual.abort(); abortActual = null; ocupado = false; }
        cancelarLectura = true;
      }
      enviar(null, payload.text, { rawVoiceText: payload.rawText, speculativeHint: lastSpeculativeHint });
      lastSpeculativeHint = null;
    }
  }) : null;

  function dictado(valor, final, meta = {}) {
    if (!micro.activo || document.querySelector('dialog[open]') || $('mapa').classList.contains('eligiendo')) return;
    const entrada = (valor || '').trim().slice(0, 400);
    const texto = salida.filtrarEco(entrada, final);
    const t = normalizar(texto);
    if (!t) {
      if (meta.fromAudioQueue) turnAggregator?.notifyAudioRejected();
      return;
    }
    if (final && /^(?:seraph |seraf )?(?:apaga|desactiva|silencia) (?:el )?micro(?:fono)?$/.test(t)) {
      turnAggregator?.reset('mic_off');
      micro.apagar();
      return;
    }
    if (/^(?:para|basta|silencio|detente|alto|callate|deja de hablar)$/.test(t)) {
      turnAggregator?.reset('voice_stop');
      cancelarLectura = true;
      limpiarLectura();
      reposo();
      return;
    }
    if (turnAggregator) {
      turnAggregator.pushSegment(texto, { isFinal: Boolean(final), fromAudioQueue: Boolean(meta.fromAudioQueue) });
      return;
    }
    // Modo clásico (cuando SERAPH_ADAPTIVE_TURN=false)
    if (!final) {
      if (!ocupado && t.length >= 3) estado('LISTENING', `Escuchando: «${texto.slice(0, 60)}»`);
      return;
    }
    limpiarLectura();
    if (ocupado) {
      cancelarLectura = true;
      if (cola.length < 3) cola.push(texto);
      return;
    }
    enviar(null, texto);
  }

  const micro = window.crearMicrofono({
    dictado,
    cambio: controlMic,
    alTranscribir(activo) {
      transcribiendo = activo;
      if (activo) estado('TRANSCRIBING', 'Transcribiendo tu voz en español colombiano…');
      else reposo();
    },
    estaHablando: () => salida.activa,
    alInterrumpir: () => {
      cancelarLectura = true;
      limpiarLectura();
    },
    alInicioHabla: () => {
      turnAggregator?.notifySpeechStart();
    },
    alFinHabla: (info) => {
      turnAggregator?.notifySpeechEnd(info);
    },
    alDescartarAudio: () => {
      turnAggregator?.notifyAudioRejected();
    },
    obtenerContextoStt: () => {
      const v = vista();
      return v.nombre ? `Localidad activa en mapa: ${v.nombre}` : '';
    }
  });

  const suve = typeof window.crearClienteSuve === 'function' ? window.crearClienteSuve({
    onState(st, detail) {
      estado(st, detail);
    },
    onPartial(text) {
      if (text && !ocupado) estado('LISTENING', `Escuchando: «${text.slice(0, 70)}»`);
    },
    onCommitted(text) {
      if (!text) return;
      if (panel.hidden) abrir(false, true);
      burbuja(text, 'persona');
      estado('THINKING', 'Razonando con SERAPH…');
    },
    onResponse(r) {
      if (!r) return;
      sessionId = r.session_id || sessionId;
      contexto = r.contexto || contexto;
      reporte = contexto?.pendiente === 'borrador';
      if (r.executed_actions?.some((a) => ['search_recent_urban_news', 'refresh_urban_sources'].includes(a.name))) {
        actualizarDatos({ forzar: true });
      }
      mostrar(r, true, { omitirVozLocal: true });
    },
    onAudioState(label) {
      $('c-parar').hidden = !label;
      $('c-parar').textContent = 'Detener voz';
      if (label) estado('SPEAKING', `${label} · Puedes interrumpirme.`);
      else reposo();
    },
    onWarning(msg) {
      if (!msg) return;
      $('c-voz-aviso').textContent = msg;
      $('c-voz-aviso').hidden = false;
    },
    onError(msg) {
      estado('ERROR', msg);
      $('c-voz-aviso').textContent = msg;
      $('c-voz-aviso').hidden = false;
    },
    getContext: () => ({ ...vista(), session_id: sessionId || undefined })
  }) : null;

  function actualizarBotonContinuo(activo) {
    const btn = $('c-voz-continua');
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(activo));
    btn.textContent = activo ? 'Parar continuo' : 'Voz continua';
  }

  leer('api/suve/status').then((st) => {
    suveStatus = st;
    const optEleven = $('c-voz-proveedor')?.querySelector('option[value="elevenlabs"]');
    if (optEleven) {
      const listo = Boolean(st?.configured?.elevenlabsKeyConfigured && st?.configured?.elevenlabsVoiceIdConfigured);
      optEleven.textContent = listo ? 'Voz: ElevenLabs (activo)' : 'Voz: ElevenLabs (sin clave)';
    }
  }).catch(() => {});

  $('c-audio-toggle')?.addEventListener('click', () => {
    audioEnabled = !audioEnabled;
    const btn = $('c-audio-toggle');
    btn.setAttribute('aria-pressed', String(audioEnabled));
    btn.textContent = audioEnabled ? 'Audio: ON' : 'Audio: OFF';
    if (audioEnabled) {
      salida.desbloquear?.();
    } else {
      cancelarLectura = true;
      limpiarLectura();
    }
    suve?.configurar({ audioEnabled });
  });

  $('c-voz-proveedor')?.addEventListener('change', (e) => {
    ttsProvider = e.target.value || 'auto';
    suve?.configurar({ ttsProvider });
  });

  $('c-voz-continua')?.addEventListener('click', async () => {
    if (!suve) return;
    if (suve.activo) {
      suve.detenerMicrofonoContinuo();
      actualizarBotonContinuo(false);
      reposo();
      return;
    }
    if (micro.activo) micro.apagar();
    $('c-voz-aviso').hidden = true;
    const ok = await suve.iniciarMicrofonoContinuo();
    actualizarBotonContinuo(ok);
    if (ok) estado('LISTENING', 'Conversación continua activa (SUVE WS). Habla naturalmente.');
  });

  for (const b of [flotante, $('c-voz')]) {
    b.addEventListener('click', () => {
      salida.desbloquear?.();
      if (suve?.activo) {
        suve.detenerMicrofonoContinuo();
        actualizarBotonContinuo(false);
      }
      micro.alternar();
    });
  }
  $('c-parar').addEventListener('click', () => {
    salida.desbloquear?.();
    const repetir = pendienteAudio?.reproducir;
    cancelarLectura = !repetir;
    if (abortActual) { abortActual.abort(); abortActual = null; }
    suve?.interrumpir('user_stop');
    limpiarLectura();
    repetir?.();
  });

  window.addEventListener('pagehide', limpiarLectura);

  function autoScroll() {
    const box = $('chat');
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  }

  function agregar(nodo) {
    $('chat').append(nodo);
    autoScroll();
    return nodo;
  }

  const burbuja = (texto, quien) => agregar(crear('p', texto, 'burbuja ' + quien));

  function accionBoton(texto, ejecutar, clase = 'btn btn-dark btn-sm') {
    const b = crear('button', texto, clase);
    b.type = 'button';
    b.addEventListener('click', ejecutar);
    return b;
  }

  function renderTarjetasIncidentes(lista = []) {
    if (!Array.isArray(lista) || !lista.length) return;
    const cont = crear('div', '', 'chat-tarjetas-mini');
    lista.slice(0, 3).forEach((inc) => {
      const btn = crear('button', '', 'chat-inc-pill');
      btn.type = 'button';
      const zona = inc.location?.address || inc.location?.neighborhood || inc.location?.locality || 'Bogotá';
      btn.append(
        crear('strong', inc.title || 'Novedad'),
        crear('small', `${zona} · ${inc.source?.name || 'Fuente'}`)
      );
      btn.addEventListener('click', () => resaltarIncidente(inc.incident_id, { origin: 'manual', pan: true }));
      cont.append(btn);
    });
    agregar(cont);
  }

  function mostrar(r, porVoz, { omitirVozLocal = false, metaTurno = null } = {}) {
    let texto = r.display_response || r.pregunta || '';
    let voz = r.spoken_response || r.voz || texto;
    let mapaOk = true;

    if (Array.isArray(r.map_events) && r.map_events.length) {
      window.QP.aplicarEventosMapa?.(r.map_events, r.incidents || [], {
        queryId: metaTurno?.queryId || r.query_id || null,
        turnSeq: metaTurno?.turnSeq ?? null,
        replacesPrevious: Boolean(r.replaces_previous_highlights)
      });
      $('c-mapa').hidden = false;
    } else if (r.mapa) {
      mapaOk = aplicarVista(r.mapa);
      $('c-mapa').hidden = !mapaOk;
      if (!mapaOk) {
        const aviso = 'No pude confirmar la actualización visual del mapa; revisa la lista de novedades.';
        texto += '\n' + aviso;
        voz += ' ' + aviso;
      }
    } else if (Array.isArray(r.ui_actions)) {
      for (const act of r.ui_actions) {
        if (act.type === 'highlight_incident' && act.incident_id) resaltarIncidente(act.incident_id, { origin: 'seraph', pan: true });
      }
    }

    if (r.borrador) {
      const tipo = r.borrador.nombre || r.borrador.nueva || r.borrador.categoria || 'novedad';
      if (!texto) texto = `Preparé un borrador (${tipo}). Marca el punto en el mapa y revísalo antes de publicar.`;
    }

    burbuja(texto, 'asistente');

    if (r.incidents?.length) renderTarjetasIncidentes(r.incidents);

    if (r.disambiguation?.candidates?.length) {
      const chips = crear('div', '', 'chat-chips');
      r.disambiguation.candidates.slice(0, 4).forEach((cand) => {
        chips.append(accionBoton(cand, () => enviar(null, cand), 'btn btn-outline-dark btn-sm'));
      });
      agregar(chips);
    }

    if (r.borrador) {
      agregar(accionBoton('Marcar el punto en el mapa', () => {
        window.QP.borrador = r.borrador;
        window.QP.elegirPunto();
      }));
    }
    if (r.alerta) {
      agregar(accionBoton(window.QP.cuenta ? 'Revisar y confirmar alerta' : 'Entrar y confirmar alerta', () => {
        window.QP.revisarAlerta(r.alerta);
      }, 'btn btn-amarillo btn-sm'));
    }
    if (r.enlace) {
      const enlace = agregar(crear('a', 'Abrir canal oficial', 'btn btn-link btn-sm p-0'));
      enlace.href = r.enlace;
      enlace.target = '_blank';
      enlace.rel = 'noopener noreferrer';
    }

    actualizarChipContexto();

    if (porVoz && panel.hidden) abrir(false, true);
    if (!omitirVozLocal && audioEnabled && !cancelarLectura && (micro.activo || porVoz) && !cola.length) {
      const audio = mapaOk ? r.audio : null;
      const usarEleven = Boolean(suve) && (ttsProvider === 'elevenlabs' || (ttsProvider === 'auto' && suveStatus?.active?.tts === 'elevenlabs'));
      if (usarEleven) {
        suve.hablarHttp(voz).then((ok) => {
          if (!ok && !cancelarLectura && audioEnabled) salida.hablar(voz, audio, r.clip || null);
        }).catch(() => {
          if (!cancelarLectura && audioEnabled) salida.hablar(voz, audio, r.clip || null);
        });
      } else {
        salida.hablar(voz, audio, r.clip || null);
      }
    }
  }

  async function enviar(evento, entradaDirecta = '') {
    evento?.preventDefault();
    if (evento) salida.desbloquear?.();
    const porVoz = Boolean(entradaDirecta);
    const texto = (entradaDirecta || $('c-texto').value).trim();
    if (!texto) return;

    // Cancelar cualquier turno obsoleto si el usuario interviene manualmente.
    if (abortActual) {
      abortActual.abort();
      abortActual = null;
    }
    limpiarLectura();
    cancelarLectura = false;

    const turno = ++generacion;
    const token = sesion();
    const esSeguimiento = /\b(desde cu[aá]ndo|hace cu[aá]nto|cu[aá]ndo se termina|qui[eé]n est[aá] haciendo|qu[eé] pas[oó] aqu[ií]|ese marcador|esa obra|este punto|puedo pasar por ah[ií])\b/i.test(texto);
    const metaTurno = window.QP.spatial
      ? window.QP.spatial.beginQuery({ isFollowUpOnSelected: esSeguimiento })
      : { queryId: `q_${Date.now()}_${turno}`, turnSeq: turno };
    if (!esSeguimiento) window.QP.limpiarResaltadosVisuales?.({ preservePinned: true });
    ocupado = true;
    abortActual = new AbortController();

    if (panel.hidden) abrir(false, porVoz);
    burbuja(texto, 'persona');
    if (!porVoz) $('c-texto').value = '';
    $('c-enviar').disabled = true;
    estado('THINKING', 'Analizando tu solicitud con SERAPH…');

    try {
      const estadoVista = vista();
      const r = await leer('api/asistente', {
        mensajes: [texto],
        session_id: sessionId || undefined,
        query_id: metaTurno.queryId,
        reporte,
        voz: audioEnabled && (micro.activo || porVoz),
        contexto: { ...estadoVista, session_id: sessionId || undefined, active_query_id: metaTurno.queryId }
      }, (ev) => {
        if (generacion !== turno) return;
        if (ev.estado === 'buscando') {
          estado('SEARCHING', 'Buscando noticias y boletines recientes de Bogotá…');
          document.dispatchEvent(new Event('qp-herramienta'));
        } else if (ev.estado === 'ejecutando') {
          const mapaAcciones = {
            resolve_geographic_entity: 'Resolviendo ubicación…',
            get_locality_incidents: 'Consultando incidentes de la localidad…',
            get_neighborhood_incidents: 'Consultando el barrio…',
            get_selected_marker: 'Leyendo marcador seleccionado…',
            check_road_segment: 'Verificando tramo vial…',
            check_corridor_to_destination: 'Evaluando corredor hacia destino…',
            resolve_poi: 'Ubicando punto de interés…',
            search_recent_urban_news: 'Consultando noticias urbanas recientes…',
            set_map_view: 'Enfocando el mapa…',
            set_map_filters: 'Aplicando filtros del mapa…',
            prepare_citizen_report: 'Preparando borrador…',
            prepare_alert_subscription: 'Preparando alerta…'
          };
          estado('EXECUTING', mapaAcciones[ev.herramienta] || 'Ejecutando herramienta…');
          document.dispatchEvent(new Event('qp-herramienta'));
        }
      }, abortActual.signal);

      if (turno !== generacion || token !== sesion()) return;
      if (window.QP.spatial && !window.QP.spatial.canApplyResponse(metaTurno.queryId, metaTurno.turnSeq)) return;
      sessionId = r.session_id || sessionId;
      contexto = r.contexto || contexto;
      reporte = contexto?.pendiente === 'borrador';
      if (r.executed_actions?.some((a) => ['search_recent_urban_news', 'refresh_urban_sources'].includes(a.name))) {
        actualizarDatos({ forzar: true });
      }
      estado('IDLE');
      mostrar(r, porVoz, { metaTurno });
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (turno === generacion) {
        const msg = error.codigo === 'SIN_CONEXION'
          ? frases.conexion
          : (error.message || 'No pude completar la consulta. Intenta de nuevo.');
        estado('ERROR', msg);
        mostrar({ display_response: msg, spoken_response: msg, error: true }, porVoz);
      }
    } finally {
      if (turno === generacion) {
        ocupado = false;
        abortActual = null;
        $('c-enviar').disabled = false;
        if (cola.length && micro.activo) enviar(null, cola.shift());
        else if ($('seraph').dataset.estado !== 'ERROR') reposo();
      }
    }
  }

  async function reiniciar(limpiarServidor = true) {
    generacion++;
    turnAggregator?.reset('session_reset');
    if (abortActual) { abortActual.abort(); abortActual = null; }
    suve?.interrumpir('session_reset');
    limpiarLectura();
    cola = [];
    const previoId = sessionId;
    sessionId = '';
    suve?.configurar({ sessionId: '' });
    contexto = null;
    reporte = false;
    $('chat').replaceChildren();
    $('c-texto').value = '';
    $('c-mapa').hidden = true;
    actualizarChipContexto();
    reposo();
    if (limpiarServidor && previoId) {
      leer('api/asistente/limpiar', { session_id: previoId }).catch(() => {});
    }
    burbuja('Hola, soy SERAPH. Pregúntame por cualquier localidad o barrio de Bogotá, toca un punto del mapa o dime qué novedad quieres reportar.', 'asistente');
  }

  function establecerSheet(estadoSheet) {
    const validos = ['colapsado', 'intermedio', 'expandido'];
    const destino = validos.includes(estadoSheet) ? estadoSheet : 'intermedio';
    panel.dataset.sheet = destino;
    document.querySelectorAll('.sheet-mode-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.sheetState === destino));
    });
    setTimeout(() => window.QP.mapa()?.invalidateSize(), 240);
  }

  function iniciarBottomSheetMovil() {
    const bar = $('seraph-sheet-bar');
    if (!bar) return;
    document.querySelectorAll('.sheet-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => establecerSheet(btn.dataset.sheetState));
    });
    $('seraph-sheet-toggle')?.addEventListener('click', () => {
      const orden = ['colapsado', 'intermedio', 'expandido'];
      const actual = orden.indexOf(panel.dataset.sheet || 'intermedio');
      establecerSheet(orden[(actual + 1) % orden.length]);
    });
    let inicioY = null;
    bar.addEventListener('touchstart', (e) => {
      if (e.touches?.[0]) inicioY = e.touches[0].clientY;
    }, { passive: true });
    bar.addEventListener('touchend', (e) => {
      if (inicioY == null || !e.changedTouches?.[0]) return;
      const delta = e.changedTouches[0].clientY - inicioY;
      inicioY = null;
      if (Math.abs(delta) < 28) return;
      const cur = panel.dataset.sheet || 'intermedio';
      if (delta < 0) {
        establecerSheet(cur === 'colapsado' ? 'intermedio' : 'expandido');
      } else {
        establecerSheet(cur === 'expandido' ? 'intermedio' : 'colapsado');
      }
    }, { passive: true });
  }
  iniciarBottomSheetMovil();

  function abrir(desdeReporte = false, manosLibres = false) {
    if (desdeReporte && !ocupado) {
      reiniciar(false);
      reporte = true;
      $('chat').replaceChildren();
      burbuja('Cuéntame qué está pasando en la calle (sin datos personales) y preparo el borrador del reporte.', 'asistente');
    } else if (!$('chat').childElementCount) {
      burbuja('Hola, soy SERAPH. Puedes conversar conmigo mientras exploras el mapa. ¿Qué localidad o novedad de Bogotá te interesa?', 'asistente');
    }
    slotOfanim.append($('seraph'));
    $('ofanim').disabled = true;
    panel.hidden = false;
    $('map-workspace')?.classList.remove('map-expanded');
    if (window.innerWidth >= 992 && window.innerWidth < 1280) {
      $('map-workspace')?.classList.add('left-collapsed');
      $('toggle-panel-izq')?.setAttribute('aria-expanded', 'false');
    }
    if (window.innerWidth < 992) establecerSheet('intermedio');
    document.body.classList.add('seraph-abierto');
    actualizarChipContexto();
    if (!manosLibres && !micro.activo && window.innerWidth >= 768) $('c-texto').focus();
    autoScroll();
    window.QP.invalidarMapa?.();
  }

  function cerrar() {
    panel.hidden = true;
    document.body.classList.remove('seraph-abierto');
    $('reportar').before($('seraph'));
    $('ofanim').disabled = false;
    reposo();
    window.QP.invalidarMapa?.();
  }

  document.addEventListener('qp-cambio-sesion', () => reiniciar(true));
  document.addEventListener('qp-datos-actualizados', (e) => {
    const fuentes = e.detail?.sources || [];
    const ok = fuentes.filter((f) => f.conectada).length;
    $('c-fuentes-estado').textContent = fuentes.length ? `Fuentes: ${ok}/${fuentes.length}` : '';
    actualizarChipContexto();
  });
  document.addEventListener('qp-marcador-seleccionado', () => { actualizarChipContexto(); });
  document.addEventListener('qp-preguntar-incidente', (e) => {
    const inc = e.detail?.incident;
    if (!inc) return;
    abrir(false, false);
    enviar(null, `Cuéntame más detalles sobre el marcador seleccionado (${inc.title}).`);
  });

  micro.iniciar();

  $('reportar').addEventListener('click', () => $('dialogo-modo').showModal());
  $('cerrar-modo').addEventListener('click', () => $('dialogo-modo').close());
  $('modo-formulario').addEventListener('click', () => {
    $('dialogo-modo').close();
    window.QP.borrador = null;
    window.QP.elegirPunto();
  });
  $('modo-asistente').addEventListener('click', () => {
    $('dialogo-modo').close();
    abrir(true);
  });
  $('ofanim').addEventListener('click', () => abrir(false));
  $('c-cerrar').addEventListener('click', cerrar);
  $('c-limpiar').addEventListener('click', () => reiniciar(true));
  $('form-chat').addEventListener('submit', enviar);
  $('c-texto').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) enviar(e);
  });
  $('c-mapa').addEventListener('click', () => {
    $('mapa').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
});
