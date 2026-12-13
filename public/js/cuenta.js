// Acceso con código al correo y preferencias de alertas.
document.addEventListener('qp-listo', () => {
  const { $, crear, leer, nombres } = window.QP;
  const CATEGORIAS = { '': 'Todo', agua: 'Agua', luz: 'Luz', danos: 'Daños' };
  let correo = '';

  const decir = (texto) => { $('a-estado').textContent = texto; };

  function guardarSesion(token) {
    document.dispatchEvent(new Event('qp-cambio-sesion'));
    try {
      if (token) localStorage.setItem('qp-sesion', token);
      else localStorage.removeItem('qp-sesion');
    } catch (error) {
      console.error(error);
    }
  }

  function pintar() {
    const cuenta = window.QP.cuenta;
    $('abrir-cuenta').textContent = cuenta ? `Mis alertas (${cuenta.nombre})` : 'Mis alertas';
    $('abrir-cuenta').classList.toggle('con-cuenta', Boolean(cuenta));
    $('panel-cuenta').hidden = !cuenta;
    $('form-codigo').hidden = Boolean(cuenta);
    $('form-entrar').hidden = true;
    if (!cuenta) return;
    $('p-nombre').value = cuenta.nombre;
    $('mis-alertas').replaceChildren(...cuenta.alertas.map((a, i) => {
      const li = crear('li', '', 'alerta-guardada');
      const quitar = crear('button', 'Quitar', 'btn btn-outline-dark btn-sm');
      quitar.type = 'button';
      quitar.addEventListener('click', () => guardar(cuenta.alertas.filter((_, n) => n !== i)));
      li.append(crear('span', `${CATEGORIAS[a.categoria]} en ${a.barrio ? `${a.barrio}, ` : ''}${nombres.get(a.localidad)}`), quitar);
      return li;
    }));
    if (!cuenta.alertas.length) $('mis-alertas').append(crear('li', 'Aún no tienes alertas.', 'vacio'));
  }

  async function guardar(alertas) {
    try {
      const { cuenta } = await leer('api/cuenta/alertas', { nombre: $('p-nombre').value, alertas });
      window.QP.cuenta = cuenta;
      pintar();
      decir('Guardado.');
    } catch (error) {
      decir(error.message);
    }
  }

  function olvidar(mensaje) {
    guardarSesion('');
    window.QP.cuenta = null;
    pintar();
    decir(mensaje);
  }

  $('p-localidad').replaceChildren(...[...nombres].map(([codigo, nombre]) => new Option(nombre, codigo)));
  const llenarBarrios = async () => {
    if (!window.QP.barrios().length && window.QP.cargarBarrios) {
      await window.QP.cargarBarrios();
    }
    const suyos = window.QP.barrios().filter((b) => b.localidad === $('p-localidad').value);
    $('lista-barrios').replaceChildren(...suyos.map((b) => new Option(b.nombre)));
  };
  $('p-localidad').addEventListener('change', llenarBarrios);

  $('abrir-cuenta').addEventListener('click', () => {
    decir('');
    pintar();
    llenarBarrios();
    $('dialogo-cuenta').showModal();
  });
  window.QP.revisarAlerta = ({ localidad, barrio, categoria }) => {
    $('abrir-cuenta').click();
    $('p-localidad').value = localidad;
    llenarBarrios();
    $('p-barrio').value = barrio;
    $('p-categoria').value = categoria;
    $('p-agregar').textContent = 'Confirmar y agregar zona';
    if (window.QP.cuenta) $('p-agregar').focus();
  };
  $('dialogo-cuenta').addEventListener('close', () => {
    $('p-agregar').textContent = 'Agregar zona';
  });
  $('cerrar-cuenta').addEventListener('click', () => $('dialogo-cuenta').close());

  $('form-codigo').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!$('a-acepto').checked) return decir('Marca la casilla para continuar.');
    correo = $('a-correo').value;
    decir('Enviando...');
    try {
      const { codigoDemo } = await leer('api/cuenta/codigo', { correo });
      $('form-codigo').hidden = true;
      $('form-entrar').hidden = false;
      $('a-codigo').focus();
      decir(codigoDemo ? `Modo de demostración, no se envía correo. Tu código es ${codigoDemo}.` : 'Revisa tu correo, también la carpeta de no deseados.');
    } catch (error) {
      decir(error.message);
    }
  });

  $('form-entrar').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { token, cuenta } = await leer('api/cuenta/entrar', { correo, codigo: $('a-codigo').value, nombre: $('a-nombre').value });
      guardarSesion(token);
      window.QP.cuenta = cuenta;
      pintar();
      decir('Entraste. Agrega la zona que quieres seguir.');
    } catch (error) {
      decir(error.message);
    }
  });

  $('p-agregar').addEventListener('click', async () => {
    const alerta = { categoria: $('p-categoria').value, localidad: $('p-localidad').value, barrio: $('p-barrio').value.trim() };
    const existe = (a) => a.localidad === alerta.localidad && a.barrio === alerta.barrio && a.categoria === alerta.categoria;
    if (window.QP.cuenta.alertas.some(existe)) return decir('Ya tienes esa alerta.');
    $('p-agregar').disabled = true;
    try {
      await guardar([...window.QP.cuenta.alertas, alerta]);
      if (window.QP.cuenta?.alertas.some(existe)) decir('Alerta guardada.');
    } finally { $('p-agregar').disabled = false; }
  });
  $('p-nombre').addEventListener('change', () => guardar(window.QP.cuenta.alertas));
  $('p-salir').addEventListener('click', async () => {
    await leer('api/cuenta/salir', {}).catch((error) => console.error(error));
    olvidar('Cerraste la sesión.');
  });
  // Dos toques para borrar, sin ventanas emergentes.
  $('p-borrar').addEventListener('click', async () => {
    const boton = $('p-borrar');
    if (boton.dataset.seguro !== 'si') {
      boton.dataset.seguro = 'si';
      boton.textContent = 'Toca otra vez para borrar tu cuenta';
      return;
    }
    boton.dataset.seguro = '';
    boton.textContent = 'Borrar mi cuenta';
    try {
      await leer('api/cuenta/borrar', {});
      olvidar('Tu cuenta y tus alertas se borraron.');
    } catch (error) {
      decir(error.message);
    }
  });

  let token = '';
  try { token = localStorage.getItem('qp-sesion') || ''; } catch (error) { console.error(error); }
  if (token) {
    leer('api/cuenta')
      .then(({ cuenta }) => { window.QP.cuenta = cuenta; pintar(); })
      .catch(() => guardarSesion(''));
  }
});
