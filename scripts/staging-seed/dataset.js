/* eslint-disable */
/**
 * The synthetic staging dataset, as data. Deterministic: no randomness and no
 * clock, so every run (and every environment) plans exactly the same records
 * in exactly the same order. The runner turns this plan into records through
 * the application's own services; verify.js checks the result over HTTP.
 *
 *   node dataset.js manifest   → seed-manifest.json   (accounts, roles, memberships)
 *   node dataset.js expected   → expected-results.json (U1 and UX-18)
 *
 * Compatible with backend 8666b5b7f960d85eb93932c97bcfaae5dd4a2d16.
 */
'use strict';

const { createHash } = require('crypto');

const DOMAIN = 'seed.staging.example.test'; // RFC 2606 / RFC 6761 reserved
const DATASET_VERSION = 'staging-seed-v1';
const NAMESPACE = 'a1f0c2d4-5b6e-4c7d-8e9f-0a1b2c3d4e5f';

/** RFC 4122 version 5 UUID: the same name always gives the same id. */
function uuidv5(name, namespace = NAMESPACE) {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0, 16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

const email = (local) => `${local}@${DOMAIN}`;

// ------------------------------------------------------------------ clients

const CLIENTS = [
  ['C01', 'Cedar Lane Bakery', 'Food & beverage', 'Amman'],
  ['C02', 'Northwind Dental Studio', 'Healthcare', 'Dubai'],
  ['C03', 'Harbor & Pine Interiors', 'Interior design', 'Beirut'],
  ['C04', 'Bluefin Swim Academy', 'Education', 'Doha'],
  ['C05', 'Saffron Street Kitchen', 'Restaurants', 'Riyadh'],
  ['C06', 'Atlas Fitness Collective', 'Fitness', 'Muscat'],
  ['C07', 'Lumen Optics', 'Retail', 'Kuwait City'],
  ['C08', 'Quartz Legal Partners', 'Legal services', 'Manama'],
  ['C09', 'Old Mill Coffee Roasters', 'Food & beverage', 'Amman'],
  ['C10', 'Ivory Coast Travel', 'Travel', 'Cairo'],
].map(([key, name, industry, city], i) => ({
  key,
  name: `${name} (seed)`,
  industry,
  city,
  country: 'Fictional',
  website: `https://${key.toLowerCase()}.${DOMAIN}`,
  phone: `+000 555 01${String(i).padStart(2, '0')}`,
  // Applied after the client's records exist: an archived or inactive client
  // accepts no new work.
  finalStatus: key === 'C09' ? 'ARCHIVED' : key === 'C10' ? 'INACTIVE' : 'ACTIVE',
}));

const ALL = CLIENTS.map((c) => c.key);
const ACTIVE_WORK = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08'];

// ----------------------------------------------------------------- accounts

/**
 * [key, local part, full name, platform role, final status, memberships]
 * memberships: { clientKey: [roles] }. A '!' suffix on a client key means the
 * membership is suspended once that client's records exist.
 */
const STAFF = [
  ['E01', 'super.admin', 'Seed Super Admin', 'SUPER_ADMIN', 'ACTIVE', {}],
  ['E02', 'agency.admin1', 'Rana Haddad', 'AGENCY_ADMIN', 'ACTIVE', {}],
  ['E03', 'agency.admin2', 'Omar Saleh', 'AGENCY_ADMIN', 'ACTIVE', { C01: ['ACCOUNT_MANAGER'] }],
  // U1: the designated approver.
  ['E04', 'approver.queue', 'Lina Mansour', 'USER', 'ACTIVE',
    { C01: ['ART_DIRECTOR'], C02: ['ART_DIRECTOR'], C03: ['ART_DIRECTOR'], C04: ['ART_DIRECTOR'],
      C05: ['ART_DIRECTOR'], C06: ['ART_DIRECTOR'], C07: ['ART_DIRECTOR'], 'C08!': ['ART_DIRECTOR'] }],
  // UX-18: the designated notification recipient. Never in a task flow.
  ['E05', 'notify.inbox', 'Karim Nassar', 'USER', 'ACTIVE',
    { C01: ['COPYWRITER'], C02: ['COPYWRITER'], C03: ['COPYWRITER'], C04: ['COPYWRITER'], C05: ['COPYWRITER'] }],
  ['E06', 'am.north', 'Dana Khoury', 'USER', 'ACTIVE',
    { C01: ['ACCOUNT_MANAGER'], C02: ['ACCOUNT_MANAGER'], C03: ['ACCOUNT_MANAGER'], C04: ['ACCOUNT_MANAGER'], C05: ['ACCOUNT_MANAGER'] }],
  ['E07', 'am.south', 'Yousef Barakat', 'USER', 'ACTIVE',
    { C06: ['ACCOUNT_MANAGER'], C07: ['ACCOUNT_MANAGER'], C08: ['ACCOUNT_MANAGER'], C09: ['ACCOUNT_MANAGER'], C10: ['ACCOUNT_MANAGER'] }],
  ['E08', 'support.one', 'Maya Azar', 'USER', 'ACTIVE', { C01: ['SUPPORTER'], C02: ['SUPPORTER'], C06: ['SUPPORTER'] }],
  ['E09', 'copy.one', 'Tariq Hamdan', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['COPYWRITER'], ['C09', 'C10'])],
  ['E10', 'copy.two', 'Nour Fares', 'USER', 'ACTIVE', byClients(['C01', 'C03', 'C05', 'C07'], ['COPYWRITER'])],
  ['E11', 'design.one', 'Sami Odeh', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['DESIGNER'], ['C09', 'C10'])],
  ['E12', 'design.two', 'Hala Rizk', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['DESIGNER'])],
  ['E13', 'design.three', 'Fadi Shami', 'USER', 'ACTIVE', byClients(['C02', 'C04', 'C06', 'C08'], ['DESIGNER'])],
  ['E14', 'artdir.two', 'Reem Jaber', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['ART_DIRECTOR'], ['C09', 'C10'])],
  ['E15', 'marketing.lead', 'Khaled Tannous', 'USER', 'ACTIVE', byClients(['C01', 'C04', 'C07'], ['MARKETING_MANAGER'])],
  ['E16', 'video.edit', 'Lara Haddad', 'USER', 'ACTIVE', byClients(['C02', 'C03', 'C06'], ['VIDEO_EDITOR'])],
  ['E17', 'video.shoot', 'Bassel Karam', 'USER', 'ACTIVE', byClients(['C02', 'C03', 'C06'], ['VIDEOGRAPHER'])],
  ['E18', 'dev.one', 'Ziad Mourad', 'USER', 'ACTIVE', byClients(['C04', 'C07'], ['SOFTWARE_DEVELOPER'])],
  ['E19', 'social.one', 'Joud Sabbagh', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['SOCIAL_MEDIA_MANAGER'])],
  ['E20', 'social.two', 'Celine Abboud', 'USER', 'ACTIVE', byClients(['C01', 'C02', 'C05'], ['SOCIAL_MEDIA_MANAGER'])],
  ['E21', 'sales.one', 'Hadi Nasr', 'USER', 'ACTIVE', byClients(['C01', 'C05', 'C06', 'C08'], ['SALES_AGENT'])],
  ['E22', 'multi.role', 'Rami Khalil', 'USER', 'ACTIVE', byClients(['C01', 'C02', 'C03'], ['DESIGNER', 'COPYWRITER'])],
  // A second approver, so queues can be compared and step 1 of some flows is not E04's.
  ['E23', 'approver.other', 'Mira Saad', 'USER', 'ACTIVE', byClients(ACTIVE_WORK, ['ART_DIRECTOR'])],
  ['E24', 'design.four', 'Adam Hijazi', 'USER', 'ACTIVE', byClients(['C01', 'C05', 'C07'], ['DESIGNER'])],
  ['E25', 'copy.three', 'Yara Daher', 'USER', 'ACTIVE', byClients(['C02', 'C04', 'C06', 'C08'], ['COPYWRITER'])],
  ['E26', 'video.two', 'Elias Matar', 'USER', 'ACTIVE', byClients(['C04', 'C05', 'C07'], ['VIDEO_EDITOR'])],
  ['E27', 'social.three', 'Tala Ghanem', 'USER', 'ACTIVE', byClients(['C03', 'C06', 'C08'], ['SOCIAL_MEDIA_MANAGER'])],
  // Inactive staff: they keep their history, cannot sign in.
  ['E28', 'former.design', 'Ghassan Nader', 'USER', 'INACTIVE', byClients(['C01', 'C02'], ['DESIGNER'])],
  ['E29', 'former.copy', 'Rita Sfeir', 'USER', 'INACTIVE', byClients(['C03'], ['COPYWRITER'])],
  ['E30', 'paused.social', 'Wael Habib', 'USER', 'SUSPENDED', byClients(['C04'], ['SOCIAL_MEDIA_MANAGER'])],
];

