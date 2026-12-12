/**
 * Employee workload against a real Postgres: the handoff's section 8
 * fixture, its edge cases E-1…E-29, the date modes and the list rules.
 *
 * Runs only when WORKLOAD_IT_DATABASE_URL points at a Postgres server
 * (any database; a fresh one is created and dropped for the run), e.g.
 *   WORKLOAD_IT_DATABASE_URL=postgres://user:pass@localhost:5432/postgres npx jest admin-workload
 * Without it the suite is skipped, so `npm test` needs no database.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { DataSource } from 'typeorm';

import { AdminWorkloadService } from './admin-workload.service';

const url = process.env.WORKLOAD_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

// 10 December 2026, 09:00 in Amman.
const AS_OF = new Date('2026-12-10T06:00:00.000Z');
const at = (iso: string) => new Date(iso);

suite('Employee workload (Postgres)', () => {
  jest.setTimeout(120_000);

  const dbName = `workload_it_${Date.now()}`;
  let admin: DataSource;
  let db: DataSource;
  let service: AdminWorkloadService;

  const ids: Record<string, string> = {};
  const id = (name: string) => (ids[name] ??= randomUUID());

  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);

  async function user(
    name: string,
    options: { status?: string; platformRole?: string } = {},
  ) {
    await q(
      `INSERT INTO users (id, email, full_name, password_hash, platform_role, status)
       VALUES ($1, $2, $3, 'x', $4, $5)`,
      [
        id(name),
        `${name.toLowerCase()}@example.test`,
        name,
        options.platformRole ?? 'USER',
        options.status ?? 'ACTIVE',
      ],
    );
  }

  async function client(name: string, status = 'ACTIVE') {
    await q(`INSERT INTO companies (id, name, status) VALUES ($1, $2, $3)`, [
      id(name),
      name,
      status,
    ]);
  }

  async function member(
    userName: string,
    clientName: string,
    roles: string[],
    status = 'ACTIVE',
  ) {
    await q(
      `INSERT INTO company_memberships (company_id, user_id, role, roles, status)
       VALUES ($1, $2, $3, $4::company_memberships_role_enum[], $5)`,
      [id(clientName), id(userName), roles[0], roles, status],
    );
  }

  type TaskSpec = {
    client: string;
    due?: string | null;
    status?: string;
    assignedTo?: string | null;
    approver?: string | null;
    draft?: boolean;
    completedAt?: string | null;
    submittedAt?: string | null;
    priority?: string;
    title?: string;
  };

  async function task(name: string, spec: TaskSpec) {
    await q(
      `INSERT INTO tasks (id, company_id, title, status, priority, is_draft, assigned_to_id,
                          approver_id, due_date, completed_at, submitted_for_review_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id(name),
        id(spec.client),
        spec.title ?? name,
        spec.status ?? 'TODO',
        spec.priority ?? 'MEDIUM',
        spec.draft ?? false,
        spec.assignedTo ? id(spec.assignedTo) : null,
        spec.approver ? id(spec.approver) : null,
        spec.due ? at(spec.due) : null,
        spec.completedAt ? at(spec.completedAt) : null,
        spec.submittedAt ? at(spec.submittedAt) : null,
      ],
    );
  }

  async function step(
    taskName: string,
    clientName: string,
    userName: string,
    role: string,
    stepOrder: number,
    status: string,
    extra: {
      approver?: string;
      completedAt?: string;
      submittedAt?: string;
      key?: string;
    } = {},
  ) {
    await q(
      `INSERT INTO task_assignees (id, company_id, task_id, user_id, role, step_order, status,
                                   approver_id, completed_at, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        id(extra.key ?? `${taskName}:${userName}:${role}`),
        id(clientName),
        id(taskName),
        id(userName),
        role,
        stepOrder,
        status,
        extra.approver ? id(extra.approver) : null,
        extra.completedAt ? at(extra.completedAt) : null,
        extra.submittedAt ? at(extra.submittedAt) : null,
      ],
    );
  }

  const summary = (query: Record<string, unknown> = {}) =>
    service.getSummary(query, AS_OF);
  const assignments = (who: string, query: Record<string, unknown> = {}) =>
    service.getAssignments(id(who), query, AS_OF);
  const reviews = (who: string, query: Record<string, unknown> = {}) =>
    service.getReviews(id(who), query, AS_OF);

  const row = async (who: string, query: Record<string, unknown> = {}) => {
    const result = await summary({ ...query, employeeId: id(who) });
    return result.items[0];
  };

  beforeAll(async () => {
    admin = new DataSource({ type: 'postgres', url });
    await admin.initialize();
    await admin.query(`CREATE DATABASE "${dbName}"`);

    const target = new URL(url as string);
    target.pathname = `/${dbName}`;

    db = new DataSource({
      type: 'postgres',
      url: target.toString(),
      entities: [join(__dirname, '../../**/*.entity.{ts,js}')],
      synchronize: true,
    });
    await db.initialize();
    service = new AdminWorkloadService(db);

    // ----- section 8 -----
    for (const name of ['Amal', 'Basil', 'Carla', 'Dana']) await user(name);
    await client('X');
    await client('Y');
    await member('Amal', 'X', ['DESIGNER', 'ART_DIRECTOR']);
    await member('Basil', 'X', ['COPYWRITER']);
    await member('Basil', 'Y', ['COPYWRITER']);
    await member('Carla', 'Y', ['ART_DIRECTOR']);
    await member('Dana', 'X', ['CLIENT_OWNER']);

    await task('T1', {
      client: 'X',
      due: '2026-12-07T09:00:00Z',
      status: 'IN_PROGRESS',
      assignedTo: 'Amal',
      approver: 'Carla',
      priority: 'HIGH',
    });
    await step('T1', 'X', 'Basil', 'COPYWRITER', 1, 'DONE', {
      completedAt: '2026-12-05T10:00:00Z',
    });
    await step('T1', 'X', 'Amal', 'DESIGNER', 2, 'IN_PROGRESS', {
      approver: 'Carla',
    });
    await step('T1', 'X', 'Amal', 'ART_DIRECTOR', 3, 'PENDING');
    await step('T1', 'X', 'Basil', 'CONTENT_CREATOR', 3, 'PENDING');

    await task('T2', {
      client: 'Y',
      due: '2026-12-08T09:00:00Z',
      status: 'IN_REVIEW',
      assignedTo: 'Amal',
      approver: 'Carla',
    });
    await step('T2', 'Y', 'Amal', 'DESIGNER', 1, 'IN_REVIEW', {
      approver: 'Carla',
      submittedAt: '2026-12-08T08:00:00Z',
    });
    await step('T2', 'Y', 'Basil', 'COPYWRITER', 1, 'IN_REVIEW', {
      approver: 'Carla',
      submittedAt: '2026-12-08T11:00:00Z',
    });

    await task('T3', {
      client: 'X',
      due: '2026-12-20T09:00:00Z',
      assignedTo: 'Amal',
    });
    await task('T4', {
      client: 'Y',
      due: '2026-12-01T09:00:00Z',
      status: 'DONE',
      assignedTo: 'Amal',
      completedAt: '2026-12-02T09:00:00Z',
    });
    await task('T5', {
      client: 'X',
      due: '2026-12-01T09:00:00Z',
      assignedTo: 'Amal',
      draft: true,
    });
    await task('T6', {
      client: 'X',
      due: '2026-12-01T09:00:00Z',
      status: 'CANCELED',
      assignedTo: 'Amal',
    });
    await step('T6', 'X', 'Basil', 'DESIGNER', 1, 'DONE', {
      completedAt: '2026-12-03T09:00:00Z',
    });
    await step('T6', 'X', 'Amal', 'DESIGNER', 2, 'IN_PROGRESS');
    await task('T7', {
      client: 'Y',
      due: '2026-11-18T09:00:00Z',
      status: 'DONE',
      assignedTo: 'Amal',
      completedAt: '2026-11-20T09:00:00Z',
    });
    await task('T8', { client: 'X', due: null, assignedTo: 'Basil' });
  });

  afterAll(async () => {
    await db?.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.destroy();
    }
  });

  // ------------------------------------------------------- section 8

  describe('section 8 fixture', () => {
    it('WL-1 default view: every row and the totals', async () => {
      const result = await summary();

      expect(result.asOf).toBe(AS_OF.toISOString());
      expect(result.dateFilter).toEqual({
        mode: 'DEFAULT',
        unfinishedDue: null,
        completed: { from: '2026-12-01', to: '2026-12-31' },
      });

      const byName = Object.fromEntries(
        result.items.map((item) => [item.employee.fullName, item]),
      );

      // Dana is a client account.
      expect(Object.keys(byName).sort()).toEqual(['Amal', 'Basil', 'Carla']);

      const pairs = (
        item: (typeof result.items)[number] | typeof result.totals,
      ) =>
        Object.fromEntries(
          (
            [
              'open',
              'todo',
              'inProgress',
              'awaitingReview',
              'blocked',
              'upcoming',
              'completed',
              'overdue',
              'pastDueTasks',
              'total',
            ] as const
          ).map((k) => [k, `${item[k].assignments}/${item[k].tasks}`]),
        );

      expect(pairs(byName.Amal)).toEqual({
        open: '3/3',
        todo: '1/1',
        inProgress: '1/1',
        awaitingReview: '1/1',
        blocked: '0/0',
        upcoming: '1/1',
        completed: '1/1',
        overdue: '1/1',
        pastDueTasks: '3/2',
        total: '5/4',
      });
      expect(pairs(byName.Basil)).toEqual({
        open: '2/2',
        todo: '1/1',
        inProgress: '0/0',
        awaitingReview: '1/1',
        blocked: '0/0',
        upcoming: '1/1',
        completed: '2/2',
        overdue: '0/0',
        pastDueTasks: '2/2',
        total: '5/4',
      });
      expect(pairs(byName.Carla)).toEqual({
        open: '0/0',
        todo: '0/0',
        inProgress: '0/0',
        awaitingReview: '0/0',
        blocked: '0/0',
        upcoming: '0/0',
        completed: '0/0',
        overdue: '0/0',
        pastDueTasks: '0/0',
        total: '0/0',
      });
      expect(pairs(result.totals)).toEqual({
        open: '5/4',
        todo: '2/2',
        inProgress: '1/1',
        awaitingReview: '2/1',
        blocked: '0/0',
        upcoming: '2/1',
        completed: '3/3',
        overdue: '1/1',
        pastDueTasks: '5/2',
        total: '10/6',
      });
      expect(byName.Amal.pendingReviews).toBe(0);
      expect(byName.Basil.pendingReviews).toBe(0);
      expect(byName.Carla.pendingReviews).toBe(1);
      expect(result.totals.pendingReviews).toBe(1);
      expect(result.totals.employees).toBe(3);
      expect(result.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 3,
        totalPages: 1,
      });
      expect(byName.Amal.employee.status).toBe('ACTIVE');
      expect(byName.Amal.roles).toEqual(['ART_DIRECTOR', 'DESIGNER']);
      expect(byName.Amal.clientCount).toBe(2);
    });

    it('period=ALL adds only T7', async () => {
      const result = await summary({ period: 'ALL' });
      const amal = result.items.find((i) => i.employee.fullName === 'Amal')!;

      expect(amal.completed).toEqual({ assignments: 2, tasks: 2 });
      expect(amal.total).toEqual({ assignments: 6, tasks: 5 });
      expect(result.totals.completed).toEqual({ assignments: 4, tasks: 4 });
      expect(result.totals.total).toEqual({ assignments: 11, tasks: 7 });
      expect(result.dateFilter.mode).toBe('ALL');
    });

    it.each([
      ['Amal', {}, [3, 1, 1, 5]],
      ['Amal', { period: 'ALL' }, [3, 1, 2, 6]],
      ['Amal', { from: '2026-11-01', to: '2026-11-30' }, [0, 0, 1, 1]],
      ['Amal', { from: '2026-12-07', to: '2026-12-08' }, [2, 1, 0, 3]],
      ['Amal', { role: 'DESIGNER' }, [2, 0, 0, 2]],
      ['Amal', { overdue: 'true' }, [1, 0, 0, 1]],
      ['Amal', { state: ['COMPLETED'] }, [0, 0, 1, 1]],
      ['Basil', {}, [2, 1, 2, 5]],
      ['Basil', { from: '2026-12-07', to: '2026-12-08' }, [1, 1, 0, 2]],
      [
        'Amal',
        { overdue: 'true', from: '2026-11-01', to: '2026-11-30' },
        [1, 0, 0, 1],
      ],
      ['Basil', { noDueDate: 'true' }, [1, 0, 0, 1]],
      [
        'Basil',
        { noDueDate: 'true', from: '2026-12-07', to: '2026-12-08' },
        [1, 0, 0, 1],
      ],
      ['Amal', { noDueDate: 'true' }, [0, 0, 0, 0]],
    ])('%s %j → open/upcoming/completed/total %j', async (who, query, want) => {
      const item = await row(who, query);

      expect([
        item.open.assignments,
        item.upcoming.assignments,
        item.completed.assignments,
        item.total.assignments,
      ]).toEqual(want);

      // Criterion 16: WL-2 lists exactly what WL-1 counts.
      const list = await assignments(who, { ...query, limit: 100 });
      expect(list.pagination.total).toBe(item.total.assignments);
      expect(list.items).toHaveLength(item.total.assignments);
    });

    it("Carla's pending review stays 1 under every filter", async () => {
      for (const query of [
        {},
        { period: 'ALL' },
        { from: '2025-01-01', to: '2025-01-31' },
        { role: 'DESIGNER' },
        { state: ['COMPLETED'] },
        { overdue: 'true' },
        { noDueDate: 'true' },
      ]) {
        expect((await row('Carla', query)).pendingReviews).toBe(1);
      }
    });

    it('WL-2: the rows of Amal, with their fields', async () => {
      const result = await assignments('Amal');
      const byKey = Object.fromEntries(
        result.items.map((i) => [`${i.title}:${i.stepOrder}`, i]),
      );

      expect(Object.keys(byKey).sort()).toEqual([
        'T1:2',
        'T1:3',
        'T2:1',
        'T3:null',
        'T4:null',
      ]);

      expect(byKey['T1:2']).toMatchObject({
        assignmentId: id('T1:Amal:DESIGNER'),
        state: 'IN_PROGRESS',
        stepStatus: 'IN_PROGRESS',
        taskStatus: 'IN_PROGRESS',
        stepCount: 3,
        role: 'DESIGNER',
        priority: 'HIGH',
        assignmentOverdue: true,
        taskOverdue: true,
        overdueSeconds: 3 * 86400 - 3 * 3600, // 7 Dec 09:00Z → 10 Dec 06:00Z
        approver: { id: id('Carla'), fullName: 'Carla' },
        client: { id: id('X'), name: 'X', status: 'ACTIVE' },
      });
      // E-7: a later step not reached is upcoming, even past due.
      expect(byKey['T1:3']).toMatchObject({
        state: 'UPCOMING',
        assignmentOverdue: false,
        taskOverdue: true,
      });
      // Criterion 7: awaiting review is not overdue for the submitter.
      expect(byKey['T2:1']).toMatchObject({
        state: 'AWAITING_REVIEW',
        assignmentOverdue: false,
        taskOverdue: true,
      });
      expect(byKey['T3:null']).toMatchObject({
        assignmentId: null,
        stepCount: null,
        role: null,
        stepStatus: null,
        state: 'TODO',
        overdueSeconds: null,
      });
      expect(byKey['T4:null'].state).toBe('COMPLETED');
    });

    it('WL-2 never returns reviews (criterion 9)', async () => {
      const result = await assignments('Carla', { period: 'ALL' });
      expect(result.items).toEqual([]);
    });

    it('WL-3: one review for two submitters (E-4, criterion 8)', async () => {
      const result = await reviews('Carla');

      expect(result.pagination.total).toBe(1);
      expect(result.items[0]).toMatchObject({
        taskId: id('T2'),
        stepOrder: 1,
        stepCount: 1,
        taskOverdue: true,
        waitingSince: '2026-12-08T11:00:00.000Z',
        submitters: [
          { id: id('Amal'), fullName: 'Amal', role: 'DESIGNER' },
          { id: id('Basil'), fullName: 'Basil', role: 'COPYWRITER' },
        ],
      });
      expect(result.items[0].overdueSeconds).toBe(
        (AS_OF.getTime() - Date.parse('2026-12-08T09:00:00Z')) / 1000,
      );
      expect((await reviews('Amal')).items).toEqual([]);
    });

    it('client filter', async () => {
      const result = await summary({ clientId: id('Y') });
      const amal = result.items.find((i) => i.employee.fullName === 'Amal')!;

      expect(amal.open.assignments).toBe(1); // T2
      expect(amal.completed.assignments).toBe(1); // T4
      expect(result.totals.pendingReviews).toBe(1);

      expect((await summary({ clientId: id('X') })).totals.pendingReviews).toBe(
        0,
      );
      expect(
        (await reviews('Carla', { clientId: id('X') })).pagination.total,
      ).toBe(0);

      // Unknown client: 200, all zero.
      const none = await summary({ clientId: randomUUID() });
      expect(none.items).toEqual([]);
      expect(none.totals.total).toEqual({ assignments: 0, tasks: 0 });
    });

    it('client accounts: no row, 404 on WL-2/WL-3, empty WL-1 by id', async () => {
      await expect(assignments('Dana')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(reviews('Dana')).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getAssignments(randomUUID(), {}, AS_OF),
      ).rejects.toBeInstanceOf(NotFoundException);

      const byId = await summary({ employeeId: id('Dana') });
      expect(byId.items).toEqual([]);
      expect(byId.totals.employees).toBe(0);
    });
  });

  // ------------------------------------------------------ date filter

  describe('date filter validation', () => {
    it.each([
      [{ from: '2026-12-10', to: '2026-12-01' }],
      [{ period: 'ALL', from: '2026-12-01' }],
      [{ period: 'ALL', to: '2026-12-01' }],
      [{ overdue: 'true', noDueDate: 'true' }],
      [{ from: '2026-02-30' }],
    ])('%j is 400', async (query) => {
      await expect(summary(query)).rejects.toBeInstanceOf(BadRequestException);
      await expect(assignments('Amal', query)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('from only / to only / same day', async () => {
      // from only: on or after 8 Dec → T2 (8 Dec), T3 (20 Dec)
      expect((await row('Amal', { from: '2026-12-08' })).open.assignments).toBe(
        2,
      );
      // to only: on or before 7 Dec → T1 step 2 + step 3; T4 completed 2 Dec, T7 20 Nov
      const toOnly = await row('Amal', { to: '2026-12-07' });
      expect(toOnly.open.assignments).toBe(1);
      expect(toOnly.upcoming.assignments).toBe(1);
      expect(toOnly.completed.assignments).toBe(2);
      // same day
      expect(
        (await row('Amal', { from: '2026-12-02', to: '2026-12-02' })).completed
          .assignments,
      ).toBe(1);
    });

    it('state=COMPLETED with overdue or noDueDate is empty', async () => {
      for (const extra of [{ overdue: 'true' }, { noDueDate: 'true' }]) {
        const item = await row('Basil', { ...extra, state: ['COMPLETED'] });
        expect(item.total.assignments).toBe(0);
      }
    });
  });

  // -------------------------------------------------------- edge cases

  describe('edge cases (client Z)', () => {
    const Z = { clientId: '' };

    beforeAll(async () => {
      await client('Z', 'ARCHIVED');
      Z.clientId = id('Z');
      await user('Eve');
      await user('Finn');
      await user('Gus', { status: 'INACTIVE' }); // unfinished work
      await user('Hana', { status: 'SUSPENDED' }); // pending review only
      await user('Ivo', { status: 'INACTIVE' }); // completed only
      await user('Root', { platformRole: 'SUPER_ADMIN' });
      await user('Olga'); // client account named on a task
      await member('Eve', 'Z', ['DESIGNER']);
      await member('Finn', 'Z', ['COPYWRITER'], 'SUSPENDED');
      await member('Olga', 'Z', ['CLIENT_REVIEWER']);

      // E-3: Eve submitted, Finn still working (no review yet).
      await task('E3', {
        client: 'Z',
        due: '2026-12-09T00:00:00Z',
        status: 'IN_PROGRESS',
      });
      await step('E3', 'Z', 'Eve', 'DESIGNER', 1, 'SUBMITTED', {
        approver: 'Hana',
        submittedAt: '2026-12-09T10:00:00Z',
      });
      await step('E3', 'Z', 'Finn', 'COPYWRITER', 1, 'IN_PROGRESS', {
        approver: 'Hana',
      });

      // E-5: step without approver, everybody submitted → rows DONE.
      await task('E5', { client: 'Z', status: 'IN_PROGRESS' });
      await step('E5', 'Z', 'Eve', 'DESIGNER', 1, 'DONE', {
        completedAt: '2026-12-09T09:00:00Z',
      });
      await step('E5', 'Z', 'Eve', 'COPYWRITER', 2, 'TODO');

      // E-6: changes requested from Finn; Eve stays submitted; no review.
      await task('E6', {
        client: 'Z',
        due: '2026-12-01T00:00:00Z',
        status: 'IN_PROGRESS',
      });
      await step('E6', 'Z', 'Eve', 'DESIGNER', 1, 'SUBMITTED', {
        approver: 'Hana',
      });
      await step('E6', 'Z', 'Finn', 'COPYWRITER', 1, 'IN_PROGRESS', {
        approver: 'Hana',
      });

      // E-9: no steps, in review, no approver.
      await task('E9', { client: 'Z', status: 'IN_REVIEW', assignedTo: 'Eve' });
      // no steps, in review with an approver (Hana, suspended).
      await task('E9b', {
        client: 'Z',
        status: 'IN_REVIEW',
        assignedTo: 'Finn',
        approver: 'Hana',
        submittedAt: '2026-12-09T12:00:00Z',
      });

      // E-12: task DONE while a row is not DONE.
      await task('E12', {
        client: 'Z',
        status: 'DONE',
        completedAt: '2026-12-09T00:00:00Z',
      });
      await step('E12', 'Z', 'Finn', 'DESIGNER', 1, 'IN_PROGRESS');

      // E-13: task BLOCKED, row not reached; and a reached row is BLOCKED.
      await task('E13', {
        client: 'Z',
        status: 'BLOCKED',
        due: '2026-12-01T00:00:00Z',
      });
      await step('E13', 'Z', 'Eve', 'DESIGNER', 1, 'TODO');
      await step('E13', 'Z', 'Finn', 'COPYWRITER', 2, 'PENDING');

      // E-14: due exactly at asOf → not overdue.
      await task('E14', {
        client: 'Z',
        due: AS_OF.toISOString(),
        assignedTo: 'Finn',
      });

      // E-15: deactivated employee with unfinished work.
      await task('E15', {
        client: 'Z',
        due: '2027-03-01T00:00:00Z',
        assignedTo: 'Gus',
      });

      // E-21 / E-29: deactivated employee with completed work only (last month).
      await task('E21', {
        client: 'Z',
        status: 'DONE',
        assignedTo: 'Ivo',
        completedAt: '2026-11-15T00:00:00Z',
      });

      // E-18: client account named on an old task, alongside Eve.
      await task('E18', { client: 'Z', status: 'IN_REVIEW' });
      await step('E18', 'Z', 'Olga', 'CONTENT_CREATOR', 1, 'IN_REVIEW', {
        approver: 'Root',
      });
      await step('E18', 'Z', 'Eve', 'DESIGNER', 1, 'IN_REVIEW', {
        approver: 'Root',
      });

      // E-19: admin holding a task.
      await task('E19', {
        client: 'Z',
        assignedTo: 'Root',
        due: '2026-12-31T00:00:00Z',
      });

      // E-25: no steps, DONE then cancelled (completed_at cleared).
      await task('E25', { client: 'Z', status: 'CANCELED', assignedTo: 'Eve' });

      // Boundary: completed at 23:59:59.999 Amman on 30 Nov / 00:00 on 1 Dec.
      await task('B1', {
        client: 'Z',
        status: 'DONE',
        assignedTo: 'Finn',
        completedAt: '2026-11-30T20:59:59.999Z',
      });
      await task('B2', {
        client: 'Z',
        status: 'DONE',
        assignedTo: 'Finn',
        completedAt: '2026-11-30T21:00:00.000Z',
      });
      // A completed assignment with no completedAt: only under All time.
      await task('B3', { client: 'Z', status: 'DONE', assignedTo: 'Finn' });
    });

    const states = async (who: string, query: Record<string, unknown> = {}) =>
      Object.fromEntries(
        (
          await assignments(who, { ...Z, period: 'ALL', limit: 100, ...query })
        ).items.map((i) => [`${i.title}:${i.stepOrder}`, i.state]),
      );

    it('E-3, E-5, E-6, E-12, E-13, E-14, E-25: states', async () => {
      expect(await states('Eve')).toEqual({
        'E3:1': 'AWAITING_REVIEW',
        'E5:1': 'COMPLETED',
        'E5:2': 'TODO',
        'E6:1': 'AWAITING_REVIEW',
        'E9:null': 'AWAITING_REVIEW',
        'E13:1': 'BLOCKED',
        'E18:1': 'AWAITING_REVIEW',
      });
      expect(await states('Finn')).toEqual({
        'E3:1': 'IN_PROGRESS',
        'E6:1': 'IN_PROGRESS',
        'E9b:null': 'AWAITING_REVIEW',
        'E13:2': 'UPCOMING',
        'E14:null': 'TODO',
        'B1:null': 'COMPLETED',
        'B2:null': 'COMPLETED',
        'B3:null': 'COMPLETED',
      });
    });

    it('overdue flags: E-3, E-6, E-13, E-14', async () => {
      const finn = await assignments('Finn', {
        ...Z,
        period: 'ALL',
        limit: 100,
      });
      const f = Object.fromEntries(finn.items.map((i) => [i.title, i]));
      expect(f.E3.assignmentOverdue).toBe(true);
      expect(f.E6.assignmentOverdue).toBe(true);
      expect(f.E14.assignmentOverdue).toBe(false); // due == asOf
      expect(f.E14.taskOverdue).toBe(false);
      expect(f.E13).toMatchObject({
        assignmentOverdue: false,
        taskOverdue: true,
      });

      const eve = await assignments('Eve', { ...Z, period: 'ALL', limit: 100 });
      const e = Object.fromEntries(eve.items.map((i) => [`${i.title}`, i]));
      expect(e.E3).toMatchObject({
        assignmentOverdue: false,
        taskOverdue: true,
      });
      expect(e.E13).toMatchObject({
        state: 'BLOCKED',
        assignmentOverdue: true,
      });
    });

    it('pending reviews: E-3/E-6 none, E-9 none, E-9b one, E-18 one; WL-1 = WL-3', async () => {
      const hana = await reviews('Hana', Z);
      expect(hana.items.map((i) => i.taskId)).toEqual([id('E9b')]);
      expect(hana.items[0]).toMatchObject({
        stepOrder: null,
        stepCount: null,
        waitingSince: '2026-12-09T12:00:00.000Z',
        submitters: [{ id: id('Finn'), fullName: 'Finn', role: null }],
      });

      // E-18: the client account is not a submitter.
      const root = await reviews('Root', Z);
      expect(root.items).toHaveLength(1);
      expect(root.items[0].submitters).toEqual([
        { id: id('Eve'), fullName: 'Eve', role: 'DESIGNER' },
      ]);

      // Criterion 17.
      for (const who of ['Hana', 'Root', 'Carla']) {
        const item = await row(who, Z);
        expect(item.pendingReviews).toBe(
          (await reviews(who, Z)).pagination.total,
        );
      }
    });

    it('who is listed: E-15, E-16, E-19, E-21, client accounts', async () => {
      const result = await summary({
        ...Z,
        from: '2020-01-01',
        to: '2020-01-31',
      });
      const names = result.items.map((i) => i.employee.fullName).sort();

      // Gus: inactive with unfinished work (outside the period: still listed).
      // Hana: suspended with a pending review. Finn: removed from Z, work stays.
      // Ivo: inactive, completed only → not listed. Olga: client account.
      expect(names).toEqual(['Eve', 'Finn', 'Gus', 'Hana', 'Root']);
      const gus = result.items.find((i) => i.employee.fullName === 'Gus')!;
      expect(gus.employee.status).toBe('INACTIVE');
      expect(gus.total.assignments).toBe(0); // filtered, but listed

      const root = result.items.find((i) => i.employee.fullName === 'Root')!;
      expect(root.employee.platformRole).toBe('SUPER_ADMIN');

      // Client status carried (E-17).
      const eve = await assignments('Eve', Z);
      expect(eve.items[0].client.status).toBe('ARCHIVED');
    });

    it('E-21 / E-29: deactivated with completed work only, reachable by id', async () => {
      const all = await summary({ period: 'ALL' });
      expect(all.items.map((i) => i.employee.fullName)).not.toContain('Ivo');

      const ivo = await row('Ivo', { period: 'ALL' });
      expect(ivo.completed.assignments).toBe(1);
      expect(
        (await assignments('Ivo', { period: 'ALL' })).pagination.total,
      ).toBe(1);
      expect(
        (await assignments('Ivo', { from: '2026-11-01', to: '2026-11-30' }))
          .pagination.total,
      ).toBe(1);
      expect((await assignments('Ivo')).pagination.total).toBe(0);
      expect((await reviews('Ivo')).pagination.total).toBe(0);
    });

    it('month boundary in Amman, and completed without a date', async () => {
      const nov = await assignments('Finn', {
        ...Z,
        from: '2026-11-01',
        to: '2026-11-30',
        state: ['COMPLETED'],
      });
      expect(nov.items.map((i) => i.title)).toEqual(['B1']);
      const dec = await assignments('Finn', { ...Z, state: ['COMPLETED'] });
      expect(dec.items.map((i) => i.title)).toEqual(['B2']);
      const all = await assignments('Finn', {
        ...Z,
        period: 'ALL',
        state: ['COMPLETED'],
        sort: 'title',
      });
      expect(all.items.map((i) => i.title)).toEqual(['B1', 'B2', 'B3']);
    });

    it('E-22, E-27, E-28: undated work', async () => {
      // Default: undated unfinished shown; selected period: left out.
      const eveDefault = await states('Eve', { period: undefined });
      expect(eveDefault['E9:null']).toBe('AWAITING_REVIEW');
      const evePeriod = await states('Eve', {
        period: undefined,
        from: '2026-12-01',
        to: '2026-12-31',
      });
      expect(evePeriod['E9:null']).toBeUndefined();
      // noDueDate=true: undated unfinished only, completed E5:1 left out.
      const undated = await states('Eve', {
        period: undefined,
        noDueDate: 'true',
      });
      expect(undated).toEqual({
        'E5:2': 'TODO',
        'E9:null': 'AWAITING_REVIEW',
        'E18:1': 'AWAITING_REVIEW',
      });
    });
  });

  // ------------------------------------------------- sorting and pages

  describe('sorting and paging', () => {
    it('pages through WL-2 without repeats or gaps, for each sort both ways', async () => {
      for (const sort of [
        'dueDate',
        'priority',
        'client',
        'state',
        'title',
        'completedAt',
      ]) {
        for (const order of ['asc', 'desc']) {
          const all = await assignments('Eve', {
            period: 'ALL',
            sort,
            order,
            limit: 100,
          });
          const seen: string[] = [];
          for (let page = 1; page <= all.pagination.total; page++) {
            const one = await assignments('Eve', {
              period: 'ALL',
              sort,
              order,
              limit: 1,
              page,
            });
            seen.push(`${one.items[0].taskId}:${one.items[0].assignmentId}`);
          }
          expect(seen).toEqual(
            all.items.map((i) => `${i.taskId}:${i.assignmentId}`),
          );
          expect(new Set(seen).size).toBe(seen.length);
        }
      }
    });

    it('null dates sort last both ways', async () => {
      for (const order of ['asc', 'desc']) {
        const items = (
          await assignments('Eve', {
            period: 'ALL',
            sort: 'dueDate',
            order,
            limit: 100,
          })
        ).items;
        const firstNull = items.findIndex((i) => i.dueDate === null);
        expect(items.slice(firstNull).every((i) => i.dueDate === null)).toBe(
          true,
        );
      }
    });

    it('WL-1 sorts by counts and pages past the end', async () => {
      const byOpen = await summary({ sort: 'open', order: 'desc', limit: 100 });
      const opens = byOpen.items.map((i) => i.open.assignments);
      expect(opens).toEqual([...opens].sort((a, b) => b - a));

      const byName = await summary({ limit: 100 });
      const names = byName.items.map((i) => i.employee.fullName);
      expect(names).toEqual([...names].sort());

      const past = await summary({ page: 99 });
      expect(past.items).toEqual([]);
      expect(past.pagination.total).toBe(byName.pagination.total);
    });

    it('totals unique tasks are distinct across employees (criterion 5)', async () => {
      const result = await summary();
      const sumOfRows = result.items.reduce((s, i) => s + i.total.tasks, 0);
      expect(result.totals.total.tasks).toBeLessThan(sumOfRows);
    });
  });

  // ----------------------------------------------------- performance

  it('the number of queries does not grow with employees or tasks', async () => {
    const spy = jest.spyOn(db, 'query');
    await summary({ limit: 100 });
    const wl1 = spy.mock.calls.length;
    spy.mockClear();
    await assignments('Eve', { period: 'ALL', limit: 100 });
    const wl2 = spy.mock.calls.length;
    spy.mockClear();
    await reviews('Carla');
    const wl3 = spy.mock.calls.length;
    spy.mockRestore();

    expect([wl1, wl2, wl3]).toEqual([2, 3, 3]);
  });
});
