import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength } from 'class-validator';
import { MAX_PASSWORD_LENGTH } from '../password-policy.js';

export class LoginDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email: string;

  // No MinLength, unlike register: login must not reveal the password policy.
  @IsString()
  @MaxLength(MAX_PASSWORD_LENGTH)
  password: string;
}
