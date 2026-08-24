import { h, toast, download } from '../ui.js';
import { getState, transactionsForMonth, monthsWithData, updateTransaction } from '../store.js';
import { auditRows, auditTotals, buildAuditWorkbook } from '../audit.js';
import { buildWorkbook } from '../xlsx.js';
import { fmtEur2, monthLabel } from '../aggregate.js';
import { CATEGORIES } from '../config.js';

let selected = null;

export default function renderVerificacion() {
  const state = getState();
  const months = monthsWithData();
  if (!months.length) {
    return h('div', { class: 'empty' },
      h('h2', {}, 'Nada que verificar todavía'),
      h('p', { class: 'muted' }, 'Importa un extracto y aquí verás, línea a línea, cómo se llega a cada total.'));
  }
  if (!selected || !months.includes(selected)) selected = months[0];

  const txs = transactionsForMonth(selected);
  const rows = auditRows(txs, state.fx);
  const totals = auditTotals(rows);

  const wrap = h('div');
  wrap.append(h('div', { class: 'row', style: 'margin-bottom:6px' },
    h('div', {},
      h('h1', {}, 'Verificación'),
      h('p', { class: 'sub', style: 'margin:0' }, 'Cada número del resumen, desglosado hasta la línea del extracto.')),
    h('div', { class: 'spacer' }),
    h('select', { onchange: (e) => { selected = e.target.value; wrap.replaceWith(renderVerificacion()); } },
      ...months.map((m) => h('option', { value: m, selected: m === selected }, monthLabel(m))))
  ));

  // ---- flags worth acting on ----
  const flags = [];
  if (totals.lowConfidence) flags.push(`${totals.lowConfidence} línea(s) de baja confianza`);
  if (totals.corrected) flags.push(`${totals.corrected} importe(s) corregido(s) desde el saldo del extracto`);
  if (totals.drifted) flags.push(`${totals.drifted} importe(s) guardados con un tipo de cambio distinto al actual`);
  if (flags.length) wrap.append(h('div', { class: 'notice', style: 'margin-top:14px' }, flags.join(' · ')));

  // ---- the arithmetic, stated explicitly ----
  const chain = h('div', { class: 'card', style: 'margin:16px 0' },
    h('h2', {}, 'Cómo se llega al total'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('tbody', {},
        calcRow('Suma de gastos, importe completo', totals.totalRaw, `${totals.counts.spend} movimientos incluidos`),
        calcRow('Menos la parte de Juli (líneas al 50%)', totals.totalMine - totals.totalRaw, 'ajuste Tricount'),
        calcRow('= Gasto atribuible a ti', totals.totalMine, '', true),
        calcRow('Ingresos', totals.totalIncome, `${totals.counts.income} entradas`),
        calcRow('= Balance del mes', totals.totalIncome - totals.totalMine, '', true),
        calcRow('Excluidos (no cuentan)', 0, `${totals.counts.excluded} movimientos: traspasos propios, inversiones, cashback`)
      ))));
  wrap.append(chain);

  // ---- category subtotals that must add up to the total ----
  const catBody = h('tbody');
  for (const c of totals.categories) {
    catBody.append(h('tr', {},
      h('td', {}, c.category),
      h('td', { class: 'num mono' }, String(c.count)),
      h('td', { class: 'num mono' }, fmtEur2(c.raw)),
      h('td', { class: 'num mono' }, fmtEur2(c.mine - c.raw)),
      h('td', { class: 'num mono' }, fmtEur2(c.mine))));
  }
  catBody.append(h('tr', { style: 'font-weight:650' },
    h('td', {}, 'TOTAL'),
    h('td', { class: 'num mono' }, String(totals.counts.spend)),
    h('td', { class: 'num mono' }, fmtEur2(totals.totalRaw)),
    h('td', { class: 'num mono' }, fmtEur2(totals.totalMine - totals.totalRaw)),
    h('td', { class: 'num mono' }, fmtEur2(totals.totalMine))));

  wrap.append(h('div', { class: 'card', style: 'margin-bottom:16px' },
    h('h2', {}, 'Por categoría'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', {}, 'Categoría'), h('th', { class: 'num' }, 'Nº'),
        h('th', { class: 'num' }, 'Bruto'), h('th', { class: 'num' }, 'Ajuste'), h('th', { class: 'num' }, 'Mi parte'))),
      catBody))));

  // ---- every movement, every intermediate column ----
  const showRaw = h('input', { type: 'checkbox' });
  const tbody = h('tbody');
  const paint = () => {
    tbody.innerHTML = '';
    for (const r of rows) tbody.append(auditRow(r, showRaw.checked));
  };
  showRaw.addEventListener('change', paint);
  paint();

  wrap.append(h('div', { class: 'card' },
    h('div', { class: 'row', style: 'margin-bottom:10px' },
      h('h2', { style: 'margin:0' }, `Movimientos (${rows.length})`),
      h('div', { class: 'spacer' }),
      h('label', { class: 'row', style: 'gap:6px;font-size:13px;cursor:pointer' }, showRaw, 'Ver la línea original del extracto'),
      h('button', { class: 'primary sm', onclick: () => exportXlsx(selected, rows, totals, state.fx) }, 'Descargar Excel')),
    h('p', { class: 'muted', style: 'font-size:13px;margin-top:0' },
      'Importe EUR = importe × tipo de cambio. Mi parte = importe EUR × %. En el Excel esas dos columnas son fórmulas, no valores fijos.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', {}, 'Fecha'), h('th', {}, 'Concepto'), h('th', {}, 'Cuenta'),
        h('th', { class: 'num' }, 'Importe'), h('th', {}, 'Mon.'), h('th', { class: 'num' }, 'Cambio'),
        h('th', { class: 'num' }, 'EUR'), h('th', { class: 'num' }, '%'), h('th', { class: 'num' }, 'Mi parte'),
        h('th', {}, 'Categoría'), h('th', {}, 'Estado'))),
      tbody))));

  return wrap;
}

