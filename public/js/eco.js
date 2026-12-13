// Comparar lo dictado con lo que realmente sonó. Nunca se pausa la captura.
(function () {
  const normalizar = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ').trim();

  // Distancia de edición contra cualquier fragmento de la locución. La primera
  // fila a cero permite que el micrófono solo haya captado el final de la frase.
  function comparar(texto, voz, final) {
    if ((' ' + voz + ' ').includes(' ' + texto + ' ')) return texto.length;
    if (!texto.includes(' ')) {
      const ultima = voz.slice(voz.lastIndexOf(' ') + 1);
      return texto.length >= 7 && (texto + 'n' === ultima || ultima + 'n' === texto) ? texto.length : 0;
    }
    if (texto.length < 8) return 0;
    // No confundir «quiero mover el mapa» con la sugerencia «mover el mapa».
    const inicio = texto.split(' ', 1)[0];
    if (/^(quiero|necesito|muestrame|dime|llevame|acercame|busca|oye|seraf|seraph|no)$/.test(inicio)
        && !(' ' + voz + ' ').includes(' ' + inicio + ' ')) return 0;
    const fila = new Uint16Array(voz.length + 1);
    const ultima = texto.slice(texto.lastIndexOf(' ') + 1);
    let corte = 0;
    const finalVoz = voz.slice(voz.lastIndexOf(' ') + 1);
    let mejor = Infinity;
    for (let i = 1; i <= texto.length; i++) {
      let diagonal = fila[0];
      fila[0] = i;
      for (let j = 1; j <= voz.length; j++) {
        const anterior = fila[j];
        fila[j] = Math.min(anterior + 1, fila[j - 1] + 1, diagonal + (texto[i - 1] === voz[j - 1] ? 0 : 1));
        diagonal = anterior;
      }
      // Un final del altavoz y una orden nueva pueden venir en un mismo dictado.
      // Cortar solo en un límite de palabra, conservando incluso una zona corta.
      if (texto[i] === ' ' && i >= 8 && texto.indexOf(' ') < i) {
        // No dejar como consulta la última palabra de un eco largo.
        if (!texto.slice(0, i).endsWith(' ' + finalVoz)) continue;
        const error = fila[voz.length] / i;
        if (error <= 0.22 && error < mejor) { corte = i; mejor = error; }
      }
    }
    if (corte && fila[voz.length] > texto.length * mejor) return corte;
    // Un parcial puede terminar a mitad de palabra («demuestro que» por «te muestro Ke…»).
    if (!final && fila.some((valor) => valor <= texto.length / 3)) return texto.length;
    for (let j = 1; j <= voz.length; j++) {
      if (voz[j] !== ' ' && j !== voz.length) continue;
      if (fila[j] > texto.length * (texto.length >= 14 ? 0.26 : 0.2)) continue;
      // Una palabra nueva («reporte de agua») no es una errata de la anterior.
      const palabra = voz.slice(voz.lastIndexOf(' ', j - 1) + 1, j);
      if (palabra === ultima || (ultima.length >= 5 && palabra.startsWith(ultima.slice(0, 4)))) return texto.length;
    }
    return 0;
  }

  function crearFiltroEco(ahora = () => performance.now()) {
    let actual;
    let recientes = [];
    function iniciar(texto) {
      actual = normalizar(texto);
    }
    function terminar() {
      if (!actual) return;
      recientes = [{ voz: actual, fin: ahora() }, ...recientes.slice(0, 1)];
      actual = '';
    }
    function filtrar(original, final) {
      const t = normalizar(original);
      if (!t) return '';
      if (/^(para|basta|silencio|detente|alto|callate|deja de hablar|(?:seraph |seraf )?(?:apaga|desactiva|silencia) (?:el )?micro(?:fono)?)$/.test(t)) return original;
      const instante = ahora();
      recientes = recientes.filter((r) => instante - r.fin < 4500);
      const voces = recientes.map((r) => t.includes(' ') || instante - r.fin < 1100
        ? r.voz : r.voz.slice(r.voz.lastIndexOf(' ') + 1));
      if (actual) voces.unshift(actual);
      if (!voces.length) return original;

      // Un primer parcial corto («queda» por «qué zona») aún puede corregirse.
      if (actual && !final && t.length < 8 && !/^(oye|seraf|seraph|ayuda)$/.test(t)) return '';
      let corte = 0;
      for (const voz of voces) {
        corte = Math.max(corte, comparar(t, voz, final));
        if (corte === t.length) return '';
      }
      // El reconocedor puede unir trozos de dos intervenciones consecutivas.
      if (voces.length > 1) {
        const partes = t.split(' ');
        for (let i = 2; i <= partes.length - 2; i++) {
          const inicio = ' ' + partes.slice(0, i).join(' ') + ' ';
          const fin = ' ' + partes.slice(i).join(' ') + ' ';
          if (voces.some((v, j) => (' ' + v + ' ').includes(fin) &&
            voces.slice(j + 1).some((a) => (' ' + a + ' ').includes(inicio)))) return '';
        }
      }
      if (!corte) return original;
      // Mantener mayúsculas y tildes de la parte nueva.
      const cantidad = t.slice(0, corte).split(' ').length;
      const palabras = Array.from(original.matchAll(/[\p{L}\p{M}\d]+/gu));
      return original.slice(palabras[cantidad].index);
    }
    return { iniciar, terminar, filtrar };
  }

  const api = { crearFiltroEco, normalizar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.ecoPilas = api;
})();
