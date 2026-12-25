const express = require('express');
const path = require('path');
const { pool, tx, iniciar } = require('./db');
const auth = require('./auth');
const reglas = require('./reglas');
const { consultar } = require('./scraper');
const { libro, fechaMx } = require('./exportar');

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const error = (status, mensaje) => Object.assign(new Error(mensaje), { status });
const texto = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const esFecha = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s)) && new Date(s).toISOString().startsWith(s);
const voucherLimpio = v => texto(v, 40).replace(/^voucher-?\s*/i, '');

// ── Sesión ──
const intentos = new Map();
app.post('/api/login', h(async (req, res) => {
  const usuario = texto(req.body.usuario, 50).toLowerCase();
  const i = intentos.get(usuario) || { n: 0, hasta: 0 };
  if (i.n >= 5 && Date.now() < i.hasta) throw error(429, 'Demasiados intentos, espera 10 minutos');
  const { rows } = await pool.query('SELECT * FROM usuarios WHERE usuario=$1 AND activo', [usuario]);
  if (!rows[0] || !(await auth.verificar(String(req.body.clave || ''), rows[0].hash))) {
    intentos.set(usuario, { n: (Date.now() < i.hasta ? i.n : 0) + 1, hasta: Date.now() + 600000 });
    throw error(401, 'Usuario o contraseña incorrectos');
  }
  intentos.delete(usuario);
  res.json({ token: await auth.crearSesion(rows[0].id), nombre: rows[0].nombre, admin: rows[0].admin });
}));

app.use('/api', auth.exigirSesion);

// ── Usuarios y destinos ──
app.get('/api/usuarios', auth.soloAdmin, h(async (req, res) => {
  res.json((await pool.query('SELECT id, usuario, nombre, admin, activo FROM usuarios ORDER BY nombre')).rows);
}));
app.post('/api/usuarios', auth.soloAdmin, h(async (req, res) => {
  const usuario = texto(req.body.usuario, 50).toLowerCase(), nombre = texto(req.body.nombre, 80);
  const clave = String(req.body.clave || '');
  if (!usuario || !nombre || clave.length < 8) throw error(400, 'Usuario, nombre y contraseña de 8 caracteres o más');
  await pool.query('INSERT INTO usuarios (usuario, nombre, hash) VALUES ($1,$2,$3)',
    [usuario, nombre, await auth.hashear(clave)]).catch(e => { throw e.code === '23505' ? error(409, 'Ese usuario ya existe') : e; });
  res.json({ ok: true });
}));
app.patch('/api/usuarios/:id', auth.soloAdmin, h(async (req, res) => {
  const id = Number(req.params.id) || 0;
  if (id === req.usuario.id && req.body.activo === false) throw error(400, 'No puedes desactivarte a ti mismo');
  if (req.body.clave !== undefined) {
    if (String(req.body.clave).length < 8) throw error(400, 'Contraseña de 8 caracteres o más');
    await pool.query('UPDATE usuarios SET hash=$1 WHERE id=$2', [await auth.hashear(String(req.body.clave)), id]);
  }
  if (req.body.activo !== undefined) await pool.query('UPDATE usuarios SET activo=$1 WHERE id=$2', [!!req.body.activo, id]);
  await pool.query('DELETE FROM sesiones WHERE usuario_id=$1', [id]);
  res.json({ ok: true });
}));
app.get('/api/destinos', h(async (req, res) => {
  res.json((await pool.query('SELECT * FROM destinos ORDER BY nombre')).rows);
}));
app.post('/api/destinos', auth.soloAdmin, h(async (req, res) => {
  const nombre = texto(req.body.nombre, 60);
  if (!nombre) throw error(400, 'Falta el nombre');
  await pool.query('INSERT INTO destinos (nombre) VALUES ($1) ON CONFLICT DO NOTHING', [nombre]);
  res.json({ ok: true });
}));

