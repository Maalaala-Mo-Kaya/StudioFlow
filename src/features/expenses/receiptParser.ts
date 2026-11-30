// Reads what matters from the text of a receipt photo (OCR): the total, the date, the store and the
// receipt number. Only a guess: the form shows it for a person to check before anything is saved.

export interface ReceiptGuess {
  /** The total paid, in pesos. */
  amount?: number;
  /** YYYY-MM-DD. */
  day?: string;
  payee?: string;
  reference?: string;
}

const MONEY = /(?:₱|php|p)?\s*(\d{1,3}(?:[,\s]\d{3})+(?:\.\d{2})|\d+[.,]\d{2})(?!\d)/gi;
// Best first: the amount actually paid.
const TOTAL_WORDS = [
  /grand\s*total/i, /total\s*amount\s*due/i, /amount\s*due/i, /total\s*due/i, /net\s*(amount|total)/i,
  /total\s*amount/i, /total\s*sales?/i, /\btotal\b/i, /\bamount\b/i,
];
const NOT_TOTAL = /sub\s*-?\s*total|total\s*(qty|quantity|items?|disc|discount|vat|savings?)|vat(able)?\b|\bchange\b|tendered|cash\s*(paid|received)|items?\s*sold|no\.?\s*of\s*items/i;
const NOT_STORE = /official\s*receipt|sales\s*invoice|\binvoice\b|\breceipt\b|\btin\b|vat\s*reg|\bmin\b|\bs\/?n\b|\baddress\b|\btel\b|\bphone\b|\bdate\b|cashier|\bpos\b|\bbranch\b|^\W*$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function moneyIn(line: string) {
  const values: number[] = [];
  for (const match of line.matchAll(MONEY)) {
    const raw = match[1].replace(/\s/g, '');
    // "1,234.50" or "1 234.50" → thousands; "12,50" (comma as decimal) → 12.50.
    const value = /,\d{2}$/.test(raw) && !/\./.test(raw) ? Number(raw.replace(',', '.')) : Number(raw.replace(/,/g, ''));
    if (Number.isFinite(value) && value > 0 && value < 10_000_000) values.push(Math.round(value * 100) / 100);
  }
  return values;
}

function findAmount(lines: string[]): number | undefined {
  for (const word of TOTAL_WORDS) {
    // The last such line: totals are near the bottom, after the items.
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index];
      if (!word.test(line) || NOT_TOTAL.test(line)) continue;
      const here = moneyIn(line);
      if (here.length) return here[here.length - 1];
      const next = lines[index + 1] ? moneyIn(lines[index + 1]) : [];
      if (next.length && !NOT_TOTAL.test(lines[index + 1])) return next[next.length - 1];
    }
  }
  // No total line read: the biggest amount that isn't the cash given or the change.
  const all = lines.filter((line) => !NOT_TOTAL.test(line)).flatMap(moneyIn);
  return all.length ? Math.max(...all) : undefined;
}

function validDay(year: number, month: number, date: number, today: string) {
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || date < 1 || date > 31 || year < 2000) return undefined;
  const value = `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
  const check = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== value || value > today) return undefined;
  return value;
}

function findDay(text: string, today: string): string | undefined {
  const tries: Array<string | undefined> = [];
  for (const m of text.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) tries.push(validDay(+m[1], +m[2], +m[3], today));
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g)) {
    // The Philippines writes MM/DD/YYYY; a first number above 12 can only be the day.
    const [a, b, year] = [+m[1], +m[2], +m[3]];
    tries.push(a > 12 ? validDay(year, b, a, today) : validDay(year, a, b, today) ?? validDay(year, b, a, today));
  }
  for (const m of text.matchAll(/\b([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi)) {
    const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
    if (month) tries.push(validDay(+m[3], month, +m[2], today));
  }
  for (const m of text.matchAll(/\b(\d{1,2})[\s-]+([a-z]{3})[a-z]*\.?[\s-]+(\d{2,4})\b/gi)) {
    const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (month) tries.push(validDay(+m[3], month, +m[1], today));
  }
  return tries.find(Boolean);
}

function findPayee(lines: string[]): string | undefined {
  for (const line of lines.slice(0, 5)) {
    const letters = line.replace(/[^a-z]/gi, '');
    if (letters.length >= 3 && !NOT_STORE.test(line) && moneyIn(line).length === 0) {
      return line.replace(/\s+/g, ' ').replace(/^[^a-z0-9]+|[^a-z0-9.)&']+$/gi, '').slice(0, 120);
    }
  }
  return undefined;
}

function findReference(text: string): string | undefined {
  const match = text.match(/(?:\bO\.?R\.?|\bS\.?I\.?|invoice|receipt|\bref(?:erence)?|\btxn|transaction|trans)\s*(?:no\.?|number|num|#)?\s*[:#.]?\s*([A-Z0-9][A-Z0-9-]{2,29})/i);
  return match && /\d/.test(match[1]) ? match[1].toUpperCase() : undefined;
}

/** Guesses the receipt's total, date, store and number from its OCR text. `today` caps the date (YYYY-MM-DD). */
export function parseReceiptText(text: string, today: string): ReceiptGuess {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return {
    amount: findAmount(lines),
    day: findDay(text, today),
    payee: findPayee(lines),
    reference: findReference(text),
  };
}
