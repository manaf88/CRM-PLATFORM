/* eslint-disable */
/**
 * Staging synthetic data — seed runner.
 *
 * Runs inside the pinned backend image (8666b5b), from the application root
 * (the directory holding dist/ and node_modules/), with the container's own
 * environment. It writes through the application's services — the same code
 * the API runs — so every workflow rule is applied; only the UX-18
 * notifications are inserted directly (fixed ids and times; see the plan).
 *
 *   SEED_TARGET_DATABASE=crm_staging SEED_ACCOUNT_PASSWORD=… node seed-runner.js
 *
 * Refuses to run unless every guard below passes. Safe to run again: records
 * that exist are left alone, and a record left half-done is reported.
 */
'use strict';

const path = require('path');
const dataset = require('./dataset');

const REQUIRED_DB = 'crm_staging';
const APP_ROOT = path.resolve(process.env.SEED_APP_ROOT || process.cwd());
const appRequire = (id) => require(require.resolve(id, { paths: [APP_ROOT] }));
const dist = (p) => require(path.join(APP_ROOT, 'dist', p));

const log = (...a) => console.log(`[seed] ${a.join(' ')}`);
const fail = (msg) => {
  console.error(`[seed] REFUSED: ${msg}`);
  process.exit(2);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- guards

async function guards() {
  const env = process.env;
  if (env.NODE_ENV !== 'staging') fail(`NODE_ENV is "${env.NODE_ENV}", must be "staging"`);
  if (env.SEED_TARGET_DATABASE !== REQUIRED_DB) fail(`set SEED_TARGET_DATABASE=${REQUIRED_DB} to confirm the target`);
  if (env.DATABASE_NAME !== REQUIRED_DB) fail(`DATABASE_NAME is "${env.DATABASE_NAME}", must be "${REQUIRED_DB}"`);
  if ((env.AI_PROVIDER || '').toLowerCase() !== 'mock') fail('AI_PROVIDER must be "mock" (no paid AI calls)');
  for (const name of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD']) {
    if (env[name]) fail(`${name} is set: refusing, so no real email can be sent`);
  }
  if (env.AI_API_KEY) fail('AI_API_KEY is set: refusing, so no paid AI service can be reached');
  if (!env.SEED_ACCOUNT_PASSWORD || env.SEED_ACCOUNT_PASSWORD.length < 12) {
    fail('SEED_ACCOUNT_PASSWORD must be set (at least 12 characters); it is never printed or stored');
  }

  // The real connection, before the application starts (which would run
  // migrations against whatever it connects to).
  const { Client } = appRequire('pg');
  const client = new Client({
    host: env.DATABASE_HOST, port: Number(env.DATABASE_PORT || 5432),
    user: env.DATABASE_USER, password: env.DATABASE_PASSWORD, database: env.DATABASE_NAME,
  });
  await client.connect();
  try {
    const db = (await client.query('SELECT current_database() AS name')).rows[0].name;
    if (db !== REQUIRED_DB) fail(`connected database is "${db}", must be "${REQUIRED_DB}"`);
    const migrations = Number((await client.query('SELECT count(*) FROM migrations')).rows[0].count);
    if (migrations !== 15) fail(`expected the 15 migrations of 8666b5b, found ${migrations}`);
    const admins = (await client.query(
      `SELECT id, email, status, platform_role, password_hash, updated_at FROM users
        WHERE platform_role = 'SUPER_ADMIN' AND email NOT LIKE $1 ORDER BY created_at`, [`%@${dataset.DOMAIN}`])).rows;
    if (admins.length === 0) fail('no bootstrap Super Admin found; refusing to seed an unexpected database');
    return { admins: admins.map((a) => ({ ...a, fingerprint: `${a.email}|${a.status}|${a.platform_role}|${a.password_hash}` })) };
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------- runner

async function main() {
  const started = Date.now();
  const before = await guards();
  log(`guards passed: NODE_ENV=staging, database=${REQUIRED_DB}, AI mock, no SMTP, ${before.admins.length} bootstrap admin(s) preserved`);

  const { NestFactory } = appRequire('@nestjs/core');
  const { SchedulerRegistry } = appRequire('@nestjs/schedule');
  const { DataSource } = appRequire('typeorm');
  const { AppModule } = dist('app.module');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  // This process only seeds: the API container already runs the scheduled jobs.
  const scheduler = app.get(SchedulerRegistry);
  for (const [, job] of scheduler.getCronJobs()) job.stop();
  for (const name of scheduler.getIntervals()) scheduler.deleteInterval(name);

  const svc = (file, name) => app.get(dist(file)[name], { strict: false });
  const S = {
    users: svc('modules/users/users.service', 'UsersService'),
    companies: svc('modules/companies/companies.service', 'CompaniesService'),
    memberships: svc('modules/memberships/memberships.service', 'MembershipsService'),
    tasks: svc('modules/tasks/tasks.service', 'TasksService'),
    areas: svc('modules/responsibilities/responsibility-areas.service', 'ResponsibilityAreasService'),
    assignments: svc('modules/responsibilities/responsibility-assignments.service', 'ResponsibilityAssignmentsService'),
    plans: svc('modules/content/content-plans.service', 'ContentPlansService'),
    posts: svc('modules/content/content-posts.service', 'ContentPostsService'),
    postApprovals: svc('modules/approvals/post-approvals.service', 'PostApprovalsService'),
    campaigns: svc('modules/campaigns/campaigns.service', 'CampaignsService'),
    leads: svc('modules/leads/leads.service', 'LeadsService'),
    reports: svc('modules/reports/reports.service', 'ReportsService'),
  };
  const ds = app.get(DataSource);
  const q = (sql, params) => ds.query(sql, params);
  const one = async (sql, params) => (await q(sql, params))[0] || null;

  const db = (await one('SELECT current_database() AS name')).name;
  if (db !== REQUIRED_DB) fail(`application connected to "${db}"`);

  const stats = { created: {}, existing: {}, problems: [] };
  const created = (k) => (stats.created[k] = (stats.created[k] || 0) + 1);
  const existing = (k) => (stats.existing[k] = (stats.existing[k] || 0) + 1);

  // ------------------------------------------------------------ accounts
  const ids = {};
  const actor = {};
  // Hashed exactly as the application hashes passwords; one hash for all.
  const argon2 = appRequire('argon2');
  const passwordHash = await argon2.hash(process.env.SEED_ACCOUNT_PASSWORD, { type: argon2.argon2id });
  for (const account of dataset.ACCOUNTS) {
    let row = await one('SELECT id, email, full_name, platform_role FROM users WHERE email = $1', [account.email]);
    if (!row) {
      await S.users.create({ fullName: account.fullName, email: account.email,
        passwordHash, platformRole: account.platformRole });
      row = await one('SELECT id, email, full_name, platform_role FROM users WHERE email = $1', [account.email]);
      created('accounts');
    } else existing('accounts');
    ids[account.key] = row.id;
    actor[account.key] = { id: row.id, email: row.email, fullName: row.full_name, platformRole: row.platform_role };
  }
  const SA = actor.E01;
  log(`accounts: ${dataset.ACCOUNTS.length}`);

  // ------------------------------------------------------------- clients
  const cid = {};
  for (const c of dataset.CLIENTS) {
    let row = await one('SELECT id FROM companies WHERE name = $1', [c.name]);
    if (!row) {
      const made = await S.companies.create({ name: c.name, industry: c.industry, website: c.website,
        phone: c.phone, city: c.city, country: c.country }, SA);
      row = { id: made.id };
      created('clients');
    } else existing('clients');
    cid[c.key] = row.id;
  }
  log(`clients: ${dataset.CLIENTS.length}`);

  // --------------------------------------------------------- memberships
  for (const account of dataset.ACCOUNTS) {
    for (const m of account.memberships) {
      const row = await one('SELECT id FROM company_memberships WHERE company_id = $1 AND user_id = $2', [cid[m.client], ids[account.key]]);
      if (row) { existing('memberships'); continue; }
      await S.memberships.assignToCompany({ companyId: cid[m.client], userId: ids[account.key], roles: m.roles, invitedById: SA.id });
      created('memberships');
    }
  }

  // ------------------------------------------------- responsibility matrix
  for (const r of dataset.RESPONSIBILITIES) {
    let area = await one('SELECT id FROM responsibility_areas WHERE company_id = $1 AND area_key = $2', [cid[r.client], r.areaKey]);
    if (!area) {
      const made = await S.areas.create(cid[r.client], { areaKey: r.areaKey }, SA);
      area = { id: made.id };
      created('responsibilityAreas');
    }
    const has = await one(`SELECT id FROM responsibility_assignments WHERE company_id = $1 AND area_id = $2 AND member_user_id = $3 AND type = $4`,
      [cid[r.client], area.id, ids[r.member], r.type]);
    if (has) { existing('responsibilities'); continue; }
    await S.assignments.assign(cid[r.client], { areaId: area.id, memberUserId: ids[r.member], type: r.type }, SA);
    created('responsibilities');
  }

  // --------------------------------------------------------------- tasks
  const today = new Date();
  const dueDate = (days) => (days === null || days === undefined ? undefined
    : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days, 15, 0, 0)).toISOString());
  const expectedStatus = {
    TODO: 'TODO', IN_PROGRESS: 'IN_PROGRESS', IN_REVIEW: 'IN_REVIEW', APPROVED: 'DONE', CHANGES_REQUESTED: 'IN_PROGRESS',
    CANCELED_IN_REVIEW: 'CANCELED', DRAFT: 'TODO', DRAFT_PLAIN: 'TODO', OVERDUE_TODO: 'TODO', NO_DUE_TODO: 'TODO', UPCOMING_TODO: 'TODO',
    OVERDUE_IN_PROGRESS: 'IN_PROGRESS', UPCOMING_IN_PROGRESS: 'IN_PROGRESS', BLOCKED: 'BLOCKED', DONE_NO_APPROVER: 'DONE', CANCELED: 'CANCELED',
    STEP1_IN_REVIEW: 'IN_REVIEW', STEP2_IN_REVIEW: 'IN_REVIEW', STEP1_STARTED: 'IN_PROGRESS', STEP1_ONE_SUBMITTED: 'IN_PROGRESS', ALL_DONE: 'DONE',
  };
  let lastSubmit = 0;
  const submit = async (client, taskId, key) => {
    // Distinct submission times keep the queue's order exact.
    while (Date.now() <= lastSubmit + 2) await sleep(1);
    await S.tasks.submitForReview(cid[client], taskId, actor[key], {});
    lastSubmit = Date.now();
  };
  const start = (client, taskId, key) => S.tasks.updateStatus(cid[client], taskId, { status: 'IN_PROGRESS' }, actor[key]);

  let n = 0;
  for (const t of dataset.TASKS) {
    n++;
    const companyId = cid[t.client];
    const found = await one(`SELECT id, status, is_draft FROM tasks WHERE company_id = $1 AND title LIKE $2`, [companyId, `${t.key} ·%`]);
    if (found) {
      existing('tasks');
      if (found.status !== expectedStatus[t.flow]) stats.problems.push(`${t.key}: status ${found.status}, expected ${expectedStatus[t.flow]} — run reset, then seed again`);
      continue;
    }
    const creator = actor[dataset.byKey.E06.memberships.some((m) => m.client === t.client) ? 'E06' : 'E07'];
    const dto = { title: t.title, taskTypes: t.taskTypes, ...(t.customTaskType ? { customTaskType: t.customTaskType } : {}),
      priority: t.priority, dueDate: dueDate(t.dueInDays),
      description: `Synthetic task (${dataset.DATASET_VERSION}). Flow: ${t.flow}.`, isDraft: t.flow.startsWith('DRAFT') };
    if (t.kind === 'PLAIN') {
      dto.assignedToId = ids[t.assignee];
      if (t.approver) dto.approverId = ids[t.approver];
    } else {
      dto.assignees = t.steps.flatMap((s) => s.people.map(([k, role]) => ({ userId: ids[k], role, stepOrder: s.order,
        ...(s.approver ? { approverId: ids[s.approver] } : {}) })));
    }
    try {
      const task = await S.tasks.create(t.client && companyId, dto, creator);
      const id = task.id;
      const c = t.client;
      if (t.kind === 'PLAIN') {
        const doer = t.assignee;
        switch (t.flow) {
          case 'IN_PROGRESS': case 'OVERDUE_IN_PROGRESS': case 'UPCOMING_IN_PROGRESS':
            await start(c, id, doer); break;
          case 'IN_REVIEW':
            await start(c, id, doer); await submit(c, id, doer); break;
          case 'APPROVED':
            await start(c, id, doer); await submit(c, id, doer); await S.tasks.approve(companyId, id, actor[t.approver]); break;
          case 'CHANGES_REQUESTED':
            await start(c, id, doer); await submit(c, id, doer);
            await S.tasks.requestChanges(companyId, id, { note: 'Please use the approved colour palette.' }, actor[t.approver]); break;
          case 'CANCELED_IN_REVIEW':
            await start(c, id, doer); await submit(c, id, doer);
            await S.tasks.updateStatus(companyId, id, { status: 'CANCELED', note: 'Client withdrew the request.' }, creator); break;
          case 'BLOCKED':
            await start(c, id, doer); await S.tasks.updateStatus(companyId, id, { status: 'BLOCKED', note: 'Waiting for client assets.' }, actor[doer]); break;
          case 'DONE_NO_APPROVER':
            await start(c, id, doer); await S.tasks.updateStatus(companyId, id, { status: 'DONE' }, actor[doer]); break;
          case 'CANCELED':
            await S.tasks.updateStatus(companyId, id, { status: 'CANCELED', note: 'No longer needed.' }, creator); break;
          default: break; // TODO, drafts, no-due, upcoming, overdue-todo
        }
      } else {
        const s1 = t.steps[0];
        const s2 = t.steps[1];
        const doStep = async (step, people = step.people) => { for (const [k] of people) { await start(c, id, k); await submit(c, id, k); } };
        switch (t.flow) {
          case 'STEP1_IN_REVIEW': await doStep(s1); break;
          case 'STEP2_IN_REVIEW':
            await doStep(s1); await S.tasks.approve(companyId, id, actor[s1.approver]); await doStep(s2); break;
          case 'STEP1_STARTED': await start(c, id, s1.people[0][0]); break;
          case 'STEP1_ONE_SUBMITTED':
            await doStep(s1, [s1.people[0]]); await start(c, id, s1.people[1][0]); break;
          case 'ALL_DONE':
            await doStep(s1); if (s1.approver) await S.tasks.approve(companyId, id, actor[s1.approver]); await doStep(s2); break;
          default: break;
        }
      }
      const after = await one('SELECT status FROM tasks WHERE id = $1', [id]);
      if (after.status !== expectedStatus[t.flow]) stats.problems.push(`${t.key}: ended ${after.status}, expected ${expectedStatus[t.flow]}`);
      created('tasks');
    } catch (error) {
      const msg = error?.response?.message || error.message;
      stats.problems.push(`${t.key} (${t.flow}): ${JSON.stringify(msg)}`);
      log(`task ${t.key} failed: ${JSON.stringify(msg)}`);
    }
    if (n % 50 === 0) log(`tasks: ${n}/${dataset.TASKS.length}`);
  }
  log(`tasks: ${dataset.TASKS.length}`);

  // ------------------------------------------------ content, CRM, reports
  for (const block of dataset.CONTENT) {
    const companyId = cid[block.client];
    const staff = actor[dataset.byKey.E06.memberships.some((m) => m.client === block.client) ? 'E06' : 'E07'];
    const owner = actor[`K${String(dataset.CLIENTS.findIndex((c) => c.key === block.client) + 1).padStart(2, '0')}`];
    try {
      let plan = await one('SELECT id FROM content_plans WHERE company_id = $1 AND title = $2', [companyId, block.plan.title]);
      if (!plan) { plan = await S.plans.create(companyId, block.plan, staff); created('contentPlans'); } else existing('contentPlans');
      for (const p of block.posts) {
        if (await one('SELECT id FROM posts WHERE company_id = $1 AND title = $2', [companyId, p.title])) { existing('posts'); continue; }
        const post = await S.posts.create(companyId, { contentPlanId: plan.id, title: p.title, contentType: p.contentType, platform: p.platform,
          caption: 'Synthetic caption for staging tests.' }, staff);
        const note = { note: 'Synthetic review note.' };
        if (p.flow !== 'DRAFT') await S.postApprovals.submitToClient(companyId, post.id, note, staff);
        if (p.flow === 'APPROVED' || p.flow === 'PUBLISHED') await S.postApprovals.approve(companyId, post.id, note, owner);
        if (p.flow === 'CHANGES_REQUESTED') await S.postApprovals.requestChanges(companyId, post.id, { note: 'Please shorten the caption.' }, owner);
        if (p.flow === 'PUBLISHED') await S.postApprovals.publish(companyId, post.id, { publishedUrl: `https://social.${dataset.DOMAIN}/${block.client}/1` }, staff);
        created('posts');
      }
      if (!(await one('SELECT id FROM campaigns WHERE company_id = $1 AND name = $2', [companyId, block.campaign.name]))) {
        const { status, ...dto } = block.campaign;
        const campaign = await S.campaigns.create(companyId, dto, staff);
        const path = { ACTIVE: ['ACTIVE'], PAUSED: ['ACTIVE', 'PAUSED'], COMPLETED: ['ACTIVE', 'COMPLETED'], DRAFT: [] }[status];
        for (const s of path) await S.campaigns.updateStatus(companyId, campaign.id, { status: s }, staff);
        created('campaigns');
      } else existing('campaigns');
      for (const l of block.leads) {
        if (await one('SELECT id FROM leads WHERE company_id = $1 AND email = $2', [companyId, l.email])) { existing('leads'); continue; }
        const { status, ...dto } = l;
        const lead = await S.leads.create(companyId, dto, staff);
        if (status !== 'NEW') {
          const path = { CONTACTED: ['CONTACTED'], INTERESTED: ['CONTACTED', 'INTERESTED'], WON: ['CONTACTED', 'INTERESTED', 'WON'] }[status];
          for (const s of path) await S.leads.updateStatus(companyId, lead.id, s === 'WON' ? { status: s, dealValue: 1200 } : { status: s }, staff);
        }
        created('leads');
      }
      if (!(await one('SELECT id FROM reports WHERE company_id = $1 AND month = $2 AND year = $3', [companyId, block.report.month, block.report.year]))) {
        await S.reports.createMonthlyReport(companyId, block.report, staff);
        created('reports');
      } else existing('reports');
    } catch (error) {
      const msg = error?.response?.message || error.message;
      stats.problems.push(`content ${block.client}: ${JSON.stringify(msg)}`);
      log(`content ${block.client} failed: ${JSON.stringify(msg)}`);
    }
  }
  log('content plans, posts, campaigns, leads, reports: done');

  // ---------------------------------------------- final statuses (last)
  for (const account of dataset.ACCOUNTS) {
    for (const m of account.memberships.filter((x) => x.status === 'SUSPENDED')) {
      const row = await one('SELECT id, status FROM company_memberships WHERE company_id = $1 AND user_id = $2', [cid[m.client], ids[account.key]]);
      if (row.status !== 'SUSPENDED') { await S.memberships.updateMembership(cid[m.client], row.id, { status: 'SUSPENDED' }); created('suspendedMemberships'); }
    }
    if (account.status !== 'ACTIVE') {
      const row = await one('SELECT status FROM users WHERE id = $1', [ids[account.key]]);
      if (row.status !== account.status) { await S.users.updateEmployee(SA, ids[account.key], { status: account.status }); created('inactiveAccounts'); }
    }
  }
  for (const c of dataset.CLIENTS.filter((x) => x.finalStatus !== 'ACTIVE')) {
    const row = await one('SELECT status FROM companies WHERE id = $1', [cid[c.key]]);
    if (row.status !== c.finalStatus) { await S.companies.update(cid[c.key], { status: c.finalStatus }); created('clientStatusChanges'); }
  }

  // --------------------------------------------- UX-18 notifications (direct)
  // The API has no way to create a notification at a chosen time with a
  // chosen id, and the bell orders by created_at alone: generated in a burst,
  // ties would make every page unstable. So these 120 rows are written
  // directly — fixed ids, one minute apart — each pointing at a real seeded
  // task of a client the recipient belongs to.
  const recipient = ids.E05;
  const present = Number((await one('SELECT count(*) FROM notifications WHERE id = ANY($1::uuid[])', [dataset.NOTIFICATIONS.map((x) => x.id)])).count);
  if (present < dataset.NOTIFICATIONS.length) {
    const anchor = (await one('SELECT date_trunc(\'minute\', now()) AS t')).t;
    const typeTitle = {
      TASK_ASSIGNED: 'Task assigned to you', TASK_COMMENTED: 'New comment on a task', TASK_STATUS_CHANGED: 'Task status changed',
      TASK_APPROVED: 'Task approved', TASK_STARTED: 'Work started on a task', TASK_CHANGES_REQUESTED: 'Changes requested on a task',
    };
    for (const nItem of dataset.NOTIFICATIONS) {
      const task = await one(`SELECT id, title FROM tasks WHERE company_id = $1 AND is_draft = false ORDER BY title OFFSET $2 LIMIT 1`,
        [cid[nItem.client], nItem.index % 10]);
      const created_at = new Date(new Date(anchor).getTime() - nItem.index * 60_000);
      const res = await q(`INSERT INTO notifications (id, company_id, recipient_user_id, type, title, message, entity_type, entity_id, actor_user_id, metadata, read_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, 'TASK', $7, $8, $9::jsonb, $10, $11) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [nItem.id, cid[nItem.client], recipient, nItem.type, typeTitle[nItem.type], `${task.title}`, task.id, ids.E06,
          JSON.stringify({ seedKey: nItem.key, datasetVersion: dataset.DATASET_VERSION }),
          nItem.unread ? null : created_at, created_at]);
      if (res.length) created('notifications'); else existing('notifications');
    }
  } else stats.existing.notifications = present;

  // -------------------------------------------------------- invariants
  const checks = await invariants(q, cid, ids);
  stats.problems.push(...checks);

  await app.close();

  // Bootstrap administrator untouched.
  const after = await guardsAfter(before);
  stats.problems.push(...after);

  log(`created: ${JSON.stringify(stats.created)}`);
  log(`already present: ${JSON.stringify(stats.existing)}`);
  log(`finished in ${Math.round((Date.now() - started) / 1000)} s`);
  if (stats.problems.length) {
    log(`PROBLEMS (${stats.problems.length}):`);
    for (const p of stats.problems) log(`  - ${p}`);
    process.exit(1);
  }
  log('OK: all invariants hold');
}

/** Domain invariants checked in the database after seeding. */
async function invariants(q, cid, ids) {
  const problems = [];
  const companyIds = Object.values(cid);
  const check = async (label, sql, params = [companyIds]) => {
    const rows = await q(sql, params);
    if (rows.length) problems.push(`${label}: ${rows.length} (e.g. ${JSON.stringify(rows[0])})`);
  };
  await check('stepped task whose own fields do not mirror its live step',
    `WITH steps AS (
       SELECT a.task_id, a.step_order, min(a.approver_id::text) AS approver, bool_and(a.status = 'IN_REVIEW') AS in_review,
              bool_and(a.status = 'DONE') AS done, bool_and(a.status = 'PENDING') AS pending
         FROM task_assignees a JOIN tasks t ON t.id = a.task_id WHERE t.company_id = ANY($1) GROUP BY a.task_id, a.step_order),
     live AS (SELECT DISTINCT ON (task_id) * FROM steps WHERE NOT done AND NOT pending ORDER BY task_id, step_order)
     SELECT t.id, t.title, t.status, t.approver_id, l.approver, l.in_review FROM tasks t JOIN live l ON l.task_id = t.id
      WHERE t.is_draft = false AND t.status NOT IN ('CANCELED')
        AND ((l.in_review AND (t.status <> 'IN_REVIEW' OR t.approver_id::text IS DISTINCT FROM l.approver))
          OR (NOT l.in_review AND t.status = 'IN_REVIEW'))`);
  await check('task in review without an approver or a submission time',
    `SELECT id, title FROM tasks WHERE company_id = ANY($1) AND status = 'IN_REVIEW' AND (approver_id IS NULL OR submitted_for_review_at IS NULL)`);
  await check('finished task without completion time',
    `SELECT id, title FROM tasks WHERE company_id = ANY($1) AND status = 'DONE' AND completed_at IS NULL`);
  await check('step with two different approvers',
    `SELECT task_id, step_order FROM task_assignees WHERE company_id = ANY($1) GROUP BY task_id, step_order HAVING count(DISTINCT approver_id) > 1`);
  await check('assignee who is not a member of the client',
    `SELECT a.task_id, a.user_id FROM task_assignees a LEFT JOIN company_memberships m ON m.company_id = a.company_id AND m.user_id = a.user_id
      WHERE a.company_id = ANY($1) AND m.id IS NULL`);
  await check('notification for the UX-18 recipient on a client they do not belong to',
    `SELECT n.id FROM notifications n LEFT JOIN company_memberships m ON m.company_id = n.company_id AND m.user_id = n.recipient_user_id
      WHERE n.recipient_user_id = $1 AND m.id IS NULL`, [ids.E05]);
  await check('UX-18 recipient with notifications from other sources',
    `SELECT id, type FROM notifications WHERE recipient_user_id = $1 AND NOT (metadata ? 'seedKey')`, [ids.E05]);
  return problems;
}

async function guardsAfter(before) {
  const { Client } = appRequire('pg');
  const env = process.env;
  const client = new Client({ host: env.DATABASE_HOST, port: Number(env.DATABASE_PORT || 5432),
    user: env.DATABASE_USER, password: env.DATABASE_PASSWORD, database: env.DATABASE_NAME });
  await client.connect();
  try {
    const problems = [];
    for (const a of before.admins) {
      const row = (await client.query('SELECT email, status, platform_role, password_hash FROM users WHERE id = $1', [a.id])).rows[0];
      if (!row || `${row.email}|${row.status}|${row.platform_role}|${row.password_hash}` !== a.fingerprint) {
        problems.push(`bootstrap administrator ${a.email} changed`);
      }
    }
    return problems;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error('[seed] FAILED:', error?.response?.message || error.message);
  process.exit(1);
});
