/* eslint-disable */
/**
 * Staging synthetic data — verification over HTTP.
 *
 * Signs in as the seeded accounts and checks the U1 and UX-18 expectations
 * (expected-results.json) against the running API, exactly as a client sees
 * them. Read-only: it changes nothing except opening (and closing) its own
 * sessions. Respects the API's rate limits (waits on 429).
 *
 *   SEED_API_BASE=http://<api>:3000/api SEED_ACCOUNT_PASSWORD=… node verify.js
 *
 * Writes verify-report.json next to itself (no tokens, no passwords).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dataset = require('./dataset');

const BASE = (process.env.SEED_API_BASE || 'http://localhost:3000/api').replace(/\/+$/, '');
const PASSWORD = process.env.SEED_ACCOUNT_PASSWORD;
const expected = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected-results.json'), 'utf8'));
if (!PASSWORD) { console.error('SEED_ACCOUNT_PASSWORD is required'); process.exit(2); }

const results = [];
const check = (id, label, ok, detail = '') => {
  results.push({ id, label, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${label}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (title) => title.split(' · ')[0];

async function http(method, url, { token, body } = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) || 15;
      console.log(`  (rate limited on ${url}; waiting ${wait}s)`);
      await sleep(wait * 1000 + 250);
      continue;
    }
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  }
  throw new Error(`still rate limited: ${method} ${url}`);
}

const sessions = {};
async function login(key) {
  if (sessions[key]) return sessions[key];
  const r = await http('POST', '/auth/login', { body: { email: dataset.byKey[key].email, password: PASSWORD } });
  if (r.status !== 201) throw new Error(`sign-in of ${key} failed with ${r.status}`);
  sessions[key] = { token: r.json.accessToken, id: r.json.user.id };
  return sessions[key];
}
const get = async (key, url) => http('GET', url, { token: (await login(key)).token });

async function allPages(key, url, limit = 25) {
  const items = [];
  const pages = [];
  for (let offset = 0; ; offset += limit) {
    const r = await get(key, `${url}${url.includes('?') ? '&' : '?'}limit=${limit}&offset=${offset}`);
    if (r.status !== 200) throw new Error(`${url} → ${r.status}`);
    pages.push(r.json.items);
    items.push(...r.json.items);
    if (offset + limit >= r.json.total) return { items, pages, total: r.json.total };
  }
}

async function main() {
  console.log(`Verifying ${expected.datasetVersion} against ${BASE}\n`);

  // Client ids, by name, as an agency admin sees them.
  const companies = await get('E02', '/companies');
  const cid = {};
  for (const c of dataset.CLIENTS) cid[c.key] = (companies.json || []).find((x) => x.name === c.name)?.id;
  check('S.1', 'all 10 seeded clients exist', dataset.CLIENTS.every((c) => cid[c.key]), `${Object.values(cid).filter(Boolean).length}/10`);
  check('S.2', 'archived and inactive clients have their status',
    companies.json.find((x) => x.id === cid.C09)?.status === 'ARCHIVED' && companies.json.find((x) => x.id === cid.C10)?.status === 'INACTIVE');
  const clientOfId = Object.fromEntries(Object.entries(cid).map(([k, v]) => [v, k]));

  // ------------------------------------------------------------------ U1
  const U = expected.U1;
  const E04 = await login('E04');
  const global = await allPages('E04', '/me/approval-queue', 25);
  const order = global.items.map((t) => keyOf(t.title));
  check('U1-1.1', 'global queue total', global.total === U.globalQueue.total, `${global.total} (expected ${U.globalQueue.total})`);
  check('U1-3.1', 'global queue pages (limit 25)', global.pages.length === U.globalQueue.pages.count, `${global.pages.length} pages`);
  check('U1-3.2', 'pages do not overlap and cover every item', new Set(global.items.map((t) => t.id)).size === global.total);
  check('U1-1.2', 'global order = expected (oldest submission first)', JSON.stringify(order) === JSON.stringify(U.globalQueue.order),
    order.findIndex((k, i) => k !== U.globalQueue.order[i]) === -1 ? '' : `first difference at position ${order.findIndex((k, i) => k !== U.globalQueue.order[i]) + 1}`);
  const c07pages = [...new Set(global.items.map((t, i) => (clientOfId[t.companyId] === 'C07' ? Math.floor(i / 25) + 1 : null)).filter(Boolean))];
  check('U1-3.3', 'C07 approvals lie entirely beyond the first global page', !global.pages[0].some((t) => clientOfId[t.companyId] === 'C07')
    && JSON.stringify(c07pages) === JSON.stringify(U.globalQueue.clientEntirelyBeyondFirstPage.pages), `C07 on page(s) ${c07pages.join(',')}`);
  check('U1-1.3', 'every global item names its client', global.items.every((t) => t.company && t.company.name && clientOfId[t.companyId]));

  let sum = 0;
  for (const [client, total] of Object.entries(U.perClientQueues.totals)) {
    const per = await allPages('E04', `/companies/${cid[client]}/tasks/approval-queue`, 100);
    sum += per.total;
    const perOrder = per.items.map((t) => keyOf(t.title));
    const filtered = order.filter((k) => k.startsWith(`${client}-`));
    check(`U1-1.4 ${client}`, `per-client queue equals the global queue filtered to ${client}`,
      per.total === total && JSON.stringify(perOrder) === JSON.stringify(filtered), `${per.total} (expected ${total})`);
  }
  check('U1-1.5', 'per-client totals add up to the global total', sum === global.total, `${sum} vs ${global.total}`);

  // Task and review-step identity.
  const byKeyItem = Object.fromEntries(global.items.map((t) => [keyOf(t.title), t]));
  let stepOk = 0;
  const stepBad = [];
  for (const s of U.stepIdentity) {
    const t = byKeyItem[s.key];
    const step = t && (t.steps || []).find((x) => x.stepOrder === s.liveStep);
    const ok = t && t.status === 'IN_REVIEW' && t.approverId === E04.id && step && step.status === 'IN_REVIEW' && step.approverId === E04.id
      && step.assigneeCount === s.people.length && step.submittedCount === s.people.length
      && (t.steps || []).every((x) => x.stepOrder === s.liveStep || x.status !== 'IN_REVIEW');
    if (ok) stepOk++; else stepBad.push(s.key);
  }
  check('U1-2.1', 'stepped items: task and live review step agree (status, approver, people)', stepBad.length === 0,
    `${stepOk}/${U.stepIdentity.length}${stepBad.length ? `; wrong: ${stepBad.slice(0, 5).join(', ')}` : ''}`);
  check('U1-2.2', 'plain items carry no steps and are in review for E04',
    global.items.filter((t) => !(t.steps || []).length).every((t) => t.status === 'IN_REVIEW' && t.approverId === E04.id));

  // Eligibility.
  const leaked = U.excludedFromE04.filter((x) => order.includes(x.key));
  check('U1-4.1', 'ineligible tasks are absent (not submitted, later step, draft, cancelled, approved, changes requested, suspended client)',
    leaked.length === 0, leaked.length ? leaked.map((x) => `${x.key} (${x.reason})`).join('; ') : `${U.excludedFromE04.length} checked`);

  // Approver resolution.
  const E23 = await login('E23');
  const idOf = { E04: E04.id, E23: E23.id };
  for (const r of U.approverResolution) {
    const manager = dataset.byKey.E06.memberships.some((m) => m.client === r.client) ? 'E06' : 'E07';
    const res = await get(manager,
      `/companies/${cid[r.client]}/tasks/resolve-approver?taskTypes=${r.taskTypes.join(',')}`);
    const got = res.json?.approverId ?? null;
    check(`U1-4.2 ${r.client} ${r.taskTypes.join('+')}`, `approver resolution: ${r.note}`,
      res.status === 200 && got === (r.approver ? idOf[r.approver] : null), `status ${res.status}, approver ${got ? Object.keys(idOf).find((k) => idOf[k] === got) || got : 'none'}${res.json?.reason ? `, reason ${res.json.reason}` : ''}`);
  }

  // Counts and empty states.
  const e23 = await get('E23', '/me/approval-queue?limit=100');
  check('U1-8.1', 'second approver sees only their own queue', e23.json?.total === U.otherApprover.total
    && e23.json.items.every((t) => t.approverId === E23.id), `${e23.json?.total} (expected ${U.otherApprover.total})`);
  for (const e of U.emptyStates) {
    const r = await get(e.account, '/me/approval-queue');
    check(`U1-8.2 ${e.account}`, 'empty queue answers 200 with total 0 and no items', r.status === 200 && r.json.total === 0 && r.json.items.length === 0, `status ${r.status}, total ${r.json?.total}`);
  }

  // Workspaces (AGENCY / CLIENT isolation).
  const m01 = await get('M01', '/me/memberships');
  const ws = Object.fromEntries((m01.json || []).map((m) => [clientOfId[m.companyId], m.workspaces]));
  check('U1-5.1', 'mixed account: AGENCY workspace on C02, CLIENT workspace on C03',
    JSON.stringify(ws.C02) === JSON.stringify(['AGENCY']) && JSON.stringify(ws.C03) === JSON.stringify(['CLIENT']), JSON.stringify(ws));
  const k01 = await get('K01', '/me/memberships');
  check('U1-5.2', 'client-only account: one client, CLIENT workspace only',
    k01.json?.length === 1 && JSON.stringify(k01.json[0].workspaces) === JSON.stringify(['CLIENT']), JSON.stringify(k01.json?.map((m) => m.workspaces)));
  const e04m = await get('E04', '/me/memberships');
  check('U1-7.1', 'suspended client (C08) is not among the approver\'s clients',
    !(e04m.json || []).some((m) => m.companyId === cid.C08) && (e04m.json || []).length === 7, `${(e04m.json || []).length} clients`);

  // Negative authorization.
  for (const a of U.authorization) {
    let status;
    if (a.request.startsWith('POST /api/auth/login')) {
      status = (await http('POST', '/auth/login', { body: { email: dataset.byKey[a.account].email, password: PASSWORD } })).status;
    } else {
      const url = a.request.replace('GET /api', '').replace(/\{(C\d\d)\}/, (_, k) => cid[k]);
      status = (await get(a.account, url)).status;
    }
    check(`U1-6 ${a.account}`, `${a.request.replace(/\{(C\d\d)\}/, '$1')} → ${a.status} (${a.why})`, status === a.status, `got ${status}`);
  }

  // Stability.
  const again = await allPages('E04', '/me/approval-queue', 25);
  check('U1-10.1', 'a second read returns the same queue in the same order',
    JSON.stringify(again.items.map((t) => t.id)) === JSON.stringify(global.items.map((t) => t.id)));

  // ---------------------------------------------------------------- UX-18
  const X = expected.UX18;
  const E05 = await login('E05');
  const full = await allPages('E05', '/notifications', 100);
  check('UX18-1', 'recipient total', full.total === X.scenarios.all.total, `${full.total}`);
  check('UX18-2', 'every notification id and its position match', JSON.stringify(full.items.map((n) => n.id)) === JSON.stringify(X.ids.map((n) => n.id)));
  const unreadCount = await get('E05', '/notifications/unread-count');
  const uc = unreadCount.json?.count ?? unreadCount.json?.unreadCount;
  check('UX18-3', 'unread count', uc === X.unreadCount, `${uc} (expected ${X.unreadCount})`);
  const scenarios = {
    all: '', unread: 'readStatus=UNREAD', read: 'readStatus=READ', clientC05: `companyId=${cid.C05}`,
    typeChangesRequested: 'type=TASK_CHANGES_REQUESTED', unreadClientC05: `readStatus=UNREAD&companyId=${cid.C05}`,
  };
  for (const [name, qs] of Object.entries(scenarios)) {
    const r = await get('E05', `/notifications?limit=25${qs ? `&${qs}` : ''}`);
    const ids = (r.json?.items || []).map((n) => n.id);
    check(`UX18-4 ${name}`, `server-side ${name}: total and first page`, r.json?.total === X.scenarios[name].total
      && JSON.stringify(ids) === JSON.stringify(X.scenarios[name].firstPage), `total ${r.json?.total} (expected ${X.scenarios[name].total})`);
  }
  const page1 = full.items.slice(0, 25);
  const local = {
    unread: page1.filter((n) => !n.readAt).length,
    clientC05: page1.filter((n) => n.companyId === cid.C05).length,
    typeChangesRequested: page1.filter((n) => n.type === 'TASK_CHANGES_REQUESTED').length,
  };
  check('UX18-5', 'filtering only the first page shows 3 unread / 0 C05 / 0 change requests (server: 40 / 18 / 12)',
    local.unread === X.firstPageOnly.unread && local.clientC05 === X.firstPageOnly.clientC05 && local.typeChangesRequested === X.firstPageOnly.typeChangesRequested,
    JSON.stringify(local));

  // ------------------------------------------------------------- report
  for (const key of Object.keys(sessions)) await http('POST', '/auth/logout', { token: sessions[key].token });
  const failed = results.filter((r) => !r.ok);
  const report = { datasetVersion: expected.datasetVersion, api: BASE, at: new Date().toISOString(),
    passed: results.length - failed.length, failed: failed.length, results };
  fs.writeFileSync(path.join(__dirname, 'verify-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${report.passed} passed, ${report.failed} failed — verify-report.json written`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('verify failed:', e.message); process.exit(1); });
