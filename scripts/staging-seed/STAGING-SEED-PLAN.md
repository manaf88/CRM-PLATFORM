# Staging synthetic data package — plan, operation and evidence

| | |
|---|---|
| Dataset | `staging-seed-v1` |
| Backend baseline | `8666b5b7f960d85eb93932c97bcfaae5dd4a2d16` (the image running on staging). Not based on any Finance commit. |
| Target | `crm_staging` only, `NODE_ENV=staging` |
| Status | Built and tested on a disposable copy of the staging schema. **Not executed on the staging server.** |

## 1. Contents

| File | Deliverable | What it is |
|---|---|---|
| `STAGING-SEED-PLAN.md` | 1, 6, 7, 8 | This document: approach, scenarios, safety, configuration, how to run and reset, test evidence |
| `seed-runner.js` | 2 | The seed runner, for the pinned image |
| `dataset.js` | 2 | The dataset as data. Deterministic: no randomness, no clock. Produces both manifests below |
| `seed-manifest.json` | 3 | Every synthetic account with its platform role, status and memberships; the clients; the responsibility matrix; coverage summary |
| `expected-results.json` | 4 | U1 and UX-18 expectations: queue order, per-client totals, step identity, exclusions, authorization outcomes, notification ids, totals and unread counts per scenario |
| `verify.js` | 5 | Read-only HTTP verification against `expected-results.json`; writes `verify-report.json` |
| `reset.js` | 6 | Separately controlled reset: dry run by default, deletes only seeded records |

Regenerate the manifests after any change to `dataset.js`:
`node dataset.js manifest > seed-manifest.json` and `node dataset.js expected > expected-results.json`.

## 2. Approach and why

**Records are written through the application's own services, not the HTTP API and not raw SQL.**
`seed-runner.js` starts the application from the image's own `dist/` (a NestJS application
context, no HTTP listener) and calls `UsersService`, `CompaniesService`, `MembershipsService`,
`TasksService`, `PostApprovalsService` and the others with the acting user. Every workflow rule
is the deployed code's: step order, who may submit or approve, membership checks, the
responsibility matrix, the archived/inactive client lock. The dataset was corrected four times
while building it because those rules refused something (an `OTHER` type without a label, the
matrix adding an approver, a person twice in one role, a step approver from another client).
Going through HTTP would apply the same rules, but 46 sign-ins at the sign-in limit (5 per
minute) and the per-route limit would stretch one run to well over 10 minutes and need
credentials for every acting account.

The application context runs its start-up the same way the API does (migrations are already
applied, so that is a no-op). Its scheduled jobs are stopped as soon as it starts: the API
container already runs them.

**Two narrow exceptions write SQL directly, and are justified:**

1. **UX-18 notifications (120 rows).** The API cannot create a notification with a chosen id
   or time, and the bell orders by `created_at` alone. Generated in a burst, many would share a
   timestamp and the page boundaries would differ from run to run. They are written with fixed
   ids (UUID v5) and one minute apart, each pointing at a real seeded task of a client the
   recipient belongs to. Invariants checked after the run: every row is on a client the
   recipient is a member of, and the recipient has no notifications from any other source.
2. **Reset.** There is no API to delete users. `reset.js` deletes only seeded clients (exact
   name **and** created by the seed's own Super Admin) and seeded accounts (exact e-mail
   addresses), in one transaction, and rolls back if any other account, client or Super Admin
   would change.

**Domain invariants checked after every run** (the runner fails if any is violated):
a stepped task's own status and approver mirror its live step; nothing in review lacks an
approver or a submission time; every finished task has a completion time; no step has two
approvers; every assignee is a member of the client; the UX-18 constraints above; the bootstrap
administrator's e-mail, status, role and password hash are unchanged. Each task's final status
is also compared with the status its flow should produce.

## 3. The dataset

**Clients (10)**: fictional names, all suffixed `(seed)`; website and phone fictional.
C01–C08 active, **C09 archived**, **C10 inactive** (their records are created first; the status
is set last, as in real life).

