// Builds a line-by-line audit of how each month's total is reached, for the on-screen
// verification table and for the Excel export. Both read from the same rows so what you
// check on screen is exactly what the spreadsheet recomputes.
import { buildWorkbook, STYLE, colName } from './xlsx.js';
import { CATEGORIES, categoryById, accountById, SPEND_CATEGORIES } from './config.js';
import { myShare } from './store.js';

export const stateOf = (tx) =>
  tx.category === 'excluded' ? 'Excluido' : tx.category === 'income' ? 'Ingreso' : 'Incluido';

/** One row per transaction, with every intermediate value spelled out. */
export function auditRows(txs, fx) {
  return [...txs]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((t) => {
      const rate = fx[t.currency] ?? 1;
      const amountEur = t.amount * rate;
      const share = t.share ?? accountById(t.account)?.defaultShare ?? 1;
      return {
        tx: t,
        date: t.date,
        description: t.description,
        account: accountById(t.account)?.label || t.account,
        amount: t.amount,
        currency: t.currency,
        rate,
        amountEur,
        share,
        mine: amountEur * share,
        category: categoryById(t.category).label,
        state: stateOf(t),
        note: [t.note, t.correctedFromBalance ? `importe corregido desde el saldo (leído ${t.amountBefore})` : '']
          .filter(Boolean).join(' · '),
        raw: t.rawLine || '',
        // A stored amountEur that disagrees with amount × rate means the rate changed
        // after import, so the saved figure no longer matches its own inputs.
        drift: Number.isFinite(t.amountEur) ? Math.abs(t.amountEur - amountEur) : 0,
      };
    });
}

export function auditTotals(rows) {
  const spend = rows.filter((r) => r.state === 'Incluido');
  const income = rows.filter((r) => r.state === 'Ingreso');
  const excluded = rows.filter((r) => r.state === 'Excluido');
  const byCategory = new Map();
  for (const r of spend) {
    const cur = byCategory.get(r.category) || { category: r.category, raw: 0, mine: 0, count: 0 };
    cur.raw += Math.abs(r.amountEur);
    cur.mine += Math.abs(r.mine);
    cur.count++;
    byCategory.set(r.category, cur);
  }
  return {
    categories: [...byCategory.values()].sort((a, b) => b.mine - a.mine),
    totalRaw: spend.reduce((s, r) => s + Math.abs(r.amountEur), 0),
    totalMine: spend.reduce((s, r) => s + Math.abs(r.mine), 0),
    totalIncome: income.reduce((s, r) => s + r.amountEur, 0),
    counts: { spend: spend.length, income: income.length, excluded: excluded.length },
    drifted: rows.filter((r) => r.drift > 0.01).length,
    corrected: rows.filter((r) => r.tx.correctedFromBalance).length,
    lowConfidence: rows.filter((r) => r.tx.confidence === 'low').length,
  };
}

const S = (v, style) => ({ t: 's', v, style });
const N = (v, style = STYLE.MONEY) => ({ t: 'n', v, style });
const F = (f, v, style = STYLE.MONEY) => ({ t: 'f', f, v, style });

