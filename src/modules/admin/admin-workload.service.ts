import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { DEFAULT_TIMEZONE } from '../../common/utils/dashboard-time.util';
import { CLIENT_ROLES } from '../memberships/enums/role-groups';
import {
  WorkloadAssignmentsQueryDto,
  WorkloadReviewsQueryDto,
  WorkloadState,
  WorkloadSummaryQueryDto,
} from './dto/workload-query.dto';
import {
  echoDateFilter,
  resolveWorkloadDates,
  WorkloadDateFilter,
} from './workload-dates';

/** Positional parameters for one raw query. */
class Params {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(value);

    return `$${this.values.length}`;
  }
}

type Scope = {
  /** The client filter. Every client scope of the feature goes through here. */
  clientId?: string;
  /** Narrows the assignments to one person (WL-2). */
  userId?: string;
  /** Narrows the reviews to one approver (WL-3). */
  approverId?: string;
};

/** Counted groups: each reports assignments and unique tasks (handoff 3.6). */
const GROUPS = {
  open: `state IN ('TODO','IN_PROGRESS','AWAITING_REVIEW','BLOCKED')`,
  todo: `state = 'TODO'`,
  inProgress: `state = 'IN_PROGRESS'`,
  awaitingReview: `state = 'AWAITING_REVIEW'`,
  blocked: `state = 'BLOCKED'`,
  upcoming: `state = 'UPCOMING'`,
  completed: `state = 'COMPLETED'`,
  overdue: `assignment_overdue`,
  pastDueTasks: `state <> 'COMPLETED' AND task_overdue`,
  total: `TRUE`,
} as const;

type GroupName = keyof typeof GROUPS;
type Pair = { assignments: number; tasks: number };

const GROUP_NAMES = Object.keys(GROUPS) as GroupName[];

const groupColumns = (alias = '') =>
  GROUP_NAMES.map(
    (name) =>
      `COUNT(*) FILTER (WHERE ${GROUPS[name]}) AS "${name}_a",
       COUNT(DISTINCT ${alias}task_id) FILTER (WHERE ${GROUPS[name]}) AS "${name}_t"`,
  ).join(',\n');

const num = (value: unknown) => Number(value ?? 0);

const pairsOf = (row: Record<string, unknown> | undefined) =>
  Object.fromEntries(
    GROUP_NAMES.map((name) => [
      name,
      { assignments: num(row?.[`${name}_a`]), tasks: num(row?.[`${name}_t`]) },
    ]),
  ) as Record<GroupName, Pair>;

const PRIORITY_RANK = `CASE priority WHEN 'LOW' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'HIGH' THEN 3 WHEN 'URGENT' THEN 4 END`;
const STATE_RANK = `CASE state WHEN 'TODO' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'AWAITING_REVIEW' THEN 3 WHEN 'BLOCKED' THEN 4 WHEN 'UPCOMING' THEN 5 WHEN 'COMPLETED' THEN 6 END`;

const iso = (value: unknown) =>
  value === null || value === undefined
    ? null
    : new Date(value as string | Date).toISOString();

/**
 * Employee workload (WL-1, WL-2, WL-3): read-only, admin-only, every client.
 *
 * Everything is counted in SQL — one fixed set of queries whatever the number
 * of employees or tasks. The rules are the handoff's sections 3 and 5; the SQL
 * fragments below say which line each part implements.
 */
@Injectable()
export class AdminWorkloadService {
  constructor(private readonly dataSource: DataSource) {}

  private get timeZone(): string {
    return DEFAULT_TIMEZONE;
  }

  // ------------------------------------------------------------------ WL-1

