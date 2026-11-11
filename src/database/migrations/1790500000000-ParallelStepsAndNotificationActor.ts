import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Two things.
 *
 * 1. Several people can share one step of a task's flow and work on it side
 *    by side. The rows stay one per person; people on the same step share its
 *    step_order, so the one-row-per-step unique index goes. A person who has
 *    handed their part in while the others are still working is SUBMITTED.
 *    Existing flows need no conversion: each of their steps simply has one
 *    person on it.
 *
 * 2. Notifications remember who did the thing they are about (actor_user_id),
 *    so the bell can say "Action by" without a request per notification.
 *    Older notifications keep a null actor.
 *
 * Idempotent like the others. The new enum values are not used in this
 * migration, which is what lets ADD VALUE run inside the migrations'
 * transaction.
 */
export class ParallelStepsAndNotificationActor1790500000000 implements MigrationInterface {
  name = 'ParallelStepsAndNotificationActor1790500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Plain statements: Postgres refuses ADD VALUE inside a DO block.
    await queryRunner.query(`
      ALTER TYPE "task_assignees_status_enum" ADD VALUE IF NOT EXISTS 'SUBMITTED' BEFORE 'IN_REVIEW'
    `);
    await queryRunner.query(`
      ALTER TYPE "task_activity_logs_action_enum" ADD VALUE IF NOT EXISTS 'STEP_WORK_SUBMITTED'
    `);

    // The index the step-flow migration made, and any other unique index on
    // exactly (task_id, step_order) — a development database's own copy.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_task_assignees_task_step"`,
    );
    await queryRunner.query(`
      DO $$
      DECLARE
        idx record;
      BEGIN
        FOR idx IN
          SELECT i.relname AS name
          FROM pg_index x
          JOIN pg_class i ON i.oid = x.indexrelid
          JOIN pg_class t ON t.oid = x.indrelid
          WHERE t.relname = 'task_assignees'
            AND x.indisunique
            AND NOT x.indisprimary
            AND NOT EXISTS (
              SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid
            )
            AND (
              SELECT array_agg(a.attname::text ORDER BY a.attname::text)
              FROM pg_attribute a
              WHERE a.attrelid = t.oid
                AND a.attnum = ANY (x.indkey)
            ) = ARRAY['step_order', 'task_id']
        LOOP
          EXECUTE format('DROP INDEX IF EXISTS %I', idx.name);
        END LOOP;
      END
      $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "notifications"
      ADD COLUMN IF NOT EXISTS "actor_user_id" uuid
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
          WHERE c.conrelid = 'notifications'::regclass
            AND c.contype = 'f'
            AND a.attname = 'actor_user_id'
        ) THEN
          ALTER TABLE "notifications"
          ADD CONSTRAINT "FK_notifications_actor_user"
          FOREIGN KEY ("actor_user_id") REFERENCES "users" ("id")
          ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);
  }

  /**
   * Enum values cannot be removed, and the unique index only comes back when
   * no step has two people on it any more.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "notifications"
      DROP CONSTRAINT IF EXISTS "FK_notifications_actor_user",
      DROP COLUMN IF EXISTS "actor_user_id"
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_task_assignees_task_step"
      ON "task_assignees" ("task_id", "step_order")
    `);
  }
}
