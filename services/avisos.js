// Convierte reportes y cortes en los eventos que se comparan con las alertas.
const { barrioDe } = require('./ubicacion');

function eventoReporte(reporte, subcategorias) {
  const tipo = subcategorias.find((s) => s.id === reporte.subcategoriaId);
  return {
    clave: `reporte-${reporte.id}`, categoria: reporte.categoria, localidad: reporte.localidad,
    // Cuenta el barrio escrito y el del punto marcado en el mapa: pueden no ser iguales.
    barrios: [reporte.barrio, barrioDe(reporte.lat, reporte.lng)].filter(Boolean),
    texto: `Reporte sin verificar: ${(tipo && tipo.nombre) || reporte.categoria}${reporte.barrio ? ` en ${reporte.barrio}` : ''}.`
  };
}

function eventoCorte(corte) {
  return {
    clave: `corte-${corte.id}`, categoria: corte.servicio, localidad: corte.localidad, barrios: corte.barrios,
    texto: `Corte de ${corte.servicio} ${corte.estado} en ${corte.nombreLocalidad}${corte.barrios.length ? ` (${corte.barrios.slice(0, 6).join(', ')})` : ''}.`
  };
}

// Lo que sigue vigente. Los datos de prueba no se envían por correo.
const eventosVigentes = (cortes, reportes, subcategorias) => [
  ...cortes.map(eventoCorte),
  ...reportes.filter((r) => r.estado === 'activo' && !r.prueba).map((r) => eventoReporte(r, subcategorias))
];

module.exports = { eventoReporte, eventoCorte, eventosVigentes };