  async getSummary(query: WorkloadSummaryQueryDto, now = new Date()) {
    const dates = resolveWorkloadDates(query, now, this.timeZone);
    const scope: Scope = { clientId: query.clientId };
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const order = query.order === 'desc' ? 'DESC' : 'ASC';

    const params = new Params();
    const ctes = this.summaryCtes(params, scope, now, dates, query);

    const sortColumn =
      !query.sort || query.sort === 'name'
        ? null
        : query.sort === 'pendingReviews'
          ? 'COALESCE(rvc.pending, 0)'
          : `COALESCE(agg."${query.sort}_a", 0)`;
    const orderBy = sortColumn
      ? `${sortColumn} ${order}, lst.full_name ASC, lst.id ASC`
      : `lst.full_name ${order}, lst.id ${order}`;

    const itemsSql = `
      WITH ${ctes}
      SELECT lst.id, lst.full_name, lst.email, lst.status, lst.platform_role,
             agg.*, COALESCE(rvc.pending, 0) AS pending,
             (SELECT COALESCE(array_agg(DISTINCT r.role ORDER BY r.role), '{}')
                FROM company_memberships m
                CROSS JOIN LATERAL unnest(
                  CASE WHEN cardinality(m.roles) > 0 THEN m.roles::text[]
                       ELSE ARRAY[m.role::text] END) AS r(role)
               WHERE m.user_id = lst.id AND m.status = 'ACTIVE') AS roles
        FROM lst
        LEFT JOIN agg ON agg.user_id = lst.id
        LEFT JOIN rvc ON rvc.user_id = lst.id
       ORDER BY ${orderBy}
       LIMIT ${params.add(limit)} OFFSET ${params.add((page - 1) * limit)}`;

    const totalsParams = new Params();
    const totalsSql = `
      WITH ${this.summaryCtes(totalsParams, scope, now, dates, query)}
      SELECT (SELECT COUNT(*) FROM lst) AS employees,
             (SELECT COUNT(*) FROM rv WHERE rv.approver_id IN (SELECT id FROM lst)) AS pending,
             ${groupColumns('f.')}
        FROM f
       WHERE f.user_id IN (SELECT id FROM lst)`;

    const [rows, totalsRows] = await Promise.all([
      this.dataSource.query<Record<string, unknown>[]>(itemsSql, params.values),
      this.dataSource.query<Record<string, unknown>[]>(
        totalsSql,
        totalsParams.values,
      ),
    ]);

    const totalsRow = totalsRows[0];
    const employees = num(totalsRow?.employees);

    return {
      asOf: now.toISOString(),
      timeZone: this.timeZone,
      dateFilter: echoDateFilter(dates),
      totals: {
        employees,
        ...pairsOf(totalsRow),
        pendingReviews: num(totalsRow?.pending),
      },
      items: rows.map((row) => ({
        employee: {
          id: row.id as string,
          fullName: row.full_name as string,
          email: row.email as string,
          status: row.status as string,
          platformRole: row.platform_role as string,
        },
        roles: (row.roles as string[]) ?? [],
        clientCount: num(row.client_count),
        ...pairsOf(row),
        pendingReviews: num(row.pending),
      })),
      pagination: this.pagination(page, limit, employees),
    };
  }

  // ------------------------------------------------------------------ WL-2

