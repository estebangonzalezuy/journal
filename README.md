# Spending Tracker

A single-page website for the monthly finance routine behind the **Finances 26'** Notion
page: drop in the PDF statements, review what it read, push the report to Notion.

No build step, no server, no dependencies to install. Bank statements are parsed in the
browser with a locally vendored copy of pdf.js — no file, and no transaction, is ever
uploaded anywhere.

## Running it

Any static file server works, because it is just HTML and ES modules:

```bash
python3 -m http.server 8080     # then open http://localhost:8080
```

### Deploying to Vercel

The repo ships a `vercel.json`, so there is nothing to configure in the dashboard:

1. [vercel.com/new](https://vercel.com/new) → import `estebangonzalezuy/journal`.
2. Framework preset: **Other**. Leave the build command and install command empty —
   there is no build step.
3. Deploy.

From the CLI instead: `npx vercel` for a preview URL, `npx vercel --prod` to promote it.

Pushes to the branch redeploy automatically once the project is linked, and every branch
gets its own preview URL.

**What `vercel.json` sets up:**

- A **Content-Security-Policy** that allows only same-origin code, the pdf.js worker
  (`worker-src blob:`) and `https://api.notion.com` for write-back — nothing else can be
  contacted from the page. This was tested in a real browser against those exact headers;
  parsing a PDF produces zero CSP violations.
- `nosniff`, `no-referrer`, `X-Frame-Options: DENY` and HSTS.
- Long-lived immutable caching for `vendor/`, revalidate-always for the app's own JS/CSS
  so a deploy takes effect immediately instead of serving stale code.

**On privacy:** a Vercel deployment is a public URL, but it exposes only the app itself —
your transactions and Notion token live in your browser's `localStorage` and are never
part of the deployment. Someone who finds the URL sees an empty tracker. If you would
rather it not be reachable at all, Vercel's Deployment Protection (password or SSO) is a
per-project toggle under Settings → Deployment Protection.

### Other hosts

**GitHub Pages** works too (Settings → Pages → deploy from branch, root folder), though it
ignores `vercel.json`, so you would not get the security headers. Netlify works with zero
config as well.

Because the data lives in the browser's `localStorage`, the app is per-device: use the
same browser each month, or move data with the backup export.

## The monthly routine

1. **Importar** — drag in the PDFs from Wise personal, Wise business, Trade Republic,
   Sabadell, Santander and OpenBank. The bank is detected from the file, the lines are
   parsed, and each row is categorised by rule.
2. **Review** — every parsed row is shown before anything is saved. Fix a category, flip a
   row to 50%, correct an amount, or hit **＋regla** to teach it a merchant so next month
   is automatic. Rows it read with low confidence are marked in amber.
3. **Confirmar e importar** — rows are committed. Re-importing the same statement is
   safe: rows are de-duplicated by date + account + amount + description.
4. **Verificación** — every number traced back to the statement line it came from, and
   an Excel export to check the arithmetic yourself. See below.
5. **Resumen** — the month's totals, category breakdown, fixed vs variable, and balance.
   Fill in the optional account balances and observations.
6. **Enviar a Notion** — creates a child page under *Finances 26'* laid out like your
   monthly template.

## Reading amounts correctly

Statements do not agree on number formatting, and getting this wrong silently corrupts
every total downstream. Rather than assume a convention per bank, each number is read on
its own shape:

| Written | Read as | Why |
| --- | --- | --- |
| `1.234,56` / `1,234.56` | 1234.56 | two separators — the rightmost is the decimal point |
| `1,000` / `1.000` | 1000 | one separator, exactly 3 digits after → thousands grouping |
| `1,50` / `1.50` | 1.5 | one separator, 1–2 digits after → decimal point |
| `1.234.567` | 1234567 | separator repeated → all grouping |
| `1.234,56-` / `(1.234,56)` | −1234.56 | trailing minus and parentheses both mean negative |

The three-digit rule is what matters: currency decimals are never three digits, so a
separator followed by exactly three can only be thousands grouping. This is covered by
unit tests in the parser.

## Checking amounts against the balance column

When a statement has a running balance, the difference between consecutive balances must
equal the amount of the row between them. The importer uses that as an independent check
on the two things most likely to go wrong — picking the wrong number on a line, and
getting the sign backwards — and works out for itself whether the statement runs oldest
or newest first.

If the balance column is coherent overall (at least 60% of rows agree) but one row
disagrees, the balance wins: that row's amount is corrected and flagged as *corregido
desde el saldo*, showing the value originally read so you can judge it. If the column is
not coherent, nothing is corrected — a bad guess is worse than no guess. The import
summary tells you how many rows agreed, e.g. `9/9 cuadran`.

## Verifying the numbers

The **Verificación** tab exists because a total you cannot check is a total you cannot
trust. It shows:

- **Cómo se llega al total** — the arithmetic as a chain: gross spending, minus Juli's
  half on shared lines, equals your share; then income and balance.
- **Por categoría** — subtotals with counts that add up to the total shown above.
- **Movimientos** — every row with each intermediate column visible: original amount,
  currency, exchange rate, EUR, your percentage, and your share. Tick *Ver la línea
  original del extracto* to see the raw text each row was parsed from.

**Descargar Excel** produces a three-sheet `.xlsx`:

| Sheet | What it contains |
| --- | --- |
| Movimientos | one row per transaction; `Importe EUR` and `Mi parte EUR` are **formulas** (`=D2*F2`, `=G2*H2`), not pasted values |
| Resumen | category subtotals as `SUMIFS` over the first sheet, totals as `SUM` |
| Comprobaciones | the sheet's own totals against the figures the web shows, with a difference column that must read 0 |

Because the derived columns are formulas, you can change a rate or a percentage in Excel
and watch every total move — which is what makes it an audit rather than a screenshot.
The writer is a small local module (`js/xlsx.js`), so no spreadsheet library is shipped.

## Rules it applies

Taken from the "Reglas de procesamiento" block in your Notion template:

- **Tricount / shared costs** — OpenBank defaults to 50%, and rules for rent utilities,
  nursery, Adeslas and the car set 50% individually. Per-row override in the table.
- **Currency** — everything converts to EUR at the rates in Ajustes (£1 = €1,17,
  $1 = €0,92 by default, matching Notion).
- **Exclusions** — S&P 500 / Tesla investments, cashback, interest, Envío a Galicia and
  Inversión Oli are excluded by rule. Transfers between your own accounts are detected
  automatically: an outgoing amount that reappears on another account within four days is
  paired and both sides excluded.
- **Amazon** — deliberately parked in *Other* and flagged for review, since your Notion
  rules say to categorise it by context.

Every rule is editable in **Ajustes**, and rules you add there beat the built-in ones
because they are inserted at the top (first match wins).

## Notion write-back

In **Ajustes**, paste an internal integration token from
[notion.so/my-integrations](https://www.notion.so/my-integrations) and share the
*Finances 26'* page with that integration. The parent page ID is pre-filled with the
Finances 26' page.

Two things to know:

- The token is stored in this browser's `localStorage` in plain text — same as any
  browser-stored session. Don't do this on a shared machine, and revoke the token in
  Notion if the device is lost.
- Whether a static page can call `api.notion.com` directly depends on Notion serving CORS
  headers to browsers, which **could not be verified from the sandbox this was built in**
  (the network policy blocks that host). If the call is blocked, the app says so and falls
  back to **Copiar markdown**, which produces tables that paste into Notion as native
  tables. That fallback is tested and works regardless.

## Historical data

**Histórico** is seeded from your Notion pages so trends have context from day one.
Expenses come verbatim from *Balance 2025 — Datos oficiales de tu tracker* and
*Histórico completo*. The 2025 **income** column is derived, not quoted: Notion lists that
year's freelance income per month in GBP and gives only a net annual EUR total, so each
month is converted at the £1 = €1,14237 rate stated on that page. Any month you import
here replaces the Notion figure for that month.

## Backups

Everything is in `localStorage`, so clearing site data wipes it. **Ajustes → Exportar
backup** writes a JSON file with all transactions, rules and settings; **Restaurar
backup** reads it back. Worth doing after each month's import.

## Known limits

- **Scanned PDFs won't work.** Parsing needs a text-layer PDF. Image-only scans are
  detected and reported rather than silently producing nothing; export a text PDF or use
  the paste-text box.
- **The parsers were built without real statements from your banks.** They are tested
  against synthetic lines in each bank's format plus unit tests over number formats.
  Expect to correct some rows on the first real import — that is what the review step and
  the Verificación tab are for. If one bank reads badly, the fix is in `js/parsers.js`,
  and sending a sample line makes it a small change.
- **Wise multi-currency**: statements are per-currency, so set the currency column in the
  review table if a GBP statement is read as EUR.

## Layout

```
index.html            shell + nav
app.css               styles (light/dark, follows the OS)
js/config.js          accounts, categories, seed rules, FX defaults
js/store.js           state + localStorage + backup
js/pdftext.js         PDF → text lines (pdf.js)
js/parsers.js         statement line parsing per bank
js/categorize.js      rule engine + internal-transfer detection
js/aggregate.js       monthly totals, category rollups, formatting
js/audit.js           line-by-line audit rows and the Excel workbook
js/xlsx.js            minimal .xlsx writer with formula support
js/notion.js          markdown + Notion blocks + API calls
js/seed.js            historical months pulled from Notion
js/views/             resumen · importar · movimientos · verificacion · historico · ajustes
vendor/               pdf.js (vendored, no CDN)
vercel.json           static hosting config + security headers
```
