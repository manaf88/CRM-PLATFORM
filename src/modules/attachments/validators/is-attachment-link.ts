import { ValidationOptions, isURL, registerDecorator } from 'class-validator';

/** `Z:\…` or `Z:/…` */
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** `\\server\share…` — the server name is captured to refuse `\\.\` and `\\?\`. */
const UNC_PATH = /^\\\\([^\\/]+)\\[^\\/]+/;

/** Characters Windows never allows in a path, and control characters. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>"|?*\u0000-\u001f\u007f]/;

export const ATTACHMENT_LINK_MESSAGE =
  'url must be a full http(s) address or a Windows file path';

/**
 * What an attachment link may point at: a web address, or the location of a
 * file on the team's shared drives.
 *
 * - `http://` / `https://` addresses, exactly as before
 * - Windows drive paths — `Z:\01 - New Server\Kirby\Moe\Dec R`
 * - network (UNC) paths — `\\server\shared\folder\file.pdf`
 *
 * Every other scheme stays out: `javascript:`, `data:`, `file:`, `ftp:`…
 * A path is only ever shown and copied, never opened as a link, so nothing is
 * rewritten — the value is kept exactly as it was typed (trimmed).
 */
export function isAttachmentLink(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const link = value.trim();

  if (link.length === 0) {
    return false;
  }

  if (isURL(link, { protocols: ['http', 'https'], require_protocol: true })) {
    return true;
  }

  const unc = UNC_PATH.exec(link);
  const isUnc = unc !== null && unc[1] !== '.' && unc[1] !== '?';

  if (!DRIVE_PATH.test(link) && !isUnc) {
    return false;
  }

  // Past the drive letter's colon, or the UNC's leading `\\`.
  const rest = link.slice(2);

  return !FORBIDDEN.test(rest) && !rest.includes(':');
}

/**
 * A Windows drive or network (UNC) path, as opposed to a web address. Such a
 * path means something only inside the agency's network: it is never put on a
 * post, which the client sees (BE-NP-1).
 */
export function isNetworkPath(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const link = value.trim();

  return DRIVE_PATH.test(link) || link.startsWith('\\\\');
}

/** Use in place of `@IsUrl` on an attachment's `url`. */
export function IsAttachmentLink(options?: ValidationOptions) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: 'isAttachmentLink',
      target: target.constructor,
      propertyName,
      options: { message: ATTACHMENT_LINK_MESSAGE, ...options },
      validator: {
        validate: (value: unknown) => isAttachmentLink(value),
      },
    });
  };
}
