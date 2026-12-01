import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { FinanceErrorCode } from '../enums/finance-error-code.enum';

type Extra = Record<string, unknown>;

/** The finance error bodies: `{ statusCode, error, code, message, … }`. */
export const financeErrors = {
  forbidden: (message: string, extra: Extra = {}) =>
    new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      code: FinanceErrorCode.FINANCE_FORBIDDEN,
      message,
      ...extra,
    }),

  notFound: (what: string) => new NotFoundException(`${what} not found`),

  conflict: (code: FinanceErrorCode, message: string, extra: Extra = {}) =>
    new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code,
      message,
      ...extra,
    }),

  invalid: (code: FinanceErrorCode, message: string, extra: Extra = {}) =>
    new UnprocessableEntityException({
      statusCode: 422,
      error: 'Unprocessable Entity',
      code,
      message,
      ...extra,
    }),
};

/**
 * Optimistic concurrency: the client sends the `version` it last read; if
 * somebody changed the record since, the change is refused rather than
 * silently overwriting theirs.
 */
export function assertVersion(
  record: { version: number },
  sentVersion: number,
): void {
  if (record.version !== sentVersion) {
    throw financeErrors.conflict(
      FinanceErrorCode.STALE_VERSION,
      'This record was changed by somebody else. Reload it and try again.',
      { currentVersion: record.version, sentVersion },
    );
  }
}

/** Unique-constraint violation from Postgres. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === '23505'
  );
}
