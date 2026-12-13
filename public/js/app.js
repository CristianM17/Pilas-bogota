// Pilas, Bogotá — Interfaz Map-First con Estado Geoespacial Centralizado (Secciones 84–99).
// - Mapa protagonista con panel izquierdo plegable/redimensionable (6 categorías compactas) y SERAPH acoplable
// - Marcadores 100 % interactivos en pane dedicado (sin destrucción de popups al hacer clic)
// - Tarjetas holográficas compactas ancladas al marcador + destello geoespacial breve (260 ms)
// - Sincronización estricta con SERAPH sin tarjetas obsoletas ni carreras asíncronas.
(function () {
  const $ = (id) => document.getElementById(id);
  const ACTUALIZAR_MS = 3 * 60 * 1000;

  let incidentes = [];
  let fuentesEstado = [];
  let ultimaActualizacion = null;
  let reportes = [];
  let subcategorias = [];
  let barrios = [];
  let barriosPromesa = null;
  let barrio = null;
  let fuente = '';
  let capaSeleccionada = '';
  let intensidadVisible = true;
  let infraVisible = false;
  let mapaExpandido = false;
  let demoMode = new URLSearchParams(window.location.search).get('demo') === '1';
  let ultimaVisitaPrevia = null;
  try {
    ultimaVisitaPrevia = localStorage.getItem('qp-ultima-visita') || null;
    localStorage.setItem('qp-ultima-visita', new Date().toISOString());
  } catch {}

  const gruposAbiertos = new Set(['movilidad', 'danos', 'agua']);
  const avisos = new Map();
  let firmaDatos = '';

  const CATEGORIAS_LEGACY = { agua: 'Agua', luz: 'Luz', danos: 'Daños' };
  const PANEL_CATEGORIAS = [
    { id: 'agua', nombre: 'Agua', color: '#0284c7', icono: '💧' },
    { id: 'electricidad', nombre: 'Electricidad', color: '#d97706', icono: '⚡' },
    { id: 'danos', nombre: 'Daños urbanos', color: '#9333ea', icono: '🚧' },
    { id: 'movilidad', nombre: 'Movilidad', color: '#ea580c', icono: '🚦' },
    { id: 'emergencias', nombre: 'Emergencias', color: '#dc2626', icono: '🚨' },
    { id: 'otras', nombre: 'Otras novedades', color: '#64748b', icono: '📍' }
  ];
  const COLOR_POR_PANEL = Object.fromEntries(PANEL_CATEGORIAS.map((c) => [c.id, c.color]));

  const nombres = new Map();
  const capasLocalidad = new Map();
  const marcadoresPorId = new Map();
  const incidentesPorId = new Map();

  let mapa = null;
  let marcasConteo = null;
  let puntos = null;
  let capaInfraestructura = null;
  let capaResaltado = null;
  let capaDestello = null;
  let navegadorDestacados = null;
  let limitesBogota = null;
  let prevSelectedId = null;

  const spatial = window.PilasSpatialState
    ? window.PilasSpatialState.createSpatialStateManager({
        onChange: ({ reason }) => {
          if (reason === 'manual_select' || reason === 'close_card' || reason === 'seraph_turn_applied') {
            document.dispatchEvent(new CustomEvent('qp-marcador-seleccionado', {
              detail: { selected_id: spatial.snapshot().manualSelectedIncidentId }
            }));
          }
        }
      })
    : null;

  const formatoFecha = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
  });
  const fecha = (valor) => (valor && Number.isFinite(Date.parse(valor)) ? formatoFecha.format(new Date(valor)) : 'sin hora');

  function relativo(valor) {
    if (!valor) return '';
    const ms = new Date(valor).getTime() - Date.now();
    if (!Number.isFinite(ms)) return '';
    const abs = Math.abs(Math.round(ms / 60000));
    const decir = (n, uno, varios) => `${ms < 0 ? 'hace' : 'en'} ${n} ${n === 1 ? uno : varios}`;
    if (abs < 1) return 'ahora';
    if (abs < 60) return decir(abs, 'min', 'min');
    const horas = Math.round(abs / 60);
    if (horas < 24) return decir(horas, 'h', 'h');
    return decir(Math.round(horas / 24), 'día', 'días');
  }

  const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  function crear(etiqueta, texto, clase) {
    const nodo = document.createElement(etiqueta);
    if (texto) nodo.textContent = texto;
    if (clase) nodo.className = clase;
    return nodo;
  }

  function panelCatDe(inc) {
    if (inc.panel_category && COLOR_POR_PANEL[inc.panel_category]) return inc.panel_category;
    const c = String(inc.category || '').toLowerCase();
    if (['water_outage', 'pipe_damage', 'water_leak', 'sewer_blocked'].includes(c)) return 'agua';
    if (['power_outage', 'electrical_hazard', 'cable_down'].includes(c)) return 'electricidad';
    if (['road_closure', 'traffic_light', 'traffic_accident', 'transit_disruption'].includes(c)) return 'movilidad';
    if (['fire', 'gas_leak', 'emergency', 'landslide', 'flood', 'heavy_rain_alert', 'river_level_alert', 'wind_alert'].includes(c)) return 'emergencias';
    if (['pothole', 'road_damage', 'infrastructure_damage', 'fallen_tree', 'roadworks'].includes(c)) return 'danos';
    if (inc.ui_category === 'agua') return 'agua';
    if (inc.ui_category === 'luz') return 'electricidad';
    return 'otras';
  }

  function dispositivo() {
    try {
      let id = localStorage.getItem('qp-dispositivo');
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
        localStorage.setItem('qp-dispositivo', id);
      }
      return id;
    } catch { return ''; }
  }

  function sesion() {
    try { return localStorage.getItem('qp-sesion') || ''; } catch { return ''; }
  }

  async function leer(ruta, cuerpo, progreso, signalExterno) {
    const opciones = cuerpo ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dispositivo': dispositivo(), 'X-Sesion': sesion() },
      body: JSON.stringify(cuerpo)
    } : { headers: { 'X-Dispositivo': dispositivo(), 'X-Sesion': sesion() } };
    if (progreso && window.TextDecoderStream) opciones.headers.Accept = 'application/x-ndjson';
    if (signalExterno) opciones.signal = signalExterno;
    else if (ruta === 'api/asistente' && window.AbortSignal?.timeout) opciones.signal = AbortSignal.timeout(25000);

    const sinConexion = () => Object.assign(new Error('Se interrumpió la conexión con Pilas.'), { codigo: 'SIN_CONEXION' });
    const res = await fetch(ruta, opciones).catch((e) => {
      if (e?.name === 'AbortError') throw e;
      throw sinConexion();
    });

    if (res.ok && res.headers.get('Content-Type')?.includes('application/x-ndjson')) {
      const lector = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let pendiente = '';
      let resultadoFinal = null;
      while (true) {
        const { done, value } = await lector.read().catch((e) => {
          if (e?.name === 'AbortError') throw e;
          throw sinConexion();
        });
        if (done) break;
        const lineas = (pendiente + value).split('\n');
        pendiente = lineas.pop();
        for (const linea of lineas) {
          if (!linea.trim()) continue;
          const evento = JSON.parse(linea);
          if (evento.error) throw new Error(evento.error);
          if (evento.resultado) resultadoFinal = evento.resultado;
          else progreso?.(evento);
        }
      }
      if (pendiente.trim()) {
        const evento = JSON.parse(pendiente);
        if (evento.error) throw new Error(evento.error);
        if (evento.resultado) resultadoFinal = evento.resultado;
      }
      if (resultadoFinal) return resultadoFinal;
      throw sinConexion();
    }

    const bannerOff = $('banner-offline');
    if (res.headers.get('X-Pilas-Cache') === 'stale') {
      if (bannerOff) {
        $('banner-offline-titulo').textContent = 'Datos en caché (sin conexión):';
        $('banner-offline-texto').textContent = 'mostrando la última información guardada en este dispositivo. No corresponde a tiempo real.';
        bannerOff.hidden = false;
      }
    } else if (bannerOff && navigator.onLine !== false && ruta.startsWith('api/incidentes')) {
      bannerOff.hidden = true;
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'No se pudo completar la solicitud.');
    return json;
  }

  const categoriaElegida = () => document.querySelector('input[name="categoria"]:checked')?.value || '';
  const mostrarCat = (inc) => {
    const sel = categoriaElegida();
    if (!sel) return true;
    return inc.ui_category === sel || panelCatDe(inc) === sel;
  };

  function mismoBarrio(nombre) {
    if (!barrio) return true;
    const sinArt = (t) => sinTildes(t).replace(/^(el|la|los|las)\s+/, '');
    const a = sinArt(nombre);
    const b = sinArt(barrio.nombre);
    return Boolean(a) && (a.includes(b) || b.includes(a));
  }

  function incidenteCoincideZona(inc, { ignorarLocalidad = false } = {}) {
    const loc = ignorarLocalidad ? '' : $('f-localidad').value;
    if (loc && inc.location?.locality_code !== loc) return false;
    if (!ignorarLocalidad && barrio) {
      const b = inc.location?.neighborhood || '';
      const txt = `${inc.title || ''} ${inc.description || ''}`;
      if (!mismoBarrio(b) && !sinTildes(txt).includes(sinTildes(barrio.nombre))) return false;
    }
    return true;
  }

  function incidenteCoincideFuente(inc) {
    if (!fuente) return true;
    if (fuente === 'reportes') return ['citizen_report', 'demo'].includes(inc.source?.type);
    if (fuente === 'cortes') return !['citizen_report', 'demo'].includes(inc.source?.type);
    return inc.source?.type === fuente;
  }

  function incidentesFiltrados({ ignorarLocalidad = false, ignorarCategoria = false } = {}) {
    return incidentes.filter((inc) =>
      (ignorarCategoria || mostrarCat(inc)) &&
      (!capaSeleccionada || inc.layer === capaSeleccionada) &&
      incidenteCoincideFuente(inc) &&
      incidenteCoincideZona(inc, { ignorarLocalidad })
    );
  }

  // ---------- Animación de destello geoespacial breve (150–300 ms, sin parpadeo infinito — Sección 90) ----------
  function lanzarDestelloGeoespacial(lat, lng, color = '#38bdf8') {
    if (!mapa || !capaDestello || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    capaDestello.clearLayers();
    const icono = L.divIcon({
      className: 'seraph-geo-flash-wrap',
      html: `<span class="seraph-geo-flash" style="--flash-color:${color}"></span>`,
      iconSize: [44, 44],
      iconAnchor: [22, 22]
    });
    const m = L.marker([lat, lng], { icon: icono, interactive: false, pane: 'pulsePane' }).addTo(capaDestello);
    setTimeout(() => {
      if (capaDestello?.hasLayer(m)) capaDestello.removeLayer(m);
    }, 340);
  }

  // ---------- Tarjeta compacta en móvil angosto (< 640 px) o popup anclado en escritorio (Secciones 88 y 99) ----------
  function ocultarTarjetaMovil() {
    const box = $('mobile-incident-card');
    if (box) { box.hidden = true; box.replaceChildren(); }
  }

  function mostrarTarjetaMovil(inc) {
    const box = $('mobile-incident-card');
    if (!box || !window.SeraphGeoCards) return;
    const pinned = spatial?.snapshot().pinnedCardIds.includes(inc.incident_id) || false;
    const card = window.SeraphGeoCards.construirTarjeta(inc, {
      compact: true,
      pinned,
      onTogglePin: (item) => spatial ? spatial.togglePin(item.incident_id) : false,
      onAskSeraph: (item) => {
        ocultarTarjetaMovil();
        document.dispatchEvent(new CustomEvent('qp-preguntar-incidente', { detail: { incident: item } }));
      },
      onClose: (item) => {
        ocultarTarjetaMovil();
        spatial?.closeCard(item.incident_id);
        actualizarEstiloSeleccionado(null);
      }
    });
    box.replaceChildren(card);
    box.hidden = false;
  }

  function estiloDeMarcador(inc, seleccionado) {
    const pCat = panelCatDe(inc);
    const color = COLOR_POR_PANEL[pCat] || '#9333ea';
    const esOficial = Boolean(inc.source?.official);
    const esAprox = inc.location?.precision !== 'exact';
    const esDemo = Boolean(inc.is_test_data);
    const z = mapa ? mapa.getZoom() : 12;
    const baseRadius = z >= 14 ? 8.5 : (z >= 12.5 ? 7 : 6);

    if (esAprox) {
      return {
        color: seleccionado ? '#ffffff' : color,
        weight: seleccionado ? 3 : 1.5,
        dashArray: esOficial ? null : '5 4',
        fillColor: color,
        fillOpacity: seleccionado ? 0.34 : (esDemo ? 0.12 : 0.16)
      };
    }
    return {
      radius: seleccionado ? baseRadius + 3.5 : baseRadius,
      color: seleccionado ? '#38bdf8' : (esOficial ? '#0f172a' : '#ffffff'),
      weight: seleccionado ? 3.5 : (esOficial ? 2 : 1.8),
      dashArray: esOficial ? null : '3 2',
      fillColor: color,
      fillOpacity: esDemo ? 0.65 : 0.94
    };
  }

  function actualizarEstiloSeleccionado(nuevoId) {
    if (prevSelectedId && prevSelectedId !== nuevoId) {
      const prevCapa = marcadoresPorId.get(prevSelectedId);
      const prevInc = incidentesPorId.get(prevSelectedId);
      if (prevCapa && prevInc) prevCapa.setStyle(estiloDeMarcador(prevInc, false));
    }
    if (nuevoId) {
      const capa = marcadoresPorId.get(nuevoId);
      const inc = incidentesPorId.get(nuevoId);
      if (capa && inc) {
        capa.setStyle(estiloDeMarcador(inc, true));
        capa.bringToFront?.();
      }
    }
    prevSelectedId = nuevoId || null;
  }

  function construirContenidoPopup(inc) {
    if (!window.SeraphGeoCards) {
      const caja = crear('div');
      caja.append(crear('strong', inc.title), crear('p', inc.summary_brief || inc.description || ''));
      return caja;
    }
    const pinned = spatial?.snapshot().pinnedCardIds.includes(inc.incident_id) || false;
    return window.SeraphGeoCards.construirTarjeta(inc, {
      compact: true,
      pinned,
      onTogglePin: (item) => spatial ? spatial.togglePin(item.incident_id) : false,
      onAskSeraph: (item) => {
        spatial?.selectManualMarker(item);
        document.dispatchEvent(new CustomEvent('qp-preguntar-incidente', { detail: { incident: item } }));
      },
      onClose: (item) => {
        mapa?.closePopup();
        spatial?.closeCard(item.incident_id);
        actualizarEstiloSeleccionado(null);
      }
    });
  }

  /**
   * Selección interactiva de un marcador (clic/toque en mapa o en listado — Secciones 87, 88 y 90).
   * JAMÁS invoca pintarPuntos()/clearLayers(), garantizando que el popup anclado se abra el 100 % de las veces.
   */
  function seleccionarMarcador(inc, capa, { origin = 'manual', pan = false } = {}) {
    if (!inc) return;
    const pCat = panelCatDe(inc);
    const accent = COLOR_POR_PANEL[pCat] || '#38bdf8';

    if (origin === 'manual') {
      spatial?.selectManualMarker(inc);
    }
    actualizarEstiloSeleccionado(inc.incident_id);

    const lat = inc.location?.latitude;
    const lng = inc.location?.longitude;
    if (pan && mapa && Number.isFinite(lat) && Number.isFinite(lng)) {
      mapa.setView([lat, lng], Math.max(mapa.getZoom(), 14.2), { animate: true });
    }
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      lanzarDestelloGeoespacial(lat, lng, accent);
    }

    if (window.innerWidth < 640) {
      mapa?.closePopup();
      mostrarTarjetaMovil(inc);
    } else if (capa) {
      ocultarTarjetaMovil();
      capa.setPopupContent(construirContenidoPopup(inc));
      capa.openPopup();
    }
  }

  function resaltarIncidente(incidentId, { origin = 'seraph', pan = true } = {}) {
    const inc = incidentesPorId.get(incidentId) || incidentes.find((i) => i.incident_id === incidentId);
    if (!inc) return false;
    if (inc.location?.locality_code && $('f-localidad').value && $('f-localidad').value !== inc.location.locality_code) {
      elegir(inc.location.locality_code, { centrar: false });
    }
    let capa = marcadoresPorId.get(inc.incident_id);
    if (!capa && mapa) {
      // Si el zoom era bajo y el marcador exacto estaba agrupado, acercar para revelarlo
      const lat = inc.location?.latitude;
      const lng = inc.location?.longitude;
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        mapa.setView([lat, lng], Math.max(mapa.getZoom(), 13.8), { animate: false });
        pintarPuntos();
        capa = marcadoresPorId.get(inc.incident_id);
      }
    }
    seleccionarMarcador(inc, capa, { origin, pan });
    return true;
  }

  // ---------- Pintar marcadores en pane dedicado (`markersPane`, zIndex 460 > polígonos 350) ----------
  function pintarPuntos() {
    if (!mapa || !puntos) return;
    const popupAbierto = mapa._popup;
    const idPopupAbierto = popupAbierto?._source?._pilasIncidentId || null;

    puntos.clearLayers();
    marcadoresPorId.clear();

    const visibles = incidentesFiltrados();
    const zoom = mapa.getZoom();
    const mostrarTodos = Boolean($('f-localidad').value) || zoom >= 11.8 || visibles.length <= 45;
    const esMovil = window.innerWidth < 768;
    const bounds = esMovil && visibles.length > 90 ? mapa.getBounds().pad(0.15) : null;
    const selId = spatial?.snapshot().manualSelectedIncidentId || prevSelectedId;
    let pintados = 0;

    visibles.forEach((inc) => {
      const lat = inc.location?.latitude;
      const lng = inc.location?.longitude;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (!mostrarTodos && inc.location?.precision === 'exact' && inc.incident_id !== selId) return;
      if (bounds && inc.incident_id !== selId && !bounds.contains([lat, lng]) && pintados >= 90) return;
      pintados += 1;

      const esAprox = inc.location?.precision !== 'exact';
      const esSeleccionado = selId === inc.incident_id;
      const estilo = estiloDeMarcador(inc, esSeleccionado);

      const capa = esAprox
        ? L.circle([lat, lng], {
            ...estilo,
            radius: inc.location.precision === 'neighborhood' ? 380 : 680,
            pane: 'markersPane',
            interactive: true
          })
        : L.circleMarker([lat, lng], {
            ...estilo,
            pane: 'markersPane',
            interactive: true
          });

      capa._pilasIncidentId = inc.incident_id;
      capa.bindPopup(() => construirContenidoPopup(inc), {
        className: 'seraph-holo-popup',
        maxWidth: 300,
        minWidth: 245,
        closeButton: false,
        autoPanPaddingTopLeft: L.point(24, 96),
        autoPanPaddingBottomRight: L.point(24, 96)
      });

      capa.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        seleccionarMarcador(inc, capa, { origin: 'manual', pan: false });
      });

      capa.addTo(puntos);
      marcadoresPorId.set(inc.incident_id, capa);
    });

    if (idPopupAbierto && marcadoresPorId.has(idPopupAbierto) && window.innerWidth >= 640) {
      marcadoresPorId.get(idPopupAbierto).openPopup();
    }
  }

  // ---------- Panel izquierdo compacto de 6 categorías plegables (Sección 86) ----------
  function pintarCuentas() {
    const visiblesSinCat = incidentesFiltrados({ ignorarCategoria: true });
    const cuenta = { agua: 0, luz: 0, danos: 0 };
    visiblesSinCat.forEach((inc) => {
      if (inc.ui_category in cuenta) cuenta[inc.ui_category] += 1;
    });
    Object.entries(cuenta).forEach(([cat, n]) => { if ($(`n-${cat}`)) $(`n-${cat}`).textContent = n; });
    if ($('n-todo')) $('n-todo').textContent = visiblesSinCat.length;
  }

  function estadoCorto(op) {
    return {
      active: { txt: 'Activo', cls: 'st-active' },
      scheduled: { txt: 'Programado', cls: 'st-scheduled' },
      resolved: { txt: 'Resuelto', cls: 'st-resolved' },
      expired: { txt: 'Desactualizado', cls: 'st-stale' }
    }[op] || { txt: 'Seguimiento', cls: 'st-unknown' };
  }

  function filaCompactaIncidente(inc) {
    const btn = crear('button', '', 'nov-item-compact');
    btn.type = 'button';
    btn.dataset.incidentId = inc.incident_id;

    const top = crear('div', '', 'nov-item-top');
    top.append(crear('span', inc.title || 'Novedad urbana', 'nov-item-title'));
    const st = estadoCorto(inc.operational_status);
    top.append(crear('span', st.txt, `nov-mini-pill ${st.cls}`));

    const lugar = inc.location?.address || inc.location?.neighborhood || inc.location?.locality || 'Bogotá';
    const horaRef = inc.event_started_at || inc.published_at || inc.retrieved_at;
    const fuenteTag = inc.source?.official ? 'Oficial' : (inc.source?.type === 'citizen_report' ? 'Ciudadano' : 'Medio');
    const sub = crear('div', '', 'nov-item-sub');
    sub.append(
      crear('span', lugar, 'nov-item-loc'),
      crear('span', `${relativo(horaRef) || 'reciente'} · ${fuenteTag}`, 'nov-item-meta')
    );

    btn.append(top, sub);
    btn.addEventListener('click', () => {
      if (window.innerWidth < 992) $('panel-novedades')?.classList.remove('movil-abierto');
      resaltarIncidente(inc.incident_id, { origin: 'manual', pan: true });
    });
    return btn;
  }

  function pintarLista() {
    const todosZona = incidentesFiltrados();
    pintarCuentas();

    const zonaTxt = zona();
    const cat = categoriaElegida();
    $('viendo').replaceChildren(
      crear('strong', [fuente, cat ? (CATEGORIAS_LEGACY[cat] || cat).toLowerCase() : ''].filter(Boolean).join(' · ') || 'Toda la ciudad'),
      ' · ',
      crear('span', zonaTxt),
      demoMode ? crear('span', 'DEMO', 'chip chip-demo ms-1') : ''
    );
    $('quitar').hidden = !fuente && !cat && !barrio && !$('f-localidad').value;
    $('compartir').href = `https://wa.me/?text=${encodeURIComponent(`Pilas Bogotá — ${zonaTxt}: ${todosZona.length} novedades. ${window.location.href}`)}`;

    const contenedor = $('lista-categorias-6');
    if (!contenedor) return;
    contenedor.replaceChildren();

    const grupos = new Map(PANEL_CATEGORIAS.map((c) => [c.id, []]));
    for (const inc of todosZona) {
      const k = panelCatDe(inc);
      if (grupos.has(k)) grupos.get(k).push(inc);
      else grupos.get('otras').push(inc);
    }

    for (const catDef of PANEL_CATEGORIAS) {
      const items = grupos.get(catDef.id) || [];
      const activos = items.filter((i) => i.operational_status === 'active').length;
      const prog = items.filter((i) => i.operational_status === 'scheduled').length;
      const resumenTxt = !items.length
        ? 'Sin registros'
        : [activos ? `${activos} act.` : '', prog ? `${prog} prog.` : ''].filter(Boolean).join(' · ') || `${items.length} reg.`;

      const det = crear('details', '', `nov-cat-group cat-${catDef.id}`);
      det.open = gruposAbiertos.has(catDef.id) && items.length > 0;
      det.addEventListener('toggle', () => {
        if (det.open) gruposAbiertos.add(catDef.id);
        else gruposAbiertos.delete(catDef.id);
      });

      const sum = crear('summary', '', 'nov-cat-summary');
      const dot = crear('span', '', 'nov-cat-dot');
      dot.style.background = catDef.color;
      const left = crear('span', '', 'nov-cat-left');
      left.append(dot, crear('span', catDef.nombre, 'nov-cat-name'), crear('small', resumenTxt, 'nov-cat-status'));
      sum.append(left, crear('span', String(items.length), 'nov-cat-count'));
      det.append(sum);

      const body = crear('div', '', 'nov-cat-body');
      if (!items.length) {
        body.append(crear('p', `Sin novedades de ${catDef.nombre.toLowerCase()} en ${zonaTxt}.`, 'nov-cat-empty'));
      } else {
        const limite = 12;
        items.slice(0, limite).forEach((inc) => body.append(filaCompactaIncidente(inc)));
        if (items.length > limite) {
          const btnMas = crear('button', `Ver todos (${items.length})`, 'btn-ver-mas-cat');
          btnMas.type = 'button';
          btnMas.addEventListener('click', () => {
            body.replaceChildren(...items.map(filaCompactaIncidente));
          });
          body.append(btnMas);
        }
      }
      det.append(body);
      contenedor.append(det);
    }
  }

  // ---------- Pintado de mapa con saturación visual reducida (Sección 94) ----------
  function pintarMapa() {
    if (!mapa) return;
    marcasConteo.clearLayers();
    const conteo = new Map();
    incidentesFiltrados({ ignorarLocalidad: true }).forEach((inc) => {
      const code = inc.location?.locality_code;
      if (code) conteo.set(code, (conteo.get(code) || 0) + 1);
    });
    const elegida = $('f-localidad').value;
    capasLocalidad.forEach((capa, codigo) => {
      const n = conteo.get(codigo) || 0;
      const fillOp = !intensidadVisible
        ? (codigo === elegida ? 0.05 : 0)
        : (codigo === elegida ? 0.08 : (n ? Math.min(0.05 + n * 0.008, 0.16) : 0.02));
      capa.setStyle({
        color: codigo === elegida ? '#0f172a' : 'rgba(71, 85, 105, 0.48)',
        weight: codigo === elegida ? 2.5 : 1,
        fillColor: n ? '#dc2626' : '#64748b',
        fillOpacity: fillOp
      });
      capa.setTooltipContent(`${nombres.get(codigo)}: ${n ? `${n} novedad(es)` : 'sin novedades registradas'}`);
      if (n && !elegida && mapa.getZoom() < 11.8) {
        const icono = L.divIcon({ className: 'conteo conteo-suave', html: `<span>${n}</span>`, iconSize: [28, 28] });
        L.marker(capa.getBounds().getCenter(), { icon: icono, keyboard: false, pane: 'markersPane', title: `${nombres.get(codigo)}: ${n}` })
          .on('click', (e) => { L.DomEvent.stopPropagation(e); elegir(codigo); })
          .addTo(marcasConteo);
      }
    });
    pintarPuntos();
  }

  function pintarEstado() {
    const estado = $('estado');
    const conectadas = fuentesEstado.filter((f) => f.conectada).length;
    const totalFuentes = fuentesEstado.length;
    const hora = ultimaActualizacion ? fecha(ultimaActualizacion) : 'consultando…';
    estado.textContent = totalFuentes
      ? `Fuentes: ${conectadas}/${totalFuentes} · ${hora}`
      : `Actualizado: ${hora}`;
    estado.classList.toggle('problema', totalFuentes > 0 && conectadas === 0);
    $('reintentar').hidden = !(totalFuentes > 0 && conectadas === 0);
  }

  function pintar() {
    pintarEstado();
    pintarLista();
    pintarMapa();
  }

  function zona() {
    if (barrio) return `${barrio.nombre} (${nombres.get(barrio.localidad)})`;
    const codigo = $('f-localidad').value;
    return codigo ? nombres.get(codigo) : 'Bogotá';
  }

  function enfocar() {
    if (!mapa) return;
    const capa = capasLocalidad.get($('f-localidad').value);
    mapa.fitBounds(capa ? capa.getBounds() : limitesBogota, { padding: [14, 14] });
  }

  function guardarEnlace() {
    const url = new URL(window.location.href);
    const codigo = $('f-localidad').value;
    if (codigo) url.searchParams.set('localidad', codigo);
    else url.searchParams.delete('localidad');
    if (demoMode) url.searchParams.set('demo', '1');
    else url.searchParams.delete('demo');
    window.history.replaceState(null, '', url);
  }

  function actualizarUiDemo() {
    $('banner-demo').hidden = !demoMode;
    $('toggle-demo')?.setAttribute('aria-pressed', String(demoMode));
    if ($('toggle-demo')) $('toggle-demo').textContent = demoMode ? 'Demo: ON' : 'Modo demo';
  }

  function elegir(codigo, { conservarBarrio = false, centrar = true } = {}) {
    $('f-localidad').value = codigo;
    if (!conservarBarrio) {
      barrio = null;
      $('f-barrio').value = '';
    }
    spatial?.setLocality(codigo, codigo ? nombres.get(codigo) : 'Bogotá', barrio?.nombre || '');
    guardarEnlace();
    pintar();
    if (centrar) enfocar();
  }

  function aplicarVista({ localidad = '', barrio: nombre = '', categoria = '', limites = null, fuente: origen = '' }) {
    if ((localidad && !nombres.has(localidad)) || !['', 'cortes', 'reportes', 'noticias', 'oficial'].includes(origen)) return false;
    const radio = Array.from(document.getElementsByName('categoria')).find((r) => r.value === categoria);
    if (radio) radio.checked = true;
    fuente = origen;
    barrio = nombre ? { localidad, nombre } : null;
    $('f-barrio').value = nombre;
    elegir(localidad, { conservarBarrio: true, centrar: false });
    if (!mapa || !limitesBogota || (localidad && !capasLocalidad.has(localidad))) return false;
    const limitesZona = limites ? L.latLngBounds(limites) : capasLocalidad.get(localidad)?.getBounds() || limitesBogota;
    mapa.stop().fitBounds(limitesZona, { animate: false, padding: [18, 18] });
    return true;
  }

  // ---------- Sincronización estricta de eventos SERAPH -> Mapa (Secciones 91, 92 y 93) ----------
  function limpiarResaltadosVisuales({ preservePinned = true } = {}) {
    capaResaltado?.clearLayers();
    capaDestello?.clearLayers();
    navegadorDestacados?.limpiar();
    const pinned = spatial?.snapshot().pinnedCardIds || [];
    if (!preservePinned || !pinned.length) {
      mapa?.closePopup();
      ocultarTarjetaMovil();
      actualizarEstiloSeleccionado(null);
    }
  }

  function aplicarEventosMapa(events = [], extraIncidents = [], { queryId = null, turnSeq = null, replacesPrevious = false } = {}) {
    if (!Array.isArray(events) || !events.length) return false;
    if (spatial) {
      const sync = spatial.applySeraphTurn({ queryId, turnSeq, events, incidents: extraIncidents, replacesPrevious });
      if (!sync.applied) return false; // Respuesta asíncrona obsoleta ignorada (Prueba 5)
    }

    for (const i of (extraIncidents || [])) {
      if (i?.incident_id && !incidentesPorId.has(i.incident_id)) incidentesPorId.set(i.incident_id, i);
    }

    const debeLimpiar = replacesPrevious || events.some((e) => e?.type === 'map.clear.highlights' || e?.type === 'map.focus.locality' || e?.type === 'map.focus.road_segment');
    if (debeLimpiar) {
      limpiarResaltadosVisuales({ preservePinned: true });
    }

    let primaryCardId = null;
    let totalResaltados = [];

    for (const ev of events) {
      if (!ev || !ev.type) continue;
      if (ev.type === 'map.clear.highlights') {
        limpiarResaltadosVisuales({ preservePinned: ev.preserve_pinned !== false });
      } else if (ev.type === 'map.focus.locality') {
        if (ev.locality_code && nombres.has(ev.locality_code)) {
          $('f-localidad').value = ev.locality_code;
          guardarEnlace();
          pintar();
          if (!ev.poi) enfocar();
        }
        if (mapa && capaResaltado && ev.poi && Number.isFinite(ev.poi.lat) && Number.isFinite(ev.poi.lng)) {
          L.circleMarker([ev.poi.lat, ev.poi.lng], {
            radius: 11, color: '#38bdf8', weight: 3, fillColor: '#0284c7', fillOpacity: 0.35, pane: 'roadHighlightPane'
          }).bindTooltip(`${ev.poi.name}${ev.poi.address ? ` (${ev.poi.address})` : ''}`, { permanent: true, direction: 'top' }).addTo(capaResaltado);
          mapa.setView([ev.poi.lat, ev.poi.lng], 14.3, { animate: true });
          lanzarDestelloGeoespacial(ev.poi.lat, ev.poi.lng, '#38bdf8');
        }
      } else if (ev.type === 'map.focus.road_segment' && mapa && capaResaltado) {
        const coords = ev.geometry?.type === 'LineString' ? ev.geometry.coordinates : null;
        if (coords && coords.length >= 2) {
          const latLngs = coords.map(([lng, lat]) => [lat, lng]);
          const linea = L.polyline(latLngs, {
            color: '#fb923c', weight: 6, opacity: 0.9, dashArray: '10 6', pane: 'roadHighlightPane', className: 'seraph-road-segment'
          }).bindTooltip(`${ev.road_name}${ev.start_intersection ? ` (${ev.start_intersection}${ev.end_intersection ? ` — ${ev.end_intersection}` : ''})` : ''}`).addTo(capaResaltado);
          mapa.fitBounds(linea.getBounds(), { padding: [46, 46], maxZoom: 15 });
        } else if (ev.center && Number.isFinite(ev.center.lat) && Number.isFinite(ev.center.lng)) {
          mapa.setView([ev.center.lat, ev.center.lng], 14.2, { animate: true });
        }
      } else if (ev.type === 'map.highlight.incidents' && mapa && capaResaltado) {
        const ids = Array.isArray(ev.incident_ids) ? ev.incident_ids : [];
        totalResaltados = ids.map((id) => incidentesPorId.get(id)).filter(Boolean);
        for (const inc of totalResaltados) {
          if (!Number.isFinite(inc.location?.latitude) || !Number.isFinite(inc.location?.longitude)) continue;
          L.circleMarker([inc.location.latitude, inc.location.longitude], {
            radius: 14, color: '#38bdf8', weight: 2, fillColor: '#38bdf8', fillOpacity: 0.14, interactive: false, pane: 'roadHighlightPane'
          }).addTo(capaResaltado);
        }
      } else if (ev.type === 'map.highlight.incident' && ev.incident_id) {
        primaryCardId = ev.incident_id;
      } else if (ev.type === 'map.open.incident_details' && ev.incident_id) {
        primaryCardId = ev.incident_id;
      } else if (ev.type === 'map.show.incident_cards') {
        const ids = Array.isArray(ev.incident_ids) ? ev.incident_ids : [];
        const items = ids.map((id) => incidentesPorId.get(id)).filter(Boolean);
        if (items.length) {
          if (!totalResaltados.length) totalResaltados = items;
          if (!primaryCardId) primaryCardId = items[0].incident_id;
        }
      }
    }

    // Sección 93: abrir solo 1 tarjeta principal anclada en el mapa + navegador compacto para explorar las restantes
    if (primaryCardId) {
      setTimeout(() => resaltarIncidente(primaryCardId, { origin: 'seraph', pan: true }), 120);
    }
    const listaNav = spatial?.snapshot().seraphHighlightedItems || totalResaltados;
    if (listaNav.length > 1) {
      navegadorDestacados?.actualizar({ total: listaNav.length, index: 0, label: 'resaltadas por SERAPH' });
    } else {
      navegadorDestacados?.limpiar();
    }
    return true;
  }

  async function actualizarDatos({ forzar = false } = {}) {
    try {
      const q = demoMode ? '?demo=1' : '';
      const [canonico, listaRep, cats] = await Promise.all([
        leer(`api/incidentes${q}`),
        leer(`api/reportes${q}`),
        subcategorias.length ? null : leer('api/categorias')
      ]);
      if (cats) subcategorias = cats.subcategorias;
      const nuevaFirma = JSON.stringify([canonico.total, canonico.updated_at, demoMode, listaRep.reportes.length]);
      incidentes = canonico.incidents || [];
      incidentesPorId.clear();
      for (const i of incidentes) incidentesPorId.set(i.incident_id, i);
      fuentesEstado = canonico.sources || [];
      ultimaActualizacion = canonico.updated_at || new Date().toISOString();
      reportes = listaRep.reportes || [];

      if (forzar || nuevaFirma !== firmaDatos) {
        firmaDatos = nuevaFirma;
        pintar();
        document.dispatchEvent(new CustomEvent('qp-datos-actualizados', {
          detail: { total: incidentes.length, sources: fuentesEstado, updated_at: ultimaActualizacion, demo_mode: demoMode }
        }));
      }
    } catch (err) {
      $('estado').textContent = err.message || 'No se pudo actualizar.';
      $('estado').classList.add('problema');
      $('reintentar').hidden = false;
    }
  }

  function cargarBarrios() {
    if (barrios.length) return Promise.resolve(barrios);
    if (!barriosPromesa) {
      barriosPromesa = leer('api/barrios')
        .then((r) => {
          barrios = (r.barrios || []).map((b) => ({ ...b, clave: sinTildes(b.nombre) }));
          return barrios;
        })
        .catch(() => {
          barriosPromesa = null;
          return barrios;
        });
    }
    return barriosPromesa;
  }

  function iniciarBuscador() {
    const campo = $('f-barrio');
    const caja = $('sugerencias');
    let opciones = [];
    let activa = -1;
    const cerrar = () => { caja.hidden = true; campo.setAttribute('aria-expanded', 'false'); activa = -1; };
    const marcar = (i) => {
      activa = i;
      [...caja.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    };
    const escoger = (b) => { barrio = b; campo.value = b.nombre; cerrar(); elegir(b.localidad, { conservarBarrio: true }); };

    campo.addEventListener('focus', () => { cargarBarrios(); });
    campo.addEventListener('input', async () => {
      if (barrio) { barrio = null; pintar(); }
      const texto = sinTildes(campo.value);
      if (!texto) return cerrar();
      if (!barrios.length) await cargarBarrios();
      const empiezan = barrios.filter((b) => b.clave.startsWith(texto));
      const contienen = barrios.filter((b) => !b.clave.startsWith(texto) && b.clave.includes(texto));
      opciones = [...empiezan, ...contienen].slice(0, 8);
      caja.replaceChildren(...opciones.map((b, i) => {
        const li = crear('li', b.nombre);
        li.id = `sugerencia-${i}`;
        li.setAttribute('role', 'option');
        li.append(crear('small', nombres.get(b.localidad)));
        li.addEventListener('mousedown', (e) => e.preventDefault());
        li.addEventListener('click', () => escoger(b));
        return li;
      }));
      if (!opciones.length) caja.append(crear('li', 'No encontramos ese barrio. Prueba con la localidad.'));
      caja.hidden = false;
      campo.setAttribute('aria-expanded', 'true');
      marcar(opciones.length ? 0 : -1);
    });
    campo.addEventListener('keydown', (e) => {
      if (caja.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (opciones.length) marcar((activa + (e.key === 'ArrowDown' ? 1 : -1) + opciones.length) % opciones.length);
      } else if (e.key === 'Enter' && opciones[activa]) {
        e.preventDefault();
        escoger(opciones[activa]);
      } else if (e.key === 'Escape') cerrar();
    });
    campo.addEventListener('blur', cerrar);
  }

  function cercaDeMi() {
    const decir = (texto) => { $('cerca-estado').textContent = texto; };
    const sinPermiso = () => decir('No se pudo leer tu ubicación.');
    if (!navigator.geolocation) return sinPermiso();
    decir('Ubicando…');
    navigator.geolocation.getCurrentPosition(async (p) => {
      try {
        const z = await leer('api/zona', { lat: p.coords.latitude, lng: p.coords.longitude });
        if (!z.localidad) return decir('Tu ubicación está fuera de Bogotá.');
        elegir(z.localidad);
        const nombre = nombres.get(z.localidad);
        decir(z.barrio ? `Estás en ${z.barrio} (${nombre}).` : `Estás en ${nombre}.`);
      } catch (error) { decir(error.message); }
    }, sinPermiso, { timeout: 10000 });
  }

  // ---------- Panel técnico de diagnóstico (Secciones 25 y 43) ----------
  async function cargarDiagnostico() {
    const caja = $('diag-contenido');
    caja.textContent = 'Consultando telemetría del sistema...';
    try {
      const d = await leer('api/diagnostico');
      const m = d.metricas || {};
      const inc = d.incidentes || {};
      const ia = d.ia || {};
      const grid = crear('div', '', 'diag-grid');
      [
        [`${d.fuentesConectadas.length}/${d.fuentes.length}`, 'Fuentes conectadas'],
        [String(inc.activos ?? 0), 'Incidentes activos'],
        [String(inc.programados ?? 0), 'Programados'],
        [String(inc.datosDePrueba ?? 0), 'Datos de prueba (aislados)'],
        [String(m.registrosDuplicados ?? 0), 'Duplicados fusionados'],
        [`${m.latenciaGemini?.promedioMs ?? 0} ms`, `Gemini (${ia.modeloChat || 'off'})`]
      ].forEach(([v, k]) => {
        const c = crear('div', '', 'diag-card');
        c.append(crear('strong', v), crear('span', k));
        grid.append(c);
      });

      const tabla = crear('table', '', 'diag-tabla');
      const thead = crear('thead'); const trH = crear('tr');
      ['Fuente', 'Estado', 'Última actualización', 'Latencia'].forEach((h) => trH.append(crear('th', h)));
      thead.append(trH);
      const tbody = crear('tbody');
      d.fuentes.forEach((f) => {
        const tr = crear('tr');
        tr.append(
          crear('td', f.nombre),
          crear('td', f.conectada ? 'Conectada' : 'Desconectada', f.conectada ? 'diag-ok' : 'diag-fail'),
          crear('td', f.ultimaActualizacion ? fecha(f.ultimaActualizacion) : '—'),
          crear('td', f.latenciaMs != null ? `${f.latenciaMs} ms` : '—')
        );
        tbody.append(tr);
      });
      tabla.append(thead, tbody);
      caja.replaceChildren(grid, crear('h3', 'Estado de fuentes urbanas', 'subtitulo'), tabla);
    } catch (error) {
      caja.textContent = error.message;
    }
  }

  // ---------- Controles Map-First: panel izquierdo plegable/redimensionable, expandir, fullscreen ----------
  function invalidarMapaSuave() {
    if (!mapa) return;
    mapa.invalidateSize({ animate: false });
    setTimeout(() => mapa?.invalidateSize({ animate: false }), 240);
  }

  function iniciarControlesLayout() {
    const ws = $('map-workspace');
    const panelIzq = $('panel-novedades');
    const btnToggleIzq = $('toggle-panel-izq');
    const btnExpand = $('toggle-expandir-mapa');
    const btnFull = $('toggle-fullscreen');
    const resizer = $('panel-resizer');

    const alternarPanelIzq = () => {
      if (window.innerWidth < 992) {
        panelIzq?.classList.toggle('movil-abierto');
      } else {
        const colapsado = ws?.classList.toggle('left-collapsed');
        btnToggleIzq?.setAttribute('aria-expanded', String(!colapsado));
        if (!colapsado && mapaExpandido) {
          mapaExpandido = false;
          ws?.classList.remove('map-expanded');
          btnExpand?.setAttribute('aria-pressed', 'false');
        }
        invalidarMapaSuave();
      }
    };

    btnToggleIzq?.addEventListener('click', alternarPanelIzq);
    $('btn-novedades-movil')?.addEventListener('click', () => panelIzq?.classList.add('movil-abierto'));
    $('cerrar-panel-izq')?.addEventListener('click', () => panelIzq?.classList.remove('movil-abierto'));

    btnExpand?.addEventListener('click', () => {
      mapaExpandido = !mapaExpandido;
      ws?.classList.toggle('map-expanded', mapaExpandido);
      btnExpand.setAttribute('aria-pressed', String(mapaExpandido));
      btnExpand.textContent = mapaExpandido ? 'Restaurar' : 'Expandir';
      invalidarMapaSuave();
    });

    btnFull?.addEventListener('click', () => {
      const target = $('col-mapa');
      if (!document.fullscreenElement) {
        target?.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
    document.addEventListener('fullscreenchange', () => {
      btnFull?.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
      invalidarMapaSuave();
    });

    // Redimensionar panel izquierdo en escritorio arrastrando #panel-resizer
    if (resizer && panelIzq) {
      let arrastrando = false;
      resizer.addEventListener('pointerdown', (e) => {
        if (window.innerWidth < 992) return;
        arrastrando = true;
        resizer.setPointerCapture(e.pointerId);
        document.body.classList.add('resizing-panel');
      });
      resizer.addEventListener('pointermove', (e) => {
        if (!arrastrando) return;
        const ancho = Math.max(240, Math.min(460, e.clientX));
        document.documentElement.style.setProperty('--left-panel-w', `${ancho}px`);
        mapa?.invalidateSize({ animate: false });
      });
      const soltar = () => {
        if (!arrastrando) return;
        arrastrando = false;
        document.body.classList.remove('resizing-panel');
        invalidarMapaSuave();
      };
      resizer.addEventListener('pointerup', soltar);
      resizer.addEventListener('pointercancel', soltar);
    }

    if (typeof ResizeObserver !== 'undefined' && $('mapa')) {
      new ResizeObserver(() => mapa?.invalidateSize({ animate: false })).observe($('mapa'));
    }
  }

  async function iniciarMapa() {
    if (typeof L === 'undefined') throw new Error('No cargó Leaflet');
    // Montamos el mapa y las teselas OSM DE INMEDIATO sin bloquear esperando GeoJSON (clave para móvil y redes lentas)
    mapa = L.map('mapa', { scrollWheelZoom: true, zoomSnap: 0.25 });

    // Panes con jerarquía z-index garantizada: marcadores SIEMPRE encima de polígonos (Sección 87)
    mapa.createPane('localitiesPane').style.zIndex = 350;
    mapa.createPane('infraPane').style.zIndex = 380;
    mapa.createPane('roadHighlightPane').style.zIndex = 420;
    mapa.createPane('markersPane').style.zIndex = 460;
    const pulsePane = mapa.createPane('pulsePane');
    pulsePane.style.zIndex = 470;
    pulsePane.style.pointerEvents = 'none';

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      // Solo el origen del sitio, nunca la ruta, la invitación ni los filtros.
      referrerPolicy: 'strict-origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">colaboradores de OpenStreetMap</a>'
    }).on('tileerror', ({ tile }) => {
      // Conservar límites, zonas y marcadores si el proveedor rechaza una imagen.
      tile.style.visibility = 'hidden';
    }).addTo(mapa);

    marcasConteo = L.layerGroup().addTo(mapa);
    puntos = L.layerGroup().addTo(mapa);
    capaInfraestructura = L.layerGroup().addTo(mapa);
    capaResaltado = L.layerGroup().addTo(mapa);
    capaDestello = L.layerGroup().addTo(mapa);

    mapa.on('zoomend', pintarMapa);
    mapa.on('popupopen', () => {
      if (window.innerWidth < 640) mapa.closePopup();
    });
    mapa.on('click', () => {
      if (window.innerWidth < 640) ocultarTarjetaMovil();
    });
    limitesBogota = L.latLngBounds([4.52, -74.21], [4.80, -74.02]);
    enfocar();
    invalidarMapaSuave();

    // Cargamos los polígonos de localidades en paralelo para no dejar el mapa gris si la red tarda
    leer('api/localidades.geojson')
      .then((geo) => {
        if (!mapa || !geo) return;
        L.geoJSON(geo, {
          pane: 'localitiesPane',
          onEachFeature: (feature, capa) => {
            const { codigo } = feature.properties;
            capasLocalidad.set(codigo, capa);
            capa.bindTooltip(feature.properties.nombre, { sticky: true });
            capa.on('click', () => {
              if (!$('mapa').classList.contains('eligiendo')) elegir(codigo);
            });
          }
        }).addTo(mapa);
        pintarMapa();
        enfocar();
      })
      .catch(() => {});
  }

  async function pintarCapaInfraestructura() {
    if (!mapa || !capaInfraestructura) return;
    capaInfraestructura.clearLayers();
    if (!infraVisible) return;
    try {
      const loc = $('f-localidad').value;
      const q = loc ? `?localidad=${encodeURIComponent(loc)}` : '';
      const res = await leer(`api/infraestructura${q}`);
      for (const seg of (res.segments || [])) {
        if (!Number.isFinite(seg.latitude) || !Number.isFinite(seg.longitude)) continue;
        const m = L.circleMarker([seg.latitude, seg.longitude], {
          radius: 5,
          pane: 'infraPane',
          color: '#92400e',
          weight: 1.5,
          dashArray: '3 3',
          fillColor: seg.surface_condition === 'FALLADO' ? '#dc2626' : '#f59e0b',
          fillOpacity: 0.72
        });
        m.bindPopup(`<strong>Capa IDU — Estado de pavimento (${seg.surface_condition})</strong><br>${seg.locality || 'Bogotá'} · Malla ${seg.road_type || 'Arterial'} · Índice PCI: ${seg.pci_index ?? 'N/D'}<br><small>Diagnóstico estructural independiente; no equivale a reporte de hueco individual.</small>`);
        m.addTo(capaInfraestructura);
      }
    } catch {}
  }

  function conectarStreamSse() {
    const periodico = () => {
      const b = $('sse-estado');
      if (!b) return;
      b.textContent = 'Cada 3 min';
      b.title = 'La aplicación consulta los datos cada tres minutos.';
      b.classList.remove('offline');
    };
    if (typeof EventSource === 'undefined' || location.hostname.endsWith('.trycloudflare.com')) return periodico();
    let debounce = null;
    let modoPoll = false;
    try {
      const es = new EventSource('api/incidentes/stream');
      es.addEventListener('connected', () => {
        const b = $('sse-estado');
        if (b) { b.textContent = 'En vivo'; b.classList.remove('offline'); }
      });
      es.addEventListener('poll_mode', () => {
        modoPoll = true;
        es.close();
        periodico();
      });
      es.addEventListener('incident_update', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => actualizarDatos({ forzar: true }), 900);
      });
      es.onerror = () => {
        if (modoPoll) return;
        if (es.readyState === EventSource.CLOSED) return periodico();
        const b = $('sse-estado');
        if (b) { b.textContent = 'Reconectando…'; b.classList.add('offline'); }
      };
    } catch {}
  }

  async function iniciar() {
    actualizarUiDemo();
    iniciarControlesLayout();

    // Montamos el mapa en el primer frame (sin esperar /api/localidades ni /api/barrios)
    iniciarMapa()
      .then(() => { pintarMapa(); enfocar(); })
      .catch(() => { $('mapa').textContent = 'No se pudo cargar el mapa. Las novedades siguen disponibles en el panel izquierdo.'; });

    const { localidades } = await leer('api/localidades');
    localidades.forEach((l) => {
      nombres.set(l.codigo, l.nombre);
      const opcion = crear('option', l.nombre);
      opcion.value = l.codigo;
      $('f-localidad').append(opcion);
    });

    $('filtros').addEventListener('submit', (e) => e.preventDefault());
    $('f-localidad').addEventListener('change', () => {
      elegir($('f-localidad').value);
      if (infraVisible) pintarCapaInfraestructura();
    });
    $('f-capa')?.addEventListener('change', (e) => {
      capaSeleccionada = e.target.value || '';
      pintarLista();
      pintarMapa();
    });
    $('toggle-intensidad')?.addEventListener('click', () => {
      intensidadVisible = !intensidadVisible;
      $('toggle-intensidad').setAttribute('aria-pressed', String(intensidadVisible));
      pintarMapa();
    });
    $('toggle-infraestructura')?.addEventListener('click', () => {
      infraVisible = !infraVisible;
      $('toggle-infraestructura').setAttribute('aria-pressed', String(infraVisible));
      pintarCapaInfraestructura();
    });

    const pedida = new URLSearchParams(window.location.search).get('localidad');
    if (nombres.has(pedida)) $('f-localidad').value = pedida;

    document.querySelectorAll('input[name="categoria"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        fuente = '';
        pintarLista();
        pintarMapa();
      }));

    $('cerrar-novedad')?.addEventListener('click', () => $('dialogo-novedad').close());
    $('quitar').addEventListener('click', () => {
      fuente = '';
      $('f-todo').checked = true;
      limpiarResaltadosVisuales({ preservePinned: false });
      elegir('');
    });
    $('reintentar').addEventListener('click', () => actualizarDatos({ forzar: true }));
    $('refrescar-fuentes').addEventListener('click', async () => {
      $('refrescar-fuentes').disabled = true;
      $('estado').textContent = 'Actualizando fuentes…';
      try { await leer('api/puie/refrescar', { scope: 'all' }); } catch {}
      await actualizarDatos({ forzar: true });
      $('refrescar-fuentes').disabled = false;
    });

    const alternarDemo = () => {
      demoMode = !demoMode;
      limpiarResaltadosVisuales({ preservePinned: false });
      actualizarUiDemo();
      guardarEnlace();
      actualizarDatos({ forzar: true });
    };
    $('toggle-demo')?.addEventListener('click', alternarDemo);
    $('salir-demo')?.addEventListener('click', () => { if (demoMode) alternarDemo(); });

    $('abrir-diagnostico')?.addEventListener('click', () => {
      $('dialogo-diagnostico').showModal();
      cargarDiagnostico();
    });
    $('diag-refrescar')?.addEventListener('click', cargarDiagnostico);
    $('cerrar-diagnostico')?.addEventListener('click', () => $('dialogo-diagnostico').close());

    iniciarBuscador();
    $('cerca').addEventListener('click', cercaDeMi);

    if (window.SeraphGeoCards && $('seraph-map-stage')) {
      navegadorDestacados = window.SeraphGeoCards.crearNavegadorDestacados($('seraph-map-stage'), {
        onPrev: () => {
          const item = spatial?.stepHighlighted(-1);
          if (item) {
            resaltarIncidente(item.incident_id, { origin: 'seraph', pan: true });
            const snap = spatial.snapshot();
            navegadorDestacados.actualizar({ total: snap.seraphHighlightedItems.length, index: snap.navigatorIndex, label: 'resaltadas por SERAPH' });
          }
        },
        onNext: () => {
          const item = spatial?.stepHighlighted(1);
          if (item) {
            resaltarIncidente(item.incident_id, { origin: 'seraph', pan: true });
            const snap = spatial.snapshot();
            navegadorDestacados.actualizar({ total: snap.seraphHighlightedItems.length, index: snap.navigatorIndex, label: 'resaltadas por SERAPH' });
          }
        },
        onClear: () => {
          spatial?.clearHighlights({ preservePinned: false });
          limpiarResaltadosVisuales({ preservePinned: false });
        }
      });
    }

    window.QP = {
      $, crear, leer, nombres, spatial,
      cargarBarrios,
      actualizarReportes: () => actualizarDatos({ forzar: true }),
      actualizarDatos,
      aplicarVista,
      aplicarEventosMapa,
      limpiarResaltadosVisuales,
      resaltarIncidente,
      invalidarMapa: invalidarMapaSuave,
      sesion,
      vista: () => {
        const sp = spatial ? spatial.toSeraphContext() : {};
        return {
          localidad: $('f-localidad').value,
          nombre: $('f-localidad').value ? nombres.get($('f-localidad').value) : 'Bogotá',
          barrio: barrio?.nombre || '',
          categoria: categoriaElegida(),
          fuente,
          selected_marker_id: sp.selected_marker_id || null,
          active_road: sp.active_road || null,
          active_destination: sp.active_destination || null,
          highlighted_incident_ids: sp.highlighted_incident_ids || [],
          active_query_id: sp.active_query_id || null,
          zoom: mapa ? mapa.getZoom() : null,
          visible_incident_ids: incidentesFiltrados().slice(0, 40).map((i) => i.incident_id),
          open_panels: [
            !$('panel-asistente').hidden ? 'seraph' : '',
            $('dialogo').open ? 'reporte' : '',
            $('dialogo-cuenta').open ? 'cuenta' : ''
          ].filter(Boolean),
          active_form: $('dialogo').open ? 'reporte' : ($('dialogo-cuenta').open ? 'alertas' : null),
          sources_updated_at: ultimaActualizacion,
          last_visit_at: ultimaVisitaPrevia,
          active_layer: capaSeleccionada || 'all',
          infrastructure_layer_visible: infraVisible,
          demo_mode: demoMode
        };
      },
      barrios: () => barrios,
      mapa: () => mapa,
      subcategorias: () => subcategorias
    };
    document.dispatchEvent(new Event('qp-listo'));

    await actualizarDatos({ forzar: true });
    conectarStreamSse();
    setInterval(() => actualizarDatos(), ACTUALIZAR_MS);

    const actualizarBannerRed = () => {
      const b = $('banner-offline');
      if (!b) return;
      if (navigator.onLine === false) {
        $('banner-offline-titulo').textContent = 'Sin conexión:';
        $('banner-offline-texto').textContent = 'estás viendo la última información guardada en el dispositivo. No está actualizada en tiempo real.';
        b.hidden = false;
      } else {
        b.hidden = true;
        actualizarDatos({ forzar: true });
      }
    };
    window.addEventListener('offline', actualizarBannerRed);
    window.addEventListener('online', actualizarBannerRed);
    if (navigator.onLine === false) actualizarBannerRed();

    if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  iniciar().catch(() => {
    $('estado').textContent = 'No se pudo iniciar la aplicación. Recarga la página.';
    $('estado').classList.add('problema');
  });
})();
