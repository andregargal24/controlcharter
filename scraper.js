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

const BUSCADOR = 'input[placeholder*="Buscar" i], input[type="search"], .search-input';

// El navegador se queda abierto con la sesión iniciada; se cierra tras 10 minutos sin uso.
let navegador = null, pagina = null, apagado = null;
async function cerrar() {
  const n = navegador;
  navegador = pagina = null;
  if (n) await n.close().catch(() => {});
}
async function abrirPagina() {
  if (pagina && navegador.connected) return pagina;
  await cerrar();
  navegador = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  pagina = await navegador.newPage();
  await pagina.setViewport({ width: 1280, height: 900 });
  await pagina.setRequestInterception(true);
  // Solo lectura: nunca se envían órdenes de modificar o borrar a Charter LOP.
  pagina.on('request', r => {
    const escribe = ['PUT', 'PATCH', 'DELETE'].includes(r.method());
    if (escribe) console.log('[scraper] Bloqueado por solo lectura:', r.method(), new URL(r.url()).pathname);
    return escribe || ['image', 'font', 'media'].includes(r.resourceType()) ? r.abort() : r.continue();
  });
  // Registra las direcciones de datos que usa Charter LOP (sin valores), para acelerar después.
  const vistas = new Set();
  pagina.on('request', r => {
    if (!['xhr', 'fetch'].includes(r.resourceType())) return;
    const u = new URL(r.url());
    const ruta = `${r.method()} ${u.origin}${u.pathname}${u.search ? '?' + [...u.searchParams.keys()].join('&') : ''}`;
    if (!vistas.has(ruta) && vistas.size < 30) { vistas.add(ruta); console.log('[scraper] API:', ruta); }
  });
  return pagina;
}

const vouchersEnPantalla = page => page.evaluate(() =>
  [...document.querySelectorAll('tr td')].map(td => td.textContent.replace(/\s+/g, ''))
    .filter(t => /^(voucher)?-?\d+$/i.test(t)).map(t => Number(t.replace(/\D/g, ''))));

async function entrar(page, user, pass) {
  await page.goto(`${BASE}/reservations`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // Lo que aparezca primero: la lista (sesión vigente) o el formulario de acceso.
  const que = await page.waitForFunction(() =>
    document.querySelector('input[type="password"]') ? 'login' : document.querySelector('tr td') ? 'lista' : false,
    { timeout: 30000 }).then(h => h.jsonValue());
  if (que === 'lista') return;
  const correo = await page.$('input[type="email"]') || await page.$('input[name="email"]') || await page.$('input[type="text"]');
  await correo.type(user);
  await page.type('input[type="password"]', pass);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('input[type="password"]'), { timeout: 20000 });
  await page.goto(`${BASE}/reservations`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('tr td'), { timeout: 30000 });
}

// Revisa y hace clic en un solo paso, para que la tabla no cambie en medio.
const clicOjo = (page, voucher) => page.evaluate(num => {
  const exacto = new RegExp(`^(voucher)?-?0*${num}$`, 'i');
  for (const fila of document.querySelectorAll('tr')) {
    if (![...fila.querySelectorAll('td')].some(td => exacto.test(td.textContent.replace(/\s+/g, '')))) continue;
    const ojo = fila.querySelector('.fa-eye, [data-icon="eye"], .bi-eye');
    const boton = (ojo && ojo.closest('button, a')) || fila.querySelector('button[title="Ver"], button, a.btn');
    if (boton) { boton.click(); return true; }
  }
  return false;
}, voucher);

async function esperarCambio(page, antes, ms) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    await dormir(200);
    const ahora = await vouchersEnPantalla(page);
    if (ahora.length && ahora.join() !== antes.join()) return true;
  }
  return false;
}

