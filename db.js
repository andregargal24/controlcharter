const { Pool, types } = require('pg');

// Las fechas (DATE) se quedan como texto AAAA-MM-DD para evitar corrimientos de zona horaria.
types.setTypeParser(1082, v => v);

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', e => console.error('[db]', e.message));

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id SERIAL PRIMARY KEY,
  usuario TEXT UNIQUE NOT NULL,
  nombre TEXT NOT NULL,
  hash TEXT NOT NULL,
  admin BOOLEAN NOT NULL DEFAULT false,
  activo BOOLEAN NOT NULL DEFAULT true,
  creado TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash TEXT PRIMARY KEY,
  usuario_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS destinos (
  id SERIAL PRIMARY KEY,
  nombre TEXT UNIQUE NOT NULL,
  alias TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS reservas (
  id SERIAL PRIMARY KEY,
  voucher TEXT,
  destino_id INT NOT NULL REFERENCES destinos(id),
  fecha_salida DATE NOT NULL,
  fecha_regreso DATE,
  fecha_reserva DATE NOT NULL,
  unidad INT NOT NULL DEFAULT 1,
  pasajero TEXT NOT NULL,
  agencia TEXT NOT NULL DEFAULT '',
  hotel TEXT NOT NULL DEFAULT '',
  anticipo BOOLEAN NOT NULL DEFAULT false,
  liquidado BOOLEAN NOT NULL DEFAULT false,
  cancelada BOOLEAN NOT NULL DEFAULT false,
  creado_por INT NOT NULL REFERENCES usuarios(id),
  creado TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE reservas ADD COLUMN IF NOT EXISTS datos JSONB NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX IF NOT EXISTS voucher_unico ON reservas (voucher) WHERE voucher IS NOT NULL AND NOT cancelada;
-- Un asiento solo puede estar ocupado una vez por destino + fecha + autobús.
CREATE TABLE IF NOT EXISTS lugares (
  reserva_id INT NOT NULL REFERENCES reservas(id) ON DELETE CASCADE,
  destino_id INT NOT NULL,
  fecha_salida DATE NOT NULL,
  unidad INT NOT NULL,
  asiento INT NOT NULL,
  monto NUMERIC(10,2) NOT NULL DEFAULT 0,
  CONSTRAINT asiento_unico UNIQUE (destino_id, fecha_salida, unidad, asiento)
);
CREATE TABLE IF NOT EXISTS notas (
  id SERIAL PRIMARY KEY,
  reserva_id INT NOT NULL REFERENCES reservas(id) ON DELETE CASCADE,
  usuario_id INT NOT NULL REFERENCES usuarios(id),
  texto TEXT NOT NULL,
  automatica BOOLEAN NOT NULL DEFAULT false,
  creado TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO destinos (nombre, alias) VALUES
  ('Puerto Vallarta', 'PVR,VALLARTA,NUEVO VALLARTA'),
  ('Mazatlán', 'MZT,MAZATLAN'),
  ('Ixtapa', 'IXT,IXTAPA ZIHUATANEJO'),
  ('Manzanillo', 'ZLO,MANZANILLO'),
  ('Acapulco', 'ACA,ACAPULCO')
ON CONFLICT (nombre) DO NOTHING;
`;

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

module.exports = { pool, tx, iniciar: () => pool.query(ESQUEMA) };
