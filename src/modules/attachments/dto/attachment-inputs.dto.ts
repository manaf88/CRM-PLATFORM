import {
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';

/** A link put beside the files — a Drive folder, a reference post, a brief. */
export class AttachmentLinkInputDto {
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'url must be a full http(s) address' },
  )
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
