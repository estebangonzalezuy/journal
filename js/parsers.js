// Bank statement line parsers.
//
// Bank PDFs vary wildly, so rather than one brittle regex per bank we use a tolerant
// scanner: find a date at the start of a line, money tokens at the end, and treat the
// middle as the description. Per-bank config only tunes date order, decimal separator
// and how the sign is expressed. Anything ambiguous is flagged for review rather than
// silently guessed.

const MONTHS = {
  ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7,
  ago: 8, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dic: 12, dec: 12,
};

/** Parse a leading date. Returns { iso, rest } or null. */
function takeDate(line, { dayFirst = true } = {}) {
  let m = line.match(/^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return { iso: iso(+m[1], +m[2], +m[3]), rest: line.slice(m[0].length) };

  m = line.match(/^\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) {
    const a = +m[1], b = +m[2];
    let y = +m[3];
    if (y < 100) y += 2000;
    const [d, mo] = dayFirst || a > 12 ? [a, b] : [b, a];
    return { iso: iso(y, mo, d), rest: line.slice(m[0].length) };
  }

  // "12 Aug 2026" / "12 ago 2026" / "12 de agosto de 2026"
  m = line.match(/^\s*(\d{1,2})\s+(?:de\s+)?([a-zA-ZáéíóúÁÉÍÓÚ]{3,10})\.?\s+(?:de\s+)?(\d{4})\b/);
  if (m) {
    const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo) return { iso: iso(+m[3], mo, +m[1]), rest: line.slice(m[0].length) };
  }

  // "Aug 12, 2026"
  m = line.match(/^\s*([a-zA-Z]{3,10})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return { iso: iso(+m[3], mo, +m[2]), rest: line.slice(m[0].length) };
  }
  return null;
}

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * Money tokens. Deliberately permissive about shape, because the exact format is
 * decided by parseAmount rather than by a per-bank assumption.
 * Handles a leading or trailing minus, parentheses, and a symbol on either side.
 */
const MONEY_RE = /(?:^|[\s(])([-+\u2212]?\s?[€£$]?\s?\d[\d.,]*\d|[-+\u2212]?\s?[€£$]?\s?\d)\s?(-)?\s?\)?\s?([€£$]|EUR|GBP|USD)?(?=$|[\s),])/g;

/**
 * Convert a money string to a number WITHOUT trusting a per-bank decimal convention.
 * Statements mix conventions (a Spanish bank can still print "1,000.00" for a foreign
 * card charge), so the separator is inferred from the token itself:
 *
 *   - both separators present  -> the rightmost one is the decimal point
 *   - one separator, 3 digits after, appearing once -> thousands grouping (1,000 = 1000)
 *   - one separator, 1-2 digits after -> decimal point (1,50 = 1.5)
 *   - the same separator repeated -> all grouping (1.234.567)
 *
 * The 3-digit rule is the important one: currency decimals are always 1-2 digits, so a
 * separator followed by exactly three digits can only be a thousands separator. That is
 * what makes "1,000" parse as one thousand instead of one.
 */