  async getAssignments(
    employeeId: string,
    query: WorkloadAssignmentsQueryDto,
    now = new Date(),
  ) {
    const dates = resolveWorkloadDates(query, now, this.timeZone);
    await this.requireEmployee(employeeId);

    const scope: Scope = { clientId: query.clientId, userId: employeeId };
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const order = query.order === 'desc' ? 'DESC' : 'ASC';

    const sortExpr = {
      dueDate: 'f.due_date',
      priority: PRIORITY_RANK.replace('priority', 'f.priority'),
      client: 'c.name',
      state: STATE_RANK.replace('state', 'f.state'),
      title: 'f.title',
      completedAt: 'f.completed_at',
    }[query.sort ?? 'dueDate'];

    const params = new Params();
    const ctes = this.assignmentCtes(params, scope, now, dates, query);

    const itemsSql = `
      WITH ${ctes}
      SELECT f.*, c.name AS client_name, c.status::text AS client_status,
             ap.full_name AS approver_name,
             CASE WHEN f.assignment_id IS NULL THEN NULL ELSE
               (SELECT COUNT(DISTINCT x.step_order) FROM task_assignees x
                 WHERE x.task_id = f.task_id) END AS step_count
        FROM f
        JOIN companies c ON c.id = f.company_id
        LEFT JOIN users ap ON ap.id = f.approver_id
       ORDER BY ${sortExpr} ${order} NULLS LAST,
                f.task_id ASC, f.step_order ASC NULLS LAST,
                f.assignment_id ASC NULLS LAST
       LIMIT ${params.add(limit)} OFFSET ${params.add((page - 1) * limit)}`;

    const countParams = new Params();
    const countSql = `
      WITH ${this.assignmentCtes(countParams, scope, now, dates, query)}
      SELECT COUNT(*) AS total FROM f`;

    const [rows, countRows] = await Promise.all([
      this.dataSource.query<Record<string, unknown>[]>(itemsSql, params.values),
      this.dataSource.query<{ total: string }[]>(countSql, countParams.values),
    ]);

    return {
      asOf: now.toISOString(),
      timeZone: this.timeZone,
      dateFilter: echoDateFilter(dates),
      items: rows.map((row) => {
        const taskOverdue = row.task_overdue === true;
        const dueDate = iso(row.due_date);

        return {
          assignmentId: (row.assignment_id as string | null) ?? null,
          taskId: row.task_id as string,
          title: row.title as string,
          client: {
            id: row.company_id as string,
            name: row.client_name as string,
            status: row.client_status as string,
          },
          stepOrder: row.step_order === null ? null : num(row.step_order),
          stepCount: row.step_count === null ? null : num(row.step_count),
          role: (row.role as string | null) ?? null,
          state: row.state as WorkloadState,
          stepStatus: (row.step_status as string | null) ?? null,
          taskStatus: row.task_status as string,
          priority: row.priority as string,
          dueDate,
          assignmentOverdue: row.assignment_overdue === true,
          taskOverdue,
          overdueSeconds: this.overdueSeconds(taskOverdue, dueDate, now),
          approver: row.approver_id
            ? {
                id: row.approver_id as string,
                fullName: (row.approver_name as string | null) ?? null,
              }
            : null,
          reachedAt: iso(row.reached_at),
          startedAt: iso(row.started_at),
          submittedAt: iso(row.submitted_at),
          completedAt: iso(row.completed_at),
        };
      }),
      pagination: this.pagination(page, limit, num(countRows[0]?.total)),
    };
  }

  // ------------------------------------------------------------------ WL-3

  async getReviews(
    employeeId: string,
    query: WorkloadReviewsQueryDto,
    now = new Date(),
  ) {
    await this.requireEmployee(employeeId);

    const scope: Scope = { clientId: query.clientId, approverId: employeeId };
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const order = query.order === 'desc' ? 'DESC' : 'ASC';

    const sortExpr = {
      waitingSince: 'rv.waiting_since',
      dueDate: 't.due_date',
      priority: PRIORITY_RANK.replace('priority', 't.priority::text'),
      client: 'c.name',
    }[query.sort ?? 'waitingSince'];

    const params = new Params();
    const ctes = `${this.employeesCte()}, ${this.reviewsCte(params, scope)}`;

    const itemsSql = `
      WITH ${ctes}
      SELECT rv.task_id, rv.step_order, rv.waiting_since,
             t.title, t.priority::text AS priority, t.due_date,
             c.id AS client_id, c.name AS client_name, c.status::text AS client_status,
             CASE WHEN rv.step_order IS NULL THEN NULL ELSE
               (SELECT COUNT(DISTINCT x.step_order) FROM task_assignees x
                 WHERE x.task_id = rv.task_id) END AS step_count,
             CASE WHEN rv.step_order IS NULL THEN
               (SELECT COALESCE(json_agg(json_build_object(
                         'id', e.id, 'fullName', e.full_name, 'role', NULL)), '[]'::json)
                  FROM emp e WHERE e.id = t.assigned_to_id)
             ELSE
               (SELECT COALESCE(json_agg(json_build_object(
                         'id', e.id, 'fullName', e.full_name, 'role', x.role::text)
                         ORDER BY e.full_name, x.role), '[]'::json)
                  FROM task_assignees x JOIN emp e ON e.id = x.user_id
                 WHERE x.task_id = rv.task_id AND x.step_order = rv.step_order
                   AND x.status = 'IN_REVIEW')
             END AS submitters
        FROM rv
        JOIN tasks t ON t.id = rv.task_id
        JOIN companies c ON c.id = t.company_id
       ORDER BY ${sortExpr} ${order} NULLS LAST,
                rv.task_id ASC, rv.step_order ASC NULLS LAST
       LIMIT ${params.add(limit)} OFFSET ${params.add((page - 1) * limit)}`;

    const countParams = new Params();
    const countSql = `
      WITH ${this.employeesCte()}, ${this.reviewsCte(countParams, scope)}
      SELECT COUNT(*) AS total FROM rv`;

    const [rows, countRows] = await Promise.all([
      this.dataSource.query<Record<string, unknown>[]>(itemsSql, params.values),
      this.dataSource.query<{ total: string }[]>(countSql, countParams.values),
    ]);

    return {
      asOf: now.toISOString(),
      timeZone: this.timeZone,
      items: rows.map((row) => {
        const dueDate = iso(row.due_date);
        const taskOverdue = dueDate !== null && new Date(dueDate) < now;

        return {
          taskId: row.task_id as string,
          title: row.title as string,
          client: {
            id: row.client_id as string,
            name: row.client_name as string,
            status: row.client_status as string,
          },
          stepOrder: row.step_order === null ? null : num(row.step_order),
          stepCount: row.step_count === null ? null : num(row.step_count),
          submitters: row.submitters as {
            id: string;
            fullName: string;
            role: string | null;
          }[],
          priority: row.priority as string,
          dueDate,
          taskOverdue,
          overdueSeconds: this.overdueSeconds(taskOverdue, dueDate, now),
          waitingSince: iso(row.waiting_since),
        };
      }),
      pagination: this.pagination(page, limit, num(countRows[0]?.total)),
    };
  }

