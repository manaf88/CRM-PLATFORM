import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The October task adjustments:
 *
 *  - an Art Director role;
 *  - task types become a multi-select from a new list, with free wording for
 *    OTHER — the old single type is translated, not thrown away;
 *  - service areas are picked from a fixed list, keyed the same as the types;
 *  - attachments can be a link or a piece of text as well as a file;
 *  - tasks can be saved as drafts, and remember when work first started;
 *  - a notification for "work has started".
 *
 * Hand-written and idempotent like the others: safe on a database built by
 * `synchronize` and on production, which applies it at boot.
 */
export class TaskAdjustments1790200000000 implements MigrationInterface {
  name = 'TaskAdjustments1790200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ------------------------------------------------------ Art Director
    // Both role enums: memberships (single role and the roles[] list share
    // one type) and invitations.
    for (const type of [
      'company_memberships_role_enum',
      'company_invitations_role_enum',
    ]) {
      await queryRunner.query(`
        ALTER TYPE "${type}" ADD VALUE IF NOT EXISTS 'ART_DIRECTOR'
      `);
    }

    // ------------------------------------------------ multi-select types
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_type WHERE typname = 'tasks_task_types_enum'
        ) THEN
          CREATE TYPE "tasks_task_types_enum" AS ENUM (
            'PLAN', 'DESIGN', 'CAPTIONS', 'REELS', 'PHOTO_SHOOT',
            'IT', 'OPERATIONS', 'PR', 'OTHER'
          );
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "tasks"
      ADD COLUMN IF NOT EXISTS "task_types" "tasks_task_types_enum"[] NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS "custom_task_type" character varying(120),
      ADD COLUMN IF NOT EXISTS "is_draft" boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMP WITH TIME ZONE
    `);

    // Every existing task keeps what it was: copy became Captions, design
    // stayed Design, and the rest became Other with their old name as the
    // wording. Only rows not yet translated are touched, so a second run is
    // a no-op.
    await queryRunner.query(`
      UPDATE "tasks"
      SET
        "task_types" = CASE "task_type"::text
          WHEN 'COPYWRITING' THEN ARRAY['CAPTIONS']::"tasks_task_types_enum"[]
          WHEN 'DESIGN'      THEN ARRAY['DESIGN']::"tasks_task_types_enum"[]
          ELSE ARRAY['OTHER']::"tasks_task_types_enum"[]
        END,
        "custom_task_type" = CASE "task_type"::text
          WHEN 'CLIENT_REVIEW' THEN 'Client review'
          WHEN 'FOLLOW_UP'     THEN 'Follow up'
          WHEN 'PUBLISHING'    THEN 'Publishing'
          WHEN 'REPORTING'     THEN 'Reporting'
          WHEN 'GENERAL'       THEN 'General'
          ELSE NULL
        END
      WHERE cardinality("task_types") = 0
        AND "task_type" IS NOT NULL
    `);

    // The old column stays, unread, until a later migration drops it.
    await queryRunner.query(`
      ALTER TABLE "tasks" ALTER COLUMN "task_type" DROP NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "tasks" ALTER COLUMN "task_type" DROP DEFAULT
    `);

    // A task that is already moving has, by definition, started. Best
    // available stamp: when it was last touched.
    await queryRunner.query(`
      UPDATE "tasks"
      SET "started_at" = COALESCE("submitted_for_review_at", "updated_at" AT TIME ZONE 'UTC')
      WHERE "started_at" IS NULL
        AND "status" IN ('IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'DONE')
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tasks_company_is_draft"
      ON "tasks" ("company_id", "is_draft")
    `);

    // Membership tests on the array ("tasks that are Design") use this.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tasks_task_types"
      ON "tasks" USING GIN ("task_types")
    `);

    // ------------------------------------------- service area dropdown
    // Old free-form keys onto the new list. Copywriting is now Captions —
    // unless the client already has a Captions area, keys are unique.
    await queryRunner.query(`
      UPDATE "responsibility_areas" a
      SET "area_key" = 'CAPTIONS'
      WHERE a."area_key" = 'COPYWRITING'
        AND NOT EXISTS (
          SELECT 1 FROM "responsibility_areas" b
          WHERE b."company_id" = a."company_id" AND b."area_key" = 'CAPTIONS'
        )
    `);

    // Any key that is not on the list makes the area a custom one. Its name,
    // which is what people see, is left exactly as it was.
    await queryRunner.query(`
      UPDATE "responsibility_areas"
      SET "area_key" = NULL
      WHERE "area_key" IS NOT NULL
        AND "area_key" NOT IN (
          'PLAN', 'DESIGN', 'CAPTIONS', 'REELS', 'PHOTO_SHOOT',
          'IT', 'OPERATIONS', 'PR'
        )
    `);

    // -------------------------------------------- links and text beside files
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_type WHERE typname = 'entity_attachments_kind_enum'
        ) THEN
          CREATE TYPE "entity_attachments_kind_enum" AS ENUM ('FILE', 'LINK', 'TEXT');
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "entity_attachments"
      ADD COLUMN IF NOT EXISTS "kind" "entity_attachments_kind_enum" NOT NULL DEFAULT 'FILE',
      ADD COLUMN IF NOT EXISTS "url" character varying(2048),
      ADD COLUMN IF NOT EXISTS "text_content" text
    `);

    await queryRunner.query(`
      ALTER TABLE "entity_attachments" ALTER COLUMN "file_id" DROP NOT NULL
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'CHK_entity_attachments_payload'
        ) THEN
          ALTER TABLE "entity_attachments"
          ADD CONSTRAINT "CHK_entity_attachments_payload" CHECK (
            ("kind" = 'FILE' AND "file_id" IS NOT NULL)
            OR ("kind" = 'LINK' AND "url" IS NOT NULL)
            OR ("kind" = 'TEXT' AND "text_content" IS NOT NULL)
          );
        END IF;
      END
      $$;
    `);

    // ------------------------------------------------- new enum values
    // Plain statements: Postgres refuses ALTER TYPE ... ADD VALUE inside a
    // function or DO block.
    await queryRunner.query(`
      ALTER TYPE "notifications_type_enum" ADD VALUE IF NOT EXISTS 'TASK_STARTED'
    `);
    await queryRunner.query(`
      ALTER TYPE "task_activity_logs_action_enum" ADD VALUE IF NOT EXISTS 'DRAFT_PUBLISHED'
    `);
  }

  /**
   * Enum values are not removed (see the earlier migrations for why), and
   * the translated task types are not translated back: the old column was
   * never cleared, so a rollback still finds every task's original type.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "entity_attachments"
      DROP CONSTRAINT IF EXISTS "CHK_entity_attachments_payload"
    `);
    await queryRunner.query(`
      DELETE FROM "entity_attachments" WHERE "kind" <> 'FILE'
    `);
    await queryRunner.query(`
      ALTER TABLE "entity_attachments"
      DROP COLUMN IF EXISTS "text_content",
      DROP COLUMN IF EXISTS "url",
      DROP COLUMN IF EXISTS "kind"
    `);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "entity_attachments_kind_enum"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tasks_task_types"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_tasks_company_is_draft"`,
    );
    await queryRunner.query(`
      ALTER TABLE "tasks"
      DROP COLUMN IF EXISTS "started_at",
      DROP COLUMN IF EXISTS "is_draft",
      DROP COLUMN IF EXISTS "custom_task_type",
      DROP COLUMN IF EXISTS "task_types"
    `);
    await queryRunner.query(`DROP TYPE IF EXISTS "tasks_task_types_enum"`);
  }
}
