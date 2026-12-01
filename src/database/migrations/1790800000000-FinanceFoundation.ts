import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Finance — Sprint 01 foundation (FIN-BE-002–010, 037).
 *
 * New tables only: nothing existing is altered, so the rollback is dropping
 * them. Money is numeric(20,6); there is no balance column anywhere.
 * finance_audit_logs refuses UPDATE / DELETE / TRUNCATE at database level.
 *
 * Seeds (idempotent, editable afterwards): the three units the brief names,
 * USD / AED / SYP at their ISO decimal scales, and the five expense
 * categories the brief reports as current. No budget lines: their dictionary
 * waits for the accountant's samples.
 *
 * Idempotent like every migration here: safe to run twice.
 */
export class FinanceFoundation1790800000000 implements MigrationInterface {
  name = 'FinanceFoundation1790800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const q = (sql: string) => queryRunner.query(sql);

    // ------------------------------------------------------------- enums
    for (const [type, values] of [
      ['cashboxes_status_enum', `'ACTIVE', 'INACTIVE'`],
      ['cashboxes_opening_status_enum', `'PENDING_APPROVAL', 'APPROVED'`],
      ['financial_periods_status_enum', `'OPEN', 'IN_REVIEW', 'CLOSED'`],
      [
        'finance_role_assignments_role_enum',
        `'CASHIER', 'ACCOUNTANT', 'FINANCE_MANAGER', 'GENERAL_MANAGER'`,
      ],
    ]) {
      await q(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = '${type}') THEN
            CREATE TYPE "${type}" AS ENUM (${values});
          END IF;
        END
        $$;
      `);
    }

    // ------------------------------------------------------------ tables
    await q(`
      CREATE TABLE IF NOT EXISTS "financial_units" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" character varying(20) NOT NULL,
        "name" character varying(120) NOT NULL,
        "timezone" character varying(64),
        "active" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_financial_units" PRIMARY KEY ("id")
      )
    `);
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_financial_units_code" ON "financial_units" ("code")`,
    );

    await q(`
      CREATE TABLE IF NOT EXISTS "currencies" (
        "code" character varying(10) NOT NULL,
        "name" character varying(80) NOT NULL,
        "decimal_scale" smallint NOT NULL,
        "active" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_currencies" PRIMARY KEY ("code"),
        CONSTRAINT "CHK_currencies_scale" CHECK ("decimal_scale" BETWEEN 0 AND 6)
      )
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS "cashboxes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "unit_id" uuid NOT NULL,
        "currency_code" character varying(10) NOT NULL,
        "name" character varying(120) NOT NULL,
        "status" "cashboxes_status_enum" NOT NULL DEFAULT 'ACTIVE',
        "opening_amount" numeric(20,6) NOT NULL,
        "opening_effective_date" date NOT NULL,
        "opening_note" text,
        "opening_status" "cashboxes_opening_status_enum" NOT NULL DEFAULT 'PENDING_APPROVAL',
        "opening_proposed_by_id" uuid,
        "opening_approved_by_id" uuid,
        "opening_approved_at" TIMESTAMP WITH TIME ZONE,
        "created_by_id" uuid,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_cashboxes" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_cashboxes_opening_not_negative" CHECK ("opening_amount" >= 0)
      )
    `);
    await q(
      `CREATE INDEX IF NOT EXISTS "IDX_cashboxes_unit" ON "cashboxes" ("unit_id")`,
    );
    await q(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_cashboxes_active_unit_currency"
      ON "cashboxes" ("unit_id", "currency_code") WHERE "status" = 'ACTIVE'
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS "expense_categories" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" character varying(60) NOT NULL,
        "label" character varying(120) NOT NULL,
        "aliases" text array NOT NULL DEFAULT '{}',
        "active" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_expense_categories" PRIMARY KEY ("id")
      )
    `);
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_expense_categories_code" ON "expense_categories" ("code")`,
    );

    await q(`
      CREATE TABLE IF NOT EXISTS "budget_lines" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" character varying(60) NOT NULL,
        "label" character varying(120) NOT NULL,
        "active" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_budget_lines" PRIMARY KEY ("id")
      )
    `);
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_budget_lines_code" ON "budget_lines" ("code")`,
    );

    await q(`
      CREATE TABLE IF NOT EXISTS "category_budget_line_mappings" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "category_id" uuid NOT NULL,
        "budget_line_id" uuid NOT NULL,
        "effective_from" date NOT NULL,
        "created_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_category_budget_line_mappings" PRIMARY KEY ("id")
      )
    `);
    await q(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_category_budget_line_mappings_from"
      ON "category_budget_line_mappings" ("category_id", "effective_from")
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS "financial_periods" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "year" smallint NOT NULL,
        "month" smallint NOT NULL,
        "start_date" date NOT NULL,
        "end_date" date NOT NULL,
        "timezone" character varying(64) NOT NULL,
        "status" "financial_periods_status_enum" NOT NULL DEFAULT 'OPEN',
        "created_by_id" uuid,
        "version" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_financial_periods" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_financial_periods_month" CHECK ("month" BETWEEN 1 AND 12),
        CONSTRAINT "CHK_financial_periods_dates" CHECK ("start_date" <= "end_date")
      )
    `);
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_financial_periods_month" ON "financial_periods" ("year", "month")`,
    );

    await q(`
      CREATE TABLE IF NOT EXISTS "finance_role_assignments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "role" "finance_role_assignments_role_enum" NOT NULL,
        "unit_id" uuid,
        "scope_key" character varying(64) NOT NULL,
        "granted_by_id" uuid,
        "granted_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "revoked_by_id" uuid,
        "revoked_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_finance_role_assignments" PRIMARY KEY ("id")
      )
    `);
    await q(
      `CREATE INDEX IF NOT EXISTS "IDX_finance_role_assignments_user" ON "finance_role_assignments" ("user_id")`,
    );
    await q(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_finance_role_assignments_active"
      ON "finance_role_assignments" ("user_id", "role", "scope_key") WHERE "revoked_at" IS NULL
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS "finance_audit_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "actor_user_id" uuid,
        "action" character varying(80) NOT NULL,
        "entity_type" character varying(60) NOT NULL,
        "entity_id" character varying(64) NOT NULL,
        "unit_id" uuid,
        "correlation_id" character varying(64) NOT NULL,
        "source" character varying(20) NOT NULL DEFAULT 'api',
        "reason" text,
        "before" jsonb,
        "after" jsonb,
        "sensitive" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_finance_audit_logs" PRIMARY KEY ("id")
      )
    `);
    await q(
      `CREATE INDEX IF NOT EXISTS "IDX_finance_audit_logs_entity" ON "finance_audit_logs" ("entity_type", "entity_id")`,
    );
    await q(
      `CREATE INDEX IF NOT EXISTS "IDX_finance_audit_logs_actor" ON "finance_audit_logs" ("actor_user_id")`,
    );
    await q(
      `CREATE INDEX IF NOT EXISTS "IDX_finance_audit_logs_occurred" ON "finance_audit_logs" ("occurred_at")`,
    );

    // ------------------------------------------------------ foreign keys
    for (const [table, column, name, target, targetColumn, onDelete] of [
      [
        'cashboxes',
        'unit_id',
        'FK_cashboxes_unit',
        'financial_units',
        'id',
        'RESTRICT',
      ],
      [
        'cashboxes',
        'currency_code',
        'FK_cashboxes_currency',
        'currencies',
        'code',
        'RESTRICT',
      ],
      [
        'cashboxes',
        'opening_proposed_by_id',
        'FK_cashboxes_opening_proposed_by',
        'users',
        'id',
        'SET NULL',
      ],
      [
        'cashboxes',
        'opening_approved_by_id',
        'FK_cashboxes_opening_approved_by',
        'users',
        'id',
        'SET NULL',
      ],
      [
        'category_budget_line_mappings',
        'category_id',
        'FK_cblm_category',
        'expense_categories',
        'id',
        'RESTRICT',
      ],
      [
        'category_budget_line_mappings',
        'budget_line_id',
        'FK_cblm_budget_line',
        'budget_lines',
        'id',
        'RESTRICT',
      ],
      [
        'finance_role_assignments',
        'user_id',
        'FK_finance_role_assignments_user',
        'users',
        'id',
        'CASCADE',
      ],
      [
        'finance_role_assignments',
        'unit_id',
        'FK_finance_role_assignments_unit',
        'financial_units',
        'id',
        'RESTRICT',
      ],
    ]) {
      await q(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint c
            JOIN pg_attribute a
              ON a.attrelid = c.conrelid
             AND a.attnum = ANY (c.conkey)
            WHERE c.conrelid = '${table}'::regclass
              AND c.contype = 'f'
              AND a.attname = '${column}'
          ) THEN
            ALTER TABLE "${table}"
            ADD CONSTRAINT "${name}"
            FOREIGN KEY ("${column}") REFERENCES "${target}" ("${targetColumn}")
            ON DELETE ${onDelete};
          END IF;
        END
        $$;
      `);
    }

    // ------------------------------------------------- append-only audit
    await q(`
      CREATE OR REPLACE FUNCTION finance_audit_logs_append_only()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'finance_audit_logs is append-only: % is not allowed', TG_OP;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await q(
      `DROP TRIGGER IF EXISTS "TRG_finance_audit_logs_no_change" ON "finance_audit_logs"`,
    );
    await q(`
      CREATE TRIGGER "TRG_finance_audit_logs_no_change"
      BEFORE UPDATE OR DELETE ON "finance_audit_logs"
      FOR EACH ROW EXECUTE FUNCTION finance_audit_logs_append_only()
    `);
    await q(
      `DROP TRIGGER IF EXISTS "TRG_finance_audit_logs_no_truncate" ON "finance_audit_logs"`,
    );
    await q(`
      CREATE TRIGGER "TRG_finance_audit_logs_no_truncate"
      BEFORE TRUNCATE ON "finance_audit_logs"
      FOR EACH STATEMENT EXECUTE FUNCTION finance_audit_logs_append_only()
    `);

    // ------------------------------------------------------------- seeds
    await q(`
      INSERT INTO "financial_units" ("code", "name", "version")
      VALUES ('SY', 'Syria', 1), ('US', 'USA', 1), ('AE', 'UAE', 1)
      ON CONFLICT ("code") DO NOTHING
    `);
    await q(`
      INSERT INTO "currencies" ("code", "name", "decimal_scale", "version")
      VALUES ('USD', 'US Dollar', 2, 1), ('AED', 'UAE Dirham', 2, 1), ('SYP', 'Syrian Pound', 2, 1)
      ON CONFLICT ("code") DO NOTHING
    `);
    await q(`
      INSERT INTO "expense_categories" ("code", "label", "version")
      VALUES
        ('OFFICE_EXPENSES', 'Office Expenses', 1),
        ('TRANSPORTATION', 'Transportation', 1),
        ('FOOD_AND_BEVERAGES', 'Food and Beverages', 1),
        ('COMMUNICATION', 'Communication', 1),
        ('CLIENT_EXPENSES', 'Client Expenses', 1)
      ON CONFLICT ("code") DO NOTHING
    `);
  }

  /** Drops the finance tables. Only safe before any real finance data exists. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'finance_audit_logs',
      'finance_role_assignments',
      'financial_periods',
      'category_budget_line_mappings',
      'budget_lines',
      'expense_categories',
      'cashboxes',
      'currencies',
      'financial_units',
    ]) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${table}"`);
    }

    await queryRunner.query(
      `DROP FUNCTION IF EXISTS finance_audit_logs_append_only()`,
    );

    for (const type of [
      'finance_role_assignments_role_enum',
      'financial_periods_status_enum',
      'cashboxes_opening_status_enum',
      'cashboxes_status_enum',
    ]) {
      await queryRunner.query(`DROP TYPE IF EXISTS "${type}"`);
    }
  }
}