  // ------------------------------------------------------------------- SQL

  /**
   * Employees only (3.1): the rule of `UsersService.userTypeOf` — an admin,
   * somebody with no membership at all, or somebody holding at least one
   * non-client role on any membership, past or present.
   */
  private employeesCte(): string {
    const clientRoles = CLIENT_ROLES.map((role) => `'${role}'`).join(', ');

    return `emp AS (
      SELECT u.id, u.full_name, u.email, u.status::text AS status,
             u.platform_role::text AS platform_role
        FROM users u
       WHERE u.platform_role::text <> 'USER'
          OR NOT EXISTS (SELECT 1 FROM company_memberships m WHERE m.user_id = u.id)
          OR EXISTS (
               SELECT 1 FROM company_memberships m
               CROSS JOIN LATERAL unnest(
                 CASE WHEN cardinality(m.roles) > 0 THEN m.roles::text[]
                      ELSE ARRAY[m.role::text] END) AS r(role)
                WHERE m.user_id = u.id AND r.role NOT IN (${clientRoles})))`;
  }

  /** The one place the client filter is applied. */
  private clientScope(params: Params, scope: Scope, alias: string): string {
    return scope.clientId
      ? ` AND ${alias}.company_id = ${params.add(scope.clientId)}`
      : '';
  }

