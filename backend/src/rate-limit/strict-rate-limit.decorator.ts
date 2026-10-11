import { SetMetadata } from "@nestjs/common";



export const STRICT_RATE_LIMIT = 'strictRateLimit';

export const strictRateLimit = (): MethodDecorator =>
    SetMetadata(STRICT_RATE_LIMIT, true);
