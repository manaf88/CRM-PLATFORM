import { IsOptional, IsUUID } from 'class-validator';

/** The optional body of submit-for-review. */
export class SubmitTaskStepDto {
  /**
   * Admins only, on a step with several people: whose part to hand in. Left
   * out, it is the caller's own part.
   */
  @IsOptional()
  @IsUUID()
  onBehalfOfUserId?: string;
}
