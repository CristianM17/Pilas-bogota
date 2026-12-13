// Las rutas son relativas porque la app puede publicarse bajo un prefijo.
(function () {
  const $ = (id) => document.getElementById(id);
  const ACTUALIZAR_MS = 5 * 60 * 1000;
  const datos = { cortes: [], estado: 'cargando', consultado: null, fuentesCaidas: false };
  let reportes = [];
  let subcategorias = [];
  let puntos = null;
  let barrios = [];
  let barrio = null; // { nombre, localidad }
  const abiertas = {}; // listas expandidas con "Ver los N"
  const desplegados = new Set(); // eventos abiertos, para no cerrarlos al refrescar
  const avisos = new Map();
  const VISIBLES = 4;
  let firmaReportes = '';
  const CATEGORIAS = { agua: 'Agua', luz: 'Luz', danos: 'Daños' };
  const COLORES = { agua: '#0b5cad', luz: '#a86400', danos: '#7a1f5c' };
  const nombres = new Map();
  const capas = new Map();
  let mapa = null;
  let marcas = null;
  let limitesBogota = null;

  const formatoFecha = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
  });
  const fecha = (valor) => (valor ? formatoFecha.format(new Date(valor)) : 'sin hora informada');
  // Antigüedad corta para escanear la tarjeta: "hace 10 min", "en 2 h", "hace 3 días".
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
  // La hora termina en "a. m." o "p. m.": evita el punto doble al cerrar una frase.
  const cierre = (texto) => (texto.endsWith('.') ? texto : `${texto}.`);
  const sinTildes = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  function crear(etiqueta, texto, clase) {
    const nodo = document.createElement(etiqueta);
    if (texto) nodo.textContent = texto;
    if (clase) nodo.className = clase;
    return nodo;
  }

  // Identificador aleatorio para que un mismo navegador no confirme dos veces.
  function dispositivo() {
    try {
      let id = localStorage.getItem('qp-dispositivo');
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
        localStorage.setItem('qp-dispositivo', id);
      }
      return id;
    } catch (error) {
      return '';
    }
  }

  // La sesión solo existe si la persona creó alertas.
  function sesion() {
    try { return localStorage.getItem('qp-sesion') || ''; } catch (error) { return ''; }
  }

  async function leer(ruta, cuerpo) {
    const opciones = cuerpo ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dispositivo': dispositivo(), 'X-Sesion': sesion() },
      body: JSON.stringify(cuerpo)
    } : { headers: { 'X-Dispositivo': dispositivo(), 'X-Sesion': sesion() } };
    const res = await fetch(ruta, opciones);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'No se pudo completar la solicitud.');
    return json;
  }

  const tipoDe = (r) => (subcategorias.find((s) => s.id === r.subcategoriaId) || {}).nombre || CATEGORIAS[r.categoria];

  function reportesFiltrados({ ignorarLocalidad = false } = {}) {
    const localidad = ignorarLocalidad ? '' : $('f-localidad').value;
    return reportes.filter((r) =>
      mostrar(r.categoria) &&
      (!localidad || r.localidad === localidad) &&
      (ignorarLocalidad || !barrio || mismoBarrio(r.barrio || '')));
  }

  // Cada evento es un acordeón: el resumen se ve cerrado y el detalle al tocarlo.
  function evento(clave, clase, titulo, subtitulo, estado, claseEstado, confirmaciones = '') {
    const li = crear('li');
    const caja = crear('details', '', `evento ${clase}`);
    caja.id = clave;
    caja.open = desplegados.has(clave);
    caja.addEventListener('toggle', () => { desplegados[caja.open ? 'add' : 'delete'](clave); });
    const cabeza = crear('summary');
    const texto = crear('span', '', 'titulo-evento');
    const linea = crear('small');
    linea.append(subtitulo);
    // Las confirmaciones se leen de un vistazo junto a la zona y la hora.
    if (confirmaciones) linea.append(crear('span', confirmaciones, 'confirmaciones'));
    texto.append(crear('strong', titulo), linea);
    cabeza.append(texto, crear('span', estado, `chip ${claseEstado}`));
    const cuerpo = crear('div', '', 'detalle');
    caja.append(cabeza, cuerpo);
    li.append(caja);
    return { li, cuerpo };
  }

  function boton(texto, clase, accion) {
    const nodo = crear('button', texto, `btn ${clase}`);
    nodo.type = 'button';
    nodo.addEventListener('click', () => accion(nodo));
    return nodo;
  }

  async function confirmar(r, tipo, control) {
    control.disabled = true;
    try {
      const { reporte } = await leer(`api/reportes/${r.id}/confirmar`, { tipo });
      const faltan = 3 - reporte.resuelto;
      if (tipo === 'resuelto') {
        avisos.set(r.id, reporte.estado === 'solucionado' ? 'Quedó marcado como solucionado.'
          : `Anotado. Falta que ${faltan === 1 ? '1 persona más lo confirme' : `${faltan} personas más lo confirmen`}.`);
      } else if (tipo === 'sigue') avisos.set(r.id, 'Anotado: sigue igual.');
      else avisos.set(r.id, 'Gracias, quedó reportado.');
      firmaReportes = '';
      await actualizarReportes();
    } catch (error) {
      control.disabled = false;
      control.textContent = error.message;
    }
  }

  function tarjetaReporte(r) {
    const solucionado = r.estado === 'solucionado';
    const { li, cuerpo } = evento(`reporte-${r.id}`, r.categoria,
      `${tipoDe(r)}${r.barrio ? ` en ${r.barrio}` : ''}`,
      `${nombres.get(r.localidad)} · ${relativo(r.creado) || 'sin hora'}`,
      solucionado ? 'Solucionado' : 'Activo', solucionado ? 'chip-ok' : 'chip-activo',
      r.sigue ? plural(r.sigue, 'confirma', 'confirman') : '');
    const etiquetas = crear('p');
    etiquetas.append(crear('span', 'Reporte de usuario, sin verificar', 'etiqueta'));
    if (r.prueba) etiquetas.append(crear('span', 'Dato de prueba', 'etiqueta'));
    if (r.mio) etiquetas.append(crear('span', 'Lo reportaste tú', 'etiqueta etiqueta-mio'));
    cuerpo.append(etiquetas, crear('p', r.descripcion, 'descripcion'),
      crear('p', `Reportado: ${fecha(r.creado)}`, 'fuente'),
      crear('p', `Reportado por: ${r.nombreAutor || 'Anónimo'}`, 'firma'));
    const novedades = [...(r.novedades || [])].reverse();
    if (novedades.length) {
      const historial = crear('ol', '', 'historial');
      novedades.forEach((n) => {
        const item = crear('li');
        item.append(crear('small', fecha(n.creado)), crear('span', n.texto));
        historial.append(item);
      });
      cuerpo.append(crear('p', 'Novedades', 'rotulo'), historial);
    }
    if (r.tieneFoto) {
      const img = crear('img');
      img.src = `api/reportes/${r.id}/foto`;
      img.alt = `Foto del reporte: ${tipoDe(r)}`;
      img.loading = 'lazy';
      cuerpo.append(img);
    }
    cuerpo.append(crear('p', `Dicen que sigue igual: ${r.sigue}. Dicen que se solucionó: ${r.resuelto}.`, 'fuente'));
    const acciones = crear('div', '', 'acciones');
    if (!solucionado) {
      acciones.append(
        boton('Ya se solucionó', 'btn-success', (b) => confirmar(r, 'resuelto', b)),
        boton('Sigue igual', 'btn-outline-dark', (b) => confirmar(r, 'sigue', b)));
    }
    acciones.append(boton('Actualizar novedad', 'btn-amarillo', () => abrirNovedad(r)));
    cuerpo.append(acciones);
    const aviso = crear('p', avisos.get(r.id) || '', 'aviso-accion');
    aviso.setAttribute('role', 'status');
    cuerpo.append(aviso, boton('Reportar contenido inapropiado', 'btn-link btn-sm', (b) => confirmar(r, 'inapropiado', b)));
    return li;
  }

  let editando = null;
  function abrirNovedad(r) {
    editando = r;
    $('form-novedad').reset();
    $('error-novedad').textContent = '';
    $('novedad-de').textContent = `${tipoDe(r)} en ${nombres.get(r.localidad)}`;
    $('bloque-autor').hidden = !r.mio;
    if (r.mio) {
      const grupos = Object.entries(CATEGORIAS).map(([codigo, nombre]) => {
        const grupo = crear('optgroup');
        grupo.label = nombre;
        grupo.append(...subcategorias.filter((s) => s.categoria === codigo).map((s) => new Option(s.nombre, s.id)));
        return grupo;
      });
      $('n-tipo').replaceChildren(...grupos);
      $('n-tipo').value = r.subcategoriaId;
      $('n-descripcion').value = r.descripcion;
    }
    $('dialogo-novedad').showModal();
  }

  async function guardarNovedad(evt) {
    evt.preventDefault();
    const cuerpo = { nota: $('n-nota').value };
    if (editando.mio) Object.assign(cuerpo, { subcategoriaId: Number($('n-tipo').value), descripcion: $('n-descripcion').value });
    $('guardar-novedad').disabled = true;
    try {
      await leer(`api/reportes/${editando.id}/actualizar`, cuerpo);
      avisos.set(editando.id, 'Novedad guardada.');
      $('dialogo-novedad').close();
      firmaReportes = '';
      await actualizarReportes();
    } catch (error) {
      $('error-novedad').textContent = error.message;
    } finally {
      $('guardar-novedad').disabled = false;
    }
  }

  async function actualizarReportes() {
    try {
      const [lista, categorias] = await Promise.all([leer('api/reportes'), leer('api/categorias')]);
      subcategorias = categorias.subcategorias;
      // Sin cambios no se redibuja: se conserva el foco de quien está leyendo.
      const firma = JSON.stringify(lista.reportes);
      if (firma === firmaReportes) return;
      firmaReportes = firma;
      reportes = lista.reportes;
      pintarLista();
      pintarMapa();
    } catch (error) {
      console.error(error);
    }
  }

  // Los puntos solo se dibujan al acercarse, para no saturar la vista de toda la ciudad.
  function pintarPuntos() {
    if (!mapa) return;
    puntos.clearLayers();
    if (!$('f-localidad').value && mapa.getZoom() < 13) return;
    reportesFiltrados({ ignorarLocalidad: true }).forEach((r) => {
      L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: COLORES[r.categoria], fillOpacity: 1 })
        .bindPopup(() => {
          const caja = crear('div');
          caja.append(crear('strong', tipoDe(r)), crear('p', r.descripcion));
          const ver = crear('button', 'Ver detalle', 'btn btn-dark btn-sm');
          ver.type = 'button';
          ver.addEventListener('click', () => {
            document.querySelector('#f-todo').checked = true;
            abiertas[`reportes-${r.categoria}`] = true;
            desplegados.add(`reporte-${r.id}`);
            elegir(r.localidad);
            $(`grupo-${r.categoria}`).open = true;
            const resumen = $(`reporte-${r.id}`).querySelector('summary');
            resumen.scrollIntoView({ block: 'center' });
            resumen.focus();
          });
          caja.append(ver);
          return caja;
        })
        .addTo(puntos);
    });
  }

  const categoriaElegida = () => document.querySelector('input[name="categoria"]:checked').value;
  const mostrar = (categoria) => !categoriaElegida() || categoriaElegida() === categoria;
  // Las fuentes escriben los barrios de formas distintas: basta con que uno contenga al otro.
  function mismoBarrio(nombre) {
    // Sin artículo inicial: "El Chicó" debe coincidir con "Chico Norte".
    const sinArticulo = (t) => sinTildes(t).replace(/^(el|la|los|las)\s+/, '');
    const a = sinArticulo(nombre);
    const b = sinArticulo(barrio.nombre);
    return Boolean(a) && (a.includes(b) || b.includes(a));
  }

  function filtrados({ ignorarLocalidad = false } = {}) {
    const localidad = ignorarLocalidad ? '' : $('f-localidad').value;
    return datos.cortes.filter((c) =>
      mostrar(c.servicio) &&
      (!localidad || c.localidad === localidad) &&
      (ignorarLocalidad || !barrio || c.barrios.some(mismoBarrio)));
  }

  function tarjeta(corte) {
    const servicio = corte.servicio === 'agua' ? 'agua' : 'luz';
    const enCurso = corte.estado === 'en curso';
    const { li, cuerpo } = evento(`corte-${corte.id}`, corte.servicio,
      `Corte de ${servicio} en ${corte.nombreLocalidad}`,
      `${relativo(corte.inicio) || 'sin hora informada'}`,
      enCurso ? 'En curso' : 'Programado', enCurso ? 'chip-activo' : 'chip-programado',
      corte.barrios.length ? plural(corte.barrios.length, 'barrio', 'barrios') : '');
    cuerpo.append(crear('p', `Desde ${fecha(corte.inicio)} hasta ${fecha(corte.fin)}`, 'descripcion'));
    if (corte.barrios.length) {
      const chips = crear('ul', '', 'barrios');
      chips.append(...corte.barrios.map((b) => crear('li', b)));
      cuerpo.append(crear('p', 'Barrios', 'rotulo'), chips);
    } else cuerpo.append(crear('p', 'La fuente no informa los barrios.'));
    if (corte.proveedor) cuerpo.append(crear('p', `Proveedor: ${corte.proveedor}`));
    const fuente = crear('p', `Fuente: Alcaldía de Bogotá (Enel / Acueducto), vía Elsu (elsu.app)${datos.via === 'mcp' ? ', consultado por MCP' : ''}. Fuente no oficial. `, 'fuente');
    fuente.append(`${cierre(`Consultado: ${fecha(datos.consultado)}`)} `);
    if (corte.enlace) {
      const enlace = crear('a', 'Ver la publicación de la Alcaldía');
      enlace.href = corte.enlace;
      enlace.target = '_blank';
      enlace.rel = 'noopener';
      fuente.append(enlace);
    }
    cuerpo.append(fuente);
    return li;
  }

  function zona() {
    if (barrio) return `${barrio.nombre} (${nombres.get(barrio.localidad)})`;
    const codigo = $('f-localidad').value;
    return codigo ? nombres.get(codigo) : 'toda Bogotá';
  }

  function pintarSeccion(id, items, tarjetaDe, vacio) {
    const lista = $(id);
    const visibles = abiertas[id] ? items : items.slice(0, VISIBLES);
    lista.replaceChildren(...visibles.map(tarjetaDe));
    if (!items.length) lista.append(crear('li', vacio, 'vacio'));
    if (items.length > VISIBLES) {
      const li = crear('li');
      li.append(boton(abiertas[id] ? 'Ver menos' : `Ver los ${items.length}`, 'btn-outline-dark w-100 mb-3',
        () => { abiertas[id] = !abiertas[id]; pintarLista(); }));
      lista.append(li);
    }
  }

  // Cuántas novedades hay de cada categoría en la zona, sin importar la categoría elegida.
  function pintarCuentas() {
    const codigo = $('f-localidad').value;
    const enZona = (localidad, nombresBarrio) => (!codigo || localidad === codigo) && (!barrio || nombresBarrio.some(mismoBarrio));
    const cuenta = { agua: 0, luz: 0, danos: 0 };
    datos.cortes.filter((c) => enZona(c.localidad, c.barrios)).forEach((c) => { cuenta[c.servicio] += 1; });
    reportes.filter((r) => r.estado === 'activo' && enZona(r.localidad, [r.barrio || ''])).forEach((r) => { cuenta[r.categoria] += 1; });
    Object.entries(cuenta).forEach(([categoria, n]) => { $(`n-${categoria}`).textContent = n; });
    $('n-todo').textContent = cuenta.agua + cuenta.luz + cuenta.danos;
  }

  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  function pintarLista() {
    const categoria = categoriaElegida();
    const cortes = filtrados();
    // Primero los que más personas confirman; los solucionados van al final.
    const ciudadanos = reportesFiltrados().sort((a, b) => (a.estado === 'solucionado') - (b.estado === 'solucionado') || b.sigue - a.sigue);
    pintarCuentas();
    $('viendo').replaceChildren('Estás viendo ', crear('strong', categoria ? CATEGORIAS[categoria].toLowerCase() : 'todo'), ' en ', crear('strong', zona()));
    $('quitar').hidden = !categoria && !barrio && !$('f-localidad').value;
    // El enlace abre la misma zona que se está viendo y resume cuánto hay.
    const total = cortes.length + ciudadanos.filter((r) => r.estado === 'activo').length;
    const resumenZona = total ? `hay ${plural(total, 'novedad', 'novedades')}` : 'no hay novedades informadas';
    const texto = `Mira qué pasa en ${zona()}: ${resumenZona}. ${window.location.href}`;
    $('compartir').href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
    Object.keys(CATEGORIAS).forEach((clave) => {
      $(`grupo-${clave}`).hidden = Boolean(categoria) && categoria !== clave;
      const suyos = ciudadanos.filter((r) => r.categoria === clave);
      const activos = suyos.filter((r) => r.estado === 'activo').length;
      const suyosCortes = cortes.filter((c) => c.servicio === clave);
      const partes = [plural(activos, 'reporte activo', 'reportes activos')];
      if (clave !== 'danos') {
        partes.unshift(plural(suyosCortes.length, 'corte', 'cortes'));
        // Una lista vacía no garantiza que no haya cortes.
        const sinCortes = datos.estado === 'error'
          ? 'No se pudo consultar la fuente. Vuelve a intentarlo o revisa los canales del Acueducto y Enel.'
          : datos.estado === 'cargando' ? 'Consultando...'
            : `La fuente no informa cortes de ${clave} en ${zona()}. Esto no garantiza que no los haya.`;
        pintarSeccion(`cortes-${clave}`, suyosCortes, tarjeta, sinCortes);
      }
      $(`detalle-${clave}`).textContent = partes.join(' · ');
      $(`total-${clave}`).textContent = suyosCortes.length + activos;
      pintarSeccion(`reportes-${clave}`, suyos, tarjetaReporte, `Nadie ha reportado nada en ${zona()}. Si ves algo, usa el botón "Reportar algo".`);
    });
  }

  function pintarMapa() {
    if (!mapa) return;
    marcas.clearLayers();
    const conteo = new Map();
    const activos = reportesFiltrados({ ignorarLocalidad: true }).filter((r) => r.estado === 'activo');
    [...filtrados({ ignorarLocalidad: true }), ...activos].forEach((c) => conteo.set(c.localidad, (conteo.get(c.localidad) || 0) + 1));
    const elegida = $('f-localidad').value;
    capas.forEach((capa, codigo) => {
      const n = conteo.get(codigo) || 0;
      capa.setStyle({
        color: codigo === elegida ? '#14171a' : '#4a5560',
        weight: codigo === elegida ? 4 : 1.2,
        fillColor: n ? '#c8102e' : '#c9a227',
        // La localidad elegida se rellena poco para que se lean las calles.
        fillOpacity: codigo === elegida ? 0.12 : n ? Math.min(0.25 + n * 0.1, 0.65) : 0.08
      });
      capa.setTooltipContent(`${nombres.get(codigo)}: ${n ? `${n} novedad(es)` : 'sin información'}`);
      if (n) {
        const icono = L.divIcon({ className: 'conteo', html: `<span>${n}</span>`, iconSize: [30, 30] });
        L.marker(capa.getBounds().getCenter(), { icon: icono, keyboard: false, title: `${nombres.get(codigo)}: ${n}` })
          .on('click', () => elegir(codigo))
          .addTo(marcas);
      }
    });
    // Al ver los puntos sueltos, el número de la localidad estorbaría.
    if (elegida || mapa.getZoom() >= 13) marcas.clearLayers();
    pintarPuntos();
  }

  function pintarEstado() {
    const estado = $('estado');
    const mensajes = {
      cargando: 'Consultando los cortes...',
      ok: cierre(`Actualizado: ${fecha(datos.consultado)}`),
      vacio: `La fuente no informa cortes vigentes (consultada: ${fecha(datos.consultado)}). Esto no garantiza que no los haya.`,
      desactualizado: cierre(`No se pudo actualizar. Se muestran los datos de ${fecha(datos.consultado)}`),
      error: 'Sin información disponible: no se pudo consultar la fuente de cortes. Reintentando en unos segundos.'
    };
    let texto = mensajes[datos.estado];
    if (datos.fuentesCaidas && datos.estado !== 'error') texto += ' Alguna fuente no respondió: la información puede estar incompleta.';
    estado.textContent = texto;
    const problema = datos.estado === 'error' || datos.estado === 'desactualizado';
    estado.classList.toggle('problema', problema);
    $('reintentar').hidden = !problema;
  }

  // Autocompletado de barrios, usable con dedo, ratón y teclado.
  function iniciarBuscador() {
    const campo = $('f-barrio');
    const caja = $('sugerencias');
    let opciones = [];
    let activa = -1;

    function cerrar() {
      caja.hidden = true;
      campo.setAttribute('aria-expanded', 'false');
      campo.removeAttribute('aria-activedescendant');
      activa = -1;
    }

    function marcar(i) {
      activa = i;
      [...caja.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
      const elegido = caja.children[i];
      if (!elegido) return;
      campo.setAttribute('aria-activedescendant', elegido.id);
      elegido.scrollIntoView({ block: 'nearest' });
    }

    function escoger(b) {
      barrio = b;
      campo.value = b.nombre;
      cerrar();
      elegir(b.localidad, { conservarBarrio: true });
    }

    function sugerirBarrios() {
      const texto = sinTildes(campo.value);
      if (!texto) return cerrar();
      const empiezan = barrios.filter((b) => b.clave.startsWith(texto));
      const contienen = barrios.filter((b) => !b.clave.startsWith(texto) && b.clave.includes(texto));
      opciones = [...empiezan, ...contienen].slice(0, 8);
      caja.replaceChildren(...opciones.map((b, i) => {
        const li = crear('li', b.nombre);
        li.id = `sugerencia-${i}`;
        li.setAttribute('role', 'option');
        li.append(crear('small', nombres.get(b.localidad)));
        // mousedown evita que el campo pierda el foco antes de registrar la elección.
        li.addEventListener('mousedown', (e) => e.preventDefault());
        li.addEventListener('click', () => escoger(b));
        return li;
      }));
      if (!opciones.length) {
        const li = crear('li', 'No encontramos ese barrio. Prueba con la localidad.');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-disabled', 'true');
        caja.append(li);
      }
      caja.hidden = false;
      campo.setAttribute('aria-expanded', 'true');
      marcar(opciones.length ? 0 : -1);
    }

    campo.addEventListener('input', () => {
      if (barrio) { barrio = null; pintar(); }
      sugerirBarrios();
    });
    campo.addEventListener('keydown', (e) => {
      if (caja.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const paso = e.key === 'ArrowDown' ? 1 : -1;
        if (opciones.length) marcar((activa + paso + opciones.length) % opciones.length);
      } else if (e.key === 'Enter' && opciones[activa]) {
        e.preventDefault();
        escoger(opciones[activa]);
      } else if (e.key === 'Escape') {
        cerrar();
      }
    });
    campo.addEventListener('blur', cerrar);
  }

  function pintar() {
    pintarEstado();
    pintarLista();
    pintarMapa();
  }

  function enfocar() {
    if (!mapa) return;
    const capa = capas.get($('f-localidad').value);
    mapa.fitBounds(capa ? capa.getBounds() : limitesBogota, { padding: [8, 8] });
  }

  // Cada localidad tiene su propio enlace, para poder compartirlo.
  function guardarEnlace() {
    const url = new URL(window.location.href);
    const codigo = $('f-localidad').value;
    if (codigo) url.searchParams.set('localidad', codigo);
    else url.searchParams.delete('localidad');
    window.history.replaceState(null, '', url);
  }

  // Resumen de la localidad elegida. Si la IA no responde, simplemente no se muestra.
  let pedidoResumen = 0;
  async function actualizarResumen() {
    const codigo = $('f-localidad').value;
    const pedido = ++pedidoResumen;
    $('resumen').hidden = true;
    if (!codigo) return;
    try {
      const { resumen } = await leer(`api/resumen?localidad=${codigo}`);
      if (pedido !== pedidoResumen || !resumen) return;
      $('resumen-texto').textContent = resumen;
      $('resumen').hidden = false;
    } catch (error) {
      console.error(error);
    }
  }

  function elegir(codigo, { conservarBarrio = false } = {}) {
    $('f-localidad').value = codigo;
    if (!conservarBarrio) {
      barrio = null;
      $('f-barrio').value = '';
    }
    guardarEnlace();
    pintar();
    enfocar();
    actualizarResumen();
  }

  function cercaDeMi() {
    const decir = (texto) => { $('cerca-estado').textContent = texto; };
    const sinPermiso = () => decir('No se pudo leer tu ubicación. Escribe el barrio o elige la localidad.');
    if (!navigator.geolocation) return sinPermiso();
    decir('Buscando tu ubicación...');
    navigator.geolocation.getCurrentPosition(async (p) => {
      try {
        const zonaActual = await leer('api/zona', { lat: p.coords.latitude, lng: p.coords.longitude });
        if (!zonaActual.localidad) return decir('Tu ubicación está fuera de Bogotá.');
        elegir(zonaActual.localidad);
        const nombre = nombres.get(zonaActual.localidad);
        decir(zonaActual.barrio ? `Estás en ${zonaActual.barrio}. Ves toda la localidad de ${nombre}.` : `Estás en ${nombre}.`);
      } catch (error) {
        decir(error.message);
      }
    }, sinPermiso, { timeout: 10000 });
  }

  let reintento = null;
  async function actualizarCortes() {
    clearTimeout(reintento);
    try {
      Object.assign(datos, await leer('api/cortes'));
    } catch (error) {
      datos.estado = datos.consultado ? 'desactualizado' : 'error';
    }
    pintar();
    // Si algo falló, se vuelve a probar pronto sin esperar al ciclo normal.
    if (datos.estado === 'error' || datos.estado === 'desactualizado') reintento = setTimeout(actualizarCortes, 15000);
  }

  async function iniciarMapa() {
    if (typeof L === 'undefined') throw new Error('No cargó la librería del mapa');
    const geo = await leer('api/localidades.geojson');
    mapa = L.map('mapa', { scrollWheelZoom: true, zoomSnap: 0.25 });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; colaboradores de OpenStreetMap'
    }).addTo(mapa);
    L.geoJSON(geo, {
      onEachFeature: (feature, capa) => {
        const { codigo } = feature.properties;
        capas.set(codigo, capa);
        capa.bindTooltip(feature.properties.nombre, { sticky: true });
        capa.on('click', () => { if (!$('mapa').classList.contains('eligiendo')) elegir(codigo); });
      }
    }).addTo(mapa);
    marcas = L.layerGroup().addTo(mapa);
    puntos = L.layerGroup().addTo(mapa);
    mapa.on('zoomend', pintarMapa);
    // Encuadre del área urbana: las localidades rurales del sur alejarían demasiado el mapa.
    limitesBogota = L.latLngBounds([4.52, -74.21], [4.80, -74.02]);
    enfocar();
  }

  async function iniciar() {
    const { localidades } = await leer('api/localidades');
    localidades.forEach((l) => {
      nombres.set(l.codigo, l.nombre);
      const opcion = crear('option', l.nombre);
      opcion.value = l.codigo;
      $('f-localidad').append(opcion);
    });

    $('filtros').addEventListener('submit', (e) => e.preventDefault());
    $('f-localidad').addEventListener('change', () => elegir($('f-localidad').value));
    const pedida = new URLSearchParams(window.location.search).get('localidad');
    if (nombres.has(pedida)) $('f-localidad').value = pedida;
    document.querySelectorAll('input[name="categoria"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        if (categoriaElegida()) $(`grupo-${categoriaElegida()}`).open = true;
        pintarLista();
        pintarMapa();
      }));
    $('form-novedad').addEventListener('submit', guardarNovedad);
    $('cerrar-novedad').addEventListener('click', () => $('dialogo-novedad').close());
    $('quitar').addEventListener('click', () => { $('f-todo').checked = true; elegir(''); });
    $('reintentar').addEventListener('click', () => {
      datos.estado = 'cargando';
      pintar();
      actualizarCortes();
    });
    iniciarBuscador();
    $('cerca').addEventListener('click', cercaDeMi);
    leer('api/barrios')
      .then((r) => { barrios = r.barrios.map((b) => ({ ...b, clave: sinTildes(b.nombre) })); })
      .catch((error) => console.error(error));

    iniciarMapa()
      .then(() => { pintarMapa(); enfocar(); })
      .catch(() => { $('mapa').textContent = 'No se pudo cargar el mapa. La lista de abajo tiene la misma información.'; });

    window.QP = {
      $, crear, leer, nombres, actualizarReportes,
      barrios: () => barrios,
      mapa: () => mapa,
      subcategorias: () => subcategorias
    };
    document.dispatchEvent(new Event('qp-listo'));

    await Promise.all([actualizarCortes(), actualizarReportes()]);
    actualizarResumen();
    setInterval(actualizarCortes, ACTUALIZAR_MS);
    setInterval(actualizarReportes, 60 * 1000);
  }

  iniciar().catch(() => {
    $('estado').textContent = 'No se pudo iniciar la aplicación. Recarga la página.';
    $('estado').classList.add('problema');
  });
})();