function byClients(keys, roles, extra = []) {
  return Object.fromEntries([...keys, ...extra].map((k) => [k, roles]));
}

const MIXED = [
  // Staff on one client, the client's own contact on another.
  ['M01', 'mixed.designer', 'Nadia Karam', 'USER', 'ACTIVE', { C02: ['DESIGNER'], C03: ['CLIENT_OWNER'] }],
  ['M02', 'mixed.social', 'Samer Aoun', 'USER', 'ACTIVE', { C04: ['SOCIAL_MEDIA_MANAGER'], C05: ['CLIENT_REVIEWER'] }],
];

const CLIENT_CONTACTS = [
  ...CLIENTS.map((c, i) => [`K${String(i + 1).padStart(2, '0')}`, `${c.key.toLowerCase()}.owner`,
    `Owner of ${c.name.replace(' (seed)', '')}`, 'USER', 'ACTIVE', { [c.key]: ['CLIENT_OWNER'] }]),
  // Restricted: review only, one client each.
  ['K11', 'c01.reviewer', 'Reviewer at Cedar Lane', 'USER', 'ACTIVE', { C01: ['CLIENT_REVIEWER'] }],
  ['K12', 'c02.reviewer', 'Reviewer at Northwind', 'USER', 'ACTIVE', { C02: ['CLIENT_REVIEWER'] }],
  ['K13', 'c05.reviewer', 'Reviewer at Saffron Street', 'USER', 'ACTIVE', { C05: ['CLIENT_REVIEWER'] }],
  // A former client contact: membership suspended.
  ['K14', 'c07.former', 'Former contact at Lumen', 'USER', 'ACTIVE', { 'C07!': ['CLIENT_OWNER'] }],
];

