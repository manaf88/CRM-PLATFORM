import { CompanyMembershipRole } from './company-membership-role.enum';

/** The client's own people. */
export const CLIENT_ROLES: CompanyMembershipRole[] = [
  CompanyMembershipRole.CLIENT_OWNER,
  CompanyMembershipRole.CLIENT_REVIEWER,
];

/** Everybody who works for the agency — every role that is not a client's. */
export const AGENCY_ROLES: CompanyMembershipRole[] = Object.values(
  CompanyMembershipRole,
).filter((role) => !CLIENT_ROLES.includes(role));

/** Every role: for the few reads open to staff and clients alike. */
export const ALL_COMPANY_ROLES: CompanyMembershipRole[] = Object.values(
  CompanyMembershipRole,
);

/** Who answers for a client: removing the last of them is refused (PO-03). */
export const RESPONSIBLE_ROLES: CompanyMembershipRole[] = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
];

/** Who may hold a lead (PO-11). */
export const LEAD_WORKER_ROLES: CompanyMembershipRole[] = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.SALES_AGENT,
];

/** Who may cancel a task besides its creator and platform admins (PO-02). */
export const TASK_CANCEL_ROLES: CompanyMembershipRole[] = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  CompanyMembershipRole.ART_DIRECTOR,
  CompanyMembershipRole.MARKETING_MANAGER,
];