  /**
   * Every assignment of an employee with its state (3.2, 3.3) and its two
   * overdue flags (3.4). Rows that count nowhere have no state and are
   * dropped here.
   */
  private workCtes(params: Params, scope: Scope, now: Date): string {
    const asOf = params.add(now);
    const userOnSteps = scope.userId
      ? ` AND ta.user_id = ${params.add(scope.userId)}`
      : '';
    const userWithoutSteps = scope.userId
      ? ` AND t.assigned_to_id = ${params.add(scope.userId)}`
      : '';

    return `asg AS (
      -- a task with steps: one row per person, role and step
      SELECT ta.id AS assignment_id, t.id AS task_id, t.company_id, ta.user_id,
             ta.role::text AS role, ta.step_order, ta.status::text AS step_status,
             t.status::text AS task_status, t.priority::text AS priority,
             t.due_date, t.title, ta.approver_id,
             ta.reached_at, ta.started_at, ta.submitted_at, ta.completed_at,
             CASE
               WHEN ta.status = 'DONE' THEN 'COMPLETED'
               WHEN t.status IN ('DONE', 'CANCELED') THEN NULL
               WHEN ta.status = 'PENDING' THEN 'UPCOMING'
               WHEN ta.status IN ('SUBMITTED', 'IN_REVIEW') THEN 'AWAITING_REVIEW'
               WHEN t.status = 'BLOCKED' THEN 'BLOCKED'
               WHEN ta.status = 'IN_PROGRESS' THEN 'IN_PROGRESS'
               WHEN ta.status = 'TODO' THEN 'TODO'
             END AS state
        FROM task_assignees ta
        JOIN tasks t ON t.id = ta.task_id
       WHERE t.is_draft = false${this.clientScope(params, scope, 't')}${userOnSteps}
      UNION ALL
      -- a task without steps: one assignment for its assignee
      SELECT NULL::uuid, t.id, t.company_id, t.assigned_to_id,
             NULL::text, NULL::int, NULL::text,
             t.status::text, t.priority::text, t.due_date, t.title, t.approver_id,
             NULL::timestamptz, t.started_at, t.submitted_for_review_at, t.completed_at,
             CASE t.status
               WHEN 'DONE' THEN 'COMPLETED'
               WHEN 'IN_REVIEW' THEN 'AWAITING_REVIEW'
               WHEN 'BLOCKED' THEN 'BLOCKED'
               WHEN 'IN_PROGRESS' THEN 'IN_PROGRESS'
               WHEN 'TODO' THEN 'TODO'
             END
        FROM tasks t
       WHERE t.is_draft = false AND t.assigned_to_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM task_assignees x WHERE x.task_id = t.id)${this.clientScope(params, scope, 't')}${userWithoutSteps}
    ),
    w AS (
      SELECT asg.*,
             COALESCE(asg.state IN ('TODO', 'IN_PROGRESS', 'BLOCKED')
                      AND asg.due_date < ${asOf}, false) AS assignment_overdue,
             COALESCE(asg.task_status NOT IN ('DONE', 'CANCELED')
                      AND asg.due_date < ${asOf}, false) AS task_overdue
        FROM asg
        JOIN emp ON emp.id = asg.user_id
       WHERE asg.state IS NOT NULL
    )`;
  }

  /**
   * Pending reviews (3.5): one per step whose people are all in review and
   * which names an approver, and one per task without steps in review with
   * an approver. Never execution work.
   */
  private reviewsCte(params: Params, scope: Scope): string {
    const approverOnSteps = scope.approverId
      ? ` AND ta.approver_id = ${params.add(scope.approverId)}`
      : '';
    const approverWithoutSteps = scope.approverId
      ? ` AND t.approver_id = ${params.add(scope.approverId)}`
      : '';

    return `rv AS (
      SELECT ta.task_id, ta.step_order,
             MAX(ta.approver_id::text)::uuid AS approver_id,
             MAX(ta.submitted_at) AS waiting_since
        FROM task_assignees ta
        JOIN tasks t ON t.id = ta.task_id
       WHERE t.is_draft = false AND t.status NOT IN ('DONE', 'CANCELED')${this.clientScope(params, scope, 't')}${approverOnSteps}
       GROUP BY ta.task_id, ta.step_order
      HAVING COUNT(*) FILTER (WHERE ta.status = 'IN_REVIEW') > 0
         AND COUNT(*) FILTER (WHERE ta.status NOT IN ('IN_REVIEW', 'DONE')) = 0
         AND MAX(ta.approver_id::text) IS NOT NULL
      UNION ALL
      SELECT t.id, NULL::int, t.approver_id, t.submitted_for_review_at
        FROM tasks t
       WHERE t.is_draft = false AND t.status = 'IN_REVIEW'
         AND t.approver_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM task_assignees x WHERE x.task_id = t.id)${this.clientScope(params, scope, 't')}${approverWithoutSteps}
    )`;
  }

