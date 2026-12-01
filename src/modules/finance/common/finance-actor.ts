import { FinanceAccess } from '../access/finance-access.service';

/** Who is acting, and the request id their audit entries carry. */
export type FinanceActor = {
  access: FinanceAccess;
  correlationId: string;
};
