// Convierte lo que la persona cuenta (escrito o dictado) en un borrador de reporte.
// Siempre lo revisa y lo publica la persona.
const { sugerir, datosPersonales } = require('./categorias');
const { Rechazo } = require('./reportes');

function crearAsistente(ia) {
  return async function conversar(mensajes, subcategorias) {
    const textos = (Array.isArray(mensajes) ? mensajes : []).slice(-6)
      .map((m) => String(m || '').replace(/\s+/g, ' ').trim().slice(0, 300)).filter(Boolean);
    const texto = textos.join('. ').slice(0, 300);
    const personal = datosPersonales(texto);
    if (personal) throw new Rechazo(`Quita ${personal}: no publicamos datos personales.`);
    if (texto.length < 8) return { pregunta: 'Cuéntame un poco más: ¿qué está pasando?', origen: 'palabras' };

    const conIa = await ia.clasificar(texto, subcategorias);
    if (conIa) return { borrador: { ...conIa, descripcion: texto }, origen: 'ia' };

    const simple = sugerir(texto);
    const tipo = simple && subcategorias.find((s) => s.categoria === simple.categoria && s.nombre === simple.nombre);
    if (tipo) return { borrador: { categoria: tipo.categoria, subcategoriaId: tipo.id, nombre: tipo.nombre, descripcion: texto }, origen: 'palabras' };
    if (textos.length < 3) return { pregunta: '¿Es algo de agua, de luz o un daño en la calle, como un hueco o un árbol caído?', origen: 'palabras' };
    return { borrador: { categoria: 'danos', subcategoriaId: null, nueva: '', nombre: '', descripcion: texto }, origen: 'palabras' };
  };
}

module.exports = { crearAsistente };
