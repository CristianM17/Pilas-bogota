// SERAPH Adaptive Turn Intelligence (Secciones 49–53 y 67).
// Módulo independiente y reutilizable (Navegador + Node.js) que implementa:
// 1) CircularAudioBuffer (pre-roll configurable 200–400 ms en memoria, sin almacenamiento permanente)
// 2) Clasificación adaptativa de final de intervención (silencio acústico, pausa natural, vacilación,
//    frase incompleta, autocorrección y final real) con ventanas dinámicas sin retraso fijo
// 3) TurnAggregator: acumulación ordenada de segmentos, deduplicación de revisiones STT,
//    resolución de autocorrecciones y cancelación de especulación obsoleta
// 4) Procesamiento especulativo de bajo riesgo (solo pre-resolución, jamás acciones persistentes ni voz prematura).

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SeraphTurnIntelligence = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TURN_STATES = Object.freeze({
    ACOUSTIC_SILENCE: 'acoustic_silence',
    NATURAL_PAUSE: 'natural_pause',
    HESITATION: 'hesitation',
    INCOMPLETE_CLAUSE: 'incomplete_clause',
    SELF_CORRECTION: 'self_correction',
    COMPLETE_SHORT_QUESTION: 'complete_short_question',
    COMPLETE_NORMAL: 'complete_normal'
  });

  // Ventanas orientativas experimentales (ms) según Sección 51 — ajustables sin retraso fijo global.
  const DEFAULT_WINDOWS_MS = Object.freeze({
    complete_short_question: 400, // 300–500 ms
    complete_normal: 650,         // 500–800 ms
    natural_pause: 950,
    incomplete_clause: 1200,      // 800–1500 ms
    hesitation: 1550,             // 1000–2000 ms
    self_correction: 1500         // 1000–2000 ms
  });

  function norm(texto) {
    return String(texto || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Buffer circular de audio en RAM para pre-roll (200–400 ms por defecto) y post-roll.
   * Nunca escribe audio a disco ni conserva muestras después de cerrar el turno.
   */
  class CircularAudioBuffer {
    constructor({ preRollMs = 320, frameMs = 80, maxFrames = 300 } = {}) {
      this.preRollMs = Math.max(160, Math.min(600, Number(preRollMs) || 320));
      this.frameMs = Math.max(20, Number(frameMs) || 80);
      this.preRollFrames = Math.max(2, Math.ceil(this.preRollMs / this.frameMs));
      this.maxFrames = Math.max(this.preRollFrames + 10, Number(maxFrames) || 300);
      this._ring = [];
    }

    push(frame) {
      if (!frame) return;
      this._ring.push(frame);
      if (this._ring.length > this.preRollFrames) {
        this._ring.shift();
      }
    }

    snapshotPreRoll() {
      return this._ring.slice();
    }

    clear() {
      this._ring.length = 0;
    }

    get size() {
      return this._ring.length;
    }
  }

  const HESITATION_TAIL_RX = /\b(eh+|em+|mm+|mmm+|este|espera|esperate|a ver|o sea|digamos|como te digo|bueno|pues|entonces)\s*[.,…]*$/i;
  const SELF_CORRECTION_RX = /\b(no[\s,]+perdon|perdon|mejor dicho|digo|quise decir|no no|o mas bien|corrijo|en realidad|espera[\s,]+la|espera[\s,]+el)\b/i;
  const TRAILING_CONNECTOR_RX = /\b(entre|por|con|hacia|desde|hasta|en|de|del|al|a|la|el|los|las|un|una|unos|unas|y|e|o|u|pero|porque|que|para|sobre|cerca|frente|contra|segun|sin|mi|su)\s*[.,…]*$/i;
  const OPENING_WITHOUT_GOAL_RX = /^(?:bueno|a ver|hola|oye|parce|seraph|seraf)?[\s,]*(?:quiero (?:ir|llegar|pasar|tomar|ver)|necesito (?:ir|pasar|llegar|que|saber)|voy (?:para|hacia|por)|estoy (?:en|por|yendo))[\s\S]{0,110}$/i;
  const COMPLETE_QUESTION_RX = /(\?|\b(que hay|que pasa|que esta pasando|hay alguna afectacion|hay algun cierre|hay cortes|como esta|donde queda|cuales son|cuantos|desde cuando|de donde salio|que significa)\b)/i;
  const DIRECT_COMPLETE_CMD_RX = /^(?:muestrame|enfoca|llevame a|limpia|quita|compara|busca|dime)\b.{3,}$/i;

  /**
   * Clasifica el estado lingüístico-conversacional de una intervención acumulada
   * y devuelve la ventana temporal adaptativa recomendada antes de cerrar el turno.
   */
  function classifyTurnState(rawText, { windows = DEFAULT_WINDOWS_MS, speechActive = false } = {}) {
    const text = String(rawText || '').trim();
    const t = norm(text);
    if (!t) {
      return {
        state: TURN_STATES.ACOUSTIC_SILENCE,
        waitMs: 0,
        shouldHold: false,
        reason: 'empty'
      };
    }

    const words = t.split(' ').filter(Boolean);
    const endsEllipsis = /(\.\.\.|…)$/.test(text);
    const endsQuestion = /\?$/.test(text);
    const hasHesitationTail = HESITATION_TAIL_RX.test(t);
    const hasSelfCorrection = SELF_CORRECTION_RX.test(t);
    const hasTrailingConnector = TRAILING_CONNECTOR_RX.test(t);

    // 1. Si el texto termina en vacilación explícita o puntos suspensivos -> mantener abierto (1000–2000 ms)
    if (hasHesitationTail || (endsEllipsis && !endsQuestion)) {
      return {
        state: TURN_STATES.HESITATION,
        waitMs: windows.hesitation ?? DEFAULT_WINDOWS_MS.hesitation,
        shouldHold: true,
        reason: 'hesitation_marker'
      };
    }

    // 2. Si detectamos pivote de autocorrección sin cierre claro aún -> esperar (1000–2000 ms)
    if (hasSelfCorrection && (hasTrailingConnector || words.length <= 6 || speechActive)) {
      return {
        state: TURN_STATES.SELF_CORRECTION,
        waitMs: windows.self_correction ?? DEFAULT_WINDOWS_MS.self_correction,
        shouldHold: true,
        reason: 'self_correction_in_progress'
      };
    }

    // 3. Conector o preposición colgante ("entre la carrera 84A y", "por una calle") -> frase incompleta (800–1500 ms)
    if (hasTrailingConnector) {
      return {
        state: TURN_STATES.INCOMPLETE_CLAUSE,
        waitMs: windows.incomplete_clause ?? DEFAULT_WINDOWS_MS.incomplete_clause,
        shouldHold: true,
        reason: 'trailing_connector'
      };
    }

    // 4. Pregunta clara y completa -> cierre rápido (300–500 ms)
    if (endsQuestion || (COMPLETE_QUESTION_RX.test(t) && words.length >= 3 && words.length <= 16)) {
      return {
        state: TURN_STATES.COMPLETE_SHORT_QUESTION,
        waitMs: windows.complete_short_question ?? DEFAULT_WINDOWS_MS.complete_short_question,
        shouldHold: false,
        reason: 'complete_question'
      };
    }

    // 5. Apertura de trayecto/intención sin pregunta o remate ("Quiero llegar a la Universidad de los Andes")
    //    Es probable que el usuario esté tomando aire para añadir "...por una calle principal, ¿hay afectación?"
    if (OPENING_WITHOUT_GOAL_RX.test(t) && !/\b(afectacion|cierre|cortes|danos|huecos|novedades|incendio|accidente|semaforo|reportar)\b/.test(t)) {
      return {
        state: TURN_STATES.INCOMPLETE_CLAUSE,
        waitMs: windows.incomplete_clause ?? DEFAULT_WINDOWS_MS.incomplete_clause,
        shouldHold: true,
        reason: 'opening_clause_may_continue'
      };
    }

    // 6. Comando directo completo tras autocorrección o simple ("Muéstrame Engativá")
    if (DIRECT_COMPLETE_CMD_RX.test(t) && words.length >= 2) {
      return {
        state: words.length <= 5 ? TURN_STATES.COMPLETE_SHORT_QUESTION : TURN_STATES.COMPLETE_NORMAL,
        waitMs: words.length <= 5
          ? (windows.complete_short_question ?? DEFAULT_WINDOWS_MS.complete_short_question)
          : (windows.complete_normal ?? DEFAULT_WINDOWS_MS.complete_normal),
        shouldHold: false,
        reason: 'direct_command'
      };
    }

    // 7. Frase muy corta (1–2 palabras sueltas que no son sí/no/hola/gracias) -> pausa natural
    if (words.length <= 2 && !/^(si|no|hola|gracias|chao|adios|listo|dale|para|basta|silencio)$/.test(t)) {
      return {
        state: TURN_STATES.NATURAL_PAUSE,
        waitMs: windows.natural_pause ?? DEFAULT_WINDOWS_MS.natural_pause,
        shouldHold: true,
        reason: 'very_short_fragment'
      };
    }

    return {
      state: TURN_STATES.COMPLETE_NORMAL,
      waitMs: windows.complete_normal ?? DEFAULT_WINDOWS_MS.complete_normal,
      shouldHold: false,
      reason: 'complete_statement'
    };
  }

  /**
   * Limpia vacilaciones internas y resuelve autocorrecciones explícitas sin inventar nada.
   * Ejemplos:
   * - "Muéstrame Kennedy... no, perdón, Engativá" -> "Muéstrame Engativá" (discarded: "Kennedy")
   * - "Necesito pasar por la avenida Suba entre la carrera 84A y espera la 84C" -> "Necesito pasar por la avenida Suba entre la carrera 84A y la 84C"
   */
  function resolveSelfCorrections(rawText) {
    const original = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!original) return { text: '', raw: '', repaired: false, discarded: [] };

    const discarded = [];
    let out = original
      .replace(/\.{2,}|…/g, ' ')
      .replace(/\b(eh+|em+|mm+|mmm+|este|o sea)\b[,.]?\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Patrón A: "<prefijo> <entidad_previa>, no, perdón, <entidad_nueva>"
    const pivotRx = /^(.+?)\s+((?!no\b)[A-ZÁÉÍÓÚÑa-záéíóúñ0-9]+(?:\s+(?!no\b)[A-ZÁÉÍÓÚÑa-záéíóúñ0-9]+)?)[,\s]+(?:no[,\s]+(?:perd[oó]n|mejor dicho|digo|quise decir|espera)|perd[oó]n|mejor dicho|quise decir)[,\s]+(.+)$/i;
    const mPivot = out.match(pivotRx);
    if (mPivot) {
      const prefijo = mPivot[1].trim();
      const descartado = mPivot[2].trim();
      const reemplazo = mPivot[3].trim();
      if (reemplazo.length >= 2) {
        discarded.push(descartado);
        out = `${prefijo} ${reemplazo}`.replace(/\s+/g, ' ').trim();
      }
    }

    // Patrón B: vacilación "espera / espérate / a ver" en medio de una especificación ("entre la carrera 84A y espera la 84C")
    out = out
      .replace(/\b(?:bueno|a ver)[,\s]+(?:a ver[,\s]+)?/gi, '')
      .replace(/\b(?:y|o|entre|en|la|el)\s+(?:espera|esp[eé]rate|digo|perd[oó]n)[,\s]+/gi, (m) => m.split(/\s+/)[0] + ' ')
      .replace(/\s+([?,!.])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      text: out || original,
      raw: original,
      repaired: out !== original,
      discarded
    };
  }

  /**
   * Fusiona un nuevo segmento en el texto acumulado evitando duplicación de prefijos/solapamientos STT.
   */
  function mergeSegmentText(existing, incoming) {
    const a = String(existing || '').trim();
    const b = String(incoming || '').trim();
    if (!a) return b;
    if (!b) return a;

    const na = norm(a);
    const nb = norm(b);
    if (na === nb) return b.length >= a.length ? b : a;
    // Si el STT reenvió una revisión completa expandida que ya incluye `a`, reemplazar limpiamente
    if (nb.startsWith(na)) return b;
    if (na.endsWith(nb)) return a;

    // Detectar solapamiento de las últimas 1–5 palabras de `a` con las primeras de `b`
    const wa = a.split(/\s+/);
    const wb = b.split(/\s+/);
    const maxOv = Math.min(5, wa.length, wb.length);
    for (let k = maxOv; k >= 1; k -= 1) {
      const tailA = norm(wa.slice(-k).join(' '));
      const headB = norm(wb.slice(0, k).join(' '));
      if (tailA && tailA === headB) {
        return [...wa, ...wb.slice(k)].join(' ');
      }
    }

    const sep = /[?.!…]$/.test(a) ? ' ' : (b.startsWith('¿') ? '. ' : ' ');
    return `${a}${sep}${b}`.replace(/\s+/g, ' ').trim();
  }

  /**
   * TurnAggregator: gestiona turnos completos con pausas humanas, revisiones STT,
   * espera adaptativa, preprocesamiento especulativo de bajo riesgo y cancelación limpia.
   */
  function createTurnAggregator({
    windows = DEFAULT_WINDOWS_MS,
    onUpdate = () => {},
    onSpeculative = () => {},
    onCommit = () => {},
    onCancelSpeculative = () => {},
    clock = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout
  } = {}) {
    let turnSeq = 0;
    let activeTurnId = null;
    let committedText = '';
    let activePartial = '';
    let segments = [];
    let commitTimer = null;
    let specTimer = null;
    let lastSpeechTs = 0;
    let speechInProgress = false;
    let pendingAudioCount = 0;
    let lastClassification = null;

    function ensureTurn() {
      if (!activeTurnId) {
        activeTurnId = `uturn_${++turnSeq}_${clock()}`;
        committedText = '';
        activePartial = '';
        segments = [];
      }
      return activeTurnId;
    }

    function currentCombinedText() {
      if (committedText && activePartial) return mergeSegmentText(committedText, activePartial);
      return committedText || activePartial || '';
    }

    function clearTimers() {
      if (commitTimer) { clearTimer(commitTimer); commitTimer = null; }
      if (specTimer) { clearTimer(specTimer); specTimer = null; }
    }

    function scheduleCommit() {
      if (commitTimer) { clearTimer(commitTimer); commitTimer = null; }
      if (speechInProgress || pendingAudioCount > 0) return;

      const combined = currentCombinedText();
      if (!combined) return;
      const cls = classifyTurnState(combined, { windows, speechActive: speechInProgress });
      lastClassification = cls;

      // Descontar tiempo ya transcurrido desde el último fin de habla (ej. latencia de /api/stt)
      // para NO sumar esperas artificiales cuando la frase ya está completa.
      const elapsedSinceSpeech = lastSpeechTs ? Math.max(0, clock() - lastSpeechTs) : 0;
      const remainingMs = cls.shouldHold
        ? Math.max(250, cls.waitMs - Math.min(elapsedSinceSpeech, cls.waitMs * 0.5))
        : Math.max(40, cls.waitMs - elapsedSinceSpeech);

      commitTimer = setTimer(() => {
        commitTimer = null;
        if (speechInProgress || pendingAudioCount > 0) return;
        flush();
      }, remainingMs);
    }

    function scheduleSpeculative() {
      if (specTimer) clearTimer(specTimer);
      const snapshot = currentCombinedText();
      const tid = activeTurnId;
      if (!snapshot || snapshot.length < 8) return;
      specTimer = setTimer(() => {
        specTimer = null;
        if (tid !== activeTurnId) return;
        const resolved = resolveSelfCorrections(currentCombinedText());
        onSpeculative({ turnId: tid, text: resolved.text, raw: resolved.raw });
      }, 220);
    }

    function notifySpeechStart() {
      ensureTurn();
      speechInProgress = true;
      if (commitTimer) {
        clearTimer(commitTimer);
        commitTimer = null;
      }
      onCancelSpeculative(activeTurnId);
    }

    function notifySpeechEnd({ audioPending = false } = {}) {
      speechInProgress = false;
      lastSpeechTs = clock();
      if (audioPending) {
        pendingAudioCount += 1;
      } else {
        scheduleCommit();
      }
    }

    function notifyAudioRejected() {
      if (pendingAudioCount > 0) pendingAudioCount -= 1;
      if (!speechInProgress && pendingAudioCount === 0 && currentCombinedText()) {
        scheduleCommit();
      }
    }

    function pushSegment(text, { isFinal = true, fromAudioQueue = false } = {}) {
      if (fromAudioQueue && pendingAudioCount > 0) pendingAudioCount -= 1;
      const clean = String(text || '').trim();
      if (!clean) {
        if (!speechInProgress && pendingAudioCount === 0 && currentCombinedText()) scheduleCommit();
        return null;
      }

      const tid = ensureTurn();
      if (!lastSpeechTs) lastSpeechTs = clock();

      if (isFinal) {
        committedText = mergeSegmentText(committedText, clean);
        activePartial = '';
        segments.push({ seq: segments.length, text: clean, isFinal: true, ts: clock() });
      } else {
        activePartial = clean;
      }

      const combined = currentCombinedText();
      const cls = classifyTurnState(combined, { windows, speechActive: speechInProgress });
      lastClassification = cls;

      onUpdate({
        turnId: tid,
        text: combined,
        isFinal,
        classification: cls,
        segmentsCount: segments.length
      });

      scheduleSpeculative();
      if (isFinal && !speechInProgress && pendingAudioCount === 0) {
        scheduleCommit();
      }
      return { turnId: tid, text: combined, classification: cls };
    }

    function flush() {
      clearTimers();
      const combined = currentCombinedText();
      const tid = activeTurnId;
      const segs = segments.slice();
      const cls = lastClassification || classifyTurnState(combined, { windows });

      activeTurnId = null;
      committedText = '';
      activePartial = '';
      segments = [];
      lastSpeechTs = 0;
      speechInProgress = false;
      pendingAudioCount = 0;
      lastClassification = null;

      if (!combined) return null;
      const resolved = resolveSelfCorrections(combined);
      const payload = {
        turnId: tid,
        text: resolved.text,
        rawText: resolved.raw,
        repaired: resolved.repaired,
        discarded: resolved.discarded,
        segments: segs,
        classification: cls
      };
      onCommit(payload);
      return payload;
    }

    function reset(reason = 'reset') {
      const prevId = activeTurnId;
      clearTimers();
      activeTurnId = null;
      committedText = '';
      activePartial = '';
      segments = [];
      lastSpeechTs = 0;
      speechInProgress = false;
      pendingAudioCount = 0;
      lastClassification = null;
      if (prevId) onCancelSpeculative(prevId, reason);
    }

    return {
      notifySpeechStart,
      notifySpeechEnd,
      notifyAudioRejected,
      pushSegment,
      flush,
      reset,
      get activeTurnId() { return activeTurnId; },
      get pendingText() { return currentCombinedText(); },
      get classification() { return lastClassification; },
      get isAccumulating() { return Boolean(activeTurnId && (speechInProgress || pendingAudioCount > 0 || commitTimer)); }
    };
  }

  return {
    TURN_STATES,
    DEFAULT_WINDOWS_MS,
    CircularAudioBuffer,
    classifyTurnState,
    resolveSelfCorrections,
    mergeSegmentText,
    createTurnAggregator
  };
});
