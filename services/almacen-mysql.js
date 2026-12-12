// Almacén persistente. Las tablas se crean solas y el arranque se puede repetir.
const mysql = require('mysql2/promise');

const TABLAS = [
  `CREATE TABLE IF NOT EXISTS qp_subcategorias (
    id INT AUTO_INCREMENT PRIMARY KEY,
    categoria VARCHAR(10) NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    clave VARCHAR(40) NOT NULL UNIQUE,
    origen VARCHAR(10) NOT NULL
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_reportes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    categoria VARCHAR(10) NOT NULL,
    subcategoria_id INT NOT NULL,
    descripcion VARCHAR(300) NOT NULL,
    lat DOUBLE NOT NULL,
    lng DOUBLE NOT NULL,
    localidad CHAR(2) NOT NULL,
    barrio VARCHAR(60) NOT NULL DEFAULT '',
    foto MEDIUMBLOB NULL,
    estado VARCHAR(12) NOT NULL DEFAULT 'activo',
    sigue INT NOT NULL DEFAULT 0,
    resuelto INT NOT NULL DEFAULT 0,
    inapropiado INT NOT NULL DEFAULT 0,
    prueba TINYINT NOT NULL DEFAULT 0,
    creado VARCHAR(30) NOT NULL,
    dispositivo CHAR(64) NOT NULL
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_confirmaciones (
    reporte_id INT NOT NULL,
    tipo VARCHAR(12) NOT NULL,
    dispositivo CHAR(64) NOT NULL,
    PRIMARY KEY (reporte_id, tipo, dispositivo)
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_novedades (
    id INT AUTO_INCREMENT PRIMARY KEY,
    reporte_id INT NOT NULL,
    texto VARCHAR(300) NOT NULL,
    creado VARCHAR(30) NOT NULL,
    dispositivo CHAR(64) NOT NULL,
    INDEX (reporte_id)
  ) DEFAULT CHARSET=utf8mb4`
];

const COLUMNAS = `id, categoria, subcategoria_id AS subcategoriaId, descripcion, lat, lng, localidad, barrio,
  estado, sigue, resuelto, inapropiado, prueba, creado, autor, nombre_autor AS nombreAutor, foto IS NOT NULL AS tieneFoto`;

const fila = (r) => ({ ...r, prueba: Boolean(r.prueba), tieneFoto: Boolean(r.tieneFoto) });

