/**
 * Money travels as decimal strings — never as JS numbers, which cannot hold
 * 0.1 exactly — and is stored as numeric(20,6): up to 14 digits before the
 * point and the currency's own scale after it.
 */
const MAX_INTEGER_DIGITS = 14;

/**
 * Whether `value` is a plain decimal amount the currency can carry:
 * `"1500"`, `"1500.5"`, `"0.25"`. No sign unless `allowNegative`, no
 * exponent, no thousands separators, no more decimals than `scale`.
 */
export function isMoneyString(
  value: unknown,
  scale: number,
  options: { allowNegative?: boolean } = {},
): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const sign = options.allowNegative ? '-?' : '';
  const fraction = scale > 0 ? `(\\.\\d{1,${scale}})?` : '';
  const pattern = new RegExp(
    `^${sign}(0|[1-9]\\d{0,${MAX_INTEGER_DIGITS - 1}})${fraction}$`,
  );

  return pattern.test(value);
}

/**
 * The canonical form of an amount at a given scale: `"1500"` at scale 2 is
 * `"1500.00"`. String work only — no floating point.
 */
export function normalizeMoney(value: string, scale: number): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ''] = unsigned.split('.');
  const padded = scale > 0 ? `.${fraction.padEnd(scale, '0')}` : '';
  const result = `${whole}${padded}`;

  return negative && /[1-9]/.test(result) ? `-${result}` : result;
}

/**
 * Postgres returns numeric(20,6) with six decimals; this trims it back to the
 * currency's scale for the API. Extra digits are always zeros, because only
 * amounts valid for the scale are ever written.
 */
export function moneyForCurrency(stored: string, scale: number): string {
  const negative = stored.startsWith('-');
  const unsigned = negative ? stored.slice(1) : stored;
  const [whole, fraction = ''] = unsigned.split('.');
  const trimmed =
    scale > 0 ? `.${fraction.padEnd(scale, '0').slice(0, scale)}` : '';

  return `${negative ? '-' : ''}${whole}${trimmed}`;
}
