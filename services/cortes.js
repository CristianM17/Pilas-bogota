// Cortes programados de agua y luz. Fuente: Elsu (no oficial), que lee a la Alcaldía de Bogotá.
const fs = require('fs/promises');
const { buscarPorNombre } = require('./localidades');

// La misma información se puede pedir por MCP (vía principal) o por la API (respaldo).
const URL_CORTES = 'https://elsu.app/v1/bogota/outages';
const URL_MCP = 'https://elsu.app/mcp';
const DURACION_CACHE_MS = 5 * 60 * 1000;
const REINTENTO_TRAS_ERROR_MS = 5 * 1000;
const INTENTOS = 3;
const PAUSA_ENTRE_INTENTOS_MS = 700;
const TIEMPO_MAXIMO_MS = 12 * 1000;

const SERVICIOS = { water: 'agua', power: 'luz' };

function enlaceSeguro(url) {
  return typeof url === 'string' && url.startsWith('https://') ? url : null;
}

function estadoSegunHora(inicio, fin, ahora) {
  if (fin && Date.parse(fin) <= ahora) return 'finalizado';
  if (inicio && Date.parse(inicio) > ahora) return 'programado';
  return 'en curso';
}

// Deja solo las 20 localidades y descarta los cortes que ya terminaron.
function transformar(respuesta, ahora = Date.now()) {
  const lista = Array.isArray(respuesta && respuesta.outages) ? respuesta.outages : [];
  const cortes = [];
  for (const corte of lista) {
    const localidad = buscarPorNombre(corte.district);
    const servicio = SERVICIOS[corte.utility];
    if (!localidad || !servicio) continue;
    const estado = estadoSegunHora(corte.startsAt, corte.endsAt, ahora);
    if (estado === 'finalizado') continue;
    cortes.push({
      id: String(corte.id),
      localidad: localidad.codigo,
      nombreLocalidad: localidad.nombre,
      servicio,
      estado,
      inicio: corte.startsAt || null,
      fin: corte.endsAt || null,
      proveedor: corte.provider || null,
      enlace: enlaceSeguro(corte.sourceUrl),
      barrios: (corte.neighbourhoods || []).map((b) => b && b.name).filter(Boolean)
    });
  }
  return cortes.sort((a, b) => Date.parse(a.inicio || 0) - Date.parse(b.inicio || 0));
}

function crearServicio({ pedir = fetch, reloj = Date.now, archivo = null, pausa = PAUSA_ENTRE_INTENTOS_MS, usarMcp = false } = {}) {
  let cache = null; // { respuesta, consultado, via }
  let ultimoError = 0;
  let enCurso = null;

  async function leer(url, opciones) {
    const res = await pedir(url, { ...opciones, signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS) });
    if (!res.ok) throw new Error(`Elsu respondió ${res.status}`);
    return res.json();
  }

  function conLista(respuesta) {
    if (!respuesta || !Array.isArray(respuesta.outages)) throw new Error('Respuesta sin lista de cortes');
    return respuesta;
  }

  async function porMcp() {
    const mensaje = await leer(URL_MCP, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_outages', arguments: { city: 'bogota' } } })
    });
    const resultado = mensaje.result;
    if (!resultado || resultado.isError) throw new Error('El MCP de Elsu no entregó resultado');
    return conLista(resultado.structuredContent);
  }

  async function intentar() {
    if (usarMcp) {
      try {
        return { respuesta: await porMcp(), via: 'mcp' };
      } catch (error) {
        console.warn('MCP de Elsu no disponible, se usa la API:', error.message);
      }
    }
    return { respuesta: conLista(await leer(URL_CORTES)), via: 'api' };
  }

  // La red puede fallar de forma pasajera: se reintenta antes de darse por vencido.
  async function consultar() {
    for (let i = 1; i <= INTENTOS; i += 1) {
      try {
        cache = { ...await intentar(), consultado: reloj() };
        ultimoError = 0;
        if (archivo) await fs.writeFile(archivo, JSON.stringify(cache)).catch(() => {});
        return;
      } catch (error) {
        console.error(`No se pudieron consultar los cortes (intento ${i}):`, error.message);
        if (i < INTENTOS) await new Promise((r) => { setTimeout(r, pausa); });
      }
    }
    ultimoError = reloj();
  }

  // Tras un reinicio se parte de la última respuesta buena que se guardó.
  let recuperado = !archivo;
  async function recuperar() {
    if (recuperado) return;
    recuperado = true;
    try {
      cache = cache || JSON.parse(await fs.readFile(archivo, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('No se pudo leer la copia de cortes:', error.message);
    }
  }

  return async function obtener() {
    await recuperar();
    const ahora = reloj();
    const vencida = !cache || ahora - cache.consultado > DURACION_CACHE_MS;
    if (vencida && ahora - ultimoError > REINTENTO_TRAS_ERROR_MS) {
      enCurso = enCurso || consultar().finally(() => { enCurso = null; });
      await enCurso;
    }
    if (!cache) return { estado: 'error', consultado: null, cortes: [], fuentesCaidas: true };

    const cortes = transformar(cache.respuesta, reloj());
    const desactualizado = reloj() - cache.consultado > DURACION_CACHE_MS;
    const caidas = cache.respuesta.sourcesDown;
    return {
      // "vacio" nunca significa que no haya cortes, solo que la fuente no informa ninguno.
      estado: desactualizado ? 'desactualizado' : cortes.length ? 'ok' : 'vacio',
      consultado: new Date(cache.consultado).toISOString(),
      cortes,
      via: cache.via || 'api',
      fuentesCaidas: Array.isArray(caidas) ? caidas.length > 0 : Boolean(caidas)
    };
  };
}

module.exports = { crearServicio, transformar, URL_CORTES, URL_MCP };
