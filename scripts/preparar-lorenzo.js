// Ejecutar únicamente cuando cambie el catálogo de frases públicas.
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { crearVoz } = require('../services/voz');
const { frases } = require('../public/js/conversacion');

async function preparar() {
  const carpeta = path.join(__dirname, '..', 'public', 'voz');
  await mkdir(carpeta, { recursive: true });
  const voz = crearVoz();
  try {
    for (const [clave, texto] of Object.entries(frases)) {
      if (process.argv.length > 2 && !process.argv.slice(2).includes(clave)) continue;
      const partes = [];
      const res = {
        set() {}, type() {}, status() { return this; },
        write(b) { partes.push(b); }, end(b) { if (b) partes.push(b); }
      };
      await voz.reproducir(voz.autorizar({ pregunta: texto }), res);
      const audio = Buffer.concat(partes);
      if (audio.length < 1000) throw new Error('No se generó ' + clave);
      await writeFile(path.join(carpeta, clave + '.mp3'), audio);
      console.log(clave, audio.length);
    }
  } finally { voz.cerrar(); }
}
preparar().catch((e) => { console.error(e.message); process.exitCode = 1; });
