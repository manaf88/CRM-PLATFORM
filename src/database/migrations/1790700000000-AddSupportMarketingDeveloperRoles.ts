import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Three new roles — Supporter, Marketing Manager and Software Developer — as a
 * person's role on a client (memberships and invitations) and as the part
 * they play on a task.
 *
 * Plain ADD VALUE statements: Postgres refuses them inside a DO block. Safe
 * inside the migrations' transaction because nothing here uses the values.
 * Idempotent like the others.
 */
export class AddSupportMarketingDeveloperRoles1790700000000 implements MigrationInterface {
  name = 'AddSupportMarketingDeveloperRoles1790700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const type of [
      // memberships: the single role and the roles[] list share one type
      'company_memberships_role_enum',
      'company_invitations_role_enum',
      'task_assignees_role_enum',
    ]) {
      for (const value of [
        'SUPPORTER',
        'MARKETING_MANAGER',
        'SOFTWARE_DEVELOPER',
      ]) {
        await queryRunner.query(
          `ALTER TYPE "${type}" ADD VALUE IF NOT EXISTS '${value}'`,
        );
      }
    }
  }

  /** Enum values cannot be removed from a Postgres type. */
  public async down(): Promise<void> {}
}
