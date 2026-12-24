const crypto = require('crypto');
const { promisify } = require('util');
const { pool } = require('./db');
const scrypt = promisify(crypto.scrypt);
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

async function hashear(clave) {
  const sal = crypto.randomBytes(16).toString('hex');
  return `${sal}:${(await scrypt(clave, sal, 64)).toString('hex')}`;
}
async function verificar(clave, guardado) {
  const [sal, h] = guardado.split(':');
  return crypto.timingSafeEqual(await scrypt(clave, sal, 64), Buffer.from(h, 'hex'));
}
async function crearSesion(usuarioId) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO sesiones VALUES ($1,$2, now() + interval '7 days')`, [sha(token), usuarioId]);
  return token;
}
async function exigirSesion(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.admin FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.token_hash = $1 AND s.expira > now() AND u.activo`, [sha(token)]);
    if (!rows[0]) return res.status(401).json({ error: 'Inicia sesión de nuevo' });
    req.usuario = rows[0];
    next();
  } catch (e) { next(e); }
}
const soloAdmin = (req, res, next) =>
  req.usuario.admin ? next() : res.status(403).json({ error: 'Solo el administrador' });

module.exports = { hashear, verificar, crearSesion, exigirSesion, soloAdmin };
