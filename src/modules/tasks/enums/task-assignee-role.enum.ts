/**
 * What a person does on one particular task — Yasin is the Designer on this
 * one, Jessika the Account Manager, somebody else the Content Creator.
 *
 * Separate from company roles on purpose: it is the part somebody plays on
 * this piece of work, not their job title on the client, and "content
 * creator" is a part people play without it being anybody's title.
 */
export enum TaskAssigneeRole {
  ACCOUNT_MANAGER = 'ACCOUNT_MANAGER',
  SUPPORTER = 'SUPPORTER',
  MARKETING_MANAGER = 'MARKETING_MANAGER',
  ART_DIRECTOR = 'ART_DIRECTOR',
  DESIGNER = 'DESIGNER',
  VIDEO_EDITOR = 'VIDEO_EDITOR',
  VIDEOGRAPHER = 'VIDEOGRAPHER',
  SOFTWARE_DEVELOPER = 'SOFTWARE_DEVELOPER',
  COPYWRITER = 'COPYWRITER',
  CONTENT_CREATOR = 'CONTENT_CREATOR',
  SOCIAL_MEDIA_MANAGER = 'SOCIAL_MEDIA_MANAGER',
  SALES_AGENT = 'SALES_AGENT',
}
