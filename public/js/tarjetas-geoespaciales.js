// SERAPH Geospatial Incident Cards ancladas al marcador & Navegador Compacto (Secciones 88, 89, 90, 93 y 99).
// - Tarjetas compactas (240–295 px escritorio) ancladas directamente sobre el marcador del mapa
// - Vista inicial enfocada en lo esencial: tipo, dirección/sector, qué y por qué breve, estado, fuente, enlace y última actualización
// - Detalles administrativos (contratos, radicados, contratista, verificación completa) ocultos tras botón "Ver más"
// - Soporte para fijar tarjeta (pin), cerrar, preguntar a SERAPH y navegador discreto para múltiples incidentes resaltados.

window.SeraphGeoCards = (function () {
  const ETIQUETA_CATEGORIA = {
    water_outage: 'Corte de agua',
    pipe_damage: 'Daño hidráulico',
    water_leak: 'Fuga de agua',
    flood: 'Inundación',
    heavy_rain_alert: 'Lluvia intensa',
    river_level_alert: 'Nivel de cauce',
    wind_alert: 'Vientos fuertes',
    sewer_blocked: 'Alcantarillado',
    power_outage: 'Corte eléctrico',
    electrical_hazard: 'Riesgo eléctrico',
    traffic_accident: 'Accidente vial',
    road_closure: 'Cierre vial',
    roadworks: 'Obra en vía',
    traffic_light: 'Semáforo con falla',
    pothole: 'Hueco / bache',
    road_damage: 'Daño vial',
    fallen_tree: 'Árbol caído',
    landslide: 'Deslizamiento',
    fire: 'Incendio',
    gas_leak: 'Fuga de gas',
    transit_disruption: 'Transporte público',
    infrastructure_damage: 'Infraestructura',
    emergency: 'Emergencia'
  };

  const ETIQUETA_ESTADO = {
    active: { txt: 'Activo', cls: 'st-active' },
    scheduled: { txt: 'Programado', cls: 'st-scheduled' },
    resolved: { txt: 'Resuelto', cls: 'st-resolved' },
    expired: { txt: 'Desactualizado', cls: 'st-stale' },
    stale: { txt: 'Desactualizado', cls: 'st-stale' },
    unknown: { txt: 'Por confirmar', cls: 'st-unknown' }
  };

  function limpiarTextoHtml(raw = '') {
    return String(raw || '')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/<[^>]+>/g, ' ')
      .replace(/<[^>]*$/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function el(tag, text = '', cls = '') {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }

  function construirResumenBreve(inc) {
    if (inc.summary_brief) return limpiarTextoHtml(inc.summary_brief);
    const limpio = limpiarTextoHtml(inc.description || '');
    if (!limpio || /^obra vial$/i.test(limpio)) {
      return 'Afectación urbana reportada. La fuente no detalla el motivo específico.';
    }
    return limpio.length > 155 ? limpio.slice(0, 152).trim() + '…' : limpio;
  }

  /**
   * Construye la tarjeta holográfica compacta anclada al marcador (Secciones 88 y 89).
   */
  function construirTarjeta(inc, {
    compact = false,
    pinned = false,
    onAskSeraph = null,
    onFocusMap = null,
    onTogglePin = null,
    onClose = null
  } = {}) {
    const avatarApi = window.SeraphPixelAvatars;
    const tema = avatarApi
      ? avatarApi.temaDe(inc.category, inc.panel_category || inc.ui_category)
      : { key: 'danos', accent: '#c084fc', label: 'Novedad' };
    const st = ETIQUETA_ESTADO[inc.operational_status] || ETIQUETA_ESTADO.unknown;
    const esAprox = inc.location?.precision && inc.location.precision !== 'exact';

    const card = el('article', '', `seraph-geo-card cat-${tema.key}${compact ? ' compact' : ''}${pinned ? ' is-pinned' : ''}`);
    card.style.setProperty('--card-accent', tema.accent);
    card.dataset.incidentId = inc.incident_id || '';

    // Barrido de escaneo único y breve (sin parpadeos continuos — Sección 90)
    const scan = el('div', '', 'seraph-card-scan');
    scan.setAttribute('aria-hidden', 'true');
    card.append(scan);

    const head = el('header', '', 'seraph-card-head');
    if (avatarApi) {
      const avWrap = el('div', '', 'seraph-card-avatar');
      avWrap.innerHTML = avatarApi.svg(tema.key, compact ? 30 : 34);
      head.append(avWrap);
    }

    const titles = el('div', '', 'seraph-card-titles');
    const pills = el('div', '', 'seraph-card-pills');
    pills.append(
      el('span', ETIQUETA_CATEGORIA[inc.category] || tema.label, 'sg-pill sg-cat'),
      el('span', st.txt, `sg-pill ${st.cls}`)
    );
    if (inc.is_test_data) pills.append(el('span', 'DEMO', 'sg-pill st-demo'));
    titles.append(pills, el('h4', inc.title || 'Novedad urbana', 'seraph-card-title'));
    head.append(titles);

    const headCtrls = el('div', '', 'seraph-card-ctrls');
    if (onTogglePin) {
      const bPin = el('button', pinned ? '★' : '☆', 'seraph-card-icon-btn');
      bPin.type = 'button';
      bPin.title = pinned ? 'Desfijar tarjeta' : 'Fijar tarjeta';
      bPin.setAttribute('aria-pressed', String(Boolean(pinned)));
      bPin.setAttribute('aria-label', pinned ? 'Desfijar tarjeta' : 'Fijar tarjeta');
      bPin.addEventListener('click', (e) => {
        e.stopPropagation();
        const nuevoEstado = onTogglePin(inc);
        bPin.textContent = nuevoEstado ? '★' : '☆';
        bPin.setAttribute('aria-pressed', String(Boolean(nuevoEstado)));
        card.classList.toggle('is-pinned', Boolean(nuevoEstado));
      });
      headCtrls.append(bPin);
    }
    if (onClose) {
      const btnX = el('button', '✕', 'seraph-card-icon-btn');
      btnX.type = 'button';
      btnX.setAttribute('aria-label', 'Cerrar tarjeta');
      btnX.addEventListener('click', (e) => { e.stopPropagation(); onClose(inc); });
      headCtrls.append(btnX);
    }
    if (headCtrls.childElementCount) head.append(headCtrls);
    card.append(head);

    // 2. Dirección, intersección o sector conocido (jamás inventado)
    const partesLugar = [];
    if (inc.location?.address) partesLugar.push(inc.location.address);
    if (inc.location?.neighborhood) partesLugar.push(inc.location.neighborhood);
    if (inc.location?.locality && !partesLugar.includes(inc.location.locality)) partesLugar.push(inc.location.locality);
    const lugarTxt = partesLugar.length ? partesLugar.join(' · ') : (inc.location?.municipality || 'Bogotá');
    card.append(el('p', `${lugarTxt}${esAprox ? ' (zona aprox.)' : ''}`, 'seraph-card-loc'));

    // 3. Descripción breve: qué pasa y por qué (sin bloque técnico de contratos/radicados)
    card.append(el('p', construirResumenBreve(inc), 'seraph-card-desc'));

    // 4. Pie compacto: fuente, enlace directo y última actualización relevante
    const actualizado = inc.hora_bogota?.verificado || inc.hora_bogota?.consultado || inc.hora_bogota?.inicio || 'Sin hora';
    const metaBar = el('div', '', 'seraph-card-foot');
    const srcSpan = el('span', `${inc.source?.name || 'Fuente no especificada'} · Act.: ${actualizado}`, 'seraph-card-src');
    metaBar.append(srcSpan);
    if (inc.source?.url) {
      const a = el('a', 'Ver fuente ↗', 'sg-btn-link');
      a.href = inc.source.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      metaBar.append(a);
    }
    card.append(metaBar);

    // 5. Detalles administrativos bajo demanda ("Ver más" — Sección 89)
    const extraBox = el('div', '', 'seraph-card-more');
    extraBox.hidden = true;
    const filasExtra = [];
    filasExtra.push(['Verificación', inc.verification_status || 'Sin verificar']);
    if (inc.hora_bogota?.inicio) filasExtra.push(['Inicio / evento', inc.hora_bogota.inicio]);
    if (inc.hora_bogota?.resolucion_estimada) filasExtra.push(['Fin estimado', inc.hora_bogota.resolucion_estimada]);
    const adm = inc.admin_details || {};
    if (adm.entidad_responsable) filasExtra.push(['Entidad ejecutora', adm.entidad_responsable]);
    if (adm.impacto_servicio) filasExtra.push(['Servicio domiciliario', adm.impacto_servicio]);
    if (adm.etapa_proyecto) filasExtra.push(['Etapa', adm.etapa_proyecto]);
    if (adm.horario) filasExtra.push(['Horario', adm.horario]);
    if (adm.contratista) filasExtra.push(['Contratista', adm.contratista]);
    if (adm.contrato) filasExtra.push(['Contrato', adm.contrato]);
    if (adm.radicado) filasExtra.push(['Radicado SDM', adm.radicado]);
    if (adm.proyecto) filasExtra.push(['Proyecto', adm.proyecto]);
    if (inc.sources?.length > 1) filasExtra.push(['Fuentes vinculadas', inc.sources.map((s) => s.name).join(', ')]);

    for (const [k, v] of filasExtra) {
      const row = el('div', '', 'sg-more-row');
      row.append(el('strong', `${k}: `), document.createTextNode(String(v)));
      extraBox.append(row);
    }
    card.append(extraBox);

    // 6. Acciones compactas
    const actions = el('div', '', 'seraph-card-actions');
    const bMore = el('button', 'Ver más', 'sg-btn sg-btn-ghost');
    bMore.type = 'button';
    bMore.setAttribute('aria-expanded', 'false');
    bMore.addEventListener('click', (e) => {
      e.stopPropagation();
      extraBox.hidden = !extraBox.hidden;
      bMore.textContent = extraBox.hidden ? 'Ver más' : 'Ver menos';
      bMore.setAttribute('aria-expanded', String(!extraBox.hidden));
    });
    actions.append(bMore);

    if (onFocusMap) {
      const bMap = el('button', 'Centrar', 'sg-btn sg-btn-ghost');
      bMap.type = 'button';
      bMap.addEventListener('click', (e) => { e.stopPropagation(); onFocusMap(inc); });
      actions.append(bMap);
    }
    if (onAskSeraph) {
      const bAsk = el('button', 'Preguntar a SERAPH', 'sg-btn sg-btn-accent');
      bAsk.type = 'button';
      bAsk.addEventListener('click', (e) => { e.stopPropagation(); onAskSeraph(inc); });
      actions.append(bAsk);
    }
    card.append(actions);

    return card;
  }

  /**
   * Navegador compacto sobre el mapa cuando SERAPH resalta múltiples incidentes (Sección 93).
   * Evita abrir decenas de tarjetas superpuestas o apilar paneles gigantes debajo del mapa.
   */
  function crearNavegadorDestacados(containerEl, { onPrev = () => {}, onNext = () => {}, onClear = () => {} } = {}) {
    function actualizar({ total = 0, index = 0, label = '' } = {}) {
      if (!containerEl) return;
      containerEl.replaceChildren();
      if (total <= 1) {
        containerEl.hidden = true;
        return;
      }
      containerEl.hidden = false;
      const bPrev = el('button', '◀', 'seraph-nav-btn');
      bPrev.type = 'button';
      bPrev.setAttribute('aria-label', 'Novedad anterior');
      bPrev.addEventListener('click', (e) => { e.stopPropagation(); onPrev(); });

      const info = el('span', `${index + 1} / ${total}${label ? ` · ${label}` : ' novedades'}`, 'seraph-nav-label');

      const bNext = el('button', '▶', 'seraph-nav-btn');
      bNext.type = 'button';
      bNext.setAttribute('aria-label', 'Siguiente novedad');
      bNext.addEventListener('click', (e) => { e.stopPropagation(); onNext(); });

      const bClear = el('button', '✕', 'seraph-nav-btn seraph-nav-clear');
      bClear.type = 'button';
      bClear.title = 'Limpiar resaltados de SERAPH';
      bClear.setAttribute('aria-label', 'Limpiar resaltados de SERAPH');
      bClear.addEventListener('click', (e) => { e.stopPropagation(); onClear(); });

      containerEl.append(bPrev, info, bNext, bClear);
    }

    function limpiar() {
      if (!containerEl) return;
      containerEl.replaceChildren();
      containerEl.hidden = true;
    }

    return { actualizar, limpiar };
  }

  return { construirTarjeta, crearNavegadorDestacados, ETIQUETA_CATEGORIA, ETIQUETA_ESTADO };
})();