**Accounts (46)**, all `@seed.staging.example.test` (reserved test domain), one password from
`SEED_ACCOUNT_PASSWORD`:

| Group | Count | Notes |
|---|---|---|
| Staff (employees) | 30 | 1 Super Admin (`super.admin`), 2 Agency Admins, 27 users; **2 inactive** (`former.design`, `former.copy`), **1 suspended** (`paused.social`) |
| Mixed staff/client | 2 | `mixed.designer`: DESIGNER on C02 and CLIENT_OWNER on C03; `mixed.social`: SOCIAL_MEDIA_MANAGER on C04 and CLIENT_REVIEWER on C05 |
| Client-only | 14 | an owner per client; restricted reviewers on C01, C02, C05; a former C07 contact whose membership is suspended |

Every platform role (USER, AGENCY_ADMIN, SUPER_ADMIN; the bootstrap Super Admin is kept as is)
and all 13 membership roles are covered; membership statuses ACTIVE and SUSPENDED; 145 memberships.

**Designated accounts**

| Key | Account | Purpose |
|---|---|---|
| E04 | `approver.queue@…` | U1 approver: 85 eligible approvals across C01–C07; also holds a suspended membership on C08 |
| E23 | `approver.other@…` | second approver (15 items) for comparison |
| E05 | `notify.inbox@…` | UX-18 recipient: exactly 120 notifications; never in any task flow |

**Tasks (296)**, by flow (seed key = the prefix of the title, e.g. `C03-T007 · …`):

| Flow | Count | Flow | Count |
|---|---|---|---|
| Plain, in review | 60 | Overdue, to do / in progress | 25 / 15 |
| Step 1 in review | 23 | Blocked | 12 |
| Step 2 (parallel) in review | 20 | No due date | 20 |
| Approved / changes requested | 5 / 2 | Upcoming, to do / in progress | 25 / 20 |
| To do / in progress with an approver | 3 / 3 | Done without approver | 25 |
| Drafts | 2 + 6 | Parallel step 1 started / one of two handed in | 7 / 7 |
| Cancelled (in review / other) | 2 / 6 | Two-step flow fully done | 8 |

Due dates are relative to the day of the run (overdue = 1–15 days before, upcoming = 1–22 days after).

**Content and CRM**: per client one content plan (December 2026), 4 posts (draft, ready for
client, approved or changes requested, published or draft), one campaign (draft/active/paused/
completed), 3 leads (new, interested, contacted or won), one November monthly report.
**Responsibility matrix**: C01 DESIGN → E04; C01 CAPTIONS → E04 and E23 (ambiguous); C01 REELS
(no approver); C02 DESIGN → E04; C03 DESIGN → E23; C04 none.

## 4. U1 scenarios

| # | Scenario | What the data provides | Checked by `verify.js` |
|---|---|---|---|
| 1 | Global vs per-client queue equivalence | 85 items for E04 across 7 clients | per-client list = global list filtered to that client, same order; totals add up (85) |
| 2 | Task and review-step identity | 40 stepped items: 20 in review at step 1, 20 at a parallel step 2 with two people | the task's status/approver equal the live step's; step status IN_REVIEW; people and hand-in count |
| 3 | Pagination | 85 items = 4 pages of 25; **C07's 10 items are positions 76–85: page 4 only** | no overlap, full coverage, order |
| 4 | Eligibility and approver resolution | 23 tasks with E04 as approver that must **not** appear (not submitted, E04 on a later step, drafts, cancelled, approved, changes requested, suspended client); matrix cases above | none leak; `resolve-approver` answers per case with its reason |
| 5 | AGENCY and CLIENT workspace isolation | mixed and client-only accounts | `/me/memberships` workspaces; mixed account gets the internal queue only on its staff client |
| 6 | Negative authorization | other client, client contact, suspended membership, inactive and suspended accounts | 403 / 401 as listed in `expected-results.json` |
| 7 | Unauthorized client exclusion | E04's 3 in-review tasks on C08 after the membership was suspended | absent from the global queue; C08 per-client queue 403 |
| 8 | Counts and empty states | E05 and a client owner have no approvals; E23 has 15 | total 0 with an empty list; E23 sees only its own |
| 9 | Client switching and Undo | 7 clients with items; every item can be approved or returned by E04 | data support only: switching and Undo are frontend behaviour. An approval that is not undone consumes an item — re-seed after such a test (section 7) |
| 10 | Stable datasets | fixed order by submission time; idempotent runs | a second read returns the same queue |

