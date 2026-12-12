-- Finance records created before OD-11 / OD-14 that need a decision.
-- Read-only: the transaction is opened READ ONLY and rolled back. Run it on
-- an environment where finance was used, and report the result privately.
--
--   psql "$DATABASE_URL" -f scripts/audits/finance-od11-od14-inventory.sql

BEGIN TRANSACTION READ ONLY;

-- 1. Cashboxes ACTIVE with an opening balance never approved (Sprint 01
--    created every cashbox ACTIVE). They are not operational until an
--    independent FM or GM approves them with approve-opening.
SELECT c.id, u.code AS unit, c.currency_code, c.name, c.status, c.opening_status,
       c.created_at
  FROM cashboxes c
  JOIN financial_units u ON u.id = c.unit_id
 WHERE c.status = 'ACTIVE' AND c.opening_status = 'PENDING_APPROVAL'
 ORDER BY c.created_at;

-- 2. Cashboxes approved and inactive. Reactivation waits for the obligation
--    checks of Sprint 03.
SELECT c.id, u.code AS unit, c.currency_code, c.name, c.opening_approved_at
  FROM cashboxes c
  JOIN financial_units u ON u.id = c.unit_id
 WHERE c.status = 'INACTIVE' AND c.opening_status = 'APPROVED'
 ORDER BY c.created_at;

-- 3. General Manager assignments held for one unit. OD-14 makes GM global
--    only; these carry no role-assignment authority any more. Decide: revoke,
--    or revoke and re-grant globally (Super Admin, with a reason).
SELECT a.id, usr.email, fu.code AS unit, a.granted_at
  FROM finance_role_assignments a
  JOIN users usr ON usr.id = a.user_id
  JOIN financial_units fu ON fu.id = a.unit_id
 WHERE a.role = 'GENERAL_MANAGER' AND a.unit_id IS NOT NULL AND a.revoked_at IS NULL;

-- 4. Active assignments held by accounts that are no longer active, or by
--    client contacts. Their access is already denied; revoke for the record.
SELECT a.id, usr.email, usr.status, a.role, a.unit_id
  FROM finance_role_assignments a
  JOIN users usr ON usr.id = a.user_id
 WHERE a.revoked_at IS NULL
   AND (usr.status <> 'ACTIVE'
        OR (usr.platform_role = 'USER'
            AND EXISTS (SELECT 1 FROM company_memberships m
                         WHERE m.user_id = usr.id AND m.status = 'ACTIVE')
            AND NOT EXISTS (
              SELECT 1 FROM company_memberships m
              CROSS JOIN LATERAL unnest(
                CASE WHEN cardinality(m.roles) > 0 THEN m.roles::text[]
                     ELSE ARRAY[m.role::text] END) AS r(role)
               WHERE m.user_id = usr.id AND m.status = 'ACTIVE'
                 AND r.role NOT IN ('CLIENT_OWNER', 'CLIENT_REVIEWER'))));

-- 5. Active global General Managers. There must be at least one.
SELECT a.id, usr.email, usr.status, a.granted_at
  FROM finance_role_assignments a
  JOIN users usr ON usr.id = a.user_id
 WHERE a.role = 'GENERAL_MANAGER' AND a.unit_id IS NULL AND a.revoked_at IS NULL;

ROLLBACK;
