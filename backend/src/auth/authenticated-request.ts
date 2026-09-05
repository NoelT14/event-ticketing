import type { Request } from 'express';
import { Role } from '../users/role.js';


export interface AuthenticatedUser {
  id: string;
  role: Role;
  organizationId: string | null;
}
export interface AuthenticatedRequest extends Request {
  authenticatedUserId?: string;
  authenticatedUser?: AuthenticatedUser;
}
