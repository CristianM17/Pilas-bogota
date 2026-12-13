// SQLite: nativo en Node 24. En Node 20 (la plataforma) se usa una versión en WebAssembly,
// que no requiere compilar. Allí los incidentes viven en memoria: el recolector los vuelve a
// traer al reiniciar y los reportes ciudadanos se guardan aparte, en MySQL.
function compatible() {
  const { Database } = require('node-sqlite3-wasm');
  return class {
    constructor() { this.db = new Database(':memory:'); }
    exec(sql) { this.db.exec(sql); }
    prepare(sql) {
      const db = this.db;
      return {
        run: (...valores) => db.run(sql, valores),
        get: (...valores) => db.get(sql, valores) || undefined,
        all: (...valores) => db.all(sql, valores)
      };
    }
    close() { this.db.close(); }
  };
}

function cargar() {
  if (process.env.SQLITE_WASM !== '1') {
    try {
      return require('node:sqlite').DatabaseSync;
    } catch (error) {
      if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    }
  }
  return compatible();
}

module.exports = { DatabaseSync: cargar() };
