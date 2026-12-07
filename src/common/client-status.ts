import { ConflictException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * New work — a task, post, plan, campaign, lead, report — is only created for
 * an ACTIVE client (BE-AC-1). INACTIVE and ARCHIVED clients keep their
 * history, and the work already on them carries on: only creation stops.
 *
 * Pass the manager of the transaction doing the write when there is one.
 */
export async function assertClientActive(
  manager: EntityManager,
  companyId: string,
): Promise<void> {
  const rows = await manager.query<{ status: string }[]>(
    `SELECT status::text AS status FROM companies WHERE id = $1`,
    [companyId],
  );

  if (rows.length === 0) {
    throw new NotFoundException('Company not found');
  }

  const status = rows[0].status;

  if (status !== 'ACTIVE') {
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: 'CLIENT_NOT_ACTIVE',
      message: `This client is ${status.toLowerCase()}: no new work can be created for it`,
      clientStatus: status,
    });
  }
}