## 5. UX-18 scenarios (recipient E05, 120 notifications, ids in `expected-results.json`)

`UX18-N001` is the newest. Page size 25.

| Scenario | Request | Server total | First page (by key) | Filtering page 1 only would show |
|---|---|---|---|---|
| All | `GET /api/notifications` | 120 | N001–N025 | — |
| Unread | `?readStatus=UNREAD` | **40** | N003, N011, N019, then N028 … | **3** |
| Read | `?readStatus=READ` | 80 | N001, N002, N004 … | 22 |
| One client (C05) | `?companyId=<C05>` | **18** | N063, N066, N069 … | **0** |
| One type | `?type=TASK_CHANGES_REQUESTED` | **12** | N030, N037, N044 … | **0** |
| Unread on C05 | `?readStatus=UNREAD&companyId=<C05>` | 2 | N066, N099 | 0 |
| Unread count | `GET /api/notifications/unread-count` | **40** | — | — |

A frontend that filters only the page it loaded shows 3 unread, nothing for C05 and no change
request, while the server holds 40, 18 and 12. The exact id of every notification, its position,
client, type and read state are listed under `UX18.ids` in `expected-results.json`.

## 6. Safety controls

The runner **refuses to start** unless all of these hold (each was tested, section 9):
`NODE_ENV=staging`; `DATABASE_NAME=crm_staging`; `SEED_TARGET_DATABASE=crm_staging` given by the
operator; the database actually connected is `crm_staging` (checked on a raw connection
**before** the application starts); it has exactly the 15 migrations of 8666b5b; a bootstrap
Super Admin exists; `AI_PROVIDER=mock` and no `AI_API_KEY`; no `SMTP_HOST`, `SMTP_USER` or
`SMTP_PASSWORD`; `SEED_ACCOUNT_PASSWORD` of at least 12 characters.

- It never connects to production and loads no production credentials or data: it uses only the
  staging container's environment.
- No e-mail, webhook or external notification: SMTP must be absent (mail is then written to the
  log by the application), no automation rules are created, the AI provider must be the mock.