export function buildAuditWorkbook(month, rows, totals, fx) {
  // --- Sheet 1: every movement, with the derived columns as formulas ---
  const head = ['Fecha', 'Concepto', 'Cuenta', 'Importe original', 'Moneda', 'Tipo de cambio',
                'Importe EUR', '% Mi parte', 'Mi parte EUR', 'Categoría', 'Estado', 'Nota', 'Línea del extracto'];
  const mov = [head.map((h) => S(h, STYLE.HEAD))];

  rows.forEach((r, i) => {
    const n = i + 2; // 1-based, after the header
    mov.push([
      S(r.date), S(r.description), S(r.account),
      N(r.amount), S(r.currency), N(r.rate),
      F(`D${n}*F${n}`, r.amountEur),          // Importe EUR
      { t: 'n', v: r.share, style: STYLE.PCT },
      F(`G${n}*H${n}`, r.mine),               // Mi parte EUR
      S(r.category), S(r.state), S(r.note), S(r.raw),
    ]);
  });

  const last = rows.length + 1;
  const range = (col) => `${col}2:${col}${Math.max(last, 2)}`;

  // --- Sheet 2: category subtotals, each one a formula over sheet 1 ---
  const res = [
    [S(`Resumen ${month}`, STYLE.BOLD)],
    [S('Los importes se guardan con signo (gasto negativo). Aquí se muestran en positivo con -SUMIFS.', STYLE.BOLD)],
    [],
    ['Categoría', 'Bruto (mis cuentas)', 'Mi parte', 'Nº movimientos'].map((h) => S(h, STYLE.HEAD)),
  ];
  const firstCatRow = res.length + 1;
  const cats = SPEND_CATEGORIES.map((c) => c.label);
  cats.forEach((label, i) => {
    const n = firstCatRow + i;
    const found = totals.categories.find((c) => c.category === label);
    res.push([
      S(label),
      F(`-SUMIFS(Movimientos!${range('G')},Movimientos!${range('J')},A${n},Movimientos!${range('K')},"Incluido")`, found?.raw || 0),
      F(`-SUMIFS(Movimientos!${range('I')},Movimientos!${range('J')},A${n},Movimientos!${range('K')},"Incluido")`, found?.mine || 0),
      F(`COUNTIFS(Movimientos!${range('J')},A${n},Movimientos!${range('K')},"Incluido")`, found?.count || 0, STYLE.BOLD),
    ]);
  });
  const lastCatRow = firstCatRow + cats.length - 1;
  res.push([
    S('TOTAL GASTOS', STYLE.BOLD),
    F(`SUM(B${firstCatRow}:B${lastCatRow})`, totals.totalRaw, STYLE.MONEY_BOLD),
    F(`SUM(C${firstCatRow}:C${lastCatRow})`, totals.totalMine, STYLE.MONEY_BOLD),
    F(`SUM(D${firstCatRow}:D${lastCatRow})`, totals.counts.spend, STYLE.BOLD),
  ]);
  const totalRow = lastCatRow + 1;
  res.push([]);
  res.push([S('INGRESOS', STYLE.BOLD),
    F(`SUMIFS(Movimientos!${range('I')},Movimientos!${range('K')},"Ingreso")`, totals.totalIncome, STYLE.MONEY_BOLD)]);
  const incomeRow = res.length;
  res.push([S('BALANCE', STYLE.BOLD), F(`B${incomeRow}-C${totalRow}`, totals.totalIncome - totals.totalMine, STYLE.MONEY_BOLD)]);

  // --- Sheet 3: does it all add up? ---
  const chk = [
    [S('Comprobaciones', STYLE.BOLD)],
    [S('Si alguna diferencia no es 0, el número de la web y el de esta hoja no coinciden.')],
    [],
    ['Comprobación', 'Hoja Resumen', 'Valor de la web', 'Diferencia'].map((h) => S(h, STYLE.HEAD)),
    [S('Total gastos (mi parte)'), F(`Resumen!C${totalRow}`, totals.totalMine), N(totals.totalMine),
      F(`B5-C5`, 0)],
    [S('Total ingresos'), F(`Resumen!B${incomeRow}`, totals.totalIncome), N(totals.totalIncome), F(`B6-C6`, 0)],
    [S('Suma directa de la columna Mi parte'),
      F(`-SUMIFS(Movimientos!${range('I')},Movimientos!${range('K')},"Incluido")`, totals.totalMine),
      N(totals.totalMine), F(`B7-C7`, 0)],
    [],
    ['Recuento', 'Valor'].map((h) => S(h, STYLE.HEAD)),
    [S('Movimientos incluidos'), F(`COUNTIF(Movimientos!${range('K')},"Incluido")`, totals.counts.spend, STYLE.BOLD)],
    [S('Movimientos excluidos'), F(`COUNTIF(Movimientos!${range('K')},"Excluido")`, totals.counts.excluded, STYLE.BOLD)],
    [S('Ingresos'), F(`COUNTIF(Movimientos!${range('K')},"Ingreso")`, totals.counts.income, STYLE.BOLD)],
    [S('Importes corregidos desde el saldo'), N(totals.corrected, STYLE.BOLD)],
    [S('Lecturas de baja confianza'), N(totals.lowConfidence, STYLE.BOLD)],
    [],
    ['Tipo de cambio usado', 'A EUR'].map((h) => S(h, STYLE.HEAD)),
    ...Object.entries(fx).map(([k, v]) => [S(k), N(v)]),
  ];

  return buildWorkbook([
    { name: 'Movimientos', rows: mov, widths: [11, 40, 16, 15, 8, 13, 13, 10, 13, 22, 11, 30, 46] },
    { name: 'Resumen', rows: res, widths: [32, 20, 16, 15] },
    { name: 'Comprobaciones', rows: chk, widths: [36, 18, 18, 12] },
  ]);
}
