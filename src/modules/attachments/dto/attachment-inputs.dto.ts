import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { IsAttachmentLink } from '../validators/is-attachment-link';

/** A link put beside the files — a Drive folder, a reference post, a brief. */
export class AttachmentLinkInputDto {
  @IsAttachmentLink()
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  label?: string;
}

/** A piece of text put beside the files — a brief pasted from WhatsApp. */
export class AttachmentTextInputDto {
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  label?: string;
}
