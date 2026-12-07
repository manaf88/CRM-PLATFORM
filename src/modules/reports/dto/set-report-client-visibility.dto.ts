import { IsBoolean } from 'class-validator';

/** D-2: show a report to the client's people, or take it back. */
export class SetReportClientVisibilityDto {
  @IsBoolean()
  visible!: boolean;
}
