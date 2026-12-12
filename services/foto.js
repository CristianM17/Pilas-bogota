// Valida la foto y le quita los metadatos (EXIF, GPS, comentarios) antes de guardarla.
const MAXIMO_BYTES = 700 * 1024;

function limpiarJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new Error('La foto debe ser JPEG.');
  const partes = [buffer.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buffer.length) {
    if (buffer[i] !== 0xff) throw new Error('La foto está dañada.');
    const marca = buffer[i + 1];
    if (marca === 0xda) { // desde aquí van los datos de la imagen
      partes.push(buffer.subarray(i));
      return Buffer.concat(partes);
    }
    const fin = i + 2 + buffer.readUInt16BE(i + 2);
    if (fin > buffer.length) throw new Error('La foto está dañada.');
    const esMetadato = (marca >= 0xe1 && marca <= 0xef) || marca === 0xfe;
    if (!esMetadato) partes.push(buffer.subarray(i, fin));
    i = fin;
  }
  throw new Error('La foto está dañada.');
}

function leerFoto(dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw new Error('La foto debe ser JPEG.');
  const buffer = Buffer.from(m[1], 'base64');
  if (buffer.length > MAXIMO_BYTES) throw new Error('La foto es demasiado grande.');
  return limpiarJpeg(buffer);
}

module.exports = { leerFoto, limpiarJpeg };
