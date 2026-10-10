import { createContext } from 'react';
import type { Credentials } from '../api/auth';
import type { UserResponse } from '../api/types';

export type AuthState =
  | { status: 'restoring'; user: null }
  | { status: 'authenticated'; user: UserResponse }
  | { status: 'anonymous'; user: null };

export interface AuthContextValue {
  state: AuthState;
  login: (credentials: Credentials) => Promise<void>;
  logout: () => Promise<void>;
  reloadUser: () => Promise<UserResponse>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
