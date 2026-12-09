import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * D-2: a history of every time a report was shown to the client or taken
 * back. New table only; idempotent; rollback drops it.
 */
export class ReportVisibilityHistory1791100000000 implements MigrationInterface {
  name = 'ReportVisibilityHistory1791100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "report_visibility_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "report_id" uuid NOT NULL,
        "company_id" uuid NOT NULL,
        "visible" boolean NOT NULL,
        "actor_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_report_visibility_events" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_report_visibility_events_report"
      ON "report_visibility_events" ("report_id")
    `);

    for (const [column, name, target, onDelete] of [
      ['report_id', 'FK_report_visibility_events_report', 'reports', 'CASCADE'],
      [
        'actor_user_id',
        'FK_report_visibility_events_actor',
        'users',
        'SET NULL',
      ],
    ]) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint c
            JOIN pg_attribute a
              ON a.attrelid = c.conrelid
             AND a.attnum = ANY (c.conkey)
            WHERE c.conrelid = 'report_visibility_events'::regclass
              AND c.contype = 'f'
              AND a.attname = '${column}'
          ) THEN
            ALTER TABLE "report_visibility_events"
            ADD CONSTRAINT "${name}"
            FOREIGN KEY ("${column}") REFERENCES "${target}" ("id")
            ON DELETE ${onDelete};
          END IF;
        END
        $$;
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "report_visibility_events"`);
  }
}