// ── Scraper: solo consulta; se guarda hasta que el usuario revisa ──
app.get('/api/voucher/:num', h(async (req, res) => {
  const num = voucherLimpio(req.params.num);
  if (!/^\d{1,10}$/.test(num)) throw error(400, 'El voucher es solo el número');
  const datos = await consultar(num).catch(e => { console.error('[scraper]', e.message); throw error(502, e.message); });
  res.json(datos);
}));

// ── Reservas ──
function validar(b) {
  const d = {
    voucher: voucherLimpio(b.voucher) || null,
    destino_id: Number(b.destino_id),
    fecha_salida: texto(b.fecha_salida, 10),
    fecha_regreso: texto(b.fecha_regreso, 10) || null,
    fecha_reserva: texto(b.fecha_reserva, 10) || reglas.hoy(),
    unidad: Number(b.unidad || 1),
    pasajero: texto(b.pasajero, 120),
    agencia: texto(b.agencia, 120),
    hotel: texto(b.hotel, 120),
    lugares: Array.isArray(b.lugares) ? b.lugares.map(l => ({ asiento: Number(l.asiento), monto: Number(l.monto || 0) })) : [],
  };
  d.datos = Object.fromEntries(Object.entries(b.datos && typeof b.datos === 'object' ? b.datos : {})
    .slice(0, 40).map(([k, v]) => [texto(k, 60), texto(v, 300)]).filter(([k, v]) => k && v));
  if (!d.pasajero) throw error(400, 'Falta el nombre del pasajero');
  if (!Number.isInteger(d.destino_id) || d.destino_id < 1) throw error(400, 'Elige el destino');
  if (!esFecha(d.fecha_salida) || !esFecha(d.fecha_reserva) || (d.fecha_regreso && !esFecha(d.fecha_regreso)))
    throw error(400, 'Revisa las fechas');
  if (!Number.isInteger(d.unidad) || d.unidad < 1 || d.unidad > 50) throw error(400, 'Número de autobús inválido');
  if (!d.lugares.length || d.lugares.length > 100) throw error(400, 'Agrega al menos un asiento');
  if (d.lugares.some(l => !Number.isInteger(l.asiento) || l.asiento < 1 || l.asiento > 100 || !(l.monto >= 0 && l.monto < 1e7)))
    throw error(400, 'Revisa asientos y montos');
  if (new Set(d.lugares.map(l => l.asiento)).size !== d.lugares.length) throw error(400, 'Hay un asiento repetido en la captura');
  return d;
}
const CAMPOS = ['voucher', 'destino_id', 'fecha_salida', 'fecha_regreso', 'fecha_reserva', 'unidad', 'pasajero', 'agencia', 'hotel', 'datos'];

async function ponerLugares(c, id, d, yo) {
  const { rows } = await c.query(
    `SELECT l.asiento, r.pasajero, r.creado_por, r.cancelada, u.nombre FROM lugares l JOIN reservas r ON r.id=l.reserva_id
     JOIN usuarios u ON u.id=r.creado_por
     WHERE l.destino_id=$1 AND l.fecha_salida=$2 AND l.unidad=$3 AND l.asiento = ANY($4) ORDER BY l.asiento`,
    [d.destino_id, d.fecha_salida, d.unidad, d.lugares.map(l => l.asiento)]);
  if (rows.length) throw error(409, 'Asientos ya ocupados: ' +
    rows.map(r => `${r.asiento} (${yo.admin || r.creado_por === yo.id ? r.pasajero + ', ' : ''}registró ${r.nombre}${r.cancelada ? '; eliminada, falta liberarla en Charter LOP' : ''})`).join('; '));
  for (const l of d.lugares)
    await c.query('INSERT INTO lugares VALUES ($1,$2,$3,$4,$5,$6)', [id, d.destino_id, d.fecha_salida, d.unidad, l.asiento, l.monto]);
}
const nota = (c, id, usuario, t, auto = true) =>
  c.query('INSERT INTO notas (reserva_id, usuario_id, texto, automatica) VALUES ($1,$2,$3,$4)', [id, usuario, t, auto]);
