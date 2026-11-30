import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Two new roles: Video Editor and Videographer — as a person's role on a
 * client (memberships and invitations) and as the part they play on a task.
 *
 * Plain ADD VALUE statements: Postgres refuses them inside a DO block. Safe
 * inside the migrations' transaction because nothing here uses the values.
 * Idempotent like the others.
 */
export class AddVideoRoles1790600000000 implements MigrationInterface {
  name = 'AddVideoRoles1790600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const type of [
      // memberships: the single role and the roles[] list share one type
      'company_memberships_role_enum',
      'company_invitations_role_enum',
      'task_assignees_role_enum',
    ]) {
      for (const value of ['VIDEO_EDITOR', 'VIDEOGRAPHER']) {
        await queryRunner.query(
          `ALTER TYPE "${type}" ADD VALUE IF NOT EXISTS '${value}'`,
        );
      }
    }
  }

  /** Enum values cannot be removed from a Postgres type. */
  public async down(): Promise<void> {}
}
