import { Role } from '../../users/role.js';
import { User } from '../../users/user.entity.js';

export interface UserResponse {
  id: string;
  email: string;
  role: Role;
}

export function toUserResponse(user: User): UserResponse {
  return { id: user.id, email: user.email, role: user.role };
}
