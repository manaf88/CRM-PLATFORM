import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The people on a task become an ordered flow: each is a step with its own
 * place in the order, its own status and clock, and optionally its own
 * approver. Step 2 is not announced until step 1 is done.
 *
 * Rows written before this — there are none in production, the assignees
 * table ships in the same release — are numbered in the order they were added.
 * Every one starts as PENDING; the first step of each live task becomes TODO.
 *
 * Idempotent like the others.
 */
export class TaskStepFlow1790400000000 implements MigrationInterface {
  name = 'TaskStepFlow1790400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_type WHERE typname = 'task_assignees_status_enum'
        ) THEN
          CREATE TYPE "task_assignees_status_enum" AS ENUM (
            'PENDING', 'TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE'
          );
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "task_assignees"
      ADD COLUMN IF NOT EXISTS "step_order" integer,
      ADD COLUMN IF NOT EXISTS "status" "task_assignees_status_enum" NOT NULL DEFAULT 'PENDING',
      ADD COLUMN IF NOT EXISTS "approver_id" uuid,
      ADD COLUMN IF NOT EXISTS "reached_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "submitted_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "reviewed_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "completed_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "review_note" text
    `);

    // Number any existing rows in the order they were added.
    await queryRunner.query(`
      UPDATE "task_assignees" ta
      SET "step_order" = numbered.position
      FROM (
        SELECT "id",
               ROW_NUMBER() OVER (PARTITION BY "task_id" ORDER BY "created_at", "id") AS position
        FROM "task_assignees"
      ) numbered
      WHERE ta."id" = numbered."id"
        AND ta."step_order" IS NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "task_assignees" ALTER COLUMN "step_order" SET NOT NULL
    `);

    // The first step of every live, issued task is somebody's turn.
    await queryRunner.query(`
      UPDATE "task_assignees" ta
      SET "status" = 'TODO', "reached_at" = now()
      FROM "tasks" t
      WHERE t."id" = ta."task_id"
        AND ta."step_order" = 1
        AND ta."status" = 'PENDING'
        AND t."is_draft" = false
        AND t."status" NOT IN ('DONE', 'CANCELED')
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_task_assignees_task_step"
      ON "task_assignees" ("task_id", "step_order")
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
          WHERE c.conrelid = 'task_assignees'::regclass
            AND c.contype = 'f'
            AND a.attname = 'approver_id'
        ) THEN
          ALTER TABLE "task_assignees"
          ADD CONSTRAINT "FK_task_assignees_approver"
          FOREIGN KEY ("approver_id") REFERENCES "users" ("id")
          ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);

    // Plain statement: Postgres refuses ADD VALUE inside a DO block.
    await queryRunner.query(`
      ALTER TYPE "task_activity_logs_action_enum" ADD VALUE IF NOT EXISTS 'STEP_COMPLETED'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_task_assignees_task_step"`,
    );
    await queryRunner.query(`
      ALTER TABLE "task_assignees"
      DROP CONSTRAINT IF EXISTS "FK_task_assignees_approver",
      DROP COLUMN IF EXISTS "review_note",
      DROP COLUMN IF EXISTS "completed_at",
      DROP COLUMN IF EXISTS "reviewed_at",
      DROP COLUMN IF EXISTS "submitted_at",
      DROP COLUMN IF EXISTS "started_at",
      DROP COLUMN IF EXISTS "reached_at",
      DROP COLUMN IF EXISTS "approver_id",
      DROP COLUMN IF EXISTS "status",
      DROP COLUMN IF EXISTS "step_order"
    `);
    await queryRunner.query(`DROP TYPE IF EXISTS "task_assignees_status_enum"`);
  }
}
