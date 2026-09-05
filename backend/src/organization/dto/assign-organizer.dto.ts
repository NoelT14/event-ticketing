import { IsUUID } from "class-validator";

export class AssignOrganizerDto {
    @IsUUID()
    userId: string;
}
