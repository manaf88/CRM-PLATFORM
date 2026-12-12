import { FinanceAccess, ALL_UNITS } from './access/finance-access.service';
import {
  monthBounds,
  businessDate,
  isValidTimezone,
} from './common/finance-dates';
import {
  isMoneyString,
  moneyForCurrency,
  normalizeMoney,
} from './common/money';
import { FinanceAction } from './enums/finance-action.enum';
import { FinanceRole } from './enums/finance-role.enum';

describe('Finance foundation', () => {
  const SY = 'unit-sy';
  const AE = 'unit-ae';

  const access = (
    assignments: { role: FinanceRole; unitId: string | null }[],
    options: { isEmployee?: boolean; superAdmin?: boolean } = {},
  ) =>
    new FinanceAccess(
      'me',
      options.isEmployee ?? true,
      assignments,
      options.superAdmin ?? false,
    );

  describe('who may do what', () => {
    it('gives an employee with no finance role only the dictionaries', () => {
      const me = access([]);

      expect(me.can(FinanceAction.VIEW_DICTIONARIES)).toBe(true);
      expect(me.can(FinanceAction.VIEW_CASHBOXES)).toBe(false);
      expect(me.can(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)).toBe(false);
    });

    it('gives a client contact nothing at all', () => {
      const me = access([], { isEmployee: false });

      expect(me.can(FinanceAction.VIEW_DICTIONARIES)).toBe(false);
      expect(me.describe().actions).toEqual([]);
    });

    it('limits a cashier to the cashboxes of their unit', () => {
      const me = access([{ role: FinanceRole.CASHIER, unitId: SY }]);

      expect(me.unitsFor(FinanceAction.VIEW_CASHBOXES)).toEqual([SY]);
      expect(me.canInUnit(FinanceAction.VIEW_CASHBOXES, SY)).toBe(true);
      expect(me.canInUnit(FinanceAction.VIEW_CASHBOXES, AE)).toBe(false);
      expect(me.can(FinanceAction.MANAGE_CASHBOXES)).toBe(false);
    });

    it('gives a role held with no unit every unit', () => {
      const me = access([{ role: FinanceRole.ACCOUNTANT, unitId: null }]);

      expect(me.unitsFor(FinanceAction.MANAGE_CASHBOXES)).toBe(ALL_UNITS);
    });

    it('adds up the units of several assignments', () => {
      const me = access([
        { role: FinanceRole.CASHIER, unitId: SY },
        { role: FinanceRole.CASHIER, unitId: AE },
      ]);

      expect(me.unitsFor(FinanceAction.VIEW_CASHBOXES)).toEqual([SY, AE]);
    });

    it('grants agency-wide actions for a role held in any unit', () => {
      const me = access([{ role: FinanceRole.FINANCE_MANAGER, unitId: SY }]);

      expect(me.unitsFor(FinanceAction.MANAGE_CLASSIFICATIONS)).toBe(ALL_UNITS);
    });

    it('does not let an accountant approve an opening balance', () => {
      const me = access([{ role: FinanceRole.ACCOUNTANT, unitId: null }]);

      expect(me.can(FinanceAction.APPROVE_CASHBOX_OPENING)).toBe(false);
    });

    it('keeps payroll-sensitive data to GM, FM and ACC', () => {
      for (const role of Object.values(FinanceRole)) {
        expect(
          access([{ role, unitId: null }]).can(
            FinanceAction.VIEW_PAYROLL_SENSITIVE,
          ),
        ).toBe(role !== FinanceRole.CASHIER);
      }
    });

    it('gives a Super Admin role assignment and nothing else', () => {
      const me = access([], { superAdmin: true });

      expect(me.can(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)).toBe(true);
      expect(me.can(FinanceAction.VIEW_CASHBOXES)).toBe(false);
      expect(me.can(FinanceAction.VIEW_AUDIT)).toBe(false);
      expect(me.can(FinanceAction.APPROVE_CASHBOX_OPENING)).toBe(false);
    });

    it('describes rights and switched-off features for the frontend', () => {
      const described = access([
        { role: FinanceRole.CASHIER, unitId: SY },
      ]).describe();

      expect(described.roles).toEqual([{ role: 'CASHIER', unitId: SY }]);
      expect(described.actions).toEqual([
        { action: 'VIEW_DICTIONARIES', units: 'ALL' },
        { action: 'VIEW_CASHBOXES', units: [SY] },
      ]);
      expect(described.features.payments).toBe(false);
      expect(described.features.cashboxes).toBe(true);
    });
  });

  describe('OD-11: finance settings', () => {
    const can = (role: FinanceRole, action: FinanceAction) =>
      access([{ role, unitId: null }]).can(action);
    const who = (action: FinanceAction) =>
      Object.values(FinanceRole).filter((role) => can(role, action));

    it('classification dictionaries: FM only', () => {
      expect(who(FinanceAction.MANAGE_CLASSIFICATIONS)).toEqual([
        FinanceRole.FINANCE_MANAGER,
      ]);
    });

    it('creating periods: GM only', () => {
      expect(who(FinanceAction.MANAGE_PERIODS)).toEqual([
        FinanceRole.GENERAL_MANAGER,
      ]);
    });

    it('units and currencies: FM and GM', () => {
      for (const action of [
        FinanceAction.MANAGE_UNITS,
        FinanceAction.MANAGE_CURRENCIES,
      ]) {
        expect(who(action)).toEqual([
          FinanceRole.FINANCE_MANAGER,
          FinanceRole.GENERAL_MANAGER,
        ]);
      }
    });

    it('cashboxes: ACC proposes; FM and GM approve and change status', () => {
      expect(who(FinanceAction.MANAGE_CASHBOXES)).toEqual([
        FinanceRole.ACCOUNTANT,
      ]);
      for (const action of [
        FinanceAction.APPROVE_CASHBOX_OPENING,
        FinanceAction.CHANGE_CASHBOX_STATUS,
      ]) {
        expect(who(action)).toEqual([
          FinanceRole.FINANCE_MANAGER,
          FinanceRole.GENERAL_MANAGER,
        ]);
      }
    });

    it('cashbox status changes are limited to the units held', () => {
      const me = access([{ role: FinanceRole.FINANCE_MANAGER, unitId: SY }]);

      expect(me.canInUnit(FinanceAction.CHANGE_CASHBOX_STATUS, SY)).toBe(true);
      expect(me.canInUnit(FinanceAction.CHANGE_CASHBOX_STATUS, AE)).toBe(false);
    });

    it('switches cash flow and overview off (CQ-39)', () => {
      const { features } = access([]).describe();

      expect(features.cashFlow).toBe(false);
      expect(features.overview).toBe(false);
    });
  });

  describe('OD-14: who may grant which role', () => {
    const GM = FinanceRole.GENERAL_MANAGER;

    it('Super Admin: General Manager only', () => {
      const me = access([], { superAdmin: true });

      expect(me.grantableRoles()).toEqual([GM]);
      expect(me.can(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)).toBe(true);
    });

    it('global GM: FM, ACC and CSH only', () => {
      expect(access([{ role: GM, unitId: null }]).grantableRoles()).toEqual([
        FinanceRole.FINANCE_MANAGER,
        FinanceRole.ACCOUNTANT,
        FinanceRole.CASHIER,
      ]);
    });

    it('a unit-scoped GM, FM, ACC or CSH: nothing', () => {
      for (const assignment of [
        { role: GM, unitId: SY },
        { role: FinanceRole.FINANCE_MANAGER, unitId: null },
        { role: FinanceRole.ACCOUNTANT, unitId: null },
        { role: FinanceRole.CASHIER, unitId: null },
      ]) {
        const me = access([assignment]);

        expect(me.grantableRoles()).toEqual([]);
        expect(me.can(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)).toBe(false);
      }
    });

    it('dual authority adds up, without escalating either side', () => {
      const me = access([{ role: GM, unitId: null }], { superAdmin: true });

      expect(me.grantableRoles().sort()).toEqual(
        Object.values(FinanceRole).sort(),
      );
    });

    it('a Super Admin gains no financial data from appointing GMs', () => {
      const me = access([], { superAdmin: true });

      for (const action of Object.values(FinanceAction)) {
        if (action === FinanceAction.MANAGE_ROLE_ASSIGNMENTS) continue;
        if (action === FinanceAction.VIEW_DICTIONARIES) continue;
        expect(me.can(action)).toBe(false);
      }
    });

    it('tells the frontend the target roles and scopes', () => {
      expect(
        access([{ role: GM, unitId: null }], { superAdmin: true }).describe()
          .roleAdministration.grantableRoles,
      ).toEqual([
        { role: GM, scopes: ['GLOBAL'] },
        { role: FinanceRole.FINANCE_MANAGER, scopes: ['GLOBAL', 'UNIT'] },
        { role: FinanceRole.ACCOUNTANT, scopes: ['GLOBAL', 'UNIT'] },
        { role: FinanceRole.CASHIER, scopes: ['GLOBAL', 'UNIT'] },
      ]);
    });
  });

  describe('money as strings', () => {
    it.each([
      ['1500', 2],
      ['1500.5', 2],
      ['0.25', 2],
      ['0', 0],
      ['99999999999999.99', 2],
    ])('accepts %s at scale %i', (value, scale) => {
      expect(isMoneyString(value, scale)).toBe(true);
    });

    it.each([
      ['1500.123', 2],
      ['1.5', 0],
      ['-5', 2],
      ['01', 2],
      ['1e3', 2],
      ['1,500', 2],
      [' 1', 2],
      ['', 2],
      ['100000000000000', 2],
    ])('refuses %j at scale %i', (value, scale) => {
      expect(isMoneyString(value, scale)).toBe(false);
    });

    it('refuses a number that is not a string', () => {
      expect(isMoneyString(1500, 2)).toBe(false);
    });

    it('allows negatives only when asked', () => {
      expect(isMoneyString('-5.5', 2, { allowNegative: true })).toBe(true);
    });

    it('normalises without floating point', () => {
      expect(normalizeMoney('1500', 2)).toBe('1500.00');
      expect(normalizeMoney('0.1', 2)).toBe('0.10');
      expect(normalizeMoney('12', 0)).toBe('12');
      expect(normalizeMoney('-0', 2)).toBe('0.00');
    });

    it('trims what Postgres returns to the currency scale', () => {
      expect(moneyForCurrency('1500.500000', 2)).toBe('1500.50');
      expect(moneyForCurrency('1500.000000', 0)).toBe('1500');
    });
  });

  describe('business dates', () => {
    it('knows the length of every month, leap years included', () => {
      expect(monthBounds(2026, 2)).toEqual({
        startDate: '2026-02-01',
        endDate: '2026-02-28',
      });
      expect(monthBounds(2028, 2).endDate).toBe('2028-02-29');
      expect(monthBounds(2026, 12).endDate).toBe('2026-12-31');
    });

    it('puts an instant on the right business day', () => {
      // 22:30 UTC on the 31st is already the 1st in Amman (UTC+3).
      expect(businessDate(new Date('2026-12-31T22:30:00Z'), 'Asia/Amman')).toBe(
        '2027-01-01',
      );
      expect(
        businessDate(new Date('2026-12-31T22:30:00Z'), 'America/New_York'),
      ).toBe('2026-12-31');
    });

    it('recognises real timezones only', () => {
      expect(isValidTimezone('Asia/Damascus')).toBe(true);
      expect(isValidTimezone('Mars/Olympus')).toBe(false);
    });
  });
});