function calcRow(label, value, note, strong = false) {
  return h('tr', strong ? { style: 'font-weight:650' } : {},
    h('td', {}, label, note ? h('div', { class: 'muted', style: 'font-size:12px;font-weight:400' }, note) : null),
    h('td', { class: 'num mono', style: 'width:140px' }, value === 0 && !strong ? '—' : fmtEur2(value)));
}

function auditRow(r, showRaw) {
  const t = r.tx;
  const cls = [t.category === 'excluded' ? 'tx-excluded' : '', t.confidence === 'low' ? 'tx-low' : ''].join(' ');
  const tr = h('tr', { class: cls });

  const catSel = h('select', {}, ...CATEGORIES.map((c) => h('option', { value: c.id, selected: c.id === t.category }, c.label)));
  catSel.addEventListener('change', () => updateTransaction(t.id, { category: catSel.value }));

  tr.append(
    h('td', { class: 'mono' }, r.date),
    h('td', {},
      h('div', { style: 'max-width:250px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, r.description),
      r.note ? h('div', { class: 'muted', style: 'font-size:12px' }, r.note) : null,
      showRaw && r.raw ? h('div', { class: 'muted mono', style: 'font-size:11px;white-space:pre-wrap;margin-top:3px' }, r.raw) : null),
    h('td', { class: 'muted', style: 'font-size:13px' }, r.account),
    h('td', { class: 'num mono' }, r.amount.toFixed(2)),
    h('td', { class: 'muted' }, r.currency),
    h('td', { class: 'num mono muted' }, r.rate === 1 ? '—' : r.rate.toFixed(4)),
    h('td', { class: 'num mono' }, r.amountEur.toFixed(2)),
    h('td', { class: 'num mono' }, `${r.share * 100}%`),
    h('td', { class: 'num mono', style: 'font-weight:600' }, r.mine.toFixed(2)),
    h('td', {}, catSel),
    h('td', { class: 'muted', style: 'font-size:12.5px' }, r.state)
  );
  return tr;
}

function exportXlsx(month, rows, totals, fx) {
  try {
    const bytes = buildAuditWorkbook(month, rows, totals, fx);
    download(`verificacion-${month}.xlsx`, bytes,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast('Excel descargado — la hoja Comprobaciones debe dar 0 en todas las diferencias');
  } catch (err) {
    console.error(err);
    toast(`No se pudo generar el Excel: ${err.message}`);
  }
}
