import { BadRequestException } from '@nestjs/common';

import {
  calendarPartsInZone,
  currentMonth,
  endOfDay,
  monthRange,
  startOfDay,
} from '../../common/utils/dashboard-time.util';

export type WorkloadDateMode =
  | 'DEFAULT'
  | 'RANGE'
  | 'ALL'
  | 'OVERDUE'
  | 'NO_DUE_DATE';

type DayRange = { from: string | null; to: string | null };

/** What the date filter does, echoed to the frontend and fed to the SQL. */
export type WorkloadDateFilter = {
  mode: WorkloadDateMode;
  /** Restriction on the due date of unfinished work; null = none. */
  unfinishedDue: DayRange | null;
  /** Restriction on the completion date of completed work; null = none. */
  completed: DayRange | null;
  /** The same, as instants. Not part of the response. */
  bounds: { start: Date | null; end: Date | null };
};

export type WorkloadDateInput = {
  from?: string;
  to?: string;
  period?: 'ALL';
  overdue?: 'true' | 'false';
  noDueDate?: 'true' | 'false';
};

const pad = (n: number) => String(n).padStart(2, '0');

const dayOf = (parts: { year: number; month: number; day: number }) =>
  `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;

/** A real calendar day: 2026-02-30 is refused, not rolled over. */
function assertRealDay(value: string, name: string): void {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BadRequestException(`${name} is not a real calendar day`);
  }
}

/**
 * The calendar day, read in the agency timezone. Noon UTC of that date is on
 * the same calendar day in every zone from UTC-11 to UTC+11, which covers the
 * agency's.
 */
const dayAnchor = (day: string) => new Date(`${day}T12:00:00.000Z`);

/**
 * Handoff section 5. Not `resolveDateRange`: with no input that means today,
 * and `from` alone one day; here no input means "everything unfinished,
 * completed this month", and `from` alone is open-ended.
 */
export function resolveWorkloadDates(
  input: WorkloadDateInput,
  asOf: Date,
  timeZone: string,
): WorkloadDateFilter {
  const overdue = input.overdue === 'true';
  const noDueDate = input.noDueDate === 'true';

  if (input.from) assertRealDay(input.from, 'from');
  if (input.to) assertRealDay(input.to, 'to');

  if (input.from && input.to && input.from > input.to) {
    throw new BadRequestException('from must be on or before to');
  }

  if (input.period && (input.from || input.to)) {
    throw new BadRequestException(
      'period=ALL cannot be combined with from or to',
    );
  }

  if (overdue && noDueDate) {
    throw new BadRequestException(
      'overdue and noDueDate cannot be combined: an undated task is never overdue',
    );
  }

  const none = { start: null, end: null };

  // Views of outstanding work: the period is validated above, then ignored.
  if (overdue) {
    return {
      mode: 'OVERDUE',
      unfinishedDue: null,
      completed: null,
      bounds: none,
    };
  }

  if (noDueDate) {
    return {
      mode: 'NO_DUE_DATE',
      unfinishedDue: null,
      completed: null,
      bounds: none,
    };
  }

  if (input.period === 'ALL') {
    return { mode: 'ALL', unfinishedDue: null, completed: null, bounds: none };
  }

  if (input.from || input.to) {
    const range = { from: input.from ?? null, to: input.to ?? null };

    return {
      mode: 'RANGE',
      unfinishedDue: range,
      completed: range,
      bounds: {
        start: input.from ? startOfDay(dayAnchor(input.from), timeZone) : null,
        end: input.to ? endOfDay(dayAnchor(input.to), timeZone) : null,
      },
    };
  }

  const { year, month } = currentMonth(asOf, timeZone);
  const { start, end } = monthRange(year, month, timeZone);

  return {
    mode: 'DEFAULT',
    unfinishedDue: null,
    completed: {
      from: dayOf({ year, month, day: 1 }),
      to: dayOf(calendarPartsInZone(end, timeZone)),
    },
    bounds: { start, end },
  };
}

/** The response's `dateFilter`. */
export const echoDateFilter = (filter: WorkloadDateFilter) => ({
  mode: filter.mode,
  unfinishedDue: filter.unfinishedDue,
  completed: filter.completed,
});
