/**
 * A month's place in the closing cycle. Only OPEN takes new or changed
 * financial records; moving between the states is the closing work of a
 * later sprint (FIN-BE-056–058).
 */
export enum FinancialPeriodStatus {
  OPEN = 'OPEN',
  IN_REVIEW = 'IN_REVIEW',
  CLOSED = 'CLOSED',
}

export enum CashboxStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}

/**
 * The opening balance is proposed by one person and approved by another;
 * once approved it never changes — corrections are adjustments (FIN-BE-036).
 */
export enum CashboxOpeningStatus {
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  APPROVED = 'APPROVED',
}
