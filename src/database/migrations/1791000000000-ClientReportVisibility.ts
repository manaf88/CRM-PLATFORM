import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * D-2: a report reaches the client only once somebody at the agency marks it
 * client visible. Generated alone is not enough, so every existing report
 * starts hidden from clients.
 *
 * Additive and idempotent: rollback leaves the columns unused.
 */
export class ClientReportVisibility1791000000000 implements MigrationInterface {
  name = 'ClientReportVisibility1791000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "reports"
      ADD COLUMN IF NOT EXISTS "client_visible" boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "client_visible_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "client_visible_by_id" uuid
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint c
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum = ANY (c.conkey)
          WHERE c.conrelid = 'reports'::regclass
            AND c.contype = 'f'
            AND a.attname = 'client_visible_by_id'
        ) THEN
          ALTER TABLE "reports"
          ADD CONSTRAINT "FK_reports_client_visible_by"
          FOREIGN KEY ("client_visible_by_id") REFERENCES "users" ("id")
          ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "reports"
      DROP CONSTRAINT IF EXISTS "FK_reports_client_visible_by",
      DROP COLUMN IF EXISTS "client_visible_by_id",
      DROP COLUMN IF EXISTS "client_visible_at",
      DROP COLUMN IF EXISTS "client_visible"
    `);
  }
}
