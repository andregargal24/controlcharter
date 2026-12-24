// Políticas charter: fechas límite y semáforo.
const dia = s => new Date(s + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const sumar = (s, n) => { const d = dia(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());

function limiteAnticipo(fechaReserva, fechaSalida) {
  let f = fechaReserva, habiles = 0;
  while (habiles < 7) {
    f = sumar(f, 1);
    if (![0, 6].includes(dia(f).getUTCDay())) habiles++;
  }
  return f > fechaSalida ? fechaSalida : f;
}
function limiteLiquidacion(fechaSalida, asientos) {
  const antes = asientos >= 20 ? 30 : asientos >= 10 ? 21 : asientos >= 5 ? 15 : 7;
  return sumar(fechaSalida, -antes);
}
function semaforo(limite, pagado, margen) {
  if (pagado) return 'pagado';
  const faltan = Math.round((dia(limite) - dia(hoy())) / 86400000);
  return faltan < 0 ? 'rojo' : faltan <= margen ? 'naranja' : 'verde';
}
module.exports = { hoy, limiteAnticipo, limiteLiquidacion, semaforo };
