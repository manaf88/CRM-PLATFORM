import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Several people on one task, each in a role: the designer, the account
 * manager, the content creator.
 *
 * `tasks.assigned_to_id` stays as the lead doer. Existing tasks are not
 * copied into the new table — they have one person and no role to give them;
 * they read as "lead only" until somebody edits the list.
 *
 * Idempotent like the others.
 */
export class AddTaskAssignees1790300000000 implements MigrationInterface {
  name = 'AddTaskAssignees1790300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_type WHERE typname = 'task_assignees_role_enum'
        ) THEN
          CREATE TYPE "task_assignees_role_enum" AS ENUM (
            'ACCOUNT_MANAGER', 'ART_DIRECTOR', 'DESIGNER', 'COPYWRITER',
            'CONTENT_CREATOR', 'SOCIAL_MEDIA_MANAGER', 'SALES_AGENT'
          );
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "task_assignees" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "company_id" uuid NOT NULL,
        "task_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "role" "task_assignees_role_enum" NOT NULL,
        "assigned_by_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_task_assignees" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_task_assignees_task_user_role"
      ON "task_assignees" ("task_id", "user_id", "role")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_task_assignees_task"
      ON "task_assignees" ("task_id")
    `);
    // "My tasks" looks people up by client and user.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_task_assignees_company_user"
      ON "task_assignees" ("company_id", "user_id")
    `);

    for (const [column, name, table, onDelete] of [
      ['company_id', 'FK_task_assignees_company', 'companies', 'CASCADE'],
      ['task_id', 'FK_task_assignees_task', 'tasks', 'CASCADE'],
      ['user_id', 'FK_task_assignees_user', 'users', 'CASCADE'],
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
            WHERE c.conrelid = 'task_assignees'::regclass
              AND c.contype = 'f'
              AND a.attname = '${column}'
          ) THEN
            ALTER TABLE "task_assignees"
            ADD CONSTRAINT "${name}"
            FOREIGN KEY ("${column}") REFERENCES "${table}" ("id")
            ON DELETE ${onDelete};
          END IF;
        END
        $$;
      `);
    }

    // Plain statement: Postgres refuses ADD VALUE inside a DO block.
    await queryRunner.query(`
      ALTER TYPE "task_activity_logs_action_enum" ADD VALUE IF NOT EXISTS 'ASSIGNEES_CHANGED'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "task_assignees"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "task_assignees_role_enum"`);
  }
}
