import { Body, Controller, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
// Imported as a value, not `import type`. The ValidationPipe needs the class at
// runtime to know what to validate against; erasing it would silently disable
// validation on this endpoint.
import { RegisterDto } from './dto/register.dto.js';
import type { UserResponse } from './dto/user.response.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  // Nest answers 201 for POST by default, so no @HttpCode is needed here.
  @Post('register')
  async register(@Body() registerDto: RegisterDto): Promise<UserResponse> {
    return this.authService.register(registerDto);
  }
}
