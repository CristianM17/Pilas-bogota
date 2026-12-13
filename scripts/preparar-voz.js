// Respaldo local opcional. bsdtar (incluido en Windows) convierte el modelo oficial para Vosk WebAssembly.
const { readFile, writeFile, mkdtemp, rm, rename } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

async function preparar() {
  const carpeta = path.join(__dirname, '..', 'data');
  const tmp = await mkdtemp(path.join(carpeta, 'vosk-'));
  try {
    const bytes = process.argv[2] ? await readFile(process.argv[2]) : await descargar();
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== '09b239888f633ef2f0b4e09736e3d9936acfd810bc65d53fad45261762c6511f') {
      throw new Error('El modelo recibido no coincide con la versión esperada.');
    }
    await writeFile(path.join(tmp, 'modelo.zip'), bytes);
    execFileSync(process.platform === 'win32' ? 'tar.exe' : 'bsdtar',
      ['-czf', 'es.tar.gz', '@modelo.zip'], { cwd: tmp });
    await rename(path.join(tmp, 'es.tar.gz'), path.join(carpeta, 'voz-es.tar.gz'));
    console.log('Modelo español de Vosk preparado.');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function descargar() {
  const res = await fetch('https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.zip');
  if (!res.ok) throw new Error('No se pudo descargar el modelo de español.');
  return Buffer.from(await res.arrayBuffer());
}
preparar().catch((e) => { console.error(e.message); process.exitCode = 1; });