function crearAlmacenMysql(config) {
  const pool = mysql.createPool({ ...config, connectionLimit: 5, charset: 'utf8mb4' });

  async function conNovedades(reportes) {
    if (!reportes.length) return reportes;
    const [filas] = await pool.query(
      'SELECT reporte_id AS reporteId, texto, creado FROM qp_novedades WHERE reporte_id IN (?) ORDER BY id',
      [reportes.map((r) => r.id)]
    );
    return reportes.map((r) => ({
      ...r,
      novedades: filas.filter((n) => n.reporteId === r.id).map(({ texto, creado }) => ({ texto, creado }))
    }));
  }

  async function uno(id) {
    const [filas] = await pool.query(`SELECT ${COLUMNAS} FROM qp_reportes WHERE id = ?`, [id]);
    return filas[0] ? (await conNovedades([fila(filas[0])]))[0] : null;
  }

  return {
    tipo: 'mysql',
    pool,
    async iniciar() {
      for (const sql of TABLAS) await pool.query(sql);
      // Las bases creadas antes de esta versión no tienen la columna del autor.
      const [columnas] = await pool.query("SHOW COLUMNS FROM qp_reportes LIKE 'autor'");
      if (!columnas.length) await pool.query("ALTER TABLE qp_reportes ADD COLUMN autor CHAR(64) NOT NULL DEFAULT ''");
      const [conNombre] = await pool.query("SHOW COLUMNS FROM qp_reportes LIKE 'nombre_autor'");
      if (!conNombre.length) await pool.query("ALTER TABLE qp_reportes ADD COLUMN nombre_autor VARCHAR(30) NOT NULL DEFAULT ''");
    },
    async subcategorias() {
      const [filas] = await pool.query('SELECT id, categoria, nombre, clave, origen FROM qp_subcategorias ORDER BY id');
      return filas;
    },
    async crearSubcategoria({ categoria, nombre, clave, origen }) {
      await pool.query('INSERT IGNORE INTO qp_subcategorias (categoria, nombre, clave, origen) VALUES (?, ?, ?, ?)',
        [categoria, nombre, clave, origen]);
      const [filas] = await pool.query('SELECT id, categoria, nombre, clave, origen FROM qp_subcategorias WHERE clave = ?', [clave]);
      return filas[0];
    },
    async reportes() {
      const [filas] = await pool.query(`SELECT ${COLUMNAS} FROM qp_reportes WHERE estado <> 'oculto' ORDER BY id DESC LIMIT 500`);
      return conNovedades(filas.map(fila));
    },
    async reporte(id) {
      const actual = await uno(id);
      return actual && actual.estado !== 'oculto' ? actual : null;
    },
    async editarReporte(id, cambios) {
      const columnas = { categoria: 'categoria', subcategoriaId: 'subcategoria_id', descripcion: 'descripcion' };
      const campos = Object.keys(cambios).filter((c) => columnas[c]);
      if (!campos.length) return;
      await pool.query(`UPDATE qp_reportes SET ${campos.map((c) => `${columnas[c]} = ?`).join(', ')} WHERE id = ?`,
        [...campos.map((c) => cambios[c]), id]);
    },
    async agregarNovedad(id, { texto, creado, dispositivo }) {
      await pool.query('INSERT INTO qp_novedades (reporte_id, texto, creado, dispositivo) VALUES (?, ?, ?, ?)',
        [id, texto, creado, dispositivo]);
    },
    async crearReporte(d) {
      const [res] = await pool.query(
        `INSERT INTO qp_reportes (categoria, subcategoria_id, descripcion, lat, lng, localidad, barrio, foto, prueba, creado, dispositivo, autor, nombre_autor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [d.categoria, d.subcategoriaId, d.descripcion, d.lat, d.lng, d.localidad, d.barrio, d.foto, d.prueba ? 1 : 0, d.creado, d.dispositivo, d.autor || '', d.nombreAutor || '']
      );
      return uno(res.insertId);
    },
    async foto(id) {
      const [filas] = await pool.query("SELECT foto FROM qp_reportes WHERE id = ? AND estado <> 'oculto'", [id]);
      return filas[0] ? filas[0].foto : null;
    },
    async confirmar(id, tipo, dispositivo, umbral) {
      if (!['sigue', 'resuelto', 'inapropiado'].includes(tipo)) throw new Error('Tipo no válido');
      const actual = await uno(id);
      if (!actual || actual.estado === 'oculto') return null;
      const [res] = await pool.query('INSERT IGNORE INTO qp_confirmaciones (reporte_id, tipo, dispositivo) VALUES (?, ?, ?)',
        [id, tipo, dispositivo]);
      if (res.affectedRows) {
        await pool.query(`UPDATE qp_reportes SET ${tipo} = ${tipo} + 1 WHERE id = ?`, [id]);
        if (tipo === 'resuelto') await pool.query("UPDATE qp_reportes SET estado = 'solucionado' WHERE id = ? AND resuelto >= ?", [id, umbral]);
        if (tipo === 'inapropiado') await pool.query("UPDATE qp_reportes SET estado = 'oculto' WHERE id = ? AND inapropiado >= ?", [id, umbral]);
      }
      return uno(id);
    }
  };
}

// Acepta los nombres habituales de las variables que inyecta la plataforma.
function configDesdeEntorno(env = process.env) {
  if (env.DATABASE_URL && env.DATABASE_URL.startsWith('mysql')) return { uri: env.DATABASE_URL };
  if (!env.DB_HOST) return null;
  // MySQL 8 sin TLS pide esto para autenticar. Solo se permite contra la propia máquina.
  const local = ['127.0.0.1', 'localhost'].includes(env.DB_HOST);
  return {
    ...(local ? { allowPublicKeyRetrieval: true } : {}),
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || env.DB_USERNAME,
    password: env.DB_PASSWORD || env.DB_PASS,
    database: env.DB_NAME || env.DB_DATABASE
  };
}

module.exports = { crearAlmacenMysql, configDesdeEntorno };