// Si dos personas guardan el mismo asiento a la vez, la base de datos rechaza a la segunda.
const traducir = e => {
  if (e.code === '23505') throw error(409, e.constraint === 'voucher_unico'
    ? 'Ese voucher ya está registrado' : 'Alguien acaba de ocupar uno de esos asientos');
  if (e.code === '23503') throw error(400, 'Elige un destino válido');
  throw e;
};
const esSuya = (r, yo) => r && (yo.admin || r.creado_por === yo.id);
async function exigirSuya(id, yo) {
  const { rows } = await pool.query('SELECT creado_por FROM reservas WHERE id=$1', [Number(id) || 0]);
  if (!esSuya(rows[0], yo)) throw error(404, 'No existe la reserva');
}
async function bloquear(c, id, yo) {
  const { rows } = await c.query('SELECT * FROM reservas WHERE id=$1 FOR UPDATE', [Number(id) || 0]);
  if (!esSuya(rows[0], yo)) throw error(404, 'No existe la reserva');
  if (rows[0].cancelada) throw error(409, 'El registro está eliminado');
  return rows[0];
}

app.post('/api/reservas', h(async (req, res) => {
  const d = validar(req.body);
  const id = await tx(async c => {
    const { rows } = await c.query(
      `INSERT INTO reservas (${CAMPOS}, creado_por) VALUES (${CAMPOS.map((_, i) => '$' + (i + 1))}, $${CAMPOS.length + 1}) RETURNING id`,
      [...CAMPOS.map(k => d[k]), req.usuario.id]);
    await ponerLugares(c, rows[0].id, d, req.usuario);
    await nota(c, rows[0].id, req.usuario.id, 'Registró la reserva');
    return rows[0].id;
  }).catch(traducir);
  res.json({ id });
}));

app.put('/api/reservas/:id', h(async (req, res) => {
  const d = validar(req.body);
  await tx(async c => {
    const r = await bloquear(c, req.params.id, req.usuario);
    await c.query(`UPDATE reservas SET ${CAMPOS.map((k, i) => `${k}=$${i + 1}`)} WHERE id=$${CAMPOS.length + 1}`,
      [...CAMPOS.map(k => d[k]), r.id]);
    await c.query('DELETE FROM lugares WHERE reserva_id=$1', [r.id]);
    await ponerLugares(c, r.id, d, req.usuario);
    await nota(c, r.id, req.usuario.id, `Editó la reserva (asientos: ${d.lugares.map(l => l.asiento).join(', ')})`);
  }).catch(traducir);
  res.json({ ok: true });
}));

app.patch('/api/reservas/:id', h(async (req, res) => {
  await tx(async c => {
    const r = await bloquear(c, req.params.id, req.usuario);
    for (const k of ['anticipo', 'liquidado']) {
      if (typeof req.body[k] !== 'boolean' || req.body[k] === r[k]) continue;
      await c.query(`UPDATE reservas SET ${k}=$1 WHERE id=$2`, [req.body[k], r.id]);
      await nota(c, r.id, req.usuario.id, `${req.body[k] ? 'Marcó' : 'Quitó la marca de'} ${k}`);
    }
  });
  res.json({ ok: true });
}));

