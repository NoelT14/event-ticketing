import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

// Neither DTO declares quantityAvailable or eventId: how many are left is a
// consequence of sales, and the event comes from the URL.
export class CreateTicketTypeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceCredits: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantityTotal: number;
}

export class UpdateTicketTypeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @IsOptional()
  name?: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  priceCredits?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  quantityTotal?: number;
}
