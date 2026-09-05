import { Transform } from "class-transformer";
import { IsString, IsNotEmpty, MaxLength } from "class-validator";

export class CreateOrganizationDto {
    @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    name: string;
}