export function parseAmount(raw) {
  let s = String(raw).replace(/[€£$\s\u00a0]/g, '').replace(/\u2212/g, '-');
  // Some Spanish statements put the minus after the number: "1.234,56-"
  const neg = /^[-(]/.test(s) || /[-)]$/.test(s);
  s = s.replace(/^[-+(]/, '').replace(/[-)]$/, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let decimalPos = -1;

  if (lastComma >= 0 && lastDot >= 0) {
    decimalPos = Math.max(lastComma, lastDot);
  } else if (lastComma >= 0 || lastDot >= 0) {
    const pos = Math.max(lastComma, lastDot);
    const sep = s[pos];
    const digitsAfter = s.length - pos - 1;
    const occurrences = s.split(sep).length - 1;
    if (occurrences === 1 && digitsAfter !== 3) decimalPos = pos;
  }

  let intPart = decimalPos >= 0 ? s.slice(0, decimalPos) : s;
  const fracPart = decimalPos >= 0 ? s.slice(decimalPos + 1) : '';
  intPart = intPart.replace(/[.,]/g, '');
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) return null;

  const n = Number(`${intPart || '0'}.${fracPart || '0'}`);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

const SYMBOL_CCY = { '€': 'EUR', '£': 'GBP', $: 'USD' };

function findMoney(text) {
  const out = [];
  MONEY_RE.lastIndex = 0;
  let m;
  while ((m = MONEY_RE.exec(text)) !== null) {
    const trailingMinus = m[2] === '-';
    let value = parseAmount(m[1]);
    if (value === null) continue;
    if (trailingMinus && value > 0) value = -value;
    const sym = (m[1].match(/[€£$]/) || [])[0];
    const ccy = SYMBOL_CCY[sym] || (m[3] && (SYMBOL_CCY[m[3]] || m[3].toUpperCase())) || null;
    // Offset of the number itself, used to split description from amounts.
    const start = m.index + m[0].indexOf(m[1]);
    out.push({ value, currency: ccy, start, end: start + m[1].length, raw: m[1].trim() });
  }
  return out;
}

// --- bank profiles -------------------------------------------------------

export const BANKS = {
  wise_personal:  { label: 'Wise personal',  signatures: [/wise\b/i, /transferwise/i],           decimal: '.', dayFirst: true,  hasBalance: true },
  wise_business:  { label: 'Wise business',  signatures: [/wise business/i],                     decimal: '.', dayFirst: true,  hasBalance: true },
  traderepublic:  { label: 'Trade Republic', signatures: [/trade\s?republic/i],                  decimal: '.', dayFirst: true,  hasBalance: true },
  sabadell:       { label: 'Sabadell',       signatures: [/sabadell/i],                          decimal: ',', dayFirst: true,  hasBalance: true },
  santander:      { label: 'Santander',      signatures: [/santander/i],                         decimal: ',', dayFirst: true,  hasBalance: true },
  openbank:       { label: 'OpenBank',       signatures: [/open\s?bank/i],                       decimal: ',', dayFirst: true,  hasBalance: true },
};

/** Guess which account a statement belongs to from its text. */
export function detectAccount(lines, filename = '') {
  const hay = (filename + '\n' + lines.slice(0, 60).join('\n')).toLowerCase();
  if (/wise/.test(hay)) return /business|jamon|ltd|s\.?l\.?|empresa/.test(hay) ? 'wise_business' : 'wise_personal';
  for (const [id, cfg] of Object.entries(BANKS)) {
    if (cfg.signatures.some((re) => re.test(hay))) return id;
  }
  return null;
}

const NOISE = /^(saldo|balance|total|subtotal|p[áa]gina|page|fecha valor|iban|bic|swift|titular|extracto|statement|resumen|concepto\s+importe|movimientos)\b/i;

/**
 * Parse statement lines into raw transactions.
 * Every result carries `confidence` so the review screen can surface weak rows first.
 */
export function parseLines(lines, accountId, { fallbackCurrency = 'EUR' } = {}) {
  const cfg = BANKS[accountId] || { decimal: ',', dayFirst: true, hasBalance: true };
  const out = [];
  const warnings = [];

  lines.forEach((line, i) => {
    if (!line || line.length < 8 || NOISE.test(line)) return;
    const dated = takeDate(line, cfg);
    if (!dated) return;

    let rest = dated.rest;
    // A second date (fecha valor) right after the first is not part of the description.
    const second = takeDate(rest, cfg);
    if (second) rest = second.rest;

    const money = findMoney(rest);
    if (!money.length) return;

    // Trailing numbers are usually [amount, balance]. With one number it is the amount.
    let amountTok;
    let confidence = 'high';
    if (money.length === 1) {
      amountTok = money[0];
    } else if (cfg.hasBalance) {
      amountTok = money[money.length - 2];
    } else {
      amountTok = money[money.length - 1];
    }
    if (money.length > 3) confidence = 'low';

    const description = rest
      .slice(0, amountTok.start)
      .replace(/\s+/g, ' ')
      .replace(/[|;]+/g, ' ')
      .trim();
    if (!description || description.length < 2) {
      confidence = 'low';
    }

    let value = amountTok.value;
    // Some statements express the sign with a word instead of a minus.
    if (/\b(abono|ingreso|entrada|credit|received|recibido)\b/i.test(line) && value < 0) value = Math.abs(value);
    if (/\b(cargo|adeudo|d[ée]bito|debit|sent|pago|salida)\b/i.test(line) && value > 0) value = -value;

    out.push({
      date: dated.iso,
      description: description || '(sin concepto)',
      amount: value,
      currency: amountTok.currency || fallbackCurrency,
      account: accountId,
      confidence,
      rawLine: line,
      lineNo: i,
      tokens: money,
      balance: money.length >= 2 ? money[money.length - 1].value : null,
    });
  });

  const recon = reconcileWithBalance(out);

  if (!out.length) warnings.push('No se reconoció ninguna línea de movimiento. Revisa el texto extraído o pégalo manualmente.');
  if (recon.applied) {
    warnings.push(`Importes contrastados contra la columna de saldo: ${recon.matched}/${recon.checked} cuadran${recon.corrected ? `, ${recon.corrected} corregido(s)` : ''}.`);
  }
  const lowCount = out.filter((t) => t.confidence === 'low').length;
  if (lowCount) warnings.push(`${lowCount} línea(s) con lectura dudosa — revísalas antes de confirmar.`);
  return { transactions: out, warnings, reconciliation: recon };
}

/**
 * Cross-check each amount against the statement's running balance.
 *
 * When a statement carries a balance column, balance[n] - balance[n-1] must equal the
 * amount of row n. That gives an independent check on the two things most likely to go
 * wrong: picking the wrong number on the line, and getting the sign backwards. Where the
 * balance is consistent overall but one row disagrees, the balance wins and the row is
 * corrected and flagged, since the arithmetic cannot lie about itself.
 *
 * Does nothing unless the balance column is coherent enough to be trusted.
 */
export function reconcileWithBalance(rows) {
  const withBal = rows.filter((r) => r.balance !== null);
  const n = withBal.length;
  if (n < 4) return { applied: false, reason: 'sin columna de saldo utilizable' };

  // A statement runs oldest-first or newest-first, and that decides which row a given
  // balance step belongs to. Test both readings and keep whichever explains more rows.
  const readings = [
    { order: 'asc',  stepFor: (i) => ({ idx: i,     delta: withBal[i].balance - withBal[i - 1].balance }) },
    { order: 'desc', stepFor: (i) => ({ idx: i - 1, delta: withBal[i - 1].balance - withBal[i].balance }) },
  ];

  let best = null;
  for (const reading of readings) {
    const steps = [];
    let matched = 0;
    for (let i = 1; i < n; i++) {
      const step = reading.stepFor(i);
      steps.push(step);
      if (Math.abs(step.delta - withBal[step.idx].amount) <= 0.02) matched++;
    }
    if (!best || matched > best.matched) best = { order: reading.order, matched, steps };
  }

  const checked = n - 1;
  const ratio = checked ? best.matched / checked : 0;
  // Below this the column we took for a balance probably is not one.
  if (ratio < 0.6) {
    return { applied: false, checked, matched: best.matched, reason: 'la columna de saldo no es consistente' };
  }

  let corrected = 0;
  for (const { idx, delta } of best.steps) {
    const row = withBal[idx];
    if (Math.abs(delta - row.amount) <= 0.02) continue;
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.01) { row.confidence = 'low'; continue; }
    row.amountBefore = row.amount;
    row.amount = Number(delta.toFixed(2));
    row.correctedFromBalance = true;
    row.confidence = 'low';
    corrected++;
  }
  return { applied: true, checked, matched: best.matched, corrected, order: best.order };
}

/** Stable identity so re-importing the same statement does not duplicate rows. */
export function hashTx(tx) {
  const key = [tx.date, tx.account, tx.amount.toFixed(2), tx.description.toLowerCase().replace(/\s+/g, ' ').slice(0, 40)].join('|');
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(31, h) + key.charCodeAt(i)) | 0;
  return `${tx.date}-${(h >>> 0).toString(36)}`;
}

export const __test = { takeDate, findMoney };
