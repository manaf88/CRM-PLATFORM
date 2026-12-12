import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Employee workload: an employee's step rows (WL-2) and the steps waiting on
 * an approver (WL-3) are looked up by person and status. Indexes only — no
 * table or data changes; idempotent; rollback drops them.
 */
export class WorkloadIndexes1791200000000 implements MigrationInterface {
  name = 'WorkloadIndexes1791200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_task_assignees_user_status"
      ON "task_assignees" ("user_id", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_task_assignees_approver_status"
      ON "task_assignees" ("approver_id", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_task_assignees_approver_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_task_assignees_user_status"`,
    );
  }
}
