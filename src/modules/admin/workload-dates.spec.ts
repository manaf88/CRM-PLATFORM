import { BadRequestException } from '@nestjs/common';

import { resolveWorkloadDates } from './workload-dates';

const TZ = 'Asia/Amman';

describe('resolveWorkloadDates', () => {
  const asOf = new Date('2026-12-10T06:00:00.000Z');

  it('default: everything unfinished, completed in the current month', () => {
    const filter = resolveWorkloadDates({}, asOf, TZ);

    expect(filter.mode).toBe('DEFAULT');
    expect(filter.unfinishedDue).toBeNull();
    expect(filter.completed).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    // Amman is UTC+3: the month starts at 21:00 UTC on 30 November.
    expect(filter.bounds.start?.toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(filter.bounds.end?.toISOString()).toBe('2026-12-31T20:59:59.999Z');
  });

  it('current month on its first and last day, and around midnight', () => {
    // 00:30 on 1 January in Amman is still 31 December in UTC.
    const newYear = resolveWorkloadDates(
      {},
      new Date('2026-12-31T21:30:00.000Z'),
      TZ,
    );
    expect(newYear.completed).toEqual({ from: '2027-01-01', to: '2027-01-31' });

    // 23:59 on 31 December in Amman.
    const lastMinute = resolveWorkloadDates(
      {},
      new Date('2026-12-31T20:59:00.000Z'),
      TZ,
    );
    expect(lastMinute.completed).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });

    const february = resolveWorkloadDates(
      {},
      new Date('2028-02-15T10:00:00.000Z'),
      TZ,
    );
    expect(february.completed).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
  });

  it('a selected period: whole days in the agency timezone, both inclusive', () => {
    const filter = resolveWorkloadDates(
      { from: '2026-12-07', to: '2026-12-08' },
      asOf,
      TZ,
    );

    expect(filter.mode).toBe('RANGE');
    expect(filter.unfinishedDue).toEqual({
      from: '2026-12-07',
      to: '2026-12-08',
    });
    expect(filter.completed).toEqual({ from: '2026-12-07', to: '2026-12-08' });
    expect(filter.bounds.start?.toISOString()).toBe('2026-12-06T21:00:00.000Z');
    expect(filter.bounds.end?.toISOString()).toBe('2026-12-08T20:59:59.999Z');
  });

  it('from only and to only are open-ended', () => {
    const fromOnly = resolveWorkloadDates({ from: '2026-12-07' }, asOf, TZ);
    expect(fromOnly.bounds.end).toBeNull();
    expect(fromOnly.unfinishedDue).toEqual({ from: '2026-12-07', to: null });

    const toOnly = resolveWorkloadDates({ to: '2026-12-07' }, asOf, TZ);
    expect(toOnly.bounds.start).toBeNull();
    expect(toOnly.completed).toEqual({ from: null, to: '2026-12-07' });
  });

  it('same day', () => {
    const filter = resolveWorkloadDates(
      { from: '2026-12-07', to: '2026-12-07' },
      asOf,
      TZ,
    );
    expect(filter.bounds.start?.toISOString()).toBe('2026-12-06T21:00:00.000Z');
    expect(filter.bounds.end?.toISOString()).toBe('2026-12-07T20:59:59.999Z');
  });

  it('all time', () => {
    expect(resolveWorkloadDates({ period: 'ALL' }, asOf, TZ)).toMatchObject({
      mode: 'ALL',
      unfinishedDue: null,
      completed: null,
    });
  });

  it('overdue only and no due date ignore a valid period', () => {
    for (const extra of [
      {},
      { from: '2026-11-01', to: '2026-11-30' },
      { period: 'ALL' as const },
    ]) {
      expect(
        resolveWorkloadDates({ ...extra, overdue: 'true' }, asOf, TZ),
      ).toMatchObject({
        mode: 'OVERDUE',
        unfinishedDue: null,
        completed: null,
      });
      expect(
        resolveWorkloadDates({ ...extra, noDueDate: 'true' }, asOf, TZ),
      ).toMatchObject({
        mode: 'NO_DUE_DATE',
        unfinishedDue: null,
        completed: null,
      });
    }
  });

  it('false switches are off', () => {
    expect(
      resolveWorkloadDates({ overdue: 'false', noDueDate: 'false' }, asOf, TZ)
        .mode,
    ).toBe('DEFAULT');
  });

  it.each([
    [{ from: '2026-12-08', to: '2026-12-07' }],
    [{ period: 'ALL' as const, from: '2026-12-01' }],
    [{ period: 'ALL' as const, to: '2026-12-01' }],
    [{ overdue: 'true' as const, noDueDate: 'true' as const }],
    [{ from: '2026-02-30' }],
    [{ to: '2026-13-01' }],
    // Still validated when overdue makes the period irrelevant.
    [{ overdue: 'true' as const, from: '2026-12-08', to: '2026-12-07' }],
  ])('refuses %j with 400', (input) => {
    expect(() => resolveWorkloadDates(input, asOf, TZ)).toThrow(
      BadRequestException,
    );
  });
});
