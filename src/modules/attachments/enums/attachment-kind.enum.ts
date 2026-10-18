/**
 * What sits in an attachment slot. Files are uploaded; links and text are put
 * in the field beside them — a Drive folder, a reference post, a brief pasted
 * from a chat.
 */
export enum AttachmentKind {
  FILE = 'FILE',
  LINK = 'LINK',
  TEXT = 'TEXT',
}
