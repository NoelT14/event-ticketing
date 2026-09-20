import { Type } from 'class-transformer';
import { IsInt, Min, Max } from 'class-validator';

export class GrantCreditsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  amount: number;
}
