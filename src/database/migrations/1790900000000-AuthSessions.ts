import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * One session per signed-in device (BE-06), and a per-user moment before
 * which every session is over (password, role or status change).
 *
 * users.refresh_token_hash stays: tokens issued before this deploy are
 * honoured once through it and moved onto a session, so nobody is signed out
 * by the deploy.
 *
 * Idempotent like the others.
 */
export class AuthSessions1790900000000 implements MigrationInterface {
  name = 'AuthSessions1790900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "auth_sessions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "token_hash" character varying(64) NOT NULL,
        "previous_token_hash" character varying(64),
        "rotated_at" TIMESTAMP WITH TIME ZONE,
        "grace_token" text,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "last_used_at" TIMESTAMP WITH TIME ZONE,
        "revoked_at" TIMESTAMP WITH TIME ZONE,
        "revoked_reason" character varying(40),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auth_sessions" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_auth_sessions_user" ON "auth_sessions" ("user_id")`,
    );
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint c
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum = ANY (c.conkey)
          WHERE c.conrelid = 'auth_sessions'::regclass
            AND c.contype = 'f'
            AND a.attname = 'user_id'
        ) THEN
          ALTER TABLE "auth_sessions"
          ADD CONSTRAINT "FK_auth_sessions_user"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id")
          ON DELETE CASCADE;
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "sessions_valid_from" TIMESTAMP WITH TIME ZONE
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "sessions_valid_from"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "auth_sessions"`);
  }
}
