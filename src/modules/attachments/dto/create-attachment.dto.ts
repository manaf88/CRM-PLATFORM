import {
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

import { IsAttachmentLink } from '../validators/is-attachment-link';

/**
 * Exactly one of `fileId`, `url` or `text` — a file that was uploaded first,
 * a link, or a piece of text. Which one decides the attachment's `kind`.
 */
export class CreateAttachmentDto {
  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsAttachmentLink()
  @MaxLength(2048)
  url?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  text?: string;

  /** Optional caption, e.g. "Client reference". */
  @IsOptional()
  @IsString()
  @MaxLength(180)
  label?: string;
}
