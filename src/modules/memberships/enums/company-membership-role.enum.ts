export enum CompanyMembershipRole {
  ACCOUNT_MANAGER = 'ACCOUNT_MANAGER',
  /** Works alongside the account managers, with the same rights. */
  SUPPORTER = 'SUPPORTER',
  COPYWRITER = 'COPYWRITER',
  DESIGNER = 'DESIGNER',
  /**
   * Leads the designers on a client: does everything a designer can, hands
   * design work out, and is the natural approver for the Design area.
   */
  ART_DIRECTOR = 'ART_DIRECTOR',
  /** Leads the marketing side, with the same rights as an Art Director. */
  MARKETING_MANAGER = 'MARKETING_MANAGER',
  /** Cuts and finishes the videos: reels, ads, stories. */
  VIDEO_EDITOR = 'VIDEO_EDITOR',
  /** Shoots the footage — on location, at the client, in the studio. */
  VIDEOGRAPHER = 'VIDEOGRAPHER',
  /**
   * Builds websites and software for clients. Works on tasks, files and
   * internal attachments; not on post content.
   */
  SOFTWARE_DEVELOPER = 'SOFTWARE_DEVELOPER',
  SOCIAL_MEDIA_MANAGER = 'SOCIAL_MEDIA_MANAGER',
  CLIENT_OWNER = 'CLIENT_OWNER',
  CLIENT_REVIEWER = 'CLIENT_REVIEWER',
  SALES_AGENT = 'SALES_AGENT',
}
