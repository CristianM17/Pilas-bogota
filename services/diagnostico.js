// Observabilidad, métricas operativas y control de costos para Pilas Bogotá / SERAPH.
// Accesible únicamente desde el panel técnico de diagnóstico (con token o localhost).

const PRECIOS_POR_MILLON = {
  'gemini-3.5-flash-lite': { entrada: 0.075, salida: 0.30 },
  'gemini-3.1-flash-lite': { entrada: 0.05, salida: 0.20 },
  'gemini-2.5-flash': { entrada: 0.15, salida: 0.60 },
  'gemini-3.6-flash': { entrada: 0.15, salida: 0.60 },
  'gemini-3.8-flash': { entrada: 0.30, salida: 1.20 },
  'gemini-3.5-transcribe': { entrada: 0.10, salida: 0.30 },
  'gemini-embedding-2': { entrada: 0.02, salida: 0.0 },
  'gpt-4o-mini': { entrada: 0.15, salida: 0.60 }
};

function estimarCostoUsd(modelo, tokensEntrada = 0, tokensSalida = 0) {
  const clave = Object.keys(PRECIOS_POR_MILLON).find((k) => String(modelo || '').startsWith(k));
  const tarifa = PRECIOS_POR_MILLON[clave] || { entrada: 0.10, salida: 0.30 };
  return Number((((tokensEntrada * tarifa.entrada) + (tokensSalida * tarifa.salida)) / 1_000_000).toFixed(6));
}

function resumenLatencia(muestras) {
  if (!muestras.length) return { muestras: 0, promedioMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  const ordenadas = [...muestras].sort((a, b) => a - b);
  const suma = ordenadas.reduce((a, b) => a + b, 0);
  const idx = (p) => ordenadas[Math.min(ordenadas.length - 1, Math.floor(ordenadas.length * p))];
  return {
    muestras: ordenadas.length,
    promedioMs: Math.round(suma / ordenadas.length),
    p50Ms: Math.round(idx(0.5)),
    p95Ms: Math.round(idx(0.95)),
    maxMs: Math.round(ordenadas[ordenadas.length - 1])
  };
}

function crearDiagnostico({ reloj = Date.now } = {}) {
  const inicio = new Date(reloj()).toISOString();
  const latencias = { stt: [], gemini: [], herramientas: [], tts: [] };
  const contadores = {
    incidentesAdquiridos: 0,
    incidentesDescartados: 0,
    registrosDuplicados: 0,
    erroresGeolocalizacion: 0,
    erroresStt: 0,
    erroresGemini: 0,
    erroresTts: 0,
    llamadasGemini: 0,
    llamadasHerramientas: 0,
    busquedasWeb: 0,
    minutosAudioStt: 0,
    tokensEntrada: 0,
    tokensSalida: 0,
    costoEstimadoUsd: 0
  };
  const fuentes = new Map();
  const registrosAcciones = [];
  const erroresRecientes = [];

  function empujar(lista, valor, limite = 200) {
    lista.push(valor);
    if (lista.length > limite) lista.shift();
  }

  function registrarLatencia(tipo, ms) {
    if (!latencias[tipo] || !Number.isFinite(ms) || ms < 0) return;
    empujar(latencias[tipo], ms, 200);
  }

  function registrarGemini({ modelo, ms, tokensEntrada = 0, tokensSalida = 0, ok = true, error = '' }) {
    contadores.llamadasGemini += 1;
    if (Number.isFinite(ms)) registrarLatencia('gemini', ms);
    if (ok) {
      contadores.tokensEntrada += Number(tokensEntrada) || 0;
      contadores.tokensSalida += Number(tokensSalida) || 0;
      contadores.costoEstimadoUsd = Number((contadores.costoEstimadoUsd + estimarCostoUsd(modelo, tokensEntrada, tokensSalida)).toFixed(6));
    } else {
      contadores.erroresGemini += 1;
      registrarError('gemini', `${modelo || 'desconocido'}: ${error || 'error'}`);
    }
  }

  function registrarHerramienta({ nombre, ms, ok = true, error = '' }) {
    contadores.llamadasHerramientas += 1;
    if (Number.isFinite(ms)) registrarLatencia('herramientas', ms);
    empujar(registrosAcciones, {
      en: new Date(reloj()).toISOString(),
      herramienta: nombre,
      ms: Math.round(ms || 0),
      ok: Boolean(ok),
      error: ok ? '' : String(error || '').slice(0, 140)
    }, 120);
  }

  function registrarStt({ proveedor, ms, duracionSeg = 0, ok = true, error = '' }) {
    if (Number.isFinite(ms)) registrarLatencia('stt', ms);
    if (duracionSeg > 0) contadores.minutosAudioStt = Number((contadores.minutosAudioStt + duracionSeg / 60).toFixed(4));
    if (!ok) {
      contadores.erroresStt += 1;
      registrarError('stt', `${proveedor || 'stt'}: ${error || 'error'}`);
    }
  }

  function registrarTts({ proveedor, ms, ok = true, error = '' }) {
    if (Number.isFinite(ms)) registrarLatencia('tts', ms);
    if (!ok) {
      contadores.erroresTts += 1;
      registrarError('tts', `${proveedor || 'tts'}: ${error || 'error'}`);
    }
  }

  function registrarFuente(id, estado) {
    const previa = fuentes.get(id) || {
      id,
      nombre: estado.nombre || id,
      tipo: estado.tipo || 'externa',
      oficial: Boolean(estado.oficial),
      conectada: false,
      ultimaActualizacion: null,
      ultimoIntento: null,
      ultimoError: null,
      latenciaMs: null,
      registrosUltimoCiclo: 0,
      fallosConsecutivos: 0
    };
    fuentes.set(id, { ...previa, ...estado, ultimoIntento: new Date(reloj()).toISOString() });
  }

  function registrarError(modulo, detalle) {
    empujar(erroresRecientes, {
      en: new Date(reloj()).toISOString(),
      modulo,
      detalle: String(detalle || '').slice(0, 220)
    }, 80);
  }

  function incrementar(campo, delta = 1) {
    if (campo in contadores) contadores[campo] += delta;
  }

  function estadoFuentes() {
    return [...fuentes.values()].map((f) => ({ ...f }));
  }

  function resumen({ storeResumen = null, iaEstado = null } = {}) {
    const listaFuentes = estadoFuentes();
    return {
      iniciadoEn: inicio,
      horaServidor: new Date(reloj()).toISOString(),
      zonaHorariaUsuario: 'America/Bogota',
      fuentesConectadas: listaFuentes.filter((f) => f.conectada),
      fuentesDesconectadas: listaFuentes.filter((f) => !f.conectada),
      fuentes: listaFuentes,
      incidentes: storeResumen || {},
      metricas: {
        ...contadores,
        latenciaStt: resumenLatencia(latencias.stt),
        latenciaGemini: resumenLatencia(latencias.gemini),
        latenciaHerramientas: resumenLatencia(latencias.herramientas),
        latenciaTts: resumenLatencia(latencias.tts)
      },
      ia: iaEstado || {},
      ultimasAcciones: registrosAcciones.slice(-25).reverse(),
      erroresRecientes: erroresRecientes.slice(-20).reverse()
    };
  }

  return {
    registrarLatencia,
    registrarGemini,
    registrarHerramienta,
    registrarStt,
    registrarTts,
    registrarFuente,
    registrarError,
    incrementar,
    estadoFuentes,
    resumen
  };
}

module.exports = { crearDiagnostico, estimarCostoUsd };
