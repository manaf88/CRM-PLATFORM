/**
 * Dates in finance are business days (YYYY-MM-DD), not instants: the month a
 * payment belongs to is the month on the cashier's calendar, in the
 * business timezone.
 */

export const DEFAULT_FINANCE_TIMEZONE =
  process.env.FINANCE_TIMEZONE || 'Asia/Amman';

export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });

    return true;
  } catch {
    return false;
  }
}

/** First and last day of a month, YYYY-MM-DD. */
export function monthBounds(
  year: number,
  month: number,
): { startDate: string; endDate: string } {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');

  return {
    startDate: `${year}-${mm}-01`,
    endDate: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** The calendar day an instant falls on in a timezone, YYYY-MM-DD. */
export function businessDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);

  return parts;
}
