export enum CompanyMembershipRole {
  ACCOUNT_MANAGER = 'ACCOUNT_MANAGER',
  COPYWRITER = 'COPYWRITER',
  DESIGNER = 'DESIGNER',
  /**
   * Leads the designers on a client: does everything a designer can, hands
   * design work out, and is the natural approver for the Design area.
   */
  ART_DIRECTOR = 'ART_DIRECTOR',
  /** Cuts and finishes the videos: reels, ads, stories. */
  VIDEO_EDITOR = 'VIDEO_EDITOR',
  /** Shoots the footage — on location, at the client, in the studio. */
  VIDEOGRAPHER = 'VIDEOGRAPHER',
  SOCIAL_MEDIA_MANAGER = 'SOCIAL_MEDIA_MANAGER',
  CLIENT_OWNER = 'CLIENT_OWNER',
  CLIENT_REVIEWER = 'CLIENT_REVIEWER',
  SALES_AGENT = 'SALES_AGENT',
}