const ACCOUNTS = [...STAFF, ...MIXED, ...CLIENT_CONTACTS].map(
  ([key, local, fullName, platformRole, status, memberships]) => ({
    key,
    email: email(local),
    fullName,
    platformRole,
    status,
    kind: key.startsWith('E') ? 'STAFF' : key.startsWith('M') ? 'MIXED' : 'CLIENT',
    memberships: Object.entries(memberships).map(([client, roles]) => ({
      client: client.replace('!', ''),
      roles,
      status: client.endsWith('!') ? 'SUSPENDED' : 'ACTIVE',
    })),
  }),
);

const byKey = Object.fromEntries(ACCOUNTS.map((a) => [a.key, a]));

// ------------------------------------------------------- responsibility matrix

/** Approver resolution (U1-4): one clear approver, an ambiguous area, an empty area. */
const RESPONSIBILITIES = [
  { client: 'C01', areaKey: 'DESIGN', member: 'E04', type: 'TO_APPROVE' },
  { client: 'C01', areaKey: 'CAPTIONS', member: 'E04', type: 'TO_APPROVE' },
  { client: 'C01', areaKey: 'CAPTIONS', member: 'E23', type: 'TO_APPROVE' },
  { client: 'C01', areaKey: 'REELS', member: 'E20', type: 'TO_WORK_ON' },
  { client: 'C02', areaKey: 'DESIGN', member: 'E04', type: 'TO_APPROVE' },
  { client: 'C03', areaKey: 'DESIGN', member: 'E23', type: 'TO_APPROVE' },
];

const RESOLUTION_EXPECTATIONS = [
  { client: 'C01', taskTypes: ['DESIGN'], approver: 'E04', note: 'one TO_APPROVE holder' },
  { client: 'C01', taskTypes: ['CAPTIONS'], approver: null, note: 'two TO_APPROVE holders: ambiguous' },
  { client: 'C01', taskTypes: ['REELS'], approver: null, note: 'area has no approver' },
  { client: 'C01', taskTypes: ['DESIGN', 'CAPTIONS'], approver: null, note: 'areas disagree' },
  { client: 'C02', taskTypes: ['DESIGN'], approver: 'E04', note: 'one TO_APPROVE holder' },
  { client: 'C03', taskTypes: ['DESIGN'], approver: 'E23', note: 'a different approver per client' },
  { client: 'C04', taskTypes: ['DESIGN'], approver: null, note: 'no matrix for this client' },
];

// -------------------------------------------------------------------- tasks

const TITLES = [
  'Spring menu carousel', 'Weekend offer story set', 'Brand video cut-down', 'Landing page hero refresh',
  'Testimonial reel', 'Product launch teaser', 'Monthly newsletter header', 'Event photo selection',
  'Holiday campaign key visual', 'FAQ highlight covers', 'Google review reply pack', 'Behind-the-scenes reel',
  'Price list redesign', 'Team introduction posts', 'Ramadan greeting artwork', 'Customer story caption set',
];

