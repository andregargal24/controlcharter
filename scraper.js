// Scraper de admin.charterlop.com.mx (adaptado de chartercontrol-backend).
const puppeteer = require('puppeteer-core');

const BASE = process.env.CHARTERLOP_URL || 'https://admin.charterlop.com.mx';
const dormir = ms => new Promise(r => setTimeout(r, ms));
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// Devuelve AAAA-MM-DD o null. Las fechas con diagonales se leen como día/mes/año.
function fecha(texto) {
  if (!texto) return null;
  const t = texto.toLowerCase().trim();
  let a, m, d, r;
  if ((r = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [, a, m, d] = r;
  else if ((r = t.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/))) [, d, m, a] = r;
  else if ((r = t.match(/(\d{1,2})\s*(?:de\s+|[\/ -])([a-z]{3,})\.?\s*(?:de\s+|[\/ -])(\d{4})/))) {
    [, d, , a] = r; m = MESES.indexOf(r[2].slice(0, 3)) + 1;
  } else return null;
  const iso = `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const f = new Date(iso + 'T12:00:00Z');
  return !isNaN(f) && f.toISOString().startsWith(iso) ? iso : null;
}
const monto = s => { const n = parseFloat(String(s || '').replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; };

function mapear(campos) {
  const buscar = (...claves) => {
    for (const k of claves)
      for (const [etq, v] of Object.entries(campos))
        if (etq.toLowerCase().includes(k) && v) return v;
    return null;
  };
  const asientos = (buscar('asiento') || '').split(/[,\s]+/).map(Number).filter(n => Number.isInteger(n) && n > 0);
  return {
    destino: buscar('destino'),
    fecha_salida: fecha(buscar('fecha de salida', 'salida')),
    fecha_regreso: fecha(buscar('regreso')),
    fecha_reserva: fecha(buscar('fecha de reserv')),
    pasajero: buscar('pasajero', 'nombre'),
    agencia: buscar('agencia'),
    hotel: buscar('hotel'),
    asientos,
    datos: campos, // todo lo que muestra Charter LOP, tal cual
    total: monto(buscar('total')),
  };
}

async function extraer(voucher) {
  const { CHARTERLOP_USER: user, CHARTERLOP_PASS: pass } = process.env;
  if (!user || !pass) throw new Error('Faltan CHARTERLOP_USER y CHARTERLOP_PASS en Railway');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('input[type="password"]', { timeout: 10000 });
    const correo = await page.$('input[type="email"]') || await page.$('input[name="email"]') || await page.$('input[type="text"]');
    await correo.type(user, { delay: 30 });
    await page.type('input[type="password"]', pass, { delay: 30 });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }),
      page.keyboard.press('Enter'),
    ]);
    await page.goto(`${BASE}/reservations`, { waitUntil: 'networkidle2', timeout: 30000 });
    const BUSCADOR = 'input[placeholder="Buscar"], input[type="search"], .search-input';
    await page.waitForSelector(BUSCADOR, { timeout: 10000 });
    await page.type(BUSCADOR, voucher, { delay: 60 });
    await dormir(2000);

    // Solo se abre la fila cuyo número coincide exacto (8648 no abre 18648).
    const exacto = new RegExp(`(^|\\D)${voucher}(\\D|$)`);
    let abierto = false;
    for (const fila of await page.$$('tr')) {
      const celdas = await fila.$$eval('td', tds => tds.map(t => t.textContent.trim()));
      if (!celdas.some(c => exacto.test(c) && /^(voucher-?\s*)?\d+$/i.test(c))) continue;
      const boton = await fila.$('button[title="Ver"], .btn-info, button');
      if (boton) { await boton.click(); abierto = true; break; }
    }
    if (!abierto) throw new Error(`No encontré el voucher ${voucher} en Charter LOP`);

    await page.waitForSelector('.modal-content, .modal-body', { timeout: 10000 });
    await dormir(1500);
    const campos = await page.evaluate(() => {
      const r = {};
      document.querySelectorAll('.modal-content label, .modal-body label').forEach(l => {
        const caja = l.closest('.col-lg-6, .col-sm-12, .form-group');
        const input = caja && caja.querySelector('input, textarea, select');
        if (input) r[l.textContent.trim()] = (input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent || '' : input.value).trim();
      });
      return r;
    });
    return mapear(campos);
  } finally {
    await browser.close();
  }
}

// Una consulta a la vez para no saturar la memoria de Railway.
let cola = Promise.resolve();
function consultar(voucher) {
  const turno = cola.then(() => extraer(voucher));
  cola = turno.catch(() => {});
  return turno;
}
module.exports = { consultar, fecha, mapear };