// Botón "siguiente" de los paginadores más comunes en Angular.
const siguientePagina = page => page.evaluate(() => {
  const apagado = el => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('.disabled');
  const esSiguiente = el => /^(›|>|siguiente|next)$/i.test(el.textContent.replace(/\(current\)/i, '').trim())
    || /next|siguiente/i.test(el.getAttribute('aria-label') || '') || el.closest('.pagination-next')
    || el.querySelector('.fa-chevron-right, .fa-angle-right');
  let candidatos = [...document.querySelectorAll('.pagination a, .pagination button, pagination-controls a, .mat-paginator-navigation-next, .mat-mdc-paginator-navigation-next, button[aria-label*="next" i], a[aria-label*="next" i]')];
  let boton = candidatos.find(el => esSiguiente(el) && !apagado(el));
  if (!boton) boton = candidatos.find(el => el.textContent.trim() === '»' && !apagado(el));
  if (boton) boton.click();
  return !!boton;
});

async function diagnostico(page) {
  const d = await page.evaluate(() => ({
    paginador: [...document.querySelectorAll('[class*="pagin" i], pagination-controls, ngb-pagination, mat-paginator')]
      .slice(0, 2).map(e => e.outerHTML.replace(/<!--.*?-->/g, '').replace(/\s+/g, ' ').slice(0, 900)),
    campos: [...document.querySelectorAll('input, select')].map(e => `${e.tagName.toLowerCase()} ${e.type || ''} "${e.placeholder || ''}"`).slice(0, 10),
  }));
  console.log('[scraper] Campos:', d.campos.join(' | '));
  console.log('[scraper] Paginador:', d.paginador.join(' || ') || 'no detectado');
}

async function abrirVoucher(page, voucher) {
  await dormir(500);
  if (await clicOjo(page, voucher)) return;

  // 1) El buscador, por si filtra.
  if (await page.$(BUSCADOR)) {
    const antes = await vouchersEnPantalla(page);
    await page.type(BUSCADOR, voucher);
    await page.keyboard.press('Enter');
    await esperarCambio(page, antes, 2500);
    if (await clicOjo(page, voucher)) return;
    await page.click(BUSCADOR, { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await esperarCambio(page, await vouchersEnPantalla(page), 1500);
  }

  // 2) Página por página (la lista va del voucher más nuevo al más viejo).
  const objetivo = Number(voucher);
  let paginas = 1;
  for (; paginas <= 200; paginas++) {
    if (await clicOjo(page, voucher)) return console.log(`[scraper] ${voucher} encontrado en la página ${paginas}`);
    const vistos = await vouchersEnPantalla(page);
    if (vistos.length && Math.max(...vistos) < objetivo) break; // ya se pasó
    if (!(await siguientePagina(page)) || !(await esperarCambio(page, vistos, 10000))) break;
  }
  const vistos = await vouchersEnPantalla(page);
  console.log(`[scraper] No apareció ${voucher} tras ${paginas} página(s). Última: ${vistos.join(', ') || 'sin vouchers'}`);
  await diagnostico(page);
  throw new Error(`No encontré el voucher ${voucher} en Charter LOP (revisé ${paginas} página(s))`);
}

async function extraer(voucher) {
  const { CHARTERLOP_USER: user, CHARTERLOP_PASS: pass } = process.env;
  if (!user || !pass) throw new Error('Faltan CHARTERLOP_USER y CHARTERLOP_PASS en Railway');
  clearTimeout(apagado);
  const inicio = Date.now();
  try {
    const page = await abrirPagina();
    await entrar(page, user, pass);
    await abrirVoucher(page, voucher);
    await page.waitForFunction(() => document.querySelector('.modal-content input, .modal-body input')?.offsetParent, { timeout: 15000 });
    await dormir(700);
    const campos = await page.evaluate(() => {
      const r = {};
      document.querySelectorAll('.modal-content label, .modal-body label').forEach(l => {
        const caja = l.closest('.col-lg-6, .col-sm-12, .form-group');
        const input = caja && caja.querySelector('input, textarea, select');
        if (input) r[l.textContent.trim()] = (input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent || '' : input.value).trim();
      });
      return r;
    });
    console.log(`[scraper] ${voucher} listo en ${Math.round((Date.now() - inicio) / 1000)} s`);
    return mapear(campos);
  } catch (e) {
    await cerrar(); // la siguiente consulta empieza limpia
    throw e;
  } finally {
    apagado = setTimeout(cerrar, 600000);
    apagado.unref();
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