const DESIGN_ROLE = 'DESIGNER';

/**
 * Who does what on a client. Chosen from the account table so every assignee
 * really is an active member with a fitting role.
 */
function crew(client) {
  const has = (key, role) => {
    const m = byKey[key].memberships.find((x) => x.client === client && x.status === 'ACTIVE');
    return byKey[key].status === 'ACTIVE' && m && m.roles.includes(role);
  };
  const pick = (role, keys) => keys.filter((k) => has(k, role));
  return {
    designers: pick('DESIGNER', ['E11', 'E12', 'E13', 'E24', 'E22', 'M01']),
    copywriters: pick('COPYWRITER', ['E09', 'E10', 'E25', 'E22']),
    social: pick('SOCIAL_MEDIA_MANAGER', ['E19', 'E20', 'E27', 'M02']),
    video: pick('VIDEO_EDITOR', ['E16', 'E26']),
    creator: pick('ACCOUNT_MANAGER', ['E06', 'E07', 'E03'])[0],
  };
}

const QUEUE_SPLIT = { C01: 14, C02: 13, C03: 12, C04: 12, C05: 12, C06: 12, C07: 10 };

/**
 * Every task, in creation order. `flow` says how far its workflow is driven;
 * `submitOrder` fixes the order in which E04's queue items are submitted, so
 * the queue's order (oldest submission first) is known in advance.
 */