- Identities use the reserved domain `seed.staging.example.test`; names, phones and sites are fictional.
- The bootstrap administrator is never modified (fingerprint compared before and after).
- Idempotent: every record is looked up by its natural key first (e-mail, client name, the task's seed key, titles); a second run creates nothing.
- Nothing unrelated is deleted by the seed; the reset is a separate script with its own confirmation.
- The password is read from the environment, hashed with argon2id like the application does, and never printed or written.

## 7. How to run (on the staging server, when authorised)

Requirements: the running staging stack (`crm-staging`) with the pinned image; the API service's
environment as deployed (`NODE_ENV=staging`, `DATABASE_NAME=crm_staging`, `AI_PROVIDER=mock`, no
SMTP). Nothing to install: the scripts are plain JavaScript and use the image's own
`node_modules` (`pg`, `argon2`, `typeorm`, `@nestjs/*`). Node 18 or newer (for `fetch` in `verify.js`).

```sh
cd /opt/crm-platform-staging
API=$(docker compose -p crm-staging ps -q <api-service>)       # the API container
docker cp scripts/staging-seed "$API":/tmp/staging-seed

read -rs SEED_ACCOUNT_PASSWORD && export SEED_ACCOUNT_PASSWORD   # typed, not echoed, not in history

# 1. seed (run from the application root inside the container: the directory holding dist/)
docker compose -p crm-staging exec -e SEED_TARGET_DATABASE=crm_staging -e SEED_ACCOUNT_PASSWORD \
  <api-service> node /tmp/staging-seed/seed-runner.js

# 2. verify over HTTP, from inside the container (no public exposure needed)
docker compose -p crm-staging exec -e SEED_ACCOUNT_PASSWORD -e SEED_API_BASE=http://localhost:3000/api \
  <api-service> node /tmp/staging-seed/verify.js
docker cp "$API":/tmp/staging-seed/verify-report.json ./verify-report.json
```

If the container's working directory is not the application root, add `-e SEED_APP_ROOT=<dir holding dist/>`.
Expected output: the runner ends with `OK: all invariants hold`; verify ends with `53 passed, 0 failed`.
`verify.js` waits out the sign-in rate limit, so it takes 2–3 minutes.

**Reset** (removes seeded clients and accounts and everything inside the seeded clients, including
records testers added there):

```sh
# dry run: shows the counts, changes nothing
docker compose -p crm-staging exec -e SEED_RESET_CONFIRM=crm_staging <api-service> node /tmp/staging-seed/reset.js
# delete
docker compose -p crm-staging exec -e SEED_RESET_CONFIRM=crm_staging -e SEED_RESET_APPLY=yes \
  <api-service> node /tmp/staging-seed/reset.js
```

For a clean test cycle: reset (apply), then seed. A seed run that reports a problem should be
followed by reset and a new seed: archived and inactive clients refuse new work, so a half-done
run cannot be completed in place.

## 8. Behaviour to expect on staging over time

- The API's review-ageing job notifies E04 and E23 (24 h) and the account managers (48 h) about
  items left in review. E05 is neither, so the UX-18 figures do not change.
- Overdue and upcoming are relative to the day of the run; an "upcoming" task becomes overdue as
  days pass. U1 and UX-18 expectations do not depend on dates.
- Any approve, return or cancel during testing changes the queue: re-seed (reset, then seed) before a measured run.
- Observation (not changed here): the notification list orders by `created_at` only, without a
  tie-breaker. Notifications created in the same millisecond by the application can swap places
  between pages. The seeded UX-18 set avoids this by construction.

## 9. Test evidence (disposable database, 15 December 2026)

Environment: embedded PostgreSQL 16 on the workstation; database `crm_staging` built exactly as
staging: production schema (`1501c60`), then the `8666b5b` build started on it and applied its
15 migrations and the bootstrap Super Admin → **15 migrations, 44 tables, 1 Super Admin, 0 clients**.
The runner was executed from the `8666b5b` build, `NODE_ENV=staging`, `AI_PROVIDER=mock`, no SMTP.

| Step | Result |
|---|---|
| Run 1 (empty database) | created 46 accounts, 10 clients, 145 memberships, 296 tasks, 10 plans, 40 posts, 10 campaigns, 30 leads, 10 reports, 120 notifications, 6 responsibilities; 2 memberships suspended, 3 accounts deactivated, 2 clients archived/inactive — **10 s, all invariants hold** |
| Run 2 (same database) | **created nothing**, everything found — 3 s, all invariants hold |
| `verify.js` against the `8666b5b` API | **53 passed, 0 failed** |
| `reset.js` without confirmation | refused |
| `reset.js` dry run (with a non-seed client and account added first) | counts shown, rolled back |
| `reset.js` apply | 48 → 2 accounts, 11 → 1 clients; bootstrap admin and the non-seed records kept |
| Run 3 after reset, then `verify.js` | created everything again; **53 passed, 0 failed** |
| Guards | refused: `NODE_ENV=production`; another database; no target confirmation; SMTP configured; AI provider not mock; short password; database with 14 migrations |

Not done, as instructed: nothing was executed against the staging server, the production
checkout, the production database or any server infrastructure.
