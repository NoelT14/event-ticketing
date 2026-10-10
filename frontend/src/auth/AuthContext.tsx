import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import * as authApi from '../api/auth';
import { onSessionLost, refreshAccessToken, setAccessToken } from '../api/client';
import type { UserResponse } from '../api/types';
import { clearCache } from '../session-cache';
import { AuthContext, type AuthState } from './auth-context';

async function restoreSession(): Promise<UserResponse | null> {
  const token = await refreshAccessToken();

  if (token === null) {
    return null;
  }

  return authApi.fetchMe().catch(() => null);
}

// Module-level so StrictMode's double effect cannot fire a second refresh.
let restoring: Promise<UserResponse | null> | null = null;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'restoring', user: null });

  useEffect(() => {
    let active = true;
    restoring ??= restoreSession();

    void restoring.then((user) => {
      if (active) {
        setState(user === null ? { status: 'anonymous', user: null } : { status: 'authenticated', user });
      }
    });

    const unsubscribe = onSessionLost(() => {
      setState({ status: 'anonymous', user: null });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const login = useCallback(async (credentials: authApi.Credentials) => {
    const { accessToken } = await authApi.login(credentials);
    setAccessToken(accessToken);
    const user = await authApi.fetchMe();
    setState({ status: 'authenticated', user });
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      // Signed out locally even if the server call failed.
      setAccessToken(null);
      restoring = null;
      clearCache();
      setState({ status: 'anonymous', user: null });
    }
  }, []);

  const reloadUser = useCallback(async () => {
    const user = await authApi.fetchMe();
    setState({ status: 'authenticated', user });

    return user;
  }, []);

  const value = useMemo(() => ({ state, login, logout, reloadUser }), [state, login, logout, reloadUser]);

  return <AuthContext value={value}>{children}</AuthContext>;
}
