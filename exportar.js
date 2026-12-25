const ExcelJS = require('exceljs');

const fechaMx = s => (s ? s.split('-').reverse().join('/') : '');
const COLUMNAS = [
  ['Voucher', 12], ['Pasajero', 32], ['Destino', 18], ['Salida', 12], ['Regreso', 12], ['Autobús', 9],
  ['Asientos', 16], ['Lugares', 9], ['Hotel', 26], ['Agencia', 26], ['Total', 14],
  ['Anticipo', 10], ['Límite anticipo', 16], ['Liquidado', 10], ['Límite liquidación', 18], ['Registró', 16], ['Notas', 50],
];

async function libro(filas, titulo) {
  const wb = new ExcelJS.Workbook();
  const h = wb.addWorksheet('Reservas', { views: [{ state: 'frozen', ySplit: 2 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  h.addRow([titulo]).font = { bold: true, size: 14 };
  const enc = h.addRow(COLUMNAS.map(c => c[0]));
  enc.eachCell(c => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF141414' } };
  });
  COLUMNAS.forEach((c, i) => { h.getColumn(i + 1).width = c[1]; });
  for (const r of filas)
    h.addRow([r.voucher || '', r.pasajero, r.destino, fechaMx(r.fecha_salida), fechaMx(r.fecha_regreso), r.unidad,
      r.lugares.map(l => l.asiento).join(', '), r.lugares.length, r.hotel, r.agencia, r.total,
      r.anticipo ? 'Sí' : 'No', fechaMx(r.limite_anticipo), r.liquidado ? 'Sí' : 'No', fechaMx(r.limite_liquidacion),
      r.registro, r.notas_texto || '']);
  h.getColumn(11).numFmt = '"$"#,##0.00';
  h.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: COLUMNAS.length } };
  const suma = k => filas.reduce((s, r) => s + k(r), 0);
  const t = h.addRow(['', `${filas.length} reservas`, '', '', '', '', '', suma(r => r.lugares.length), '', '', suma(r => r.total)]);
  t.font = { bold: true };
  return wb.xlsx.writeBuffer();
}

module.exports = { libro, fechaMx };
