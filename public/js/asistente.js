// Reporte asistido: se cuenta por chat o por voz y el resultado se revisa en el formulario.
document.addEventListener('qp-listo', () => {
  const { $, crear, leer } = window.QP;
  const Voz = window.SpeechRecognition || window.webkitSpeechRecognition;
  let mensajes = [];
  let escucha = null;
  let porVoz = false;

  function burbuja(texto, quien) {
    const nodo = crear('p', texto, `burbuja ${quien}`);
    $('chat').append(nodo);
    nodo.scrollIntoView({ block: 'nearest' });
    return nodo;
  }

  function responder(texto) {
    burbuja(texto, 'asistente');
    // Si la persona habló, también se le responde en voz alta.
    if (porVoz && window.speechSynthesis) {
      const frase = new SpeechSynthesisUtterance(texto);
      frase.lang = 'es-CO';
      window.speechSynthesis.speak(frase);
    }
  }

  function ofrecer({ borrador, origen }) {
    const categorias = { agua: 'Agua', luz: 'Luz', danos: 'Daños' };
    const tipo = borrador.nombre || borrador.nueva || 'por elegir';
    const quien = origen === 'ia' ? 'La IA entendió' : 'Entendí';
    responder(`${quien}: ${categorias[borrador.categoria]}, ${tipo}. Falta marcar el punto en el mapa y revisar antes de publicar.`);
    const boton = crear('button', 'Marcar el punto en el mapa', 'btn btn-dark mb-2');
    boton.type = 'button';
    boton.addEventListener('click', () => {
      window.QP.borrador = borrador;
      $('dialogo-asistente').close();
      window.QP.elegirPunto();
    });
    $('chat').append(boton);
    boton.scrollIntoView({ block: 'nearest' });
  }

  async function enviar(evento) {
    if (evento) evento.preventDefault();
    const texto = $('c-texto').value.trim();
    if (!texto) return;
    burbuja(texto, 'persona');
    $('c-texto').value = '';
    $('c-enviar').disabled = true;
    $('c-estado').textContent = 'Pensando...';
    try {
      const respuesta = await leer('api/asistente', { mensajes: [...mensajes, texto] });
      mensajes.push(texto);
      $('c-estado').textContent = '';
      if (respuesta.borrador) ofrecer(respuesta);
      else responder(respuesta.pregunta);
    } catch (error) {
      $('c-estado').textContent = error.message;
    } finally {
      $('c-enviar').disabled = false;
    }
  }

  function dejarDeEscuchar() {
    if (escucha) escucha.abort();
    escucha = null;
    $('c-voz').setAttribute('aria-pressed', 'false');
    $('c-voz').textContent = 'Hablar';
  }

  if (Voz) {
    $('c-voz').hidden = false;
    $('c-voz').addEventListener('click', () => {
      if (escucha) return dejarDeEscuchar();
      escucha = new Voz();
      escucha.lang = 'es-CO';
      escucha.interimResults = false;
      escucha.onresult = (e) => {
        $('c-texto').value = e.results[0][0].transcript.slice(0, 300);
        porVoz = true;
        enviar();
      };
      escucha.onerror = () => { $('c-estado').textContent = 'No se pudo usar el micrófono. Revisa el permiso o escribe el mensaje.'; };
      escucha.onend = () => { escucha = null; dejarDeEscuchar(); };
      $('c-voz').setAttribute('aria-pressed', 'true');
      $('c-voz').textContent = 'Escuchando... tocar para parar';
      $('c-estado').textContent = '';
      escucha.start();
    });
  } else {
    $('c-voz-aviso').hidden = false;
  }

  $('reportar').addEventListener('click', () => $('dialogo-modo').showModal());
  $('cerrar-modo').addEventListener('click', () => $('dialogo-modo').close());
  $('modo-formulario').addEventListener('click', () => {
    $('dialogo-modo').close();
    window.QP.borrador = null;
    window.QP.elegirPunto();
  });
  $('modo-asistente').addEventListener('click', () => {
    $('dialogo-modo').close();
    mensajes = [];
    porVoz = false;
    $('chat').replaceChildren();
    $('c-estado').textContent = '';
    burbuja('Hola. Cuéntame qué está pasando en la calle.', 'asistente');
    $('dialogo-asistente').showModal();
    $('c-texto').focus();
  });
  $('form-chat').addEventListener('submit', enviar);
  $('c-texto').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) enviar(e);
  });
  $('c-cerrar').addEventListener('click', () => $('dialogo-asistente').close());
  $('dialogo-asistente').addEventListener('close', () => {
    dejarDeEscuchar();
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  });
});
