import { PlatformRole } from '../../users/enums/platform-role.enum';

/** Which side of a client a request is made from (D-1). */
export type WorkspaceContext = 'AGENCY' | 'CLIENT';

export type RequestUser = {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole;
  /**
   * Set by CompanyAccessGuard on `/companies/:companyId/…` requests: the
   * workspace that request is made in, for that company only.
   */
  workspace?: { companyId: string; context: WorkspaceContext };
};
