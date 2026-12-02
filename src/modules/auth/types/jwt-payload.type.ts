import { PlatformRole } from '../../users/enums/platform-role.enum';

export type JwtPayload = {
  sub: string;
  email: string;
  platformRole: PlatformRole;
  /** Refresh tokens only: the session (device) they belong to. */
  sid?: string;
  /** Refresh tokens only: makes every token unique, even within a second. */
  jti?: string;
};
