import {
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Exactly one of `fileId`, `url` or `text` — a file that was uploaded first,
 * a link, or a piece of text. Which one decides the attachment's `kind`.
 */
export class CreateAttachmentDto {
  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'url must be a full http(s) address' },
  )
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
