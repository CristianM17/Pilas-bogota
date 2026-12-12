// Flujo para reportar: elegir el punto, describir, adjuntar foto y publicar.
document.addEventListener('qp-listo', () => {
  const { $, crear, leer, actualizarReportes, mapa, subcategorias } = window.QP;
  let punto = null;
  let foto = null;
  let revisados = false;

  function modoElegir(activo) {
    $('elegir').hidden = !activo;
    $('mapa').classList.toggle('eligiendo', activo);
    $('reportar').hidden = activo;
    if (activo) $('mapa').scrollIntoView({ block: 'center' });
  }

  function llenarTipos(seleccion) {
    const categoria = $('r-categoria').value;
    const opciones = subcategorias().filter((s) => s.categoria === categoria)
      .map((s) => new Option(s.nombre, s.id));
    $('r-sub').replaceChildren(new Option('Elige una opción', ''), ...opciones, new Option('Otro (crear nuevo)', 'nuevo'));
    if (seleccion) $('r-sub').value = seleccion;
    $('bloque-nueva').hidden = $('r-sub').value !== 'nuevo';
    $('foto-regla').textContent = categoria === 'danos' ? '(obligatoria)' : '(opcional)';
  }

  // Quién firma el reporte: la cuenta, si hay sesión, o anónimo.
  function pintarFirma() {
    const cuenta = window.QP.cuenta;
    $('bloque-anonimo').hidden = !cuenta;
    $('firma').textContent = !cuenta ? 'Se publicará como anónimo. Entra en "Mis alertas" si quieres firmarlo.'
      : $('r-anonimo').checked ? 'Se publicará como anónimo.' : `Se publicará con el nombre ${cuenta.nombre}.`;
  }

  // Si viene del asistente, el formulario llega lleno para revisarlo.
  function usarBorrador() {
    const b = window.QP.borrador;
    if (!b) return;
    window.QP.borrador = null;
    $('r-descripcion').value = b.descripcion;
    $('r-categoria').value = b.categoria;
    llenarTipos(b.subcategoriaId ? String(b.subcategoriaId) : 'nuevo');
    if (!b.subcategoriaId) $('r-nueva').value = b.nueva || '';
    $('sugerencia').textContent = 'Preparado por el asistente. Revísalo y agrega la foto antes de publicar.';
  }

  function abrir(lat, lng) {
    modoElegir(false);
    punto = { lat, lng };
    foto = null;
    revisados = false;
    $('form-reporte').reset();
    $('form-reporte').hidden = false;
    $('publicado').hidden = true;
    $('vista-foto').hidden = true;
    $('parecidos').hidden = true;
    $('error-reporte').textContent = '';
    $('sugerencia').textContent = '';
    $('lugar').textContent = `Punto elegido: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    llenarTipos();
    usarBorrador();
    pintarFirma();
    $('dialogo').showModal();
  }

  // Redibujar la imagen la achica y elimina la ubicación y demás datos ocultos.
  function comprimir(archivo) {
    return new Promise((resolver, rechazar) => {
      const url = URL.createObjectURL(archivo);
      const img = new Image();
      img.onload = () => {
        const escala = Math.min(1, 1280 / Math.max(img.width, img.height));
        const lienzo = document.createElement('canvas');
        lienzo.width = Math.round(img.width * escala);
        lienzo.height = Math.round(img.height * escala);
        lienzo.getContext('2d').drawImage(img, 0, 0, lienzo.width, lienzo.height);
        URL.revokeObjectURL(url);
        resolver(lienzo.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = () => rechazar(new Error('No se pudo leer esa imagen.'));
      img.src = url;
    });
  }

  function mostrarParecidos(lista) {
    const caja = $('parecidos');
    caja.hidden = false;
    caja.replaceChildren(crear('p', 'Ya hay un reporte parecido muy cerca. ¿Es el mismo?'));
    lista.slice(0, 3).forEach((r) => {
      const boton = crear('button', `Yo también lo veo: ${r.descripcion}`, 'btn btn-outline-dark d-block mb-2 text-start');
      boton.type = 'button';
      boton.addEventListener('click', async () => {
        try {
          await leer(`api/reportes/${r.id}/confirmar`, { tipo: 'sigue' });
          await actualizarReportes();
          $('dialogo').close();
        } catch (error) {
          $('error-reporte').textContent = error.message;
        }
      });
      caja.append(boton);
    });
    caja.append(crear('p', 'Si es otro, pulsa Publicar de nuevo.'));
  }

  async function publicar(evento) {
    evento.preventDefault();
    $('error-reporte').textContent = '';
    const sub = $('r-sub').value;
    const reporte = {
      ...punto,
      categoria: $('r-categoria').value,
      subcategoriaId: sub && sub !== 'nuevo' ? Number(sub) : null,
      nuevaSubcategoria: sub === 'nuevo' ? $('r-nueva').value : '',
      descripcion: $('r-descripcion').value,
      barrio: $('r-barrio').value,
      anonimo: $('r-anonimo').checked,
      foto
    };
    $('publicar').disabled = true;
    try {
      if (!revisados && reporte.subcategoriaId) {
        const { reportes } = await leer('api/reportes/parecidos', reporte);
        revisados = true;
        if (reportes.length) {
          mostrarParecidos(reportes);
          return;
        }
      }
      const { canal } = await leer('api/reportes', reporte);
      await actualizarReportes();
      const enlace = crear('a', 'Ver la fuente del canal');
      enlace.href = canal.fuente;
      enlace.target = '_blank';
      enlace.rel = 'noopener';
      $('canal').replaceChildren(`${canal.texto} `, enlace);
      $('form-reporte').hidden = true;
      $('publicado').hidden = false;
      $('listo').focus();
    } catch (error) {
      $('error-reporte').textContent = error.message;
    } finally {
      $('publicar').disabled = false;
    }
  }

  async function sugerir() {
    const descripcion = $('r-descripcion').value.trim();
    // No se pisa lo que la persona ya eligió.
    if (descripcion.length < 8 || $('r-sub').value) return;
    $('sugerencia').textContent = 'Buscando la categoría...';
    try {
      const { sugerencia, origen } = await leer('api/sugerencia', { descripcion });
      if (!sugerencia || $('r-sub').value) {
        $('sugerencia').textContent = '';
        return;
      }
      $('r-categoria').value = sugerencia.categoria;
      llenarTipos(sugerencia.subcategoriaId ? String(sugerencia.subcategoriaId) : 'nuevo');
      if (!sugerencia.subcategoriaId) $('r-nueva').value = sugerencia.nueva;
      const quien = origen === 'ia' ? 'Sugerido por IA' : 'Sugerencia automática';
      const que = sugerencia.subcategoriaId ? sugerencia.nombre : `crear "${sugerencia.nueva}"`;
      $('sugerencia').textContent = `${quien}: ${que}. Revísala y cámbiala si no corresponde.`;
    } catch (error) {
      $('sugerencia').textContent = '';
      console.error(error);
    }
  }

  $('r-categoria').replaceChildren(new Option('Daños', 'danos'), new Option('Agua', 'agua'), new Option('Luz', 'luz'));
  $('r-categoria').addEventListener('change', () => llenarTipos());
  $('r-sub').addEventListener('change', () => { $('bloque-nueva').hidden = $('r-sub').value !== 'nuevo'; revisados = false; });
  $('r-descripcion').addEventListener('change', sugerir);
  $('r-foto').addEventListener('change', async () => {
    const archivo = $('r-foto').files[0];
    foto = null;
    $('vista-foto').hidden = true;
    if (!archivo) return;
    try {
      foto = await comprimir(archivo);
      $('vista-foto').src = foto;
      $('vista-foto').hidden = false;
      $('error-reporte').textContent = '';
    } catch (error) {
      $('error-reporte').textContent = error.message;
    }
  });

  window.QP.elegirPunto = () => {
    modoElegir(true);
    $('usar-ubicacion').focus();
  };
  $('r-anonimo').addEventListener('change', pintarFirma);
  $('cancelar-elegir').addEventListener('click', () => { window.QP.borrador = null; modoElegir(false); });
  $('usar-centro').addEventListener('click', () => {
    if (!mapa()) return;
    const c = mapa().getCenter();
    abrir(c.lat, c.lng);
  });
  $('usar-ubicacion').addEventListener('click', () => {
    navigator.geolocation.getCurrentPosition(
      (p) => abrir(p.coords.latitude, p.coords.longitude),
      () => { $('elegir').querySelector('p').textContent = 'No se pudo leer tu ubicación. Toca el mapa o usa el centro.'; },
      { enableHighAccuracy: true, timeout: 10000 });
  });
  if (mapa()) escucharMapa(); else setTimeout(escucharMapa, 1500);
  function escucharMapa() {
    if (!mapa()) return;
    mapa().on('click', (e) => { if (!$('elegir').hidden) abrir(e.latlng.lat, e.latlng.lng); });
  }

  $('form-reporte').addEventListener('submit', publicar);
  $('cerrar').addEventListener('click', () => $('dialogo').close());
  $('listo').addEventListener('click', () => $('dialogo').close());
});
