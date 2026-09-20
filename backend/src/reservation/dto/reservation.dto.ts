import { Type } from "class-transformer";
import { IsUUID, IsInt, Min, Max } from "class-validator";

export const MAX_TICKETS_PER_RESERVATION = 10;



export class CreateReservationDto {
    @IsUUID()
    ticketTypeId: string;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(MAX_TICKETS_PER_RESERVATION)
    quantity: number;
}
