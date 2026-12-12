// Almacén en memoria: solo para desarrollar sin base de datos. Se borra al reiniciar.
function crearAlmacenMemoria() {
  const subcategorias = [];
  const reportes = [];
  const confirmaciones = new Set();
  const publico = ({ foto, dispositivo, novedades, ...r }) => ({
    ...r,
    tieneFoto: Boolean(foto),
    novedades: novedades.map(({ texto, creado }) => ({ texto, creado }))
  });
  const visible = (id) => reportes.find((r) => r.id === id && r.estado !== 'oculto');

  return {
    tipo: 'memoria',
    async iniciar() {},
    async subcategorias() { return subcategorias.map((s) => ({ ...s })); },
    async crearSubcategoria({ categoria, nombre, clave, origen }) {
      const existente = subcategorias.find((s) => s.clave === clave);
      if (existente) return { ...existente };
      const nueva = { id: subcategorias.length + 1, categoria, nombre, clave, origen };
      subcategorias.push(nueva);
      return { ...nueva };
    },
    async reportes() {
      return reportes.filter((r) => r.estado !== 'oculto').map(publico).reverse();
    },
    async crearReporte(datos) {
      const reporte = { id: reportes.length + 1, estado: 'activo', sigue: 0, resuelto: 0, inapropiado: 0, autor: '', nombreAutor: '', novedades: [], ...datos };
      reportes.push(reporte);
      return publico(reporte);
    },
    async reporte(id) {
      const reporte = visible(id);
      return reporte ? publico(reporte) : null;
    },
    async editarReporte(id, cambios) {
      Object.assign(visible(id), cambios);
    },
    async agregarNovedad(id, novedad) {
      visible(id).novedades.push(novedad);
    },
    async foto(id) {
      const reporte = visible(id);
      return reporte ? reporte.foto : null;
    },
    // Un dispositivo cuenta una sola vez por tipo y reporte.
    async confirmar(id, tipo, dispositivo, umbral) {
      const reporte = visible(id);
      if (!reporte) return null;
      const llave = `${id}|${tipo}|${dispositivo}`;
      if (!confirmaciones.has(llave)) {
        confirmaciones.add(llave);
        reporte[tipo] += 1;
        if (tipo === 'resuelto' && reporte.resuelto >= umbral) reporte.estado = 'solucionado';
        if (tipo === 'inapropiado' && reporte.inapropiado >= umbral) reporte.estado = 'oculto';
      }
      return publico(reporte);
    }
  };
}

module.exports = { crearAlmacenMemoria };