function buildTasks() {
  const tasks = [];
  const counter = {};
  const add = (client, spec) => {
    counter[client] = (counter[client] || 0) + 1;
    const n = counter[client];
    const key = `${client}-T${String(n).padStart(3, '0')}`;
    const title = `${key} · ${spec.title || TITLES[(n + client.charCodeAt(2)) % TITLES.length]}`;
    const task = { key, client, title, priority: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'][n % 4], ...spec, title };
    tasks.push(task);
    return task;
  };

  // --- U1: E04's eligible queue (85), interleaved by client, C07 last.
  const queueSpecs = [];
  for (const [client, count] of Object.entries(QUEUE_SPLIT)) {
    const c = crew(client);
    for (let i = 0; i < count; i++) {
      const variant = i % 4; // 0,1 plain · 2 two-step · 3 parallel step under review
      if (variant <= 1) {
        queueSpecs.push({ client, spec: { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: c.designers[i % c.designers.length],
          approver: 'E04', dueInDays: i % 3 === 0 ? -2 : 5, flow: 'IN_REVIEW', queue: 'E04' } });
      } else if (variant === 2) {
        queueSpecs.push({ client, spec: { kind: 'STEPS', taskTypes: ['DESIGN', 'CAPTIONS'],
          steps: [
            { order: 1, people: [[c.designers[i % c.designers.length], DESIGN_ROLE]], approver: 'E04' },
            { order: 2, people: [[c.copywriters[0], 'COPYWRITER']], approver: 'E23' },
          ], dueInDays: 7, flow: 'STEP1_IN_REVIEW', queue: 'E04', liveStep: 1 } });
      } else {
        const d = c.designers;
        queueSpecs.push({ client, spec: { kind: 'STEPS', taskTypes: ['PLAN', 'DESIGN'],
          steps: [
            { order: 1, people: [[c.copywriters[0], 'COPYWRITER']], approver: 'E23' },
            { order: 2, people: [[d[0], DESIGN_ROLE], [d[1 % d.length] === d[0] ? c.copywriters[1] || c.social[0] : d[1], d[1 % d.length] === d[0] ? 'COPYWRITER' : DESIGN_ROLE]], approver: 'E04' },
          ], dueInDays: null, flow: 'STEP2_IN_REVIEW', queue: 'E04', liveStep: 2 } });
      }
    }
  }
  // Interleave C01–C06 round-robin, then C07 as a block at the end.
  const lanes = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06'].map((k) => queueSpecs.filter((q) => q.client === k));
  const ordered = [];
  for (let i = 0; ordered.length < 75; i++) for (const lane of lanes) if (lane[i]) ordered.push(lane[i]);
  ordered.push(...queueSpecs.filter((q) => q.client === 'C07'));
  ordered.forEach((q, i) => add(q.client, { ...q.spec, submitOrder: i + 1 }));

  // --- U1 negatives for E04.
  for (let i = 0; i < 3; i++) // C08: in review, then E04's membership is suspended.
    add('C08', { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: 'E11', approver: 'E04', dueInDays: 3, flow: 'IN_REVIEW', excludedFrom: 'E04', note: 'approver membership suspended' });
  for (const [client, flow] of [['C01', 'TODO'], ['C02', 'IN_PROGRESS'], ['C03', 'TODO'], ['C04', 'IN_PROGRESS'], ['C05', 'TODO'], ['C06', 'IN_PROGRESS']])
    add(client, { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: crew(client).designers[0], approver: 'E04', dueInDays: 4, flow, excludedFrom: 'E04', note: 'not submitted yet' });
  for (const client of ['C01', 'C02', 'C03']) // E04 approves step 2; step 1 is with E23.
    add(client, { kind: 'STEPS', taskTypes: ['DESIGN'], steps: [
      { order: 1, people: [[crew(client).designers[0], DESIGN_ROLE]], approver: 'E23' },
      { order: 2, people: [[crew(client).copywriters[0], 'COPYWRITER']], approver: 'E04' },
    ], dueInDays: 6, flow: 'STEP1_IN_REVIEW', queue: 'E23', excludedFrom: 'E04', note: 'E04 approves a later step' });
  for (const client of ['C04', 'C05'])
    add(client, { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: crew(client).designers[0], approver: 'E04', dueInDays: 9, flow: 'DRAFT', excludedFrom: 'E04', note: 'draft' });
  for (const client of ['C02', 'C06'])
    add(client, { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: crew(client).designers[0], approver: 'E04', dueInDays: 2, flow: 'CANCELED_IN_REVIEW', excludedFrom: 'E04', note: 'cancelled while in review' });
  for (const client of ['C01', 'C02', 'C03', 'C04', 'C05'])
    add(client, { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: crew(client).designers[1] || crew(client).designers[0], approver: 'E04', dueInDays: -10, flow: 'APPROVED', excludedFrom: 'E04', note: 'approved by E04' });
  for (const client of ['C06', 'C07'])
    add(client, { kind: 'PLAIN', taskTypes: ['DESIGN'], assignee: crew(client).designers[0], approver: 'E04', dueInDays: 1, flow: 'CHANGES_REQUESTED', excludedFrom: 'E04', note: 'changes requested by E04' });

  // --- E23's own queue (12 plain, for comparison).
  ACTIVE_WORK.slice(0, 6).forEach((client, i) => {
    for (let j = 0; j < 2; j++)
      add(client, { kind: 'PLAIN', taskTypes: ['CAPTIONS'], assignee: crew(client).copywriters[j % crew(client).copywriters.length], approver: 'E23', dueInDays: 3 + j, flow: 'IN_REVIEW', queue: 'E23' });
  });

  // --- Workload variety until ~300 tasks.
  const flows = [
    ['OVERDUE_TODO', 25], ['OVERDUE_IN_PROGRESS', 15], ['BLOCKED', 12], ['NO_DUE_TODO', 20], ['UPCOMING_TODO', 25],
    ['UPCOMING_IN_PROGRESS', 20], ['DONE_NO_APPROVER', 25], ['PARALLEL_STEP1', 14], ['MULTI_STEP_DONE', 8], ['DRAFT_PLAIN', 6], ['CANCELED', 6],
  ];
  const workClients = [...ACTIVE_WORK, 'C09', 'C10'];
  let w = 0;
  for (const [flow, count] of flows) {
    for (let i = 0; i < count; i++, w++) {
      const client = workClients[w % workClients.length];
      const c = crew(client);
      const doer = [...c.designers, ...c.copywriters, ...c.social, ...c.video][w % (c.designers.length + c.copywriters.length + c.social.length + c.video.length)];
      const due = { OVERDUE_TODO: -(1 + (i % 9)), OVERDUE_IN_PROGRESS: -(2 + (i % 5)), BLOCKED: i % 2 ? 4 : -1, NO_DUE_TODO: null,
        UPCOMING_TODO: 2 + (i % 20), UPCOMING_IN_PROGRESS: 1 + (i % 10), DONE_NO_APPROVER: -(i % 15), PARALLEL_STEP1: 5 + (i % 6),
        MULTI_STEP_DONE: -(5 + i), DRAFT_PLAIN: 10, CANCELED: 3 }[flow];
      if (flow === 'PARALLEL_STEP1' || flow === 'MULTI_STEP_DONE') {
        const two = c.designers.length > 1 ? [[c.designers[0], DESIGN_ROLE], [c.designers[1], DESIGN_ROLE]] : [[c.designers[0], DESIGN_ROLE], [c.copywriters[0], 'COPYWRITER']];
        // One person may hold a role only once per task (unique task/user/role).
        const used = new Set(two.map(([k, r]) => `${k}:${r}`));
        const next = [[c.social[0], 'SOCIAL_MEDIA_MANAGER'], ...c.copywriters.map((k) => [k, 'COPYWRITER']), [c.creator, 'ACCOUNT_MANAGER']]
          .find(([k, r]) => k && !used.has(`${k}:${r}`));
        add(client, { kind: 'STEPS', taskTypes: ['PLAN', 'CAPTIONS'], steps: [
          { order: 1, people: two, approver: flow === 'MULTI_STEP_DONE' ? (['C09', 'C10'].includes(client) ? 'E14' : 'E23') : null },
          { order: 2, people: [next], approver: null },
        ], dueInDays: due, flow: flow === 'PARALLEL_STEP1' ? (i % 2 ? 'STEP1_ONE_SUBMITTED' : 'STEP1_STARTED') : 'ALL_DONE' });
      } else {
        // Work closed by its doer must not touch an area whose matrix names an
        // approver (C01–C03 DESIGN): the server would add one at creation.
        const type = flow === 'DONE_NO_APPROVER' ? ['PLAN', 'PHOTO_SHOOT', 'OTHER'][w % 3] : ['DESIGN', 'CAPTIONS', 'REELS', 'PLAN', 'OTHER'][w % 5];
        add(client, { kind: 'PLAIN', taskTypes: [type], ...(type === 'OTHER' ? { customTaskType: 'Client errand' } : {}), assignee: doer,
          approver: null, dueInDays: due, flow });
      }
    }
  }
  return tasks;
}

const TASKS = buildTasks();

// ------------------------------------------------------- content, CRM, reports

const CONTENT = ACTIVE_WORK.concat(['C09', 'C10']).map((client, i) => ({
  client,
  plan: { title: `${client} · December content plan`, month: 12, year: 2026, goal: 'Seasonal awareness and bookings' },
  posts: [
    { title: `${client} · Seasonal carousel`, contentType: 'CAROUSEL', platform: 'INSTAGRAM', flow: 'DRAFT' },
    { title: `${client} · Offer reel`, contentType: 'REEL', platform: 'TIKTOK', flow: 'READY_FOR_CLIENT' },
    // Change requests reach the client's copywriters; the UX-18 recipient is
    // one on C01–C05, so those clients only get approvals.
    { title: `${client} · Customer story`, contentType: 'POST', platform: 'FACEBOOK', flow: i >= 5 && i % 2 === 0 ? 'CHANGES_REQUESTED' : 'APPROVED' },
    { title: `${client} · Team spotlight`, contentType: 'POST', platform: 'LINKEDIN', flow: i % 3 === 0 ? 'PUBLISHED' : 'DRAFT' },
  ],
  campaign: { name: `${client} · Winter campaign`, objective: ['AWARENESS', 'LEADS', 'SALES', 'LAUNCH'][i % 4],
    startDate: '2026-12-01', endDate: '2027-01-31', budget: 1500 + i * 250, currency: 'USD', status: ['ACTIVE', 'DRAFT', 'PAUSED', 'COMPLETED'][i % 4] },
  leads: [0, 1, 2].map((j) => ({
    name: `Lead ${client}-${j + 1}`, email: `lead.${client.toLowerCase()}.${j + 1}@${DOMAIN}`, phone: `+000 555 02${i}${j}`,
    source: ['INSTAGRAM', 'WEBSITE', 'REFERRAL'][j], interestedService: 'Social media management',
    status: ['NEW', 'INTERESTED', j === 2 && i % 2 ? 'WON' : 'CONTACTED'][j],
  })),
  report: { month: 11, year: 2026, notes: 'Synthetic monthly report' },
}));

// -------------------------------------------------------- UX-18 notifications

const NOTIFY_CLIENTS = ['C01', 'C02', 'C03', 'C04', 'C05'];
const UNREAD_ON_FIRST_PAGE = new Set([3, 11, 19]);

/**
 * 120 notifications for E05, newest first (index 1 = newest). Written with
 * fixed ids and one-minute steps so their order — and so every page — is
 * fixed. Shaped to expose filtering done in the browser on one page:
 *   page 1 (1–25) holds 3 unread, nothing from C05 and no change request;
 *   the server holds 40 unread, 18 from C05 and 12 change requests.
 */
function buildNotifications() {
  const out = [];
  let c05 = 0;
  let changes = 0;
  for (let i = 1; i <= 120; i++) {
    let client = NOTIFY_CLIENTS[i % 4]; // C01–C04 by default
    if (i >= 61 && i % 3 === 0 && c05 < 18) { client = 'C05'; c05++; }
    let type = ['TASK_ASSIGNED', 'TASK_COMMENTED', 'TASK_STATUS_CHANGED', 'TASK_APPROVED', 'TASK_STARTED'][i % 5];
    if (i >= 30 && i % 7 === 2 && changes < 12) { type = 'TASK_CHANGES_REQUESTED'; changes++; }
    const unread = i <= 25 ? UNREAD_ON_FIRST_PAGE.has(i) : (i % 3 === 1 || i % 11 === 0) ;
    out.push({ index: i, key: `UX18-N${String(i).padStart(3, '0')}`, id: uuidv5(`${DATASET_VERSION}:ux18:${i}`), client, type, unread });
  }
  // Exactly 40 unread: trim or extend deterministically from the oldest end.
  let unreadCount = out.filter((n) => n.unread).length;
  for (let i = out.length - 1; unreadCount > 40 && i >= 25; i--) if (out[i].unread) { out[i].unread = false; unreadCount--; }
  for (let i = out.length - 1; unreadCount < 40 && i >= 25; i--) if (!out[i].unread) { out[i].unread = true; unreadCount++; }
  return out;
}

const NOTIFICATIONS = buildNotifications();

// ------------------------------------------------------------- expectations

function expected() {
  const queue = TASKS.filter((t) => t.queue === 'E04' && t.submitOrder).sort((a, b) => a.submitOrder - b.submitOrder);
  const perClient = {};
  for (const t of queue) perClient[t.client] = (perClient[t.client] || 0) + 1;
  const pageOf = (i, limit) => Math.floor(i / limit) + 1;
  const n = NOTIFICATIONS;
  const list = (rows) => ({ total: rows.length, firstPage: rows.slice(0, 25).map((r) => r.id), firstPageKeys: rows.slice(0, 25).map((r) => r.key) });
  const firstPage = n.slice(0, 25);
  return {
    datasetVersion: DATASET_VERSION,
    backendCommit: '8666b5b7f960d85eb93932c97bcfaae5dd4a2d16',
    note: 'Task and client ids are created by the server; they are referred to here by seed key (the prefix of every seeded task title) and client name. Notification ids are fixed.',
    U1: {
      approver: { key: 'E04', email: byKey.E04.email },
      globalQueue: {
        endpoint: 'GET /api/me/approval-queue',
        total: queue.length,
        order: queue.map((t) => t.key),
        pages: { limit: 25, count: Math.ceil(queue.length / 25) },
        perClientTotals: perClient,
        clientEntirelyBeyondFirstPage: { client: 'C07', positions: queue.map((t, i) => (t.client === 'C07' ? i + 1 : null)).filter(Boolean),
          pages: [...new Set(queue.map((t, i) => (t.client === 'C07' ? pageOf(i, 25) : null)).filter(Boolean))] },
      },
      perClientQueues: {
        endpoint: 'GET /api/companies/:companyId/tasks/approval-queue',
        totals: perClient,
        equivalence: 'For each client, the per-client list equals the global list filtered to that client, in the same order; their totals add up to the global total.',
      },
      stepIdentity: queue.filter((t) => t.kind === 'STEPS').map((t) => ({ key: t.key, liveStep: t.liveStep, stepStatus: 'IN_REVIEW', stepApprover: 'E04',
        people: t.steps.find((s) => s.order === t.liveStep).people.map(([k]) => k) })),
      excludedFromE04: TASKS.filter((t) => t.excludedFrom === 'E04').map((t) => ({ key: t.key, reason: t.note })),
      otherApprover: { key: 'E23', total: TASKS.filter((t) => t.queue === 'E23').length },
      approverResolution: RESOLUTION_EXPECTATIONS,
      emptyStates: [
        { account: 'E05', endpoint: 'GET /api/me/approval-queue', total: 0 },
        { account: 'K01', endpoint: 'GET /api/me/approval-queue', total: 0 },
      ],
      authorization: [
        { account: 'E04', request: 'GET /api/companies/{C08}/tasks/approval-queue', status: 403, why: 'membership suspended' },
        { account: 'E04', request: 'GET /api/companies/{C09}/tasks', status: 403, why: 'not a member' },
        { account: 'K01', request: 'GET /api/companies/{C01}/tasks/approval-queue', status: 403, why: 'client contacts have no internal queue' },
        { account: 'K01', request: 'GET /api/companies/{C02}/tasks', status: 403, why: 'another client' },
        { account: 'K11', request: 'GET /api/companies/{C02}/tasks', status: 403, why: 'restricted reviewer, another client' },
        { account: 'M01', request: 'GET /api/companies/{C02}/tasks/approval-queue', status: 200, why: 'staff on C02' },
        { account: 'M01', request: 'GET /api/companies/{C03}/tasks/approval-queue', status: 403, why: 'client contact on C03' },
        { account: 'K14', request: 'GET /api/companies/{C07}/tasks', status: 403, why: 'client membership suspended' },
        { account: 'E28', request: 'POST /api/auth/login', status: 401, why: 'inactive account (ACCOUNT_DISABLED)' },
        { account: 'E30', request: 'POST /api/auth/login', status: 401, why: 'suspended account (ACCOUNT_DISABLED)' },
      ],
    },
    UX18: {
      recipient: { key: 'E05', email: byKey.E05.email },
      endpoint: 'GET /api/notifications',
      unreadCountEndpoint: 'GET /api/notifications/unread-count',
      ids: n.map((x) => ({ index: x.index, key: x.key, id: x.id, client: x.client, type: x.type, unread: x.unread })),
      scenarios: {
        all: list(n),
        unread: list(n.filter((x) => x.unread)),
        read: list(n.filter((x) => !x.unread)),
        clientC05: list(n.filter((x) => x.client === 'C05')),
        typeChangesRequested: list(n.filter((x) => x.type === 'TASK_CHANGES_REQUESTED')),
        unreadClientC05: list(n.filter((x) => x.unread && x.client === 'C05')),
      },
      unreadCount: n.filter((x) => x.unread).length,
      firstPageOnly: {
        explanation: 'What a browser that filters only the first page (limit 25) would show.',
        unread: firstPage.filter((x) => x.unread).length,
        clientC05: firstPage.filter((x) => x.client === 'C05').length,
        typeChangesRequested: firstPage.filter((x) => x.type === 'TASK_CHANGES_REQUESTED').length,
      },
    },
    counts: {
      clients: CLIENTS.length,
      accounts: ACCOUNTS.length,
      staff: ACCOUNTS.filter((a) => a.kind === 'STAFF').length,
      tasks: TASKS.length,
      notificationsForE05: n.length,
    },
  };
}

function manifest() {
  return {
    datasetVersion: DATASET_VERSION,
    backendCommit: '8666b5b7f960d85eb93932c97bcfaae5dd4a2d16',
    emailDomain: DOMAIN,
    passwords: 'All seeded accounts use the password supplied in SEED_ACCOUNT_PASSWORD at run time. It is never written to any file or log.',
    clients: CLIENTS.map(({ key, name, industry, city, finalStatus }) => ({ key, name, industry, city, finalStatus })),
    accounts: ACCOUNTS,
    responsibilities: RESPONSIBILITIES,
    coverage: {
      platformRoles: [...new Set(ACCOUNTS.map((a) => a.platformRole))].concat('SUPER_ADMIN (bootstrap, preserved)'),
      membershipRoles: [...new Set(ACCOUNTS.flatMap((a) => a.memberships.flatMap((m) => m.roles)))].sort(),
      accountStatuses: [...new Set(ACCOUNTS.map((a) => a.status))],
      membershipStatuses: [...new Set(ACCOUNTS.flatMap((a) => a.memberships.map((m) => m.status)))],
      clientStatuses: [...new Set(CLIENTS.map((c) => c.finalStatus))],
    },
    designated: { approver: 'E04', notificationRecipient: 'E05', secondApprover: 'E23' },
    taskFlows: Object.entries(TASKS.reduce((acc, t) => ((acc[t.flow] = (acc[t.flow] || 0) + 1), acc), {})).map(([flow, count]) => ({ flow, count })),
  };
}

module.exports = { DOMAIN, DATASET_VERSION, CLIENTS, ACCOUNTS, RESPONSIBILITIES, TASKS, CONTENT, NOTIFICATIONS, uuidv5, expected, manifest, byKey };

if (require.main === module) {
  const what = process.argv[2];
  const out = what === 'expected' ? expected() : what === 'manifest' ? manifest() : null;
  if (!out) { console.error('usage: node dataset.js manifest|expected'); process.exit(2); }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
