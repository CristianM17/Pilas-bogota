// Experiencia interactiva de Onboarding (5 diapositivas) y Centro Permanente de Transparencia
// "Cómo funciona Pilas Bogotá" (Secciones 71–83).
// - Consume en vivo `GET /api/transparencia` (sin frecuencias hardcodeadas ni porcentajes inventados).
// - Reutiliza `SeraphPixelAvatars` y `SeraphGeoCards` sin generar imágenes con IA.
// - Nunca bloquea consultas urgentes (saltar/Esc en cualquier instante, recuerda visita en localStorage).
// - Respeta `prefers-reduced-motion` y refleja honestamente el estado real (local vs nube 24/7).

(function () {
  const STORAGE_KEY = 'pilas-onboarding-v1';
  const TOTAL_SLIDES = 5;

  let slideActual = 0;
  let datosTransparencia = null;
  let incidenteEjemplo = null;

  const formatoBogota = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit'
  });

  function formatearFecha(iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return 'Sin registro reciente';
    return formatoBogota.format(new Date(iso));
  }

  function el(tag, text = '', cls = '') {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }

  async function cargarTransparencia() {
    try {
      const res = await fetch('api/transparencia', { cache: 'no-store' });
      if (res.ok) datosTransparencia = await res.json();
    } catch {}
    if (!incidenteEjemplo) {
      try {
        const res = await fetch('api/incidentes', { cache: 'no-store' });
        if (res.ok) {
          const j = await res.json();
          const lista = Array.isArray(j.incidents) ? j.incidents : [];
          incidenteEjemplo =
            lista.find((i) => i.source?.official && i.source?.url && i.category === 'road_closure') ||
            lista.find((i) => i.source?.official && i.source?.url) ||
            lista[0] ||
            null;
        }
      } catch {}
    }
    return datosTransparencia;
  }

  function svgRadarBogota() {
    return `<svg class="onb-radar-svg" viewBox="0 0 180 180" role="img" aria-label="Escaneo progresivo de Bogotá">
      <defs>
        <radialGradient id="onbGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#0b1220" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <circle cx="90" cy="90" r="82" fill="url(#onbGlow)" stroke="rgba(56,189,248,0.28)" stroke-width="1.2"/>
      <circle cx="90" cy="90" r="56" fill="none" stroke="rgba(148,163,184,0.2)" stroke-dasharray="4 4"/>
      <circle cx="90" cy="90" r="30" fill="none" stroke="rgba(148,163,184,0.2)"/>
      <path d="M84 22 L106 34 L112 68 L104 106 L116 142 L92 162 L66 136 L58 96 L68 56 Z"
            fill="rgba(56,189,248,0.12)" stroke="#38bdf8" stroke-width="1.6"/>
      <g class="onb-radar-sweep">
        <path d="M90 90 L90 10 A80 80 0 0 1 146 34 Z" fill="rgba(56,189,248,0.18)"/>
        <line x1="90" y1="90" x2="90" y2="10" stroke="#7dd3fc" stroke-width="1.6"/>
      </g>
      <circle class="onb-radar-dot d1" cx="92" cy="48" r="4.5" fill="#38bdf8"/>
      <circle class="onb-radar-dot d2" cx="76" cy="86" r="4.5" fill="#fb923c"/>
      <circle class="onb-radar-dot d3" cx="102" cy="112" r="4.5" fill="#c084fc"/>
      <circle class="onb-radar-dot d4" cx="84" cy="134" r="4.5" fill="#facc15"/>
    </svg>`;
  }

  function construirSlide1() {
    const frag = document.createDocumentFragment();
    frag.append(
      el('span', 'Paso 1 de 5 · Bienvenida', 'onb-kicker'),
      el('h2', 'Tu ciudad, en constante movimiento'),
      el('p', 'Pilas Bogotá reúne información de entidades públicas, noticias locales y reportes ciudadanos para mostrarte qué está pasando en cada localidad de Bogotá.', 'onb-lead')
    );

    const visual = el('div', '', 'onb-visual onb-radar-wrap');
    const radar = el('div');
    radar.innerHTML = svgRadarBogota();

    const chips = el('div', '', 'onb-radar-chips');
    const av = window.SeraphPixelAvatars;
    const filas = [
      ['agua', 'Cortes de agua y lluvias (SAB · Elsu)'],
      ['movilidad', 'Cierres viales y semáforos (SIMUR)'],
      ['danos', 'Obras, pavimento y reportes (IDU · comunidad)'],
      ['electricidad', 'Cortes de luz y emergencias locales']
    ];
    filas.forEach(([clave, texto]) => {
      const row = el('div', '', 'onb-chip-row');
      if (av) {
        const icon = el('span');
        icon.innerHTML = av.svg(clave, 26);
        row.append(icon);
      }
      row.append(el('span', texto));
      chips.append(row);
    });

    visual.append(radar, chips);
    frag.append(visual);

    const nota = datosTransparencia
      ? `Ahora mismo el mapa muestra ${datosTransparencia.coverage?.active_incidents ?? 0} novedades activas y ${datosTransparencia.coverage?.scheduled_incidents ?? 0} programadas en ${datosTransparencia.coverage?.localities_with_records ?? 0} de ${datosTransparencia.coverage?.localities_total ?? 20} localidades.`
      : 'Puedes saltar esta guía en cualquier momento si necesitas consultar una localidad o vía de inmediato.';
    frag.append(el('p', nota, 'onb-note'));
    return frag;
  }

  function construirSlide2() {
    const frag = document.createDocumentFragment();
    frag.append(
      el('span', 'Paso 2 de 5 · Fuentes', 'onb-kicker'),
      el('h2', '¿De dónde vienen los datos?'),
      el('p', 'Los puntos del mapa no se inventan ni se copian a mano: se adquieren de fuentes públicas y medios locales, se limpian para evitar duplicados y conservan siempre el enlace a su origen.', 'onb-lead')
    );

    const visual = el('div', '', 'onb-visual onb-flow');
    const categorias = datosTransparencia?.source_categories || [
      { nombre: 'Movilidad y vías', descripcion: 'SIMUR y cierres PMT' },
      { nombre: 'Infraestructura', descripcion: 'Obras y pavimento IDU' },
      { nombre: 'Emergencias', descripcion: 'Sensores SAB — IDIGER' },
      { nombre: 'Servicios públicos', descripcion: 'Portal Bogotá y Elsu' },
      { nombre: 'Medios locales', descripcion: 'RSS públicos contrastados' },
      { nombre: 'Reportes ciudadanos', descripcion: 'Aportes de la comunidad' }
    ];

    const colFuentes = el('div', '', 'onb-source-list');
    categorias.forEach((c) => {
      const pill = el('div', '', 'onb-source-pill');
      pill.append(el('strong', c.nombre), el('span', c.descripcion));
      colFuentes.append(pill);
    });

    const hub = el('div', '', 'onb-flow-hub');
    const av = window.SeraphPixelAvatars;
    if (av) {
      const s = el('div');
      s.innerHTML = av.svg('scanner', 52);
      hub.append(s);
    }
    hub.append(el('span', '', 'onb-packet'), el('span', 'SERAPH + PAUDC'), el('span', 'Filtra y geolocaliza'));

    const colDestino = el('div', '', 'onb-radar-chips');
    [
      '1. Verifica origen y fecha',
      '2. Fusiona reportes duplicados',
      '3. Ubica en localidad, barrio o vía',
      '4. Sincroniza mapa y SERAPH'
    ].forEach((paso) => colDestino.append(el('div', paso, 'onb-chip-row')));

    visual.append(colFuentes, hub, colDestino);
    frag.append(visual);
    frag.append(el('p', 'Pilas Bogotá no es un canal oficial de la Alcaldía; cada tarjeta muestra exactamente qué entidad o medio publicó el dato.', 'onb-note'));
    return frag;
  }

  function construirSlide3() {
    const frag = document.createDocumentFragment();
    frag.append(
      el('span', 'Paso 3 de 5 · Actualización continua', 'onb-kicker'),
      el('h2', 'El mapa no es estático'),
      el('p', 'Un recolector autónomo (PAUDC) revisa periódicamente las fuentes configuradas para agregar novedades nuevas, actualizar las existentes y retirar o marcar como desactualizadas las que pierden vigencia.', 'onb-lead')
    );

    const visual = el('div', '', 'onb-visual');
    const life = el('div', '', 'onb-lifecycle');
    [
      ['1. Aparece', 'Se detecta un incidente nuevo y pasa validación.'],
      ['2. Se contrasta', 'Se cruza con otras fuentes y se geolocaliza.'],
      ['3. Se actualiza', 'Cambia si hay nuevo horario o más reportes.'],
      ['4. Cierre o caducidad', 'Desaparece al confirmarse resuelto; si caduca, se avisa.']
    ].forEach(([tit, txt]) => {
      const box = el('div', '', 'onb-life-step');
      box.append(el('strong', tit), el('span', txt));
      life.append(box);
    });
    visual.append(life);

    const freqGrid = el('div', '', 'onb-freq-grid');
    const freqs = datosTransparencia?.frequencies || [];
    if (freqs.length) {
      freqs.slice(0, 6).forEach((f) => {
        const b = el('div', '', 'onb-freq-box');
        b.append(el('strong', f.etiqueta), el('div', f.categoria), el('small', f.fuentes));
        freqGrid.append(b);
      });
    } else {
      const b = el('div', '', 'onb-freq-box');
      b.append(el('strong', 'Según configuración del servidor'), el('div', 'Frecuencias consultadas en vivo desde /api/transparencia.'));
      freqGrid.append(b);
    }
    visual.append(freqGrid);
    frag.append(visual);

    const avisoDespliegue = datosTransparencia?.deployment?.honest_notice ||
      'La actualización automática depende de que el servicio recolector se encuentre encendido y con conexión.';
    const notaCaducidad = 'Importante: que un reporte caduque por falta de nueva evidencia NO significa que el problema ya fue reparado.';
    frag.append(el('p', `${avisoDespliegue} ${notaCaducidad}`, 'onb-note'));
    return frag;
  }

  function construirSlide4() {
    const frag = document.createDocumentFragment();
    frag.append(
      el('span', 'Paso 4 de 5 · Verificación y límites', 'onb-kicker'),
      el('h2', 'Información útil, con fuentes verificables'),
      el('p', 'No todos los reportes tienen el mismo respaldo. Por eso Pilas Bogotá distingue claramente de dónde salió cada novedad, sin inventar porcentajes de confiabilidad.', 'onb-lead')
    );

    const visual = el('div', '', 'onb-visual');
    const grid = el('div', '', 'onb-verif-grid');
    const av = window.SeraphPixelAvatars;
    const niveles = [
      {
        cls: 'v-oficial',
        icon: 'agua',
        titulo: 'Fuente oficial',
        texto: datosTransparencia?.verification_levels?.[0]?.descripcion ||
          'Proviene directamente de entidades distritales o sensores públicos (SIMUR, IDU, SAB-IDIGER, Portal Bogotá).'
      },
      {
        cls: 'v-medio',
        icon: 'movilidad',
        titulo: 'Reporte informativo',
        texto: datosTransparencia?.verification_levels?.[1]?.descripcion ||
          'Proviene de medios de comunicación locales o se corrobora entre varias fuentes independientes con enlace verificable.'
      },
      {
        cls: 'v-ciudadano',
        icon: 'danos',
        titulo: 'Reporte ciudadano',
        texto: datosTransparencia?.verification_levels?.[2]?.descripcion ||
          'Publicado por vecinos de Bogotá. Siempre aparece etiquetado como sin verificación oficial.'
      }
    ];
    niveles.forEach((n) => {
      const c = el('div', '', `onb-verif-card ${n.cls}`);
      if (av) {
        const wrap = el('div');
        wrap.innerHTML = av.svg(n.icon, 32);
        c.append(wrap);
      }
      c.append(el('h4', n.titulo), el('p', n.texto, 'mb-0'));
      grid.append(c);
    });
    visual.append(grid);
    frag.append(visual);

    frag.append(el('p', 'Que una zona no tenga marcadores no garantiza que esté libre de daños o cierres. Ante cualquier emergencia real, llama siempre a la Línea 123.', 'onb-note'));
    return frag;
  }

  function construirSlide5() {
    const frag = document.createDocumentFragment();
    frag.append(
      el('span', 'Paso 5 de 5 · Asistente SERAPH', 'onb-kicker'),
      el('h2', 'Pregúntale a tu ciudad'),
      el('p', 'Puedes escribir o hablar con SERAPH de forma natural sobre localidades, barrios, universidades, hospitales o tramos específicos de vías. El mapa resaltará los incidentes sincronizados.', 'onb-lead')
    );

    const visual = el('div', '', 'onb-visual onb-seraph-grid');
    const prompts = el('div', '', 'onb-prompts');
    [
      '«¿Qué está pasando en Kennedy?»',
      '«¿Hay algún cierre en la avenida NQS?»',
      '«Muéstrame los daños viales en Suba»',
      '«¿De dónde salió ese reporte?»'
    ].forEach((p) => prompts.append(el('div', p, 'onb-prompt-q')));

    const previewWrap = el('div');
    const muestra = incidenteEjemplo || {
      incident_id: 'preview',
      category: 'road_closure',
      ui_category: 'danos',
      title: 'Ejemplo de tarjeta georreferenciada',
      description: 'Aquí verás categoría, sector, estado operativo, nivel de verificación y enlace directo a la fuente.',
      location: { municipality: 'Bogotá', locality: 'Puente Aranda', precision: 'approximate' },
      source: { name: 'Fuente consultada', url: null, official: true },
      operational_status: 'scheduled',
      verification_status: 'CONFIRMADO POR FUENTE OFICIAL',
      hora_bogota: { inicio: 'Según publicación oficial', verificado: 'En vivo' }
    };
    if (window.SeraphGeoCards) {
      previewWrap.append(window.SeraphGeoCards.construirTarjeta(muestra, { compact: true }));
    }

    visual.append(prompts, previewWrap);
    frag.append(visual);
    return frag;
  }

  function renderSlide() {
    const overlay = document.getElementById('onboarding-overlay');
    if (!overlay) return;
    overlay.replaceChildren();

    const card = el('div', '', 'onb-card');
    const top = el('div', '', 'onb-top');
    const brand = el('div', '', 'onb-brand');
    if (window.SeraphPixelAvatars) {
      const ico = el('span');
      ico.innerHTML = window.SeraphPixelAvatars.svg('scanner', 24);
      brand.append(ico);
    }
    brand.append(el('span', 'Pilas, Bogotá · Guía rápida'));
    const btnSkip = el('button', 'Saltar', 'onb-skip');
    btnSkip.type = 'button';
    btnSkip.id = 'onb-skip';
    btnSkip.addEventListener('click', () => cerrarOnboarding(true));
    top.append(brand, btnSkip);

    const body = el('div', '', 'onb-body');
    const builders = [construirSlide1, construirSlide2, construirSlide3, construirSlide4, construirSlide5];
    body.append(builders[slideActual]());
    const h2 = body.querySelector('h2');
    if (h2) h2.id = 'onb-titulo';

    const foot = el('div', '', 'onb-foot');
    const dots = el('div', '', 'onb-dots');
    dots.setAttribute('aria-label', 'Progreso de la introducción');
    for (let i = 0; i < TOTAL_SLIDES; i++) {
      const d = el('button', '', 'onb-dot');
      d.type = 'button';
      d.setAttribute('aria-label', `Ir al paso ${i + 1}`);
      if (i === slideActual) d.setAttribute('aria-current', 'step');
      d.addEventListener('click', () => { slideActual = i; renderSlide(); });
      dots.append(d);
    }

    const actions = el('div', '', 'onb-actions');
    if (slideActual > 0) {
      const prev = el('button', 'Anterior', 'btn btn-outline-light btn-sm');
      prev.type = 'button';
      prev.id = 'onb-prev';
      prev.addEventListener('click', () => { slideActual = Math.max(0, slideActual - 1); renderSlide(); });
      actions.append(prev);
    }

    if (slideActual === 0) {
      const next = el('button', 'Descubrir cómo funciona', 'btn btn-amarillo btn-sm');
      next.type = 'button';
      next.id = 'onb-next';
      next.addEventListener('click', () => { slideActual = 1; renderSlide(); });
      actions.append(next);
    } else if (slideActual < TOTAL_SLIDES - 1) {
      const next = el('button', 'Siguiente', 'btn btn-amarillo btn-sm');
      next.type = 'button';
      next.id = 'onb-next';
      next.addEventListener('click', () => { slideActual = Math.min(TOTAL_SLIDES - 1, slideActual + 1); renderSlide(); });
      actions.append(next);
    } else {
      const btnFuentes = el('button', 'Consultar nuestras fuentes', 'btn btn-outline-light btn-sm');
      btnFuentes.type = 'button';
      btnFuentes.id = 'onb-fuentes';
      btnFuentes.addEventListener('click', () => {
        cerrarOnboarding(true);
        abrirTransparencia();
      });
      const btnExplorar = el('button', 'Explorar Bogotá', 'btn btn-amarillo btn-sm');
      btnExplorar.type = 'button';
      btnExplorar.id = 'onb-explorar';
      btnExplorar.addEventListener('click', () => cerrarOnboarding(true));
      actions.append(btnFuentes, btnExplorar);
    }

    foot.append(dots, actions);
    card.append(top, body, foot);
    overlay.append(card);
  }

  async function abrirOnboarding(desdePaso = 0) {
    slideActual = Math.max(0, Math.min(TOTAL_SLIDES - 1, desdePaso));
    const overlay = document.getElementById('onboarding-overlay');
    if (!overlay) return;
    overlay.hidden = false;
    renderSlide();
    await cargarTransparencia();
    if (!overlay.hidden) renderSlide();
  }

  function cerrarOnboarding(marcarVisto = true) {
    const overlay = document.getElementById('onboarding-overlay');
    if (overlay) overlay.hidden = true;
    if (marcarVisto) {
      try { localStorage.setItem(STORAGE_KEY, 'done'); } catch {}
    }
  }

  // Centro permanente de transparencia ("Cómo funciona Pilas Bogotá" — Secciones 78–80)
  async function abrirTransparencia() {
    const dlg = document.getElementById('dialogo-transparencia');
    const cont = document.getElementById('transp-contenido');
    if (!dlg || !cont) return;
    cont.textContent = 'Consultando estado real del recolector y las fuentes…';
    if (!dlg.open) dlg.showModal();

    const d = await cargarTransparencia();
    if (!d) {
      cont.textContent = 'No fue posible consultar el estado en vivo en este momento. Intenta de nuevo cuando tengas conexión.';
      return;
    }

    cont.replaceChildren();
    const stCls = d.status_code === 'ok' ? 'st-ok' : (d.status_code === 'offline' ? 'st-off' : 'st-warn');
    const banner = el('div', '', `transp-status-banner ${stCls}`);
    const left = el('div');
    left.append(
      el('div', `Estado actual: ${d.system_status}`, 'transp-badge'),
      el('div', `Última actualización exitosa: ${formatearFecha(d.freshness?.last_successful_update_at)} · Fuentes activas: ${d.freshness?.sources_connected ?? 0}/${d.freshness?.sources_total ?? 0}`, 'fuente')
    );
    const right = el('div', '', 'fuente');
    right.textContent = d.deployment?.is_external_24x7
      ? 'Recolector PAUDC: servicio externo 24/7'
      : `Recolector PAUDC: entorno local (${d.deployment?.collector_alive ? 'activo ahora' : 'detenido'})`;
    banner.append(left, right);
    cont.append(banner);

    // Aviso honesto local vs nube
    const secModo = el('section', '', 'transp-sec');
    secModo.append(
      el('h3', 'Cómo se mantiene actualizado el mapa'),
      el('p', d.deployment?.honest_notice || '', 'mb-2'),
      el('p', `${d.temporal_policy?.appears || ''} ${d.temporal_policy?.updates || ''} ${d.temporal_policy?.expires_vs_resolved || ''}`, 'fuente mb-0')
    );
    cont.append(secModo);

    // Frecuencias reales leídas del servidor
    const secFreq = el('section', '', 'transp-sec');
    secFreq.append(el('h3', 'Frecuencia real de actualización configurada'));
    const fGrid = el('div', '', 'transp-grid');
    (d.frequencies || []).forEach((f) => {
      const box = el('div', '', 'transp-box');
      const ult = f.job?.last_run_at ? `Último ciclo: ${formatearFecha(f.job.last_run_at)}` : 'A la espera del próximo ciclo';
      box.append(el('strong', `${f.categoria} — ${f.etiqueta}`), el('div', f.fuentes), el('small', ult, 'fuente'));
      fGrid.append(box);
    });
    secFreq.append(fGrid);
    cont.append(secFreq);

    // Fuentes y criterios de verificación
    const secVerif = el('section', '', 'transp-sec');
    secVerif.append(el('h3', 'Cómo distinguimos cada tipo de reporte'));
    const vGrid = el('div', '', 'transp-grid');
    (d.verification_levels || []).forEach((v) => {
      const box = el('div', '', 'transp-box');
      box.append(el('strong', v.titulo), el('div', v.descripcion));
      vGrid.append(box);
    });
    secVerif.append(vGrid);
    cont.append(secVerif);

    // Limitaciones honestas
    const secLim = el('section', '', 'transp-sec');
    secLim.append(el('h3', 'Limitaciones importantes'));
    const ulLim = el('ul', '', 'mb-0');
    (d.limitations || []).forEach((txt) => ulLim.append(el('li', txt)));
    secLim.append(ulLim);
    cont.append(secLim);

    // Más información técnica desplegable (sin abrumar al ciudadano)
    const det = el('details', '', 'transp-detalles');
    det.append(el('summary', 'Más información técnica (fuentes individuales y cobertura actual)'));
    const resumen = el('p', `Cobertura actual en base persistente: ${d.coverage?.active_incidents ?? 0} activos, ${d.coverage?.scheduled_incidents ?? 0} programados y ${d.coverage?.persistent_damage ?? 0} daños/obras persistentes en ${d.coverage?.localities_with_records ?? 0}/${d.coverage?.localities_total ?? 20} localidades (${d.coverage?.categories_represented ?? 0} categorías).`, 'mt-2 mb-2');
    det.append(resumen);
    if (Array.isArray(d.sources) && d.sources.length) {
      const tabla = el('table', '', 'diag-tabla');
      const thead = el('thead');
      const trH = el('tr');
      ['Fuente', 'Estado', 'Última actualización'].forEach((h) => trH.append(el('th', h)));
      thead.append(trH);
      const tbody = el('tbody');
      d.sources.forEach((s) => {
        const tr = el('tr');
        tr.append(
          el('td', s.nombre),
          el('td', s.conectada ? 'Conectada' : 'No disponible', s.conectada ? 'diag-ok' : 'diag-fail'),
          el('td', formatearFecha(s.ultimaActualizacion))
        );
        tbody.append(tr);
      });
      tabla.append(thead, tbody);
      det.append(tabla);
    }
    cont.append(det);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const overlay = document.getElementById('onboarding-overlay');
    const dlg = document.getElementById('dialogo-transparencia');

    document.getElementById('abrir-transparencia')?.addEventListener('click', abrirTransparencia);
    document.getElementById('cerrar-transparencia')?.addEventListener('click', () => dlg?.close());
    document.getElementById('transp-ver-intro')?.addEventListener('click', () => {
      dlg?.close();
      abrirOnboarding(0);
    });

    overlay?.addEventListener('click', (e) => {
      if (e.target === overlay) cerrarOnboarding(true);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && overlay && !overlay.hidden) {
        cerrarOnboarding(true);
      }
    });

    // Mostrar automáticamente solo la primera vez (sin bloquear si ?onboarding=0)
    const params = new URLSearchParams(window.location.search);
    const forzar = params.get('onboarding') === '1';
    const desactivar = params.get('onboarding') === '0';
    let visto = false;
    try { visto = localStorage.getItem(STORAGE_KEY) === 'done'; } catch {}
    if (forzar || (!visto && !desactivar)) {
      abrirOnboarding(0);
    }
  });

  window.PilasOnboarding = { abrir: abrirOnboarding, cerrar: cerrarOnboarding, abrirTransparencia };
})();
