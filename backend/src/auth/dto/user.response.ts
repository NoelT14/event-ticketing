import { User } from '../../users/user.entity.js';

export interface UserResponse {
  id: string;
  email: string;
}

export function toUserResponse(user: User): UserResponse {
  return { id: user.id, email: user.email };
}
