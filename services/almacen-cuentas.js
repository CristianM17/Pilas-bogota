// Cuentas, códigos, sesiones y avisos enviados. En memoria o en la misma base MySQL.
function cuentasMemoria() {
  const cuentas = [];
  const codigos = new Map();
  const sesiones = new Map();
  const avisos = new Set();
  let siguiente = 1;
  const copia = (c) => (c ? { ...c, alertas: c.alertas.map((a) => ({ ...a })) } : null);

  return {
    async iniciar() {},
    async porCorreo(correo) { return copia(cuentas.find((c) => c.correo === correo)); },
    async porId(id) { return copia(cuentas.find((c) => c.id === id)); },
    async todas() { return cuentas.map(copia); },
    async crear(correo, nombre) {
      const cuenta = { id: siguiente++, correo, nombre, alertas: [] };
      cuentas.push(cuenta);
      return copia(cuenta);
    },
    async guardar(id, { nombre, alertas }) {
      Object.assign(cuentas.find((c) => c.id === id), { nombre, alertas });
    },
    async borrar(id) {
      const i = cuentas.findIndex((c) => c.id === id);
      if (i >= 0) cuentas.splice(i, 1);
      for (const [llave, s] of sesiones) if (s.cuentaId === id) sesiones.delete(llave);
    },
    async guardarCodigo(correo, dato) { codigos.set(correo, dato); },
    async codigo(correo) { return codigos.get(correo) || null; },
    async borrarCodigo(correo) { codigos.delete(correo); },
    async crearSesion(huella, cuentaId, expira) { sesiones.set(huella, { cuentaId, expira }); },
    async sesion(huella) { return sesiones.get(huella) || null; },
    async borrarSesion(huella) { sesiones.delete(huella); },
    // Devuelve true solo la primera vez: evita repetir un aviso.
    async marcarAviso(cuentaId, clave) {
      const llave = `${cuentaId}|${clave}`;
      if (avisos.has(llave)) return false;
      avisos.add(llave);
      return true;
    },
    async desmarcarAviso(cuentaId, clave) { avisos.delete(`${cuentaId}|${clave}`); }
  };
}

const TABLAS = [
  `CREATE TABLE IF NOT EXISTS qp_cuentas (
    id INT AUTO_INCREMENT PRIMARY KEY,
    correo VARCHAR(120) NOT NULL UNIQUE,
    nombre VARCHAR(30) NOT NULL,
    alertas TEXT NOT NULL
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_codigos (
    correo VARCHAR(120) PRIMARY KEY,
    huella CHAR(64) NOT NULL,
    expira BIGINT NOT NULL,
    intentos INT NOT NULL DEFAULT 0
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_sesiones (
    huella CHAR(64) PRIMARY KEY,
    cuenta_id INT NOT NULL,
    expira BIGINT NOT NULL
  ) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qp_avisos (
    cuenta_id INT NOT NULL,
    clave VARCHAR(150) NOT NULL,
    PRIMARY KEY (cuenta_id, clave)
  ) DEFAULT CHARSET=utf8mb4`
];

function cuentasMysql(pool) {
  const fila = (f) => (f ? { ...f, alertas: JSON.parse(f.alertas) } : null);
  const una = async (sql, valores) => (await pool.query(sql, valores))[0][0] || null;

  return {
    async iniciar() { for (const sql of TABLAS) await pool.query(sql); },
    async porCorreo(correo) { return fila(await una('SELECT * FROM qp_cuentas WHERE correo = ?', [correo])); },
    async porId(id) { return fila(await una('SELECT * FROM qp_cuentas WHERE id = ?', [id])); },
    async todas() { return (await pool.query('SELECT * FROM qp_cuentas LIMIT 500'))[0].map(fila); },
    async crear(correo, nombre) {
      await pool.query('INSERT IGNORE INTO qp_cuentas (correo, nombre, alertas) VALUES (?, ?, ?)', [correo, nombre, '[]']);
      return this.porCorreo(correo);
    },
    async guardar(id, { nombre, alertas }) {
      await pool.query('UPDATE qp_cuentas SET nombre = ?, alertas = ? WHERE id = ?', [nombre, JSON.stringify(alertas), id]);
    },
    async borrar(id) {
      for (const tabla of ['qp_sesiones', 'qp_avisos']) await pool.query(`DELETE FROM ${tabla} WHERE cuenta_id = ?`, [id]);
      await pool.query('DELETE FROM qp_cuentas WHERE id = ?', [id]);
    },
    async guardarCodigo(correo, { huella, expira, intentos }) {
      await pool.query('REPLACE INTO qp_codigos (correo, huella, expira, intentos) VALUES (?, ?, ?, ?)', [correo, huella, expira, intentos]);
    },
    async codigo(correo) {
      const f = await una('SELECT huella, expira, intentos FROM qp_codigos WHERE correo = ?', [correo]);
      return f ? { ...f, expira: Number(f.expira) } : null;
    },
    async borrarCodigo(correo) { await pool.query('DELETE FROM qp_codigos WHERE correo = ?', [correo]); },
    async crearSesion(huella, cuentaId, expira) {
      await pool.query('INSERT INTO qp_sesiones (huella, cuenta_id, expira) VALUES (?, ?, ?)', [huella, cuentaId, expira]);
    },
    async sesion(huella) {
      const f = await una('SELECT cuenta_id AS cuentaId, expira FROM qp_sesiones WHERE huella = ?', [huella]);
      return f ? { cuentaId: f.cuentaId, expira: Number(f.expira) } : null;
    },
    async borrarSesion(huella) { await pool.query('DELETE FROM qp_sesiones WHERE huella = ?', [huella]); },
    async marcarAviso(cuentaId, clave) {
      const [res] = await pool.query('INSERT IGNORE INTO qp_avisos (cuenta_id, clave) VALUES (?, ?)', [cuentaId, clave.slice(0, 150)]);
      return res.affectedRows > 0;
    },
    async desmarcarAviso(cuentaId, clave) {
      await pool.query('DELETE FROM qp_avisos WHERE cuenta_id = ? AND clave = ?', [cuentaId, clave.slice(0, 150)]);
    }
  };
}

module.exports = { cuentasMemoria, cuentasMysql };
