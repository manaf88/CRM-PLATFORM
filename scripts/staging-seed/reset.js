/* eslint-disable */
/**
 * Staging synthetic data — reset. Removes what the seed created, and nothing
 * else, in one transaction.
 *
 * What counts as seeded:
 *   clients  — exact names from dataset.js AND created by the seed's own
 *              Super Admin (super.admin@seed.staging.example.test);
 *   accounts — exact e-mail addresses from dataset.js.
 * Deleting a seeded client removes its tasks, steps, memberships, posts,
 * plans, campaigns, leads, reports and notifications (database cascades),
 * including anything a tester added inside that client. The bootstrap
 * administrator and every other record are untouched, and checked.
 *
 * Dry run by default (rolled back). To delete:
 *   SEED_RESET_CONFIRM=crm_staging SEED_RESET_APPLY=yes node reset.js
 */
'use strict';

const path = require('path');
const dataset = require('./dataset');

const REQUIRED_DB = 'crm_staging';
const APP_ROOT = path.resolve(process.env.SEED_APP_ROOT || process.cwd());
const { Client } = require(require.resolve('pg', { paths: [APP_ROOT, __dirname] }));

const fail = (msg) => { console.error(`[reset] REFUSED: ${msg}`); process.exit(2); };

async function main() {
  const env = process.env;
  if (env.NODE_ENV !== 'staging') fail(`NODE_ENV is "${env.NODE_ENV}", must be "staging"`);
  if (env.DATABASE_NAME !== REQUIRED_DB) fail(`DATABASE_NAME must be "${REQUIRED_DB}"`);
  if (env.SEED_RESET_CONFIRM !== REQUIRED_DB) fail(`set SEED_RESET_CONFIRM=${REQUIRED_DB} to confirm the target`);
  const apply = env.SEED_RESET_APPLY === 'yes';

  const db = new Client({ host: env.DATABASE_HOST, port: Number(env.DATABASE_PORT || 5432),
    user: env.DATABASE_USER, password: env.DATABASE_PASSWORD, database: env.DATABASE_NAME });
  await db.connect();
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  try {
    if ((await q('SELECT current_database() AS n'))[0].n !== REQUIRED_DB) fail('connected to the wrong database');

    await q('BEGIN');
    const emails = dataset.ACCOUNTS.map((a) => a.email);
    const names = dataset.CLIENTS.map((c) => c.name);
    const seedAdmin = (await q('SELECT id FROM users WHERE email = $1', [dataset.byKey.E01.email]))[0];
    const companies = seedAdmin
      ? await q('SELECT id, name FROM companies WHERE name = ANY($1) AND created_by_id = $2', [names, seedAdmin.id]) : [];
    const users = await q('SELECT id, email FROM users WHERE email = ANY($1)', [emails]);
    const companyIds = companies.map((c) => c.id);
    const userIds = users.map((u) => u.id);

    const totals = async () => {
      const out = {};
      for (const t of ['users', 'companies', 'tasks', 'task_assignees', 'company_memberships', 'notifications', 'posts', 'leads', 'campaigns', 'reports']) {
        out[t] = Number((await q(`SELECT count(*) FROM ${t}`))[0].count);
      }
      return out;
    };
    const before = await totals();
    const others = async () => ({
      users: Number((await q('SELECT count(*) FROM users WHERE NOT (id = ANY($1))', [userIds]))[0].count),
      companies: Number((await q('SELECT count(*) FROM companies WHERE NOT (id = ANY($1))', [companyIds]))[0].count),
      admins: (await q(`SELECT id, email, status, platform_role, password_hash FROM users WHERE platform_role = 'SUPER_ADMIN' AND NOT (id = ANY($1)) ORDER BY id`, [userIds])),
    });
    const keep = await others();

    console.log(`[reset] ${apply ? 'APPLY' : 'DRY RUN'} on ${REQUIRED_DB}: ${companies.length} seeded clients, ${users.length} seeded accounts`);
    await q('DELETE FROM notifications WHERE company_id = ANY($1) OR recipient_user_id = ANY($2) OR actor_user_id = ANY($2)', [companyIds, userIds]);
    await q('DELETE FROM companies WHERE id = ANY($1)', [companyIds]);
    await q('DELETE FROM users WHERE id = ANY($1)', [userIds]);

    const after = await totals();
    const kept = await others();
    if (kept.users !== keep.users || kept.companies !== keep.companies || JSON.stringify(kept.admins) !== JSON.stringify(keep.admins)) {
      await q('ROLLBACK');
      fail('records outside the seed would have changed; rolled back');
    }
    for (const t of Object.keys(before)) console.log(`[reset]   ${t.padEnd(20)} ${String(before[t]).padStart(6)} → ${after[t]}`);
    console.log(`[reset]   untouched: ${kept.users} other accounts (${kept.admins.length} Super Admin), ${kept.companies} other clients`);

    await q(apply ? 'COMMIT' : 'ROLLBACK');
    console.log(apply ? '[reset] committed' : '[reset] dry run: rolled back (set SEED_RESET_APPLY=yes to delete)');
  } catch (e) {
    await q('ROLLBACK').catch(() => {});
    console.error('[reset] FAILED, rolled back:', e.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

main();
