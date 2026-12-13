// Compartido entre Express y el navegador. Solo contiene frases públicas, sin datos de usuarios.
(function () {
  const frases = {
    hola: '¡Hola! Soy Seraf. Te escucho.',
    aqui: 'Aquí estoy. Cuéntame, ¿en qué te ayudo?',
    bien: '¡De maravilla! ¿Y tú, cómo vas?',
    gusto: '¡Qué bueno! ¿Qué quieres consultar hoy?',
    oigo: 'Sí, te escucho bien. ¿Qué necesitas?',
    listo: 'Listo, te escucho.',
    gracias: '¡Con mucho gusto!',
    adios: '¡Hasta luego! Que tengas un buen día.',
    nombre: 'Soy Seraf, el asistente de Pilas, Bogotá.',
    ayuda: 'Puedo consultar cortes, mostrarte una zona del mapa o ayudarte a reportar un problema. ¿Por dónde empezamos?',
    conexion: 'Te escucho, pero perdí la conexión con Pilas. En cuanto vuelva, podremos consultar los datos.',
    sinVoz: 'Te escucho. La respuesta está en el chat, pero en este momento no puedo leerla completa.',
    repetir: '¿Me lo puedes repetir, por favor?',
    privado: 'Por favor, quita los datos personales y vuelve a intentarlo.'
  };

  function reconocer(texto, anterior) {
    const limpio = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    // Mantener la consulta intacta cuando un saludo precede a una orden.
    const t = limpio.replace(/\b(seraph|seraf|serap|seraff|serafin|sara|ceraf|seras|lorenzo)\b/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!t && limpio) return 'aqui';
    if (/^(hola+|oye|hey|buenas|buenos dias|buenas (tardes|noches))( de nuevo)?$/.test(t)) {
      return anterior === 'hola' ? 'aqui' : 'hola';
    }
    if (/^(muy bien|bien|todo bien|estoy bien|excelente|super)( gracias)?$/.test(t) && anterior === 'bien') return 'gusto';
    const pregunta = t.replace(/^(hola|oye|hey|buenas|buenos dias|buenas tardes|buenas noches) /, '');
    if (/^(como (estas|vas|te va|andas|has estado)|que tal|todo bien)( hoy)?$/.test(pregunta)) return 'bien';
    if (/^(si |hola )?(me (escuchas|oyes|puedes escuchar|puedes oir)|estas ahi|puedes hablar|si me escuchas|me escuchas bien)$/.test(pregunta)) return 'oigo';
    if (/^(quien eres|como te llamas|cual es tu nombre)$/.test(pregunta)) return 'nombre';
    if (/^(ayuda|que (puedes|sabes) hacer|en que me puedes ayudar|como me puedes ayudar)$/.test(pregunta)) return 'ayuda';
    if (/^(gracias|muchas gracias|mil gracias|te agradezco)$/.test(t)) return 'gracias';
    if (/^(adios|hasta luego|chao|hasta pronto)$/.test(t)) return 'adios';
    if (/^(hablame|dime algo|respondeme|contesta|responde|prueba de sonido)$/.test(pregunta)) return 'listo';
    return null;
  }
  // Solo se permite leer respuestas generadas por las herramientas. No se envía al
  // sintetizador el historial, el dictado, la descripción del borrador ni la cuenta.
  function narrar(r) {
    if (r.borrador) return 'Preparé el borrador. Marca el punto en el mapa y revísalo antes de publicar.';
    if (r.herramienta === 'mapa' && r.mapa) {
      const { categoria, fuente } = r.mapa;
      const nombre = r.contexto.nombre;
      const filtro = [fuente, categoria === 'danos' ? 'daños' : categoria].filter(Boolean).join(' de ');
      return 'Te muestro ' + nombre + (filtro ? ' con el filtro de ' + filtro : '') + '.';
    }
    return r.voz || r.pregunta;
  }

  const api = { reconocer, frases, narrar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.conversacionPilas = api;
})();
