import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Finance, Product Owner decisions OD-11 and OD-14 (10 December 2026).
 *
 * - Cashboxes gain the status PENDING_APPROVAL: a proposed cashbox is not
 *   operational until an independent FM or GM approves it.
 * - One live cashbox (active or pending) per unit and currency, so approving
 *   a proposal can never create a second active box.
 * - Role assignments keep their grant and revoke reasons.
 *
 * Schema only. No existing row is changed: cashboxes created ACTIVE before
 * this release stay ACTIVE (see the release notes for the inventory query).
 * Idempotent. The new enum value is not used in this transaction (Postgres
 * forbids that); the index predicate is written against INACTIVE for that
 * reason.
 */
export class FinanceAccessPolicy1791300000000 implements MigrationInterface {
  name = 'FinanceAccessPolicy1791300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "cashboxes_status_enum" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL'`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_cashboxes_active_unit_currency"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_cashboxes_live_unit_currency"
      ON "cashboxes" ("unit_id", "currency_code") WHERE "status" <> 'INACTIVE'
    `);

    await queryRunner.query(`
      ALTER TABLE "finance_role_assignments"
        ADD COLUMN IF NOT EXISTS "grant_reason" text,
        ADD COLUMN IF NOT EXISTS "revoke_reason" text
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "finance_role_assignments"
        DROP COLUMN IF EXISTS "revoke_reason",
        DROP COLUMN IF EXISTS "grant_reason"
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_cashboxes_live_unit_currency"`,
    );
    // Pending proposals cannot stay in a type without their value.
    await queryRunner.query(
      `UPDATE "cashboxes" SET "status" = 'INACTIVE' WHERE "status"::text = 'PENDING_APPROVAL'`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_cashboxes_active_unit_currency"
      ON "cashboxes" ("unit_id", "currency_code") WHERE "status" = 'ACTIVE'
    `);
    // Postgres cannot drop an enum value; PENDING_APPROVAL stays unused.
  }
}