  /** The filters that narrow which assignments are counted (4.1, 5). */
  private filterCte(
    params: Params,
    dates: WorkloadDateFilter,
    query: { role?: string; state?: WorkloadState[] },
  ): string {
    const where: string[] = ['TRUE'];

    if (query.role) where.push(`role = ${params.add(query.role)}`);
    if (query.state?.length) {
      where.push(`state = ANY(${params.add(query.state)}::text[])`);
    }

    const { start, end } = dates.bounds;
    const within = (column: string) =>
      [
        `${column} IS NOT NULL`,
        ...(start ? [`${column} >= ${params.add(start)}`] : []),
        ...(end ? [`${column} <= ${params.add(end)}`] : []),
      ].join(' AND ');

    switch (dates.mode) {
      case 'OVERDUE':
        where.push('assignment_overdue');
        break;
      case 'NO_DUE_DATE':
        where.push(`state <> 'COMPLETED' AND due_date IS NULL`);
        break;
      case 'ALL':
        break;
      case 'DEFAULT':
        where.push(
          `(state <> 'COMPLETED' OR (state = 'COMPLETED' AND ${within('completed_at')}))`,
        );
        break;
      case 'RANGE':
        where.push(
          `((state <> 'COMPLETED' AND ${within('due_date')}) OR (state = 'COMPLETED' AND ${within('completed_at')}))`,
        );
        break;
    }

    return `f AS (SELECT * FROM w WHERE ${where.join(' AND ')})`;
  }

  private assignmentCtes(
    params: Params,
    scope: Scope,
    now: Date,
    dates: WorkloadDateFilter,
    query: { role?: string; state?: WorkloadState[] },
  ): string {
    return [
      this.employeesCte(),
      this.workCtes(params, scope, now),
      this.filterCte(params, dates, query),
    ].join(',\n');
  }

  /**
   * WL-1: who is listed (3.1) is decided on the unfiltered work, before role,
   * state, overdue and the date filter, which only narrow the counts.
   */
  private summaryCtes(
    params: Params,
    scope: Scope,
    now: Date,
    dates: WorkloadDateFilter,
    query: WorkloadSummaryQueryDto,
  ): string {
    let listed: string;

    if (query.employeeId) {
      listed = `emp.id = ${params.add(query.employeeId)}`;
    } else {
      const stranded = `(emp.status = 'ACTIVE'
          OR EXISTS (SELECT 1 FROM w WHERE w.user_id = emp.id AND w.state <> 'COMPLETED')
          OR EXISTS (SELECT 1 FROM rv WHERE rv.approver_id = emp.id))`;
      const onClient = scope.clientId
        ? ` AND (EXISTS (SELECT 1 FROM company_memberships m
                          WHERE m.user_id = emp.id AND m.status = 'ACTIVE'
                            AND m.company_id = ${params.add(scope.clientId)})
                 OR EXISTS (SELECT 1 FROM w WHERE w.user_id = emp.id)
                 OR EXISTS (SELECT 1 FROM rv WHERE rv.approver_id = emp.id))`
        : '';
      listed = stranded + onClient;
    }

    return [
      this.employeesCte(),
      this.workCtes(params, scope, now),
      this.reviewsCte(params, scope),
      this.filterCte(params, dates, query),
      `lst AS (SELECT emp.* FROM emp WHERE ${listed})`,
      `agg AS (
        SELECT f.user_id,
               COUNT(DISTINCT f.company_id) FILTER (WHERE f.state <> 'COMPLETED') AS client_count,
               ${groupColumns('f.')}
          FROM f GROUP BY f.user_id)`,
      `rvc AS (SELECT rv.approver_id AS user_id, COUNT(*) AS pending
                 FROM rv GROUP BY rv.approver_id)`,
    ].join(',\n');
  }

  // --------------------------------------------------------------- helpers

  /** 404 for an unknown id and for a client account alike (4.5). */
  private async requireEmployee(employeeId: string): Promise<void> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH ${this.employeesCte()} SELECT id FROM emp WHERE id = $1`,
      [employeeId],
    );

    if (rows.length === 0) {
      throw new NotFoundException('Employee not found');
    }
  }

  private overdueSeconds(
    taskOverdue: boolean,
    dueDate: string | null,
    now: Date,
  ): number | null {
    return taskOverdue && dueDate
      ? Math.floor((now.getTime() - new Date(dueDate).getTime()) / 1000)
      : null;
  }

  private pagination(page: number, limit: number, total: number) {
    return {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