// Eliminar no borra los asientos: siguen bloqueados hasta confirmar que se liberaron en Charter LOP.
app.post('/api/reservas/:id/cancelar', h(async (req, res) => {
  await tx(async c => {
    const r = await bloquear(c, req.params.id, req.usuario);
    await c.query('UPDATE reservas SET cancelada=true WHERE id=$1', [r.id]);
    await nota(c, r.id, req.usuario.id, 'Eliminó el registro; falta liberar en Charter LOP');
  });
  res.json({ ok: true });
}));
app.post('/api/reservas/:id/liberar', h(async (req, res) => {
  await exigirSuya(req.params.id, req.usuario);
  await tx(async c => {
    const id = Number(req.params.id);
    const { rows } = await c.query(
      'DELETE FROM lugares WHERE reserva_id=$1 AND EXISTS (SELECT 1 FROM reservas WHERE id=$1 AND cancelada) RETURNING asiento', [id]);
    if (rows.length) await nota(c, id, req.usuario.id, `Liberó en Charter LOP los asientos: ${rows.map(x => x.asiento).join(', ')}`);
  });
  res.json({ ok: true });
}));
app.get('/api/pendientes', h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.voucher, r.pasajero, r.fecha_salida, d.nombre AS destino, u.nombre AS registro,
       (SELECT string_agg(asiento::text, ', ' ORDER BY asiento) FROM lugares WHERE reserva_id=r.id) AS asientos
     FROM reservas r JOIN destinos d ON d.id=r.destino_id JOIN usuarios u ON u.id=r.creado_por
     WHERE r.cancelada AND EXISTS (SELECT 1 FROM lugares WHERE reserva_id=r.id)
       AND ($1 OR r.creado_por=$2) ORDER BY r.fecha_salida`, [req.usuario.admin, req.usuario.id]);
  res.json(rows);
}));

app.get('/api/reservas', h(async (req, res) => {
  const q = req.query, donde = [], val = [];
  const agregar = (sql, v) => { val.push(v); donde.push(sql.replaceAll('?', '$' + val.length)); };
  const sinAcentos = s => `translate(lower(${s}), 'áéíóúü', 'aeiouu')`;
  if (q.nombre) agregar(`${sinAcentos("r.pasajero || ' ' || r.agencia || ' ' || coalesce(r.voucher,'')")} LIKE '%' || ${sinAcentos('?')} || '%'`, texto(q.nombre));
  if (q.fecha && esFecha(q.fecha)) agregar('r.fecha_salida = ?', q.fecha);
  if (q.destino) agregar('r.destino_id = ?', Number(q.destino) || 0);
  if (q.canceladas !== '1') donde.push('NOT r.cancelada');
  if (!req.usuario.admin) agregar('r.creado_por = ?', req.usuario.id);
  const { rows } = await pool.query(
    `SELECT r.*, d.nombre AS destino, u.nombre AS registro,
       (SELECT count(*)::int FROM notas WHERE reserva_id=r.id AND NOT automatica) AS num_notas,
       coalesce((SELECT json_agg(json_build_object('asiento', asiento, 'monto', monto) ORDER BY asiento) FROM lugares WHERE reserva_id=r.id), '[]') AS lugares
     FROM reservas r JOIN destinos d ON d.id=r.destino_id JOIN usuarios u ON u.id=r.creado_por
     ${donde.length ? 'WHERE ' + donde.join(' AND ') : ''} ORDER BY r.fecha_salida, r.id LIMIT 500`, val);
  res.json(rows.map(conPlazos));
}));

function conPlazos(r) {
    const la = reglas.limiteAnticipo(r.fecha_reserva, r.fecha_salida);
    const ll = reglas.limiteLiquidacion(r.fecha_salida, r.lugares.length);
    return { ...r, limite_anticipo: la, limite_liquidacion: ll,
      sem_anticipo: reglas.semaforo(la, r.anticipo || r.liquidado, 2),
      sem_liquidacion: reglas.semaforo(ll, r.liquidado, 5),
      total: r.lugares.reduce((s, l) => s + Number(l.monto), 0) };
}

// Excel: por fecha de salida, o pasajeros cuyo viaje cae dentro de las fechas.
app.get('/api/exportar', h(async (req, res) => {
  const desde = texto(req.query.desde, 10), hasta = texto(req.query.hasta, 10);
  const viajando = req.query.tipo === 'viajando';
  if (!esFecha(desde) || !esFecha(hasta) || desde > hasta) throw error(400, 'Revisa las fechas');
  const val = [desde, hasta];
  const donde = ['NOT r.cancelada', viajando
    ? 'r.fecha_salida <= $2 AND greatest(coalesce(r.fecha_regreso, r.fecha_salida), r.fecha_salida) >= $1'
    : 'r.fecha_salida BETWEEN $1 AND $2'];
  const agregar = (col, v) => { val.push(v); donde.push(`${col} = $${val.length}`); };
  if (req.query.destino) agregar('r.destino_id', Number(req.query.destino) || 0);
  if (!req.usuario.admin) agregar('r.creado_por', req.usuario.id);
  const { rows } = await pool.query(
    `SELECT r.*, d.nombre AS destino, u.nombre AS registro,
       coalesce((SELECT json_agg(json_build_object('asiento', asiento, 'monto', monto) ORDER BY asiento) FROM lugares WHERE reserva_id=r.id), '[]') AS lugares,
       (SELECT string_agg(texto, ' | ' ORDER BY id) FROM notas WHERE reserva_id=r.id AND NOT automatica) AS notas_texto
     FROM reservas r JOIN destinos d ON d.id=r.destino_id JOIN usuarios u ON u.id=r.creado_por
     WHERE ${donde.join(' AND ')} ORDER BY r.fecha_salida, d.nombre, r.unidad, r.pasajero`, val);
  const titulo = `${viajando ? 'Pasajeros viajando' : 'Salidas'} del ${fechaMx(desde)} al ${fechaMx(hasta)}`;
  res.attachment(`${viajando ? 'viajando' : 'salidas'} ${desde} a ${hasta}.xlsx`);
  res.send(Buffer.from(await libro(rows.map(conPlazos), titulo)));
}));

// Solo números de asiento, sin datos de las reservas de otros.
app.get('/api/ocupados', h(async (req, res) => {
  const fecha = texto(req.query.fecha, 10), destino = Number(req.query.destino) || 0;
  if (!esFecha(fecha)) return res.json([]);
  res.json((await pool.query('SELECT unidad, asiento FROM lugares WHERE destino_id=$1 AND fecha_salida=$2 ORDER BY unidad, asiento', [destino, fecha])).rows);
}));

app.get('/api/reservas/:id/notas', h(async (req, res) => {
  await exigirSuya(req.params.id, req.usuario);
  res.json((await pool.query(
    `SELECT n.texto, n.automatica, n.creado, u.nombre FROM notas n JOIN usuarios u ON u.id=n.usuario_id
     WHERE reserva_id=$1 ORDER BY n.id DESC`, [Number(req.params.id) || 0])).rows);
}));
app.post('/api/reservas/:id/notas', h(async (req, res) => {
  const t = texto(req.body.texto, 1000);
  if (!t) throw error(400, 'Escribe la nota');
  await exigirSuya(req.params.id, req.usuario);
  await nota(pool, Number(req.params.id) || 0, req.usuario.id, t, false).catch(traducir);
  res.json({ ok: true });
}));

app.use((e, req, res, next) => {
  if (!e.status) console.error(e);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Error del servidor' });
});

async function arrancar() {
  if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL');
  await iniciar();
  const { rows } = await pool.query('SELECT 1 FROM usuarios LIMIT 1');
  if (!rows.length) {
    const { ADMIN_USER, ADMIN_PASSWORD } = process.env;
    if (!ADMIN_USER || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8)
      throw new Error('Primer arranque: define ADMIN_USER y ADMIN_PASSWORD (8 caracteres o más)');
    await pool.query('INSERT INTO usuarios (usuario, nombre, hash, admin) VALUES ($1,$2,$3,true)',
      [ADMIN_USER.trim().toLowerCase(), ADMIN_USER.trim(), await auth.hashear(ADMIN_PASSWORD)]);
  }
  const puerto = process.env.PORT || 3000;
  app.listen(puerto, () => console.log(`Control de lugares en puerto ${puerto}`));
}
arrancar().catch(e => { console.error(e.message); process.exit(1); });
