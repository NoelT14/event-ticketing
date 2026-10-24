import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../password-policy.js';

export class ConfirmPasswordResetDto {
  // 32 bytes in base64url: anything else cannot be a token we issued.
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'token is not a reset token' })
  token: string;

  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxLength(MAX_PASSWORD_LENGTH)
  password: string;
}
